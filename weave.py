"""Owner-only editing pipeline, shared by Studio and the scheduled jobs."""
import datetime as dt
import hashlib
import json
import math
import os
import re
import time
import unicodedata
from collections import Counter
from pathlib import Path

import archive
import budget
import cut_client
import editor
import providers
import redaction
import store as s

CORRECTION = re.compile(
    r"^(?:but|actually|except|however|never|didn't|didn’t|though|mais|en fait|pourtant|sauf|"
    r"pero|en realidad|sin embargo|excepto|mas|na verdade|porém|exceto|aber|eigentlich|"
    r"jedoch|außer|amma|a zahiri|ṣùgbọ́n|ṣugbọn|sugbon|ní tòótọ́)(?!\w)", re.IGNORECASE)


def sentences(words):
    """One selectable unit includes any immediately following qualifications."""
    groups = []
    for i in range(len(words)):
        if not i:
            groups.append([0, 0])
        elif words[i-1]["word"].rstrip('”"’»').endswith((".", "?", "!")):
            lead = " ".join(w["word"] for w in words[i:i+2]).lstrip('“"‘«¿¡')
            if not CORRECTION.match(unicodedata.normalize("NFC", lead)):
                groups.append([i, i])
        groups[-1][1] = i
    for a, b in groups:
        yield a, b, " ".join(w["word"] for w in words[a:b+1])


def editing():
    return (os.getenv("SPOOL_OWNER_APPROVED") == "1" and editor.enabled()
            and bool(os.getenv("SPOOL_BOX_CONNECTION_ID")) and bool(os.getenv("SPOOL_DEEPGRAM_CONNECTION_ID")))


def check_live(con, grants):
    s.require_synced(con)
    if not grants or not all(con.execute("""SELECT 1 FROM memos WHERE id=? AND active AND demo_sample
            AND sample_id=? AND ((?='live' AND live_ok AND live_id=?) OR (?='ask' AND ask_ok AND ask_id=?))""",
            (memo, grant[0], grant[1], grant[2], grant[1], grant[2])).fetchone()
            for memo, grant in grants.items()):
        raise s.DeskError("Live permission changed.", 409)


def check_live_in_db(grants):
    with s.db() as con:
        check_live(con, grants)


def check_use(ids, grants=None):
    budget.check()
    with s.db() as con:
        s.require_synced(con)
        s.sources_active(con, ids)
        if grants:
            if isinstance(next(iter(grants.values())), (tuple, list)):
                check_live(con, grants)
            elif not s.sample_valid(con, {"grants": grants}):
                raise s.DeskError("Sample permission changed.", 409)


def utterances(con, ids):
    if not 1 <= len(ids) <= cut_client.MAX_SOURCES:
        raise s.DeskError("Use between one and 32 recordings per edit.", 422)
    marks = ",".join("?" for _ in ids)
    return [dict(row) for row in con.execute(f"""SELECT u.*,m.recorded,
            json_extract(m.analysis, '$.cues[' || u.ordinal || ']') AS cue FROM utterances u
            JOIN memos m ON m.id=u.memo WHERE m.active AND m.id IN ({marks})
            ORDER BY m.recorded,m.id,u.ordinal""", tuple(ids))]


def sample_sources(con, live=False):
    s.require_synced(con)
    return con.execute("""SELECT m.* FROM memos m WHERE active AND demo_sample
        AND recorded<=? AND words IS NOT NULL AND analysis IS NOT NULL AND path IS NOT NULL AND digest IS NOT NULL
        AND EXISTS(SELECT 1 FROM utterances u WHERE u.memo=m.id)
        AND (?=0 OR (live_ok AND live_id IS NOT NULL)) ORDER BY recorded,id""",
        (time.time(), live)).fetchall()


def live_sources(con):
    return sample_sources(con, live=True)


def sample_candidates(con, target_sample_id, *, live=False):
    eligible = sample_sources(con, live)
    target = next((r for r in eligible if r["sample_id"] == target_sample_id), None)
    if not target:
        raise s.DeskError("Check sample permissions and ingestion.", 409)
    grants = {r["id"]: (r["sample_id"], "live", r["live_id"]) if live else r["sample_id"]
              for r in eligible if r["id"] == target["id"] or day(r["recorded"]) < day(target["recorded"])}
    return utterances(con, grants), {target["id"]}, grants


