"""Budgeted public edits. Visitor recordings and questions live only in their request."""
import asyncio
import base64
import json
import os
import time

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.requests import ClientDisconnect

import budget
import cut_client
import editor
import providers
import store as s
import weave

CAP = 150
LIMIT = 2_000_000


def disclosures():
    return {label: os.getenv("SPOOL_VISITOR_" + field, "").strip() for label, field in (
        ("Processing locations", "LOCATIONS"), ("Transfers", "TRANSFER"),
        ("Service metadata", "METADATA"), ("Contact and withdrawal", "CONTACT"))}


def enabled(kind="clips"):
    if os.getenv("SPOOL_PUBLIC_PRIVACY_VERIFIED") != "1" or os.getenv("SPOOL_LOCAL_PREVIEW") == "1":
        return False
    if kind == "drill":
        return bool(os.getenv("SPOOL_DRILL_EPISODE"))
    if not editor.enabled():
        return False
    if kind == "live":
        return os.getenv("SPOOL_LIVE_APPROVED") == "1"
    if kind == "ask":
        return os.getenv("SPOOL_ASK_APPROVED") == "1" and all(disclosures().values())
    return (os.getenv("SPOOL_VISITOR_APPROVED") == "1" and bool(os.getenv("SPOOL_DEEPGRAM_CONNECTION_ID"))
            and all(disclosures().values()))


def available(con, kind):
    return (enabled(kind) and budget.available(con, kind)
            and con.execute("SELECT count(*) FROM demo_runs").fetchone()[0] < CAP)


def _admission(con, kind, samples):
    used, last = con.execute("SELECT count(*), max(started) FROM demo_runs").fetchone()
    if used >= CAP:
        try:
            saved = next(samples(con), None) is not None
        except s.DeskError:
            saved = False
        return JSONResponse({"code": "demo_cap_reached", "fallback_samples_available": saved,
                             "detail": "The demo limit has been reached. No edit was made."}, status_code=429)
    if not enabled(kind) or not budget.available(con, kind):
        raise HTTPException(503, "Editing is unavailable. Play a published episode instead.")
    # One global cooldown also limits repeat attempts without tracking visitors.
    if last and time.time() - last < 3:
        raise HTTPException(429, "Try again in a few seconds.", headers={"Retry-After": "3"})


async def _read(request):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 2 * LIMIT + 16384:
            raise HTTPException(413, "Choose shorter clips.")
        raw.extend(chunk)
    try:
        fields = cut_client.parts(request.headers.get("content-type", ""), raw, 6)
        languages = [fields.pop(f"language{i}", b"auto").decode("ascii") for i in range(2)]
        if any(code not in providers.SPOKEN for code in languages):
            raise ValueError()
    except ValueError:
        raise HTTPException(400, "Invalid recording form.") from None
    if (set(fields) != {"permission", "consent", "file0", "file1"}
            or fields["permission"] != b"yes" or fields["consent"] != editor.NOTICE.encode()):
        raise HTTPException(400, "Confirm permission and the current Claude notice for both clips.")
    pair = [fields["file0"], fields["file1"]]
    if not all(pair):
        raise HTTPException(422, "Record two clips first.")
    if any(len(clip) > LIMIT for clip in pair):
        raise HTTPException(413, "Each clip must be at most 2 MB.")
    return list(zip(pair, languages, strict=True))


