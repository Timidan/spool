"""Single-worker, private, memory-only audio service for spool-cutter."""
import asyncio
import ctypes
import json
import math
import operator
import os
import time
from array import array
from datetime import date
from itertools import groupby

import httpx
from fastapi import FastAPI, HTTPException, Request, Response

from cut_client import (
    MAX_ANALYSIS,
    MAX_REQUEST,
    MAX_SOURCES,
    MAX_SPANS,
    RATE,
    clipped_redactions,
    parts,
    transition,
    word_edges,
)

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
busy = asyncio.Lock()
FRAME = RATE // 50
MAX_SOURCE_S = 180
MAX_EDIT_S = 600


def _dns_blocked(reply):
    # Fly returns REFUSED, which libc conflates with transient DNS failures.
    headers = [line for line in reply.splitlines() if line.startswith(b";; ->>HEADER<<-")]
    if len(headers) == 1:
        status = headers[0].partition(b"status: ")[2].partition(b",")[0]
        if status in (b"REFUSED", b"NXDOMAIN"):
            return True
        if status == b"NOERROR":
            return False
    return None


async def _isolation():
    count = blocked = None
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=2) as client:
            reply = await client.get("http://sprite.internal/v1/gateway/list")
            reply.raise_for_status()
            connections = reply.json()["connections"]
            if isinstance(connections, list):
                count = len(connections)
        proc = await asyncio.create_subprocess_exec(
            "dig", "-r", "+timeout=1", "+tries=1", "+noall", "+comments", "example.com.", "A",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        try:
            output, _ = await asyncio.wait_for(proc.communicate(), 2)
            if proc.returncode == 0:
                blocked = _dns_blocked(output)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
    except (httpx.HTTPError, KeyError, TypeError, ValueError, OSError):
        pass
    return count, blocked


@app.get("/health")
async def health():
    count, blocked = await _isolation()
    version = None
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-version", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        try:
            output, _ = await asyncio.wait_for(proc.communicate(), 3)
            if proc.returncode == 0 and output.startswith(b"ffmpeg version "):
                version = output.split()[2].decode("ascii")
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
    except (OSError, ValueError):
        pass
    return {"ok": count == 0 and blocked is True and version is not None,
            "ffmpeg_version": version, "gateway_connections": count, "dns_blocked": blocked}


def _memory_file():
    # Linux RAM-backed, anonymous and seekable (M4A tail metadata and MP3 gapless headers).
    # Some standalone CPython builds omit the os wrapper even when libc supports it.
    fd = (os.memfd_create("spool") if hasattr(os, "memfd_create")
          else ctypes.CDLL(None).memfd_create(b"spool", 1))
    if fd < 0:
        raise OSError("Memory file unavailable")
    return os.fdopen(fd, "w+b")


async def _ffmpeg(request, data, limit, *, encode_rate=None, rate=RATE, prefix=()):
    if encode_rate:
        source = ["-f", "s16le", "-ar", str(rate), "-ac", "1"]
        target = ["-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", str(encode_rate),
                  "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3"]
    else:
        source = ["-format_whitelist", "wav,mp3,mov,matroska,ogg,flac,aac"]
        target = ["-ar", str(rate), "-f", "s16le"]
    with _memory_file() as src, _memory_file() as dest:
        src.write(data)
        src.seek(0)
        proc = await asyncio.create_subprocess_exec(
            *prefix, "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-max_alloc", "33554432",
            "-filter_threads", "1", "-threads", "1", "-protocol_whitelist", "fd",
            *source, "-fd", "0", "-i", "fd:", "-map", "0:a:0", "-map_metadata", "-1",
            "-map_chapters", "-1", "-threads", "1", "-ac", "1", *target,
            "-fs", str(limit + 65536), "-fd", "1", "fd:",
            stdin=src, stdout=dest, stderr=asyncio.subprocess.DEVNULL,
            env={"PATH": os.environ.get("PATH", os.defpath)})
        try:
            async with asyncio.timeout(15):
                while proc.returncode is None:
                    if await request.is_disconnected():
                        raise HTTPException(400, "Disconnected")
                    try:
                        await asyncio.wait_for(proc.wait(), .15)
                    except TimeoutError:
                        continue
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode != 0 or not 0 < os.fstat(dest.fileno()).st_size <= limit:
            raise ValueError("Audio rejected")
        dest.seek(0)
        return dest.read()


def _rms(pcm, *, rate=RATE):
    frame_size = rate // 50
    levels = []
    for i in range(0, len(pcm) - frame_size + 1, frame_size):
        frame = pcm[i:i + frame_size]
        levels.append(math.isqrt(sum(map(operator.mul, frame, frame)) // frame_size))
    if not levels or max(levels) == 0:
        raise ValueError("Silent audio")
    # Allow a single quantization step when a codec smears digital silence.
    floor = max(1, sorted(levels)[len(levels) // 10])
    # The relative ceiling prevents continuous loud speech from passing as a pause.
    return levels, min(floor * 10 ** (6 / 20), max(levels) / 4)


def acoustics(pcm, spans, *, rate=RATE):
    """Measure timed passages without sending their text to the cutter."""
    if not isinstance(spans, list) or not 1 <= len(spans) <= MAX_ANALYSIS:
        raise ValueError("Invalid passage count")
    levels, quiet = _rms(pcm, rate=rate)
    ordered = sorted(levels)
    floor = max(1, ordered[len(levels) // 10])
    median = max(1, ordered[len(levels) // 2])
    result = []
    last = words = spoken = 0
    for span in spans:
        start, end = span["start_s"], span["end_s"]
        prev, count = span["prev_end_s"], span["word_count"]
        if (type(start) not in (int, float) or type(end) not in (int, float)
                or not last <= start < end <= len(pcm) / rate
                or (prev is not None and (type(prev) not in (int, float) or not 0 <= prev <= start))
                or type(count) is not int or not 0 <= count <= 10000):
            raise ValueError("Invalid passage")
        frames = levels[int(start * 50):math.ceil(end * 50)]
        # Count sustained quiet runs only. Brief stops inside words are speech.
        pauses = (sum(1 for _ in run) for silent, run in groupby(x <= quiet for x in frames) if silent)
        speech = max(.25, end - start - sum(n for n in pauses if n >= 18) / 50)
        samples = pcm[int(start * rate):math.ceil(end * rate)]
        rms = math.sqrt(sum(map(operator.mul, samples, samples)) / len(samples))
        result.append({"duration_s": round(end - start, 4), "wpm": count * 60 / speech,
                       "pause_before_s": round(start - prev, 3) if prev is not None else 0,
                       "energy_db": round(20 * math.log10(max(1, rms) / median), 1),
                       "room_floor_dbfs": round(20 * math.log10(floor / 32768), 1)})
        last = end
        words += count
        spoken += speech
    pace = words * 60 / spoken
    for item in result:
        item["pace_delta_pct"] = round(100 * (item["wpm"] / pace - 1)) if pace else 0
        item["wpm"] = round(item["wpm"])
    return result


def waveform(pcm):
    """32 peak bars relative to the loudest sample in this passage."""
    bars = [max(map(abs, pcm[i*len(pcm)//32:(i+1)*len(pcm)//32]), default=0) for i in range(32)]
    peak = max(bars) or 1
    return [round(100 * bar / peak) for bar in bars]


def redact(pcm, intervals, *, start=0, rate=RATE):
    """Replace every covered sample, including at the fades, before processing."""
    if not isinstance(intervals, list):
        raise TypeError("Invalid redaction list")
    if not intervals:
        return
    period = rate // 500
    tone = array("h", (round(2100 * math.sin(2 * math.pi * i / period)) for i in range(period)))
    last = 0
    for mark in intervals:
        left, right = mark["start_s"], mark["end_s"]
        if (type(left) not in (float, int) or type(right) not in (float, int)
                or not last <= left < right <= MAX_SOURCE_S or not isinstance(mark["label"], str)):
            raise ValueError("Invalid redaction")
        if left < start / rate or right > (start + len(pcm)) / rate:
            raise ValueError("Redaction outside clip")
        a = max(0, math.floor(left * rate) - start)
        b = min(len(pcm), math.ceil(right * rate) - start)
        pcm[a:b] = (tone * ((b-a) // period + 1))[:b-a]
        fade = min(rate // 100, (b-a) // 2)
        for i in range(fade):
            pcm[a+i] = round(pcm[a+i] * i / fade)
            pcm[b-1-i] = round(pcm[b-1-i] * i / fade)
        last = right


def flashback(pcm, *, rate=RATE):
    """Narrow the earlier voice's frequency range without changing timing."""
    bass = 1 - math.exp(-2 * math.pi * 180 / rate)
    treble = 1 - math.exp(-2 * math.pi * 3500 / rate)
    low = band = 0
    for i, sample in enumerate(pcm):
        low += bass * (sample - low)
        band += treble * (sample - low - band)
        pcm[i] = max(-32768, min(32767, round(band)))


def _edge(levels, quiet, word, neighbor, endpoint, keep=0, *, allow_word=False):
    """Choose the midpoint of four quiet frames inside the authorized gap."""
    bound = endpoint if neighbor is None else neighbor
    lo, hi = sorted((word, bound))
    lo = max(lo, word - max(RATE * 2 // 5, keep))
    hi = min(hi, word + RATE * 2 // 5)
    candidates = []
    for i in range((lo + FRAME - 1) // FRAME, hi // FRAME - 3):
        window = levels[i:i + 4]
        if len(window) == 4 and max(window) <= quiet:
            sample = (i + 2) * FRAME
            padding = abs(word - sample)
            if keep:
                candidates.append((abs(padding - keep), sum(window), sample))
            else:
                candidates.append((sum(window), abs(padding - RATE * 60 // 1000), sample))
    if candidates:
        return min(candidates)[2], "pause"
    if neighbor is None and lo <= endpoint <= hi:
        return endpoint, "recording edge"
    # Four full frames cannot fit in a tight join. For a private draft
    # stay inside the selected word rather than borrowing adjacent speech.
    if allow_word and neighbor is not None and abs(neighbor - word) <= 4 * FRAME + 1:
        return word, "word"
    if allow_word:
        # The gap never goes quiet, so take its quietest moment.
        return min(((sum(levels[i:i + 4]), (i + 2) * FRAME)
                    for i in range((lo + FRAME - 1) // FRAME, hi // FRAME - 3)), default=(0, word))[1], "word"
    raise ValueError("No safe pause")


def _sample(t, *, up):
    if type(t) not in (int, float) or not 0 <= t <= MAX_SOURCE_S:
        raise ValueError("Invalid word position")
    return math.ceil(t * RATE) if up else math.floor(t * RATE)


def _extract(pcm, levels, quiet, span, previous=0):
    tight = word_edges(span)
    start = _sample(span["start_s"], up=tight)
    end = _sample(span["end_s"], up=not tight)
    prev = None if span["prev_end_s"] is None else _sample(span["prev_end_s"], up=True)
    nxt = None if span["next_start_s"] is None else _sample(span["next_start_s"], up=False)
    if ((prev is not None and span["prev_end_s"] > span["start_s"])
            or (nxt is not None and span["next_start_s"] < span["end_s"])):
        raise ValueError("Overlapping speech")
    if not (previous <= start < end <= len(pcm) and (prev is None or prev <= start)
            and (nxt is None or end <= nxt <= len(pcm))):
        raise ValueError("Out of order")
    keep = span.get("keep_pause_s", 0)
    if type(keep) not in (float, int) or not 0 <= keep <= 1.5:
        raise ValueError("Invalid pause")
    if previous:
        prev = max(prev or 0, previous)
    a, left = _edge(levels, quiet, start, prev, 0, round(keep * RATE), allow_word=tight)
    b, right = _edge(levels, quiet, end, nxt, len(pcm), allow_word=tight)
    clip = pcm[a:b]
    fades = {"pause": 30, "word": 8, "recording edge": 0}
    for edge, reverse in ((left, False), (right, True)):
        fade = min(RATE * fades[edge] // 1000, len(clip) // 2)
        for i in range(fade):
            j = -1-i if reverse else i
            clip[j] = round(clip[j] * i / fade)
    boundary = "pause" if left == right == "pause" else "recording edge"
    if "word" in (left, right):
        boundary = "word"
    return clip, a, b, boundary


def _chime(*, rate=RATE):
    # A single softly decaying tone marks a change of day.
    return array("h", (round(3800 * math.sin(2 * math.pi * 660 * i / rate)
                             * math.exp(-12 * i / rate) * min(1, i / 240))
                       for i in range(rate // 2)))


def _rewind(*, rate=RATE):
    """A 220 ms falling and rising tape sweep."""
    n = round(rate * .22)
    phase, sound = 0, array("h")
    for i in range(n):
        x = i / n
        phase += 2 * math.pi * (240 + 1080 * (2*x-1)**2) / rate
        sound.append(round(3500 * math.sin(phase) * math.sin(math.pi * x)))
    return sound


async def _cut(request, fields):
    raw = fields.pop("spans")
    if len(raw) > 64_000:
        raise ValueError("Excessive metadata")
    spans = json.loads(raw)
    if not isinstance(spans, list) or not 1 <= len(spans) <= MAX_SPANS:
        raise ValueError("Invalid spans")
    if not 1 <= len(fields) <= MAX_SOURCES:
        raise ValueError("Invalid source count")
    groups = [[] for _ in fields]
    for i, span in enumerate(spans):
        source = span["source"]
        if type(source) is not int or not 0 <= source < len(fields):
            raise ValueError("Invalid source index")
        day = span["date"]
        if day != "" and date.fromisoformat(day).isoformat() != day:
            raise ValueError("Invalid date")
        groups[source].append((i, span))

    pieces = {}
    total = 0
    for source, group in enumerate(groups):
        if not group:
            raise ValueError("Unused source")
        data = fields.pop(f"source{source}")
        pcm = array("h", await _ffmpeg(request, data, MAX_SOURCE_S * RATE * 2))
        levels, quiet = _rms(pcm)
        previous = 0
        for i, span in group:
            clip, a, b, boundary = _extract(pcm, levels, quiet, span, previous)
            total += len(clip)
            if a < previous or total > MAX_EDIT_S * RATE:
                raise ValueError("Overlapping or oversized cut")
            redactions = clipped_redactions(span, a / RATE, b / RATE)
            redact(clip, redactions, start=a)
            if span.get("role", "current") == "flashback":
                flashback(clip)
            elif span.get("role", "current") != "current":
                raise ValueError("Invalid role")
            previous = b
            pieces[i] = (clip, a, b, boundary, redactions)

    output, mapping, last_day = array("h"), [], ""
    for i, span in enumerate(spans):
        clip, a, b, boundary, redactions = pieces.pop(i)
        day = span["date"]
        cue = transition(span, last_day)
        if cue == "chime":
            output.extend(_chime())
        elif cue == "rewind":
            output.extend(_rewind())
        elif cue != "none":
            raise ValueError("Invalid transition")
        offset = len(output)
        output.extend(clip)
        mapping.append({"source": span["source"], "boundary": boundary, "date": day, "start_s": offset / RATE,
                        "end_s": len(output) / RATE, "source_start_s": a / RATE,
                        "source_end_s": b / RATE, "transition_before": cue,
                        "role": span.get("role", "current"), "redacted": redactions})
        last_day = day
    if len(output) > MAX_EDIT_S * RATE:
        raise ValueError("Edit too long")
    return output, mapping


async def _body(request, limit):
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > limit:
            raise HTTPException(413, "Too large")
        data.extend(chunk)
    if not data:
        raise ValueError("Empty input")
    return bytes(data)


async def _render(request, visitor):
    started = time.monotonic()
    count, blocked = await _isolation()
    if count != 0 or blocked is not True:
        raise HTTPException(503, "Isolation unavailable")
    data = await _body(request, 2_000_000 if visitor else MAX_REQUEST)
    if request.url.path in ("/inspect", "/normalize"):
        seconds = 15 if visitor else MAX_SOURCE_S
        pcm = await _ffmpeg(request, data, seconds * RATE * 2)
        if not any(pcm):
            raise ValueError("Silent audio")
        duration = len(pcm) / (2 * RATE)
        mapping = []
        if request.url.path == "/inspect":
            return {"duration_s": duration, "cut_map": [],
                    "proof": {"connections": count, "dns_blocked": blocked,
                              "cutter_ms": round((time.monotonic() - started) * 1000)}}
        mp3 = await _ffmpeg(request, pcm, 16_000 * seconds + 8192, encode_rate=16_000)
    else:
        fields = parts(request.headers["content-type"], data, MAX_SOURCES + 1)
        del data
        if request.url.path == "/analyze":
            if set(fields) != {"source0", "spans"} or len(fields["spans"]) > 96000:
                raise ValueError("Invalid analysis request")
            pcm = array("h", await _ffmpeg(request, fields["source0"], MAX_SOURCE_S * RATE * 2))
            metrics = acoustics(pcm, json.loads(fields["spans"]))
            return {"duration_s": len(pcm) / RATE, "cut_map": [], "acoustics": metrics,
                    "proof": {"connections": count, "dns_blocked": blocked,
                              "cutter_ms": round((time.monotonic() - started) * 1000)}}
        pcm, mapping = await _cut(request, fields)
        mp3 = await _ffmpeg(request, pcm, 16_000 * MAX_EDIT_S + 8192, encode_rate=RATE)
        decoded = await _ffmpeg(request, mp3, (MAX_EDIT_S + 1) * RATE * 2)
        duration = len(decoded) / (2 * RATE)
        if abs(duration - len(pcm) / RATE) > .02:
            raise ValueError("Unaligned MP3")
        for part in mapping:
            a, b = round(part["start_s"] * RATE), round(part["end_s"] * RATE)
            part["waveform"] = waveform(array("h", decoded[2*a:2*b]))

    meta = {"duration_s": duration, "cut_map": mapping,
            "proof": {"connections": count, "dns_blocked": blocked,
                      "redacted_count": sum(len(p["redacted"]) for p in mapping),
                      "cutter_ms": round((time.monotonic() - started) * 1000)}}
    form = httpx.Request("POST", "http://localhost", files={
        "audio": ("edit.mp3", mp3, "audio/mpeg"),
        "meta": (None, json.dumps(meta), "application/json")})
    return Response(form.read(), media_type=form.headers["content-type"],
                    headers={"Cache-Control": "no-store"})


@app.post("/inspect")
@app.post("/analyze")
@app.post("/normalize")
@app.post("/cut")
async def render(request: Request, visitor: bool = False):
    if busy.locked():
        raise HTTPException(429, "Cutter busy")
    try:
        async with busy, asyncio.timeout(45):
            return await _render(request, visitor)
    except (KeyError, ValueError, TypeError, OverflowError, RecursionError):
        raise HTTPException(422, "Invalid audio or unsafe cut") from None
    except OSError:
        raise HTTPException(503, "Cutter unavailable") from None