def live_candidates(con, target_sample_id):
    return sample_candidates(con, target_sample_id, live=True)


def ask_grants(con):
    s.require_synced(con)
    return {r["id"]: (r["sample_id"], "ask", r["ask_id"]) for r in con.execute("""
        SELECT id,sample_id,ask_id FROM memos WHERE active AND demo_sample AND ask_ok
        AND recorded<=? AND words IS NOT NULL AND analysis IS NOT NULL AND path IS NOT NULL
        AND digest IS NOT NULL ORDER BY recorded,id""", (time.time(),))}


def protected(words, terms=()):
    try:
        ranges = redaction.detect(words, terms)
    except ValueError:
        raise s.DeskError("Check word timings and private terms before editing.", 422) from None
    masked = redaction.mask(words, ranges)
    rows = [(a, b, " ".join(w["word"] for w in masked[a:b+1])) for a, b, _ in sentences(words)]
    return ranges, rows


async def measure(audio, words, rows):
    return await cut_client.analyze(audio, [
        {"start_s": words[a]["start"], "end_s": words[b]["end"], "word_count": b-a+1,
         "prev_end_s": words[a-1]["end"] if a else None} for a, b, _ in rows])


def update_watchlist(con, terms):
    # Keep existing masks when a term is removed. A new grant is required
    # if a change affects a recording already offered for public demos.
    protected([], terms)
    for memo in con.execute("SELECT id,words,analysis FROM memos WHERE NOT suspended AND analysis IS NOT NULL"):
        words, analysis = json.loads(memo["words"]), json.loads(memo["analysis"])
        ranges, _ = protected(words, terms)
        combined = []
        for item in sorted(analysis["ranges"] + ranges, key=lambda x: x["start_s"]):
            if combined and item["start_s"] <= combined[-1]["end_s"]:
                combined[-1]["end_s"] = max(combined[-1]["end_s"], item["end_s"])
            else:
                combined.append(dict(item))
        if combined == analysis["ranges"]:
            continue
        analysis["ranges"] = combined
        masked = redaction.mask(words, combined)
        for i, (a, b, _) in enumerate(sentences(words)):
            text = " ".join(w["word"] for w in masked[a:b+1])
            con.execute("UPDATE utterances SET text=?, indexed=0 WHERE memo=? AND ordinal=? AND text!=?",
                        (text, memo["id"], i, text))
        con.execute("""UPDATE memos SET analysis=?, demo_sample=0, sample_id=?, live_ok=0,
                       live_id=?, ask_ok=0, ask_id=? WHERE id=?""",
                    (json.dumps(analysis), s.uid(), s.uid(), s.uid(), memo["id"]))
    s.purge_revoked(con)
    s.put(con, "watchlist", terms)


async def ingest(row, file):
    ident = row["id"]
    if not row["words"]:
        check_use([ident])
        audio = await providers.download(file)
        mime = archive.TYPES[Path(file["name"]).suffix.lower()]
        budget.check()
        if len(audio) >= 32_000_000 or mime == "audio/aac":
            audio, info = await cut_client.normalize(audio)
            mime = "audio/mpeg"
        else:
            info = await cut_client.inspect(audio)
        digest = hashlib.sha256(audio).hexdigest()
        with s.db(write=True) as con:
            con.execute("UPDATE memos SET duration=? WHERE id=?", (info["duration_s"], ident))
            if con.execute("SELECT 1 FROM memos WHERE active AND digest=? AND id!=?", (digest, ident)).fetchone():
                con.execute("UPDATE memos SET ingest_status='duplicate' WHERE id=?", (ident,))
                return
        current = await providers.list_files(file["parent"]["id"])
        if file not in current:
            raise s.DeskError("A recording changed before transcription.", 409)
        check_use([ident])
        # Dated WAVs may carry a language choice. Never pass filenames to the speech service.
        tag = re.search(r" \[([a-z]{2})\]$", Path(file["name"]).stem)
        language = tag[1] if tag and tag[1] in providers.SPOKEN else "auto"
        words = await providers.transcribe(audio, mime, language, duration_s=info["duration_s"])
    if not row["analysis"]:
        check_use([ident])
        if row["words"]:
            words, audio = json.loads(row["words"]), s.media(row)
            path, digest = row["path"], row["digest"]
        else:
            path = s.save(ident + ".audio", audio)
        with s.db() as con:
            ranges, rows = protected(words, s.get(con, "watchlist", []))
        cues = await measure(audio, words, rows)
        analysis = json.dumps({"ranges": ranges, "cues": cues})
        check_use([ident])
        with s.db(write=True) as con:
            s.sources_active(con, [ident])
            con.execute("""UPDATE memos SET path=?,digest=?,words=?,ingested=?,analysis=?,
                           ingest_status='ingested' WHERE id=?""",
                        (path, digest, json.dumps(words), time.time(), analysis, ident))
            for i, (a, b, text) in enumerate(rows):
                con.execute("""INSERT INTO utterances(id,memo,ordinal,first,last,text)
                               VALUES(?,?,?,?,?,?) ON CONFLICT(memo,ordinal) DO UPDATE
                               SET text=excluded.text,indexed=0""", (s.uid(), ident, i, a, b, text))
    with s.db() as con:
        pending = [dict(r) for r in con.execute(
            "SELECT id,memo AS version,text FROM utterances WHERE memo=? AND NOT indexed", (ident,))]
    if pending:
        check_use([ident])
        try:
            await providers.index_sentences(pending)
        except providers.ProviderError:
            budget.note("pinecone_index_failures")
            return  # Retry in a later owner job. Local recall stays usable.
        with s.db(write=True) as con:
            con.execute("UPDATE utterances SET indexed=1 WHERE memo=?", (ident,))


