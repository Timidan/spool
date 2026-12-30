"""Weave one story. The chosen recordings live only in their request."""
import asyncio
import base64
import hashlib
import math
import os
import secrets
import time
from collections import deque

from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect

import budget
import cut_client
import editor
import providers
import store as s
import weave

LIMIT = 12_000_000
CORRECTION_NOTICE = "story-corrections-v1"
PAUSED = "Story creation is paused. Your recordings stay on your device."
_stories = asyncio.Semaphore(2)
# Seconds, then the most starts in them for one address and for everyone.
BURSTS = {"story": (10, 2, 5), "caption": (5, 8, 24), "account": (60, 12, 60), "related": (60, 20, 120), "night": (60, 3, 12)}
_starts = {kind: deque() for kind in BURSTS}


def relayed(request):
    """Whether this came through deploy/relay.js, which alone knows the key behind the fingerprint."""
    given = hashlib.sha256(request.headers.get("x-spool-relay", "").encode()).hexdigest()
    return secrets.compare_digest(given, os.getenv("SPOOL_RELAY_PRINT", ""))


def peer(request):
    # The relay names its visitor. For anyone else Fly sets this header itself; X-Forwarded-For can be made up.
    who = request.headers.get("x-spool-visitor" if relayed(request) else "fly-client-ip") or (
        request.client.host if request.client else "")
    return ":".join(who.split(":")[:4])   # one home has a whole block of IPv6 addresses


def throttle(who, kind):
    """Short burst limits only. No lasting identity."""
    now = time.monotonic()
    window, per_peer, total = BURSTS[kind]
    starts = _starts[kind]
    while starts and starts[0][0] <= now - window:
        starts.popleft()
    who = hash(who)
    if len(starts) >= total or sum(key == who for _, key in starts) >= per_peer:
        raise HTTPException(429, "Try again shortly.", headers={"Retry-After": str(window)})
    starts.append((now, who))


def cleared():
    return os.getenv("SPOOL_PUBLIC_PRIVACY_VERIFIED") == "1" and all(disclosures().values())


def beta_ready(con, provider, spare=0):
    minimum = budget.CLAUDE_HOLD if provider == "claude" else 1
    return (cleared() and bool(os.getenv(f"SPOOL_{provider.upper()}_CONNECTION_ID"))
            and budget.left(con, provider, spare) >= minimum)


def disclosures():
    return {label: os.getenv("SPOOL_VISITOR_" + field, "").strip() for label, field in (
        ("Processing locations", "LOCATIONS"), ("Transfers", "TRANSFER"),
        ("Service metadata", "METADATA"), ("Contact and withdrawal", "CONTACT"))}


def available(con):
    return (os.getenv("SPOOL_PUBLIC_STORIES_APPROVED") == "1" and editor.enabled()
            and beta_ready(con, "deepgram") and beta_ready(con, "claude"))


def _admit(con):
    if not available(con):
        raise HTTPException(503, PAUSED)


async def _read(request):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 3 * LIMIT + 54_000:
            raise HTTPException(413, "Choose shorter clips.")
        raw.extend(chunk)
    try:
        fields = cut_client.parts(request.headers.get("content-type", ""), raw, 15)
        if (fields.pop("permission", None) != b"yes" or fields.pop("consent", None) != editor.NOTICE.encode()):
            raise HTTPException(400, "Confirm recording permission and the current Claude notice.")
        detail = fields.pop("detail").decode("ascii")
        coverage, target = fields.pop("include_all"), fields.pop("target_s")
        if detail not in editor.STORY_DETAIL or coverage not in (b"yes", b"no") or target not in (b"0", b"30", b"60"):
            raise HTTPException(400, "Choose valid story settings.")
        options = dict(detail=detail, include_all=coverage == b"yes", target_s=int(target))
        count = sum(f"file{i}" in fields for i in range(3))
        edits = {}
        if any(f"text{i}" in fields for i in range(count)):
            if fields.pop("text_consent", None) != CORRECTION_NOTICE.encode():
                raise HTTPException(400, "Confirm sharing corrected text for this story.")
            for i in range(count):
                if f"text{i}" in fields:
                    text = fields.pop(f"text{i}").decode().strip()
                    if not text or len(text) > 3000:
                        raise HTTPException(400, "Use 1–3,000 characters per correction.")
                    edits[i] = text
        languages = [fields.pop(f"language{i}", b"auto").decode("ascii") for i in range(count)]
        if any(code not in providers.SPOKEN for code in languages):
            raise ValueError()
        if not count or set(fields) != {f"file{i}" for i in range(count)}:
            raise ValueError()
    except (KeyError, ValueError):
        raise HTTPException(400, "Invalid recording form.") from None
    if not all(fields.values()):
        raise HTTPException(422, "Choose nonempty recordings.")
    if any(len(clip) > LIMIT for clip in fields.values()):
        raise HTTPException(413, f"Each recording must be at most {LIMIT // 1_000_000} MB.")
    return [(fields[f"file{i}"], code) for i, code in enumerate(languages)], options, edits