async def _select(audio):
    words = []
    start = time.monotonic()
    for clip, language, duration in audio:
        budget.check()
        words.append(await providers.transcribe(clip, "audio/mpeg", language, duration_s=duration))
    transcribed = time.monotonic()
    protected = [weave.protected(group) for group in words]
    choices = {}
    for source, prefix in enumerate(("a_", "b_")):
        _, rows = protected[source]
        cues = await weave.measure(audio[source][0], words[source], rows)
        for (a, b, text), cue in zip(rows, cues, strict=True):
            choices[prefix + s.uid()] = (source, a, b, text, cue)
    candidates = [{"id": key, "text": item[3], "cue": item[4]} for key, item in choices.items()]
    budget.check()
    ids = await editor.select(candidates, "clips", consent=editor.NOTICE)
    selected = time.monotonic()
    if ids != [key for key in choices if key in ids] or {choices[key][0] for key in ids} != {0, 1}:
        raise HTTPException(422, "An edit must include both clips in order.")
    merged = []
    for key in ids:
        source, a, b, text, cue = choices[key]
        if merged and merged[-1][0] == source and merged[-1][2] + 1 == a:
            _, a, _, prior, cue = merged.pop()
            text = prior + " " + text
        merged.append((source, a, b, text, cue))
    spans = []
    for source, a, b, _, cue in merged:
        span = weave.speech_span(words[source], a, b, protected[source][0])
        spans.append(dict(span, source=source, date="", keep_pause_s=min(cue["pause_before_s"], 1.5)))
    budget.check()
    mp3, info = await cut_client.cut([clip for clip, _, _ in audio], spans)
    if len(mp3) > 1_000_000:
        raise HTTPException(422, "The edit is too large.")
    mapping = [dict(weave.public_cut(part), source=part["source"], text=row[3], acoustics=row[4])
               for part, row in zip(info["cut_map"], merged, strict=True)]
    return {"audio_base64": base64.b64encode(mp3).decode("ascii"), "cached": False,
            "duration_s": info["duration_s"], "cut_map": mapping,
            "timings_ms": {"transcription": round((transcribed - start) * 1000),
                           "selection": round((selected - transcribed) * 1000),
                           "cut": info["proof"]["cutter_ms"]},
            "proof": {k: info["proof"][k] for k in ("connections", "dns_blocked", "redacted_count")}}


def drill_source(con):
    s.require_synced(con)
    row = con.execute("""SELECT path,digest,metadata FROM episodes WHERE status='published' AND id=?""",
                      (os.getenv("SPOOL_DRILL_EPISODE"),)).fetchone()
    if not row or not json.loads(row["metadata"]).get("private_drill"):
        raise s.DeskError("No drill recording available.", 404)
    return row


async def _drill(expected):
    with s.db() as con:
        row = drill_source(con)
        if row["digest"] != expected:
            raise s.DeskError("Drill changed.", 409)
        source = s.media(row)
    meta = json.loads(row["metadata"])
    span = {"source": 0, "start_s": 0, "end_s": meta["duration_s"], "date": "",
            "prev_end_s": None, "next_start_s": None, "redactions": [meta["private_drill"]]}
    mp3, info = await cut_client.cut([source], [span])
    budget.check()
    with s.db() as con:
        if drill_source(con)["digest"] != expected:
            raise s.DeskError("Drill withdrawn.", 409)
    return {"audio_base64": base64.b64encode(mp3).decode("ascii"), "duration_s": info["duration_s"],
            "cut_map": [weave.public_cut(info["cut_map"][0])],
            "proof": {k: info["proof"][k] for k in ("connections", "dns_blocked", "redacted_count", "cutter_ms")}}