def local_recall(query, rows):
    """Cosine TF-IDF over this edit's eligible earlier passages only."""
    def terms(text):
        return Counter(re.findall(r"\b\w{3,}\b", unicodedata.normalize("NFC", text.casefold())))
    docs = [terms(row["text"]) for row in rows]
    df = Counter(token for doc in docs for token in doc)
    def unit(counts):
        values = {t: n * (math.log((len(rows)+1)/(df[t]+1))+1) for t, n in counts.items()}
        norm = math.sqrt(sum(w*w for w in values.values())) or 1
        return {t: w/norm for t, w in values.items()}
    q = unit(terms(query))
    scores = [(sum(q.get(t, 0)*w for t, w in unit(doc).items()), row["id"])
              for doc, row in zip(docs, rows)]
    return {ident for score, ident in sorted(scores, reverse=True)[:4] if score > .12}


def day(epoch):
    return dt.datetime.fromtimestamp(epoch, archive.ZONE).date().isoformat()


async def candidates(rows, required, grants, question=None):
    current = [r for r in rows if r["memo"] in required]
    if not current and not question:
        raise s.DeskError("No timed speech for this window.", 422)
    previous = rows if question else [r for r in rows if r["memo"] not in required
                                       and day(r["recorded"]) < day(current[0]["recorded"])]
    query = question or ""
    for row in reversed(current):
        more = (row["text"] + " " + query).rstrip()
        if len(more.encode()) > 10_000:
            break
        query = more
    matches = []
    versions = sorted({r["memo"] for r in previous})
    if versions and query:
        check_use(required | set(versions), grants)
        try:
            matches = await providers.search(query, versions)
        except providers.ProviderError:
            budget.note("pinecone_search_failures")
    local = local_recall(query, previous)
    found = {}
    for r in previous:
        key = r["id"]
        if key in matches or key in local:
            r["rank"] = matches.index(key) + 1 if key in matches else None
            r["method"] = ("Pinecone + local" if key in local else "Pinecone") if r["rank"] else "Local"
            found[key] = r
    return list(found.values()) + current


def speech_span(words, a, b, ranges):
    start, end = words[a]["start"], words[b]["end"]
    prev = words[a-1]["end"] if a else None
    nxt = words[b+1]["start"] if b+1 < len(words) else None
    matched = [r for r in ranges if r["start_s"] < end and r["end_s"] > start]
    return {"start_s": start, "end_s": end, "prev_end_s": prev, "next_start_s": nxt,
            "redactions": redaction.within(matched, max(prev or 0, start-.04), min(nxt or math.inf, end+.04))}


def public_cut(item):
    # Never expose offsets into private recordings, even for protected words.
    part = {k: item[k] for k in ("start_s", "end_s", "date", "role", "transition_before", "waveform")}
    offset = item["start_s"] - item["source_start_s"]
    part["redacted"] = [{"start_s": round(r["start_s"] + offset, 6),
                         "end_s": round(r["end_s"] + offset, 6), "label": r["label"]}
                        for r in item["redacted"]]
    return part


