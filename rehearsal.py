"""Private owner rehearsal. No network in either audio subprocess, no cloud fallback."""
import asyncio
import base64
import datetime as dt
import io
import json
import os
import shutil
import wave
from array import array
from itertools import groupby, pairwise
from pathlib import Path

from fastapi import HTTPException

import cutter
import providers
import redaction
from archive import ZONE
from cut_client import parts
from weave import local_recall, sentences

LIMIT = 36_000_000
RATE = 16_000
busy = asyncio.Lock()
_cache = Path.home() / ".cache/hyperframes/whisper"
CLI = Path(os.getenv("SPOOL_WHISPER_CLI", _cache / "whisper.cpp/build/bin/whisper-cli"))
_base = _cache / "models/ggml-base.bin"
MODEL = Path(os.getenv("SPOOL_WHISPER_MODEL", _base if _base.is_file() else _cache / "models/ggml-base.en.bin"))


def multilingual():
    # whisper.cpp identifies multilingual GGML models by the vocabulary size.
    try:
        with MODEL.open("rb") as model:
            return model.read(4) == b"lmgg" and int.from_bytes(model.read(4), "little") >= 51865
    except OSError:
        return False


def language(fields, suffix=""):
    code = fields.pop("language" + suffix, b"en").decode("ascii")
    if code != "none" and code not in providers.SPOKEN:
        raise HTTPException(400, "Choose a listed recording language.")
    return code


def sandbox(*, speech=False):
    bwrap = shutil.which("bwrap")
    if not bwrap or not CLI.is_file() or not MODEL.is_file():
        raise HTTPException(503, "Local speech tools are unavailable. No audio was sent elsewhere.")
    args = [bwrap, "--unshare-all", "--new-session", "--die-with-parent",
            "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib", "/lib64",
            "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--clearenv",
            "--setenv", "PATH", "/usr/bin", "--setenv", "HOME", "/tmp", "--chdir", "/tmp"]
    if speech:
        args.extend(["--ro-bind", str(CLI.parent), "/speech", "--ro-bind", str(MODEL), "/model.bin",
                     "--setenv", "LD_LIBRARY_PATH", "/speech"])
    return args


async def transcribe(request, pcm, code, *, timed=False):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(pcm)
    proc = await asyncio.create_subprocess_exec(
        *sandbox(speech=True), "/speech/" + CLI.name, "-m", "/model.bin", "-ng", "-np",
        "-l", code, *(("-oj", "-ml", "1", "-sow") if timed else ("-otxt",)),
        "-of", "-", "-t", "4", "-f", "-", stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, env={"PATH":"/usr/bin"})
    work = asyncio.create_task(proc.communicate(buf.getvalue()))
    # The complete multipart body has been read. The next ASGI event is disconnect.
    disconnected = asyncio.create_task(request.receive())
    try:
        async with asyncio.timeout(65):
            done, _ = await asyncio.wait([work, disconnected], return_when=asyncio.FIRST_COMPLETED)
            if disconnected in done:
                raise HTTPException(400, "Preview cancelled.")
            out, _ = work.result()
    finally:
        disconnected.cancel()
        if proc.returncode is None:
            proc.kill()
        await asyncio.gather(work, disconnected, return_exceptions=True)
        await proc.wait()
    if timed:
        try:
            words = [{"word": w["text"].strip(), "start": w["offsets"]["from"]/1000,
                      "end": w["offsets"]["to"]/1000}
                     for w in json.loads(out)["transcription"] if w["text"].strip()]
        except (TypeError, KeyError, ValueError, AttributeError):
            raise HTTPException(422, "Word timing unavailable. Check the recording language.") from None
        text = " ".join(w["word"] for w in words)
    else:
        text = " ".join(out.decode(errors="replace").split())
    if proc.returncode or not text or len(text) > 12000 or text == "[BLANK_AUDIO]":
        raise HTTPException(422, "No usable speech detected. Check the language and try again.")
    return words if timed else text


def permitted_parts(content_type, body, count):
    fields = parts(content_type, body, count)
    if fields.pop("permission", None) != b"yes":
        raise HTTPException(400, "Confirm you have permission to use these recordings.")
    return fields