async def _select(audio, options, edits):
    words = []
    start = time.monotonic()
    for clip, language, duration in audio:
        budget.check()
        words.append(await providers.transcribe(clip, "audio/mpeg", language, duration_s=duration))
    transcribed = time.monotonic()
    protected = [weave.protected(group, correction=edits.get(i)) for i, group in enumerate(words)]
    choices = {}
    for source, (_, rows) in enumerate(protected):
        # Four quiet 20ms frames cannot fit in a shorter gap. Keep tight
        # neighbors together so the editor never has to split them.
        groups = []
        for a, b, text in rows:
            if a and words[source][a]["start"] - words[source][a-1]["end"] < .1:
                a, _, prior = groups.pop()
                text = prior + " " + text
            groups.append((a, b, text))
        cues = await weave.measure(audio[source][0], words[source], groups)
        for (a, b, text), cue in zip(groups, cues, strict=True):
            choices["c_" + s.uid()] = (source, a, b, text, cue)
    candidates = [{"id": key, "text": item[3], "cue": item[4], "source": f"s{item[0]}"}
                  for key, item in choices.items()]
    budget.check()
    target = options["target_s"]
    if len(candidates) > 128:
        raise HTTPException(422, "Choose fewer or shorter recordings.")
    if target:
        shortest = [min(cue["duration_s"] for i, _, _, _, cue in choices.values() if i == source)
                    for source in range(len(audio))]
        if (sum(shortest) if options["include_all"] else min(shortest)) > target:
            raise editor.DurationError()
    ids = await editor.select(candidates, consent=editor.NOTICE, **options)
    selected = time.monotonic()
    if options["include_all"] and len({choices[key][0] for key in ids}) != len(audio):
        raise HTTPException(422, "The edit left out a required recording.")
    ids = editor.fit_duration(candidates, ids, target, options["include_all"])
    merged = []
    for key in ids:
        source, a, b, text, cue = choices[key]
        if merged and merged[-1][0] == source and merged[-1][2] + 1 == a:
            _, a, _, prior, cue = merged.pop()
            text = prior + " " + text
        merged.append((source, a, b, text, cue))
    sources = list(dict.fromkeys(row[0] for row in merged))
    spans = []
    for source, a, b, _, cue in merged:
        span = weave.speech_span(words[source], a, b, protected[source][0])
        if not span["redactions"]:
            span["allow_word_edges"] = True
        spans.append(dict(span, source=sources.index(source), date="", keep_pause_s=min(cue["pause_before_s"], 1.5)))
    budget.check()
    mp3, info = await cut_client.cut([audio[i][0] for i in sources], spans)
    if target and info["duration_s"] > target:
        raise editor.DurationError()
    if len(mp3) > 4_500_000:
        raise HTTPException(422, "The edit is too large.")
    mapping = [dict(weave.public_cut(part), source=row[0], text=row[3], acoustics=row[4])
               for part, row in zip(info["cut_map"], merged, strict=True)]
    return {"audio_base64": base64.b64encode(mp3).decode("ascii"),
            "target_s": target, "used_count": len(sources),
            "source_transcripts": [" ".join(text for _, _, text in rows) for _, rows in protected],
            "duration_s": info["duration_s"], "cut_map": mapping,
            # Where each part was in its own recording. Only for Spool: `_edit` takes it out of the reply.
            "places": [(part["source_start_s"], part["source_end_s"]) for part in info["cut_map"]],
            "timings_ms": {"transcription": round((transcribed - start) * 1000),
                           "selection": round((selected - transcribed) * 1000),
                           "cut": info["proof"]["cutter_ms"]},
            "proof": {k: info["proof"][k] for k in ("connections", "dns_blocked", "redacted_count")}}