async def render(rows, required, kind, grants, consent, *, lens="story", question=None,
                 detail="concise", include_all=False):
    started = time.monotonic()
    # Explicit coverage includes earlier selected recordings even without a recall match.
    choices = rows if include_all else await candidates(rows, required, grants, question)
    if len(choices) > 128:
        raise s.DeskError("Choose a smaller set of recordings.", 422)
    found = time.monotonic()
    if question and not choices:
        return None
    lookup = {("c_" if r["memo"] in required else "e_") + s.uid(): r for r in choices}
    check_use({r["memo"] for r in choices}, grants)
    aliases = {memo: f"s{i}" for i, memo in enumerate(dict.fromkeys(r["memo"] for r in choices))}
    items = [{"id": key, "text": r["text"], "source": aliases[r["memo"]],
              "cue": json.loads(r["cue"]) if r.get("cue") else {}} for key, r in lookup.items()]
    options = {"question": question} if question else ({"lens": lens} if lens != "story" else {})
    if detail != "concise" or include_all:
        options.update(detail=detail, include_all=include_all)
    ids = await editor.select(items, kind, consent=consent, **options)
    if include_all and {lookup[key]["memo"] for key in ids} != aliases.keys():
        raise s.DeskError("Claude left out a required recording. No draft was saved.", 422)
    if question and not ids:
        return None
    return await _assemble(lookup, ids, required, kind, grants, lens=lens, question=question,
                           recall_ms=round((found-started)*1000), editor_ms=round((time.monotonic()-found)*1000))


