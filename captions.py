"""Opt-in Deepgram captions for independent microphone chunks. No recording archive."""
import asyncio
import io
import math
import os
import wave

from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect

import budget
import providers
import store as s
import visitor

NOTICE = "deepgram-captions-v1"
_slots = asyncio.Semaphore(12)
SPARE = .4   # of a day's credit, left for stories


def enabled(con):
    return os.getenv("SPOOL_CAPTIONS_APPROVED") == "1" and visitor.beta_ready(con, "deepgram", SPARE)


async def _read(request, rate):
    # Accept signed PCM16 mono only. Compute the duration ourselves and never
    # pass a client-supplied audio container to the speech connector.
    pcm = bytearray()
    async for part in request.stream():
        if len(pcm) + len(part) > rate * 2 * 5:
            raise HTTPException(413, "Send up to five seconds of audio.")
        pcm.extend(part)
    if not pcm or len(pcm) % 2:
        raise HTTPException(422, "Send whole PCM16 samples.")
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        wav.writeframes(pcm)
    return out.getvalue(), len(pcm) / (2 * rate)


async def _transcribe(audio, code, duration):
    with s.db(write=True) as con:
        budget.reserve_free(con, "deepgram", math.ceil(duration), SPARE)
    with budget.usage("deepgram"):
        try:
            return await providers.transcribe(audio, "audio/wav", code, duration_s=duration)
        except providers.ProviderError as exc:
            if str(exc) == "No speech detected":
                return []
            raise


async def caption(request: Request):
    headers = request.headers
    if (headers.getlist("x-spool-consent") != [NOTICE]
            or headers.getlist("x-spool-permission") != ["yes"]):
        raise HTTPException(400, "Confirm permission and the current caption notice.")
    rates = headers.getlist("x-spool-sample-rate") or ["16000"]
    languages = headers.getlist("x-spool-language")
    if headers.getlist("content-type") != ["application/octet-stream"] or rates not in (["16000"], ["32000"]):
        raise HTTPException(415, "Send mono PCM16 at 16 or 32 kHz.")
    if len(languages) != 1 or languages[0] not in providers.SPOKEN:
        raise HTTPException(422, "Choose a supported language or auto-detect.")
    try:
        with s.db() as con:
            if not enabled(con):
                raise HTTPException(503, "Captions unavailable.")
        if _slots.locked():
            raise HTTPException(429, "Captions busy.", headers={"Retry-After": "2"})
        async with _slots, asyncio.timeout(12):
            visitor.throttle(visitor.peer(request), "caption")
            audio, duration = await _read(request, int(rates[0]))
            words = await visitor.connected(request, _transcribe(audio, languages[0], duration))
            return {"text": " ".join(w["word"] for w in words), "words": words, "duration_s": duration}
    except ClientDisconnect:
        raise HTTPException(400, "Captions cancelled.") from None
    except (s.DeskError, providers.ProviderError, TimeoutError):
        raise HTTPException(503, "Captions unavailable.") from None