async def _edit(clips, options, edits, started):
    audio = []
    for clip, language in clips:
        with s.db() as con:
            _admit(con)
        normalized, info = await cut_client.normalize(clip)
        if info["duration_s"] > 90:
            raise HTTPException(422, "Each recording must be at most 90 seconds.")
        audio.append((normalized, language, info["duration_s"]))
    if not (await editor.health())["enabled"]:
        raise HTTPException(503, "Editing is unavailable.")
    run = s.uid()
    with s.db(write=True) as con:
        _admit(con)
        # Normalized mono MP3s may include a fraction of a second of encoder padding.
        budget.reserve_free(con, "deepgram", sum(math.ceil(d + .2) for _, _, d in audio))
        budget.reserve_free(con, "claude", budget.CLAUDE_HOLD)
        con.execute("INSERT INTO demo_runs VALUES (?, 'story', ?, 'started', NULL)", (run, time.time()))
    outcome = "failed"
    try:
        with budget.usage("deepgram", "claude"):
            result = await _select(audio, options, edits)
        outcome = "ok"
    except asyncio.CancelledError:
        outcome = "cancelled"
        raise
    except (providers.ProviderError, editor.EditorError, cut_client.CutError) as error:
        outcome = "cutter" if isinstance(error, cut_client.CutError) else (
            "editor" if isinstance(error, editor.EditorError) else "provider")
        raise
    finally:
        elapsed = round((time.monotonic() - started) * 1000)
        with s.db(write=True) as con:
            con.execute("UPDATE demo_runs SET outcome=?, elapsed_ms=? WHERE id=?", (outcome, elapsed, run))
    result["timings_ms"]["total"] = elapsed
    result.pop("places")
    return result


async def _disconnect(request):
    while (await request.receive()).get("type") != "http.disconnect":
        pass


async def connected(request, coroutine):
    # Start the disconnect watcher only after the request body has been consumed.
    work = asyncio.create_task(coroutine)
    closed = asyncio.create_task(_disconnect(request))
    try:
        done, _ = await asyncio.wait([work, closed], return_when=asyncio.FIRST_COMPLETED)
        if work in done:
            return work.result()
        raise HTTPException(400, "Request cancelled.")
    finally:
        work.cancel()
        closed.cancel()
        await asyncio.gather(work, closed, return_exceptions=True)


async def edit(request: Request):
    with s.db() as con:
        _admit(con)
    if request.headers.getlist("x-spool-consent") != [editor.NOTICE]:
        raise HTTPException(400, "Confirm the current processing and retention notice.")
    if _stories.locked():
        raise HTTPException(429, "Both editors are busy. Try again shortly.", headers={"Retry-After": "5"})
    throttle(peer(request), "story")
    try:
        started = time.monotonic()
        async with asyncio.timeout(85), _stories:
            async with asyncio.timeout(45):   # someone who stops sending can't hold a place for long
                clips, options, edits = await _read(request)
            return await connected(request, _edit(clips, options, edits, started))
    except ClientDisconnect:
        raise HTTPException(400, "Edit cancelled.") from None
    except editor.DurationError as exc:
        raise HTTPException(422, str(exc)) from None
    except s.DeskError as exc:
        if exc.status == 422:
            raise HTTPException(422, str(exc)) from None
        raise HTTPException(503, PAUSED) from None
    except cut_client.CutError as exc:
        headers = {"Retry-After": "3"} if exc.status_code == 429 else None
        raise HTTPException(exc.status_code, str(exc), headers=headers) from None
    except providers.ProviderError as exc:
        if str(exc) == "No speech detected":
            raise HTTPException(422, "Record clear speech in each clip.") from None
        raise HTTPException(503, PAUSED) from None
    except (editor.EditorError, TimeoutError):
        raise HTTPException(503, PAUSED) from None