async def _assemble(lookup, ids, required, kind, grants, *, lens, question, recall_ms, editor_ms):
    """Validate and render an existing selection without invoking the editor."""
    if not ids or len(ids) > editor.MAX_SELECTION or len(set(ids)) != len(ids) or not set(ids) <= lookup.keys():
        raise s.DeskError("Invalid editorial selection.")
    selected = [lookup[key] for key in ids]
    if not question and selected[-1]["memo"] not in required:
        raise s.DeskError("The current recording was left out.", 422)
    # A single flashback may cross days. Each side must retain its own timeline.
    if not question:
        for group in ("c_", "e_"):
            group_ids = [key for key in ids if key.startswith(group)]
            if group_ids != [key for key in lookup if key in group_ids]:
                raise s.DeskError("Invalid editorial order.")
    merged = []
    for row in selected:
        if merged and merged[-1]["memo"] == row["memo"] and merged[-1]["last"]+1 == row["first"]:
            merged[-1]["last"] = row["last"]
            merged[-1]["through"] = row["ordinal"]
            merged[-1]["text"] += " " + row["text"]
            merged[-1]["hits"].extend([row] if row.get("method") else [])
        else:
            merged.append(dict(row, through=row["ordinal"], hits=[row] if row.get("method") else []))
    sources = list(dict.fromkeys(r["memo"] for r in merged))
    check_use(sources, grants)
    with s.db() as con:
        memos = [con.execute("SELECT * FROM memos WHERE id=?", (ident,)).fetchone() for ident in sources]
    spans = []
    latest_date = ""
    for row in merged:
        source = sources.index(row["memo"])
        words = json.loads(memos[source]["words"])
        a, b = row["first"], row["last"]
        analysis = json.loads(memos[source]["analysis"] or "{}")
        span = speech_span(words, a, b, analysis.get("ranges", []))
        if kind == "test" and lens == "story" and not grants and not span["redactions"]:
            span["allow_word_edges"] = True
        date = day(row["recorded"])
        role = "flashback" if date < latest_date else "current"
        latest_date = max(latest_date, date)
        transition = "none"
        if spans and role != spans[-1]["role"]:
            transition = "rewind"
        elif spans and date != spans[-1]["date"]:
            transition = "chime"
        gap = words[a]["start"] - (span["prev_end_s"] or words[a]["start"])
        if gap >= .35:
            span["keep_pause_s"] = min(gap, 1.5)
        spans.append(dict(span, source=source, date=date, role=role, transition_before=transition))
    audio, output = await cut_client.cut([s.media(m) for m in memos], spans)
    check_use(sources, grants)
    table, hits, trace = [], [], []
    drill = None
    for row, item in zip(merged, output["cut_map"], strict=True):
        part = public_cut(item)
        part["text"] = row["text"]
        memo = memos[item["source"]]
        words = json.loads(memo["words"])
        if not table and output["duration_s"] <= 15 and not output["proof"]["redacted_count"]:
            # A drill only ever receives this already-published MP3. Keep one
            # harmless word's playback offsets to demonstrate tone replacement.
            word = max(words[row["first"]:row["last"]+1], key=lambda w: w["end"] - w["start"])
            offset = item["start_s"] - item["source_start_s"]
            drill = {"start_s": max(0, offset + word["start"] - .04),
                     "end_s": min(item["end_s"], offset + word["end"] + .04), "label": "DEMO"}
        cues = json.loads(memo["analysis"] or "{}").get("cues", [])
        if cues:
            part["acoustics"] = cues[row["ordinal"]]
            offset = item["start_s"] - item["source_start_s"]
            part["measurements"] = [
                {"at": round(offset + words[r["first"]]["start"], 6), **cues[r["ordinal"]]}
                for r in selected if r["memo"] == row["memo"] and row["ordinal"] <= r["ordinal"] <= row["through"]]
        trace.append({"memo": row["memo"], "version": memo["version"], "first": row["first"], "last": row["last"],
                          "word_start_s": words[row["first"]]["start"], "word_end_s": words[row["last"]]["end"],
                          "source_start_s": item["source_start_s"], "source_end_s": item["source_end_s"],
                          "output_start_s": item["start_s"], "output_end_s": item["end_s"],
                          "boundary": item.get("boundary", "pause")})
        if row["hits"]:
            methods = {m for hit in row["hits"] for m in hit["method"].split(" + ")}
            part["method"] = " + ".join(sorted(methods))
            for hit in row["hits"]:
                if hit["rank"]:
                    offset = part["start_s"] + words[hit["first"]]["start"] - item["source_start_s"]
                    hits.append({"date": part["date"], "text": hit["text"], "start_s": round(offset, 6)})
        table.append(part)
    earlier = [i for i, p in enumerate(table) if "method" in p]
    if earlier and not question:
        later = table[earlier[-1]+1]
        later["recall_index"] = earlier[-1]
        later["recall"] = table[earlier[-1]]["method"]
    dates = sorted({p["date"] for p in table})
    title = {"nightly":"Nightly story", "sunday":"Sunday letter", "sample":"Saved edit",
             "test":"Story" if lens == "story" else "Original order", "ask":"From the tape"}[kind]
    metadata = {"title": title + " · " + dates[-1], "kind": kind, "duration_s": output["duration_s"],
                    "transcript": " ".join(p["text"] for p in table), "cut_map": table,
                    "date_range": " – ".join(dict.fromkeys((dates[0], dates[-1]))),
                    "lens": lens, "proof": {k: output["proof"][k] for k in ("connections", "dns_blocked", "redacted_count")},
                    "pinecone_matches": hits, "recall_method": next((p["method"] for p in table if "method" in p), None)}
    if drill:
        metadata["private_drill"] = drill
    metadata["private_trace"] = [{"id": r["id"], "memo": r["memo"], "first": r["first"], "last": r["last"],
                                      "rank": r.get("rank"), "method": r.get("method")} for r in selected]
    metadata["private_cuts"] = trace
    metadata["private_timing"] = {"source": "Deepgram Nova-3", "editor": editor.MODEL,
        "recall_ms": recall_ms, "editor_ms": editor_ms,
        "cutter_ms": output["proof"]["cutter_ms"]}
    metadata["timings_ms"] = {"recall": metadata["private_timing"]["recall_ms"],
                                  "selection": metadata["private_timing"]["editor_ms"],
                                  "cut": output["proof"]["cutter_ms"]}
    return audio, metadata, sources



def closed_period(kind, now):
    date = now.date()
    if now.hour < (20 if kind == "sunday" else 21):
        date -= dt.timedelta(days=1)
    if kind == "sunday":
        date -= dt.timedelta(days=(date.weekday() + 1) % 7)
    return date


def window(kind, date, now):
    if kind == "test":
        return None, now
    if kind == "sunday" and date.weekday() != 6:
        raise s.DeskError("The letter is for Sundays.", 400)
    end = dt.datetime.combine(date, dt.time(20 if kind == "sunday" else 21), archive.ZONE)
    if now < end:
        raise s.DeskError("This period has not closed. Use a test edit to preview.", 409)
    start = end.replace(hour=0)
    if kind == "sunday":
        start -= dt.timedelta(days=1 if date == dt.date(2026, 12, 27) else 6)
    return start, end