async def speech(request, audio, code, *, timed=False):
    pcm = await cutter._ffmpeg(request, audio, 16000 * 2 * 90, rate=16000, prefix=sandbox())
    if not timed:
        cutter._rms(array("h", pcm), rate=RATE)
    if code == "none" or (code != "en" and not multilingual()):
        return pcm, [] if timed else ""
    return pcm, await transcribe(request, pcm, code, timed=timed)


async def caption(request):
    """One bounded microphone snapshot. No partial audio or text survives the request."""
    if busy.locked():
        raise HTTPException(429, "Another recording is processing.")
    try:
        async with busy, asyncio.timeout(80):
            body = await cutter._body(request, 12_000_000 + 16384)
            fields = permitted_parts(request.headers["content-type"], body, 3)
            code = language(fields)
            if set(fields) != {"file"} or not 0 < len(fields["file"]) <= 12_000_000:
                raise ValueError()
            _, text = await speech(request, fields["file"], code)
            if not text:
                raise HTTPException(422, "Captions are unavailable for this language on this computer.")
            return {"text": text}
    except TimeoutError:
        raise HTTPException(503, "Transcription timed out.") from None
    except (OSError, ValueError, OverflowError):
        raise HTTPException(422, "No clear speech detected.") from None


def read_form(content_type, body):
    fields = permitted_parts(content_type, body, 12)
    lens = fields.pop("lens", b"original")
    names = fields.pop("mask", None)
    terms = None if names is None else [n.strip() for n in names.decode().split(",") if n.strip()]
    if lens not in (b"story", b"original") or (terms and (len(terms) > 20 or max(map(len, terms)) > 60)):
        raise HTTPException(400, "Choose a preview and up to 20 names of 60 characters each.")
    codes = [language(fields, str(i)) for i in range(3) if f"file{i}" in fields]
    n = len(fields) // 2
    if not 1 <= n <= 3 or set(fields) != {f"{key}{i}" for i in range(n) for key in ("file", "when")}:
        raise HTTPException(400, "Choose one to three recordings and supply a time for each.")
    clips = []
    for i in range(n):
        when = dt.datetime.strptime(fields[f"when{i}"].decode("ascii"), "%Y-%m-%dT%H:%M").replace(tzinfo=ZONE)
        if when > dt.datetime.now(ZONE):
            raise HTTPException(400, "Recording times must be in the past, in Lagos time.")
        data = fields[f"file{i}"]
        if not 0 < len(data) <= 12_000_000:
            raise HTTPException(413, "Choose nonempty files up to 12 MB each.")
        clips.append((when, data, codes[i]))
    return sorted(clips, key=lambda clip: clip[0]), lens.decode(), terms


def _track(when, audio, words, terms):
    pcm = array("h", audio)
    duration = len(pcm) / RATE
    levels, quiet = cutter._rms(pcm, rate=RATE)
    pauses, frame = [], 0
    for silent, group in groupby(levels, lambda level: level <= quiet):
        length = sum(1 for _ in group)
        if silent and length >= 7 and frame and frame + length < len(levels):
            pauses.append((frame / 50, (frame + length) / 50))
        frame += length

    # Whisper rounds to centiseconds. A larger discrepancy or overlap cannot guide a cut.
    timed = bool(words) and words[-1]["end"] <= duration + .01 and all(
        (words[i-1]["end"] if i else 0) <= w["start"] < min(duration, w["end"])
        for i, w in enumerate(words))
    if terms is not None and not timed:
        raise HTTPException(422, "Masking needs a timed transcript for every clip. Check the language or retake.")
    hits = redaction.detect(words, terms) if terms is not None else []

    # Cut only inside measured pauses near complete, qualified statement boundaries.
    # Word times can drift, so mask the whole surrounding statement, never just the estimated syllable.
    edges = [(0, 0)]
    if timed:
        for _, last, _ in sentences(words):
            if last + 1 >= len(words):
                break
            target = (words[last]["end"] + words[last+1]["start"]) / 2
            choices = [round((a+b)/2, 2) for a, b in pauses if a >= edges[-1][0] and abs((a+b)/2-target) <= .45]
            if choices:
                edges.append((min(choices, key=lambda t: abs(t-target)), last+1))
    edges.append((duration, len(words)))
    units, ranges = [], []
    for (start, i), (end, j) in pairwise(edges):
        matches = [h for h in hits if h["start_s"] < words[j-1]["end"] and h["end_s"] > words[i]["start"]]
        if matches:
            # A measured pause may drift inside a detected word. Protect both time ranges.
            left = min(start, matches[0]["start_s"])
            right = min(duration, max(end, matches[-1]["end_s"]))
            if ranges and ranges[-1]["end_s"] >= left:
                ranges[-1]["end_s"] = max(ranges[-1]["end_s"], right)
            else:
                ranges.append({"start_s": left, "end_s": right, "label": matches[0]["label"]})
        text = "[Masked statement]" if matches else " ".join(w["word"] for w in words[i:j])
        units.append({"start": start, "end": end, "text": text, "count": 0 if matches else j-i})
    cutter.redact(pcm, ranges, rate=RATE)
    return {"date": when.date().isoformat(), "time": when.strftime("%H:%M"), "pcm": pcm,
            "units": units, "pauses": pauses, "ranges": ranges,
            "text": " ".join(u["text"] for u in units if u["count"])}