async def _edit(kind, inputs, samples, started):
    if kind == "clips":
        audio = []
        for clip, language in inputs:
            with s.db() as con:
                if capped := _admission(con, kind, samples):
                    return capped
            normalized, info = await cut_client.normalize(clip, visitor=True)
            audio.append((normalized, language, info["duration_s"]))
    elif kind in ("live", "ask"):
        with s.db() as con:
            if kind == "ask":
                grants = weave.ask_grants(con)
                weave.check_live(con, grants)
                rows, required = weave.utterances(con, grants), set()
            else:
                rows, required, grants = weave.live_candidates(con, inputs)
        await cut_client.health()
    with s.db() as con:
        if capped := _admission(con, kind, samples):
            return capped
        if kind in ("live", "ask"):
            weave.check_live(con, grants)
    if kind != "drill" and not (await editor.health())["enabled"]:
        raise HTTPException(503, "Editing is unavailable.")
    run = s.uid()
    with s.db(write=True) as con:
        if capped := _admission(con, kind, samples):
            return capped
        if kind in ("live", "ask"):
            weave.check_live(con, grants)
        budget.reserve(con, kind)
        con.execute("INSERT INTO demo_runs VALUES (?, ?, ?, 'started', NULL)", (run, kind, time.time()))
    success = False
    try:
        with budget.usage():
            if kind == "clips":
                result = await _select(audio)
            elif kind == "drill":
                result = await _drill(inputs)
            else:
                with budget.guard(lambda: weave.check_live_in_db(grants)):
                    budget.check()
                    answer = await weave.render(rows, required, "ask" if kind == "ask" else "sample",
                                                grants, editor.NOTICE, question=inputs if kind == "ask" else None)
                if answer is None:
                    weave.check_live_in_db(grants)
                    success = True
                    return JSONResponse({"not_on_tape": True,
                                         "detail": "No approved passage answers that question."})
                mp3, meta, _ = answer
                if len(mp3) > LIMIT:
                    raise HTTPException(422, "The edit is too large.")
                with s.db() as con:
                    weave.check_live(con, grants)
                result = {"data": mp3, "metadata": meta, "grants": grants}
        success = True
    finally:
        elapsed = round((time.monotonic() - started) * 1000)
        with s.db(write=True) as con:
            con.execute("UPDATE demo_runs SET outcome=?, elapsed_ms=? WHERE id=?",
                        ("ok" if success else "failed", elapsed, run))
    meta = result if kind in ("clips", "drill") else result["metadata"]
    meta.setdefault("timings_ms", {})["total"] = elapsed
    return result


async def edit(request: Request, origin, samples, *, target=None, kind="clips"):
    if not enabled(kind):
        raise HTTPException(503, "Editing is unavailable. Play a published episode instead.")
    if request.headers.getlist("origin") != [origin]:
        raise HTTPException(403, "Use the Spool listener page.")
    if kind in ("clips", "ask") and request.headers.getlist("x-spool-consent") != [editor.NOTICE]:
        raise HTTPException(400, "Confirm the current processing and retention notice.")
    try:
        started = time.monotonic()
        async with asyncio.timeout(45):
            async with s.edit_lock(owner=False):
                with s.db() as con:
                    if capped := _admission(con, kind, samples):
                        return capped
                inputs = await _read(request) if kind == "clips" else target
                work = asyncio.create_task(_edit(kind, inputs, samples, started))
                # The body is exhausted. Cancel all downstream work when the client leaves.
                closed = asyncio.create_task(request.receive())
                try:
                    done, _ = await asyncio.wait([work, closed], return_when=asyncio.FIRST_COMPLETED)
                    if closed in done:
                        raise HTTPException(400, "Edit cancelled.")
                    return work.result()
                finally:
                    work.cancel()
                    closed.cancel()
                    await asyncio.gather(work, closed, return_exceptions=True)
    except ClientDisconnect:
        raise HTTPException(400, "Edit cancelled.") from None
    except s.DeskError as exc:
        if exc.status == 429:
            raise HTTPException(429, "Studio busy. Try again shortly.", headers={"Retry-After": "3"}) from None
        if kind in ("live", "ask", "drill") and exc.status in (404, 409):
            raise HTTPException(404, "Sample unavailable.") from None
        raise HTTPException(503, "Editing is unavailable. Play a published episode instead.") from None
    except cut_client.CutError as exc:
        raise HTTPException(exc.status_code, str(exc)) from None
    except providers.ProviderError as exc:
        if kind == "clips" and str(exc) == "No speech detected":
            raise HTTPException(422, "Record clear speech in each clip.") from None
        raise HTTPException(503, "Editing is unavailable.") from None
    except (editor.EditorError, TimeoutError):
        raise HTTPException(503, "Editing is unavailable. Play a published episode instead.") from None