def validate_scope(con, scope, schedule, grants):
    s.require_synced(con)
    s.sources_active(con, scope)
    if grants and not s.sample_valid(con, {"grants": grants}):
        raise s.DeskError("Sample permission changed.", 409)
    if schedule and not all(con.execute(
            "SELECT 1 FROM memos WHERE id=? AND schedule_ok AND schedule_id=?", (memo, token)
            ).fetchone() for memo, token in schedule.items()):
        raise s.DeskError("Schedule permission changed.", 409)


async def recover(ident):
    async with s.edit_lock(owner=True):
        with s.db() as con:
            episode = con.execute("SELECT * FROM episodes WHERE id=? AND status!='suspended'", (ident,)).fetchone()
        if not episode:
            raise s.DeskError("Draft unavailable.", 404)
        if not episode["draft"]:
            await archive.sync()
            await archive.deliver(episode)
        return {"status": "reconciled", "id": ident}


async def run(kind, memo_ids=None, sample_memo_id=None, *, origin="manual", period=None, consent=None, lens="story",
              detail="concise", include_all=False):
    scheduled = origin == "scheduled"
    if scheduled:
        consent = os.getenv("SPOOL_SCHEDULE_CONSENT")
    if consent != editor.NOTICE:
        raise s.DeskError("Approve Claude transcript processing and 30-day retention for this edit.", 403)
    if not editing():
        raise s.DeskError("Editing is off. Check the Claude connection and permissions first.")
    if lens != "story" and (lens != "chronological" or kind != "test" or not memo_ids):
        raise s.DeskError("Choose the recordings for this alternate draft.", 400)
    private_story = kind == "test" and lens == "story" and memo_ids and origin == "manual"
    if (detail != "concise" or include_all) and not private_story:
        raise s.DeskError("Story settings apply only to private Story drafts.", 400)
    if include_all and len(memo_ids) > editor.MAX_SELECTION:
        raise s.DeskError(f"Select at most {editor.MAX_SELECTION} recordings to include them all.", 422)
    if scheduled and (kind == "test" or os.getenv("SPOOL_SCHEDULE_APPROVED") != "1"):
        raise s.DeskError("Scheduled edits are not enabled.")
    if kind == "test":
        if not (bool(memo_ids) ^ bool(sample_memo_id)) or period:
            raise s.DeskError("Select recordings or one eligible sample.", 400)
    elif kind not in ("nightly", "sunday") or memo_ids is not None or sample_memo_id is not None:
        raise s.DeskError("Use a test edit for custom recordings.", 400)

    async with s.edit_lock(owner=True):
        now = dt.datetime.now(archive.ZONE)
        date = period or (now.date() if kind == "test" else closed_period(kind, now))
        start, end = window(kind, date, now)
        # Recovery can only fill a closed period. Never replace a successful run.
        key = f"{kind}:{date}" if kind != "test" else "manual:" + s.uid()
        with s.db() as con:
            existing = con.execute("SELECT * FROM episodes WHERE job=?", (key,)).fetchone()
            if not existing and not budget.available(con, "owner"):
                raise s.DeskError("Editing budget unavailable. Review the limit and deadline.")
        if existing:
            if not existing["draft"]:
                await archive.sync()
            await archive.deliver(existing)
            return {"status": "existing", "id": existing["id"]}

        _, originals = await archive.sync()
        grants, schedule = None, {}
        with s.db(write=True) as con:
            if sample_memo_id:
                rows, required, grants = sample_candidates(con, sample_memo_id)
                scope = sorted(grants)
            else:
                active = con.execute("""SELECT * FROM memos WHERE active AND recorded<=?
                        AND (? OR schedule_ok) ORDER BY recorded,id""", (end.timestamp(), kind == "test")).fetchall()
                if memo_ids is not None:
                    active = [r for r in active if r["id"] in memo_ids]
                    if len(memo_ids) != len(active):
                        raise s.DeskError("Check the selected versions and recording times.", 409)
                    latest = day(active[-1]["recorded"])
                    required = {r["id"] for r in active if day(r["recorded"]) == latest}
                else:
                    if kind == "sunday" and date == dt.date(2026, 12, 27):
                        active = [r for r in active if r["recorded"] >= start.timestamp()]
                    required = {r["id"] for r in active if r["recorded"] >= start.timestamp()}
                    if not required:
                        return {"status": "skipped", "reason": "No approved recordings in this window."}
                    schedule = {r["id"]: r["schedule_id"] for r in active}
                scope = sorted(r["id"] for r in active)
                if len(scope) > cut_client.MAX_SOURCES:
                    raise s.DeskError("Limit this edit to 32 approved recordings.", 422)
                for pending in con.execute("""SELECT * FROM episodes WHERE kind=? AND draft IS NULL
                                              AND status='draft'""", (kind,)):
                    previous = json.loads(pending["metadata"])
                    if (previous.get("private_scope", sorted(json.loads(pending["sources"]))) == scope
                            and (kind == "test" or previous.get("private_period") == str(date))):
                        raise s.DeskError("Reconcile the pending Box upload in Studio before another edit.", 409)
            validate_scope(con, scope, schedule, grants)
            budget.reserve(con, "owner")

        def authorized():
            with s.db() as con:
                validate_scope(con, scope, schedule, grants)

        with budget.guard(authorized), budget.usage() as usage:
            if not (await editor.health())["enabled"]:
                raise s.DeskError("Claude editing is disabled.")
            await cut_client.health()
            if not grants:
                for row in active:
                    try:
                        await ingest(row, originals[row["box"]])
                    except BaseException:
                        with s.db(write=True) as con:
                            con.execute("UPDATE memos SET ingest_status='failed' WHERE id=? AND words IS NULL",
                                        (row["id"],))
                        raise
                with s.db() as con:
                    rows = utterances(con, scope)
            if include_all and {r["memo"] for r in rows} != set(scope):
                raise s.DeskError("Each selected recording needs distinct, timed speech. Check for duplicates.", 422)
            audio, meta, sources = await render(rows, required, "sample" if grants else kind, grants, consent,
                                                lens=lens, detail=detail, include_all=include_all)
            budget.check()
            if private_story:
                meta.update(private_detail=detail, private_include_all=include_all)
            meta.update(editor_consent=consent, private_scope=scope, private_schedule=schedule,
                        private_period=str(date), private_usage=usage, private_origin=origin)
            if kind == "sunday" and date == dt.date(2026, 12, 27):
                meta["title"] = "Weekend 1 · 2026-12-27"
        return await _save_draft(audio, meta, sources, key, grants, sample_memo_id)