def _arrange(tracks, lens):
    current = tracks[-1]
    earlier = [{"id": i, "text": t["text"]} for i, t in enumerate(tracks[:-1]) if t["date"] < current["date"]]
    matches = local_recall(current["text"], earlier)
    if (lens == "story" and matches and current["units"][0]["count"]
            and any(u["count"] for u in current["units"][1:])):
        earlier = tracks[max(matches)]
        return [(current, current["units"][:1]), (earlier, earlier["units"]),
                (current, current["units"][1:])], [1], "story"
    return [(t, t["units"]) for t in tracks], sorted(matches), "original"


def _mix(tracks, lens):
    parts, related, used = _arrange(tracks, lens)
    mix, mapping = array("h"), []
    for i, (track, units) in enumerate(parts):
        role = "flashback" if used == "story" and i == 1 else "current"
        if i and used == "story":
            mix.extend(cutter._rewind(rate=RATE))
        elif i and track["date"] != mapping[-1]["date"]:
            mix.extend(cutter._chime(rate=RATE))
        a, b = units[0]["start"], units[-1]["end"]
        chunk = track["pcm"][round(a*RATE):round(b*RATE)]
        if role == "flashback":
            cutter.flashback(chunk, rate=RATE)
        stats, = cutter.acoustics(track["pcm"], [{"start_s": a, "end_s": b, "prev_end_s": None,
                                                 "word_count": sum(u["count"] for u in units)}], rate=RATE)
        stats["longest_pause_s"] = round(max((y-x for x, y in track["pauses"] if a <= x and y <= b), default=0), 2)
        start = len(mix) / RATE
        mix.extend(chunk)
        mapping.append({"date": track["date"], "time": track["time"], "role": role,
                        "text": " ".join(u["text"] for u in units), "waveform": cutter.waveform(chunk),
                        "start_s": start, "end_s": len(mix)/RATE, "acoustics": stats,
                        "redacted": [dict(r, start_s=start+r["start_s"]-a, end_s=start+r["end_s"]-a)
                                     for r in redaction.within(track["ranges"], a, b)]})
    return mix, mapping, related, used


async def preview(request):
    if busy.locked():
        raise HTTPException(429, "Another preview is processing.")
    try:
        async with busy, asyncio.timeout(210):
            body = await cutter._body(request, LIMIT + 16384)
            clips, lens, terms = read_form(request.headers["content-type"], body)
            del body
            tracks = []
            for when, audio, code in clips:
                if await request.is_disconnected():
                    raise HTTPException(400, "Preview cancelled.")
                pcm, words = await speech(request, audio, code, timed=True)
                tracks.append(_track(when, pcm, words, terms))
            mix, mapping, related, used = _mix(tracks, lens)
            mp3 = await cutter._ffmpeg(request, mix.tobytes(), 4_500_000, encode_rate=32000,
                                       rate=16000, prefix=sandbox())
            return {"audio_base64": base64.b64encode(mp3).decode("ascii"),
                    "cut_map": mapping, "related": related, "lens": used}
    except TimeoutError:
        raise HTTPException(503, "Preview timed out. Try shorter recordings.") from None
    except (OSError, ValueError, OverflowError):
        raise HTTPException(422, "Check the dates and use clear audio up to 90 seconds per file.") from None