async def _save_draft(audio, meta, sources, key, grants=None, sample_memo_id=None):
    """Persist a validated render while the owner edit lock is held."""
    scope, schedule = meta["private_scope"], meta["private_schedule"]
    date, kind, lens, origin = meta["private_period"], meta["kind"], meta["lens"], meta["private_origin"]
    if len(audio) > 31_990_000:
        raise s.DeskError("Draft exceeds the Box gateway limit.", 422)
    ident, digest = s.uid(), hashlib.sha256(audio).hexdigest()
    path = s.save(ident + ".mp3", audio)
    with s.db(write=True) as con:
        validate_scope(con, scope, schedule, grants)
        s.sources_active(con, sources)
        if grants:
            record = {"target": sample_memo_id, "preview_id": ident, "date": meta["cut_map"][-1]["date"],
                          "grants": grants, "metadata": meta,
                          "path": path, "digest": digest, "saved_id": None}
            if not s.sample_valid(con, record):
                raise s.DeskError("Sample permission changed.", 409)
            key = "sample:" + sample_memo_id
            if previous := s.get(con, key):
                s.retire_preview(con, previous)
            s.put(con, key, record)
            return {"status": "preview", "digest": digest}
        filename = f"spool-{date}-{kind}-{lens}-{ident}.mp3"
        con.execute("""INSERT INTO episodes(id,job,kind,origin,created,filename,path,digest,
                    checksum,size,sources,metadata) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (ident, key, kind, origin, time.time(), filename, path, digest,
                     hashlib.sha1(audio).hexdigest(), len(audio), json.dumps(sources), json.dumps(meta)))
        episode = con.execute("SELECT * FROM episodes WHERE id=?", (ident,)).fetchone()
    await archive.deliver(episode)
    return {"status": "draft", "id": ident}
