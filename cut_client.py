"""Desk side of the private cutter protocol. Never invoke a decoder here."""
import asyncio
import json
import math

import httpx
from python_multipart import MultipartParser
from python_multipart.multipart import parse_options_header

CUTTER = "http://cut--spool-cutter.sprite.internal"
# Public stories can overlap during transcription and selection. The cutter
# has one CPU and accepts just one render/analysis at a time.
_cutter_slot = asyncio.Lock()
RATE = 32_000
MAX_REQUEST = 64 * 1024 * 1024
MAX_REPLY = 11 * 1024 * 1024
MAX_SOURCES = 32
MAX_SPANS = 128
MAX_ANALYSIS = 512
CUES = {"none": 0, "chime": .5, "rewind": .22}


def word_edges(span):
    return span.get("allow_word_edges") is True and not span.get("redactions")


def transition(span, previous_day):
    changed = previous_day and span["date"] and previous_day != span["date"]
    return span.get("transition_before", "chime" if changed else "none")


def clipped_redactions(span, left, right):
    """A protected word may include up to 40 ms of its neighboring gaps."""
    lower = max(span["prev_end_s"] or 0, span["start_s"] - .04)
    upper = min(span["next_start_s"] or math.inf, span["end_s"] + .04)
    masks = []
    for mark in span.get("redactions", []):
        a, b = mark["start_s"], mark["end_s"]
        if (type(a) not in (int, float) or type(b) not in (int, float)
                or not lower <= a < b <= upper or a >= span["end_s"] or b <= span["start_s"]):
            raise ValueError("Redaction outside authorized speech")
        masks.append({"start_s": max(left, a), "end_s": min(right, b), "label": mark["label"]})
    return masks


class CutError(RuntimeError):
    def __init__(self, status_code=503):
        self.status_code = status_code
        super().__init__({422: "Invalid audio or unsafe cut", 429: "Cutter busy"}.get(
            status_code, "Cutter unavailable"))


def parts(content_type: str, data: bytes, max_parts: int) -> dict[str, bytes]:
    """Parse an already size-limited form. No UploadedFile or temporary files."""
    media, options = parse_options_header(content_type)
    boundary = options.get(b"boundary", b"")
    if media != b"multipart/form-data" or not (1 <= len(boundary) <= 70):
        raise ValueError("Invalid multipart boundary")
    fields, headers = {}, {}
    field, value, body = bytearray(), bytearray(), bytearray()
    complete = False

    def header_end():
        key = bytes(field).lower()
        if key in headers:
            raise ValueError("Duplicate part header")
        headers[key] = bytes(value)
        field.clear()
        value.clear()

    def part_end():
        kind, params = parse_options_header(headers.get(b"content-disposition", b""))
        name = params.get(b"name", b"").decode("ascii")
        if kind != b"form-data" or not name or name in fields or len(fields) >= max_parts:
            raise ValueError("Invalid form part")
        fields[name] = bytes(body)
        body.clear()
        headers.clear()

    def end():
        nonlocal complete
        complete = True

    parser = MultipartParser(boundary, {
        "on_header_field": lambda b, i, j: field.extend(b[i:j]),
        "on_header_value": lambda b, i, j: value.extend(b[i:j]),
        "on_header_end": header_end,
        "on_part_data": lambda b, i, j: body.extend(b[i:j]),
        "on_part_end": part_end,
        "on_end": end,
    })
    parser.write(data)
    parser.finalize()
    if not complete:
        raise ValueError("Incomplete multipart data")
    return fields


def _isolated(count, blocked):
    return type(count) is int and count == 0 and blocked is True


async def health() -> dict:
    try:
        # Fly can spend more than six seconds waking a cold audio worker.
        async with httpx.AsyncClient(trust_env=False, timeout=15) as client:
            response = await client.get(CUTTER + "/health")
            response.raise_for_status()
            info = response.json()
        if info["ok"] is True and _isolated(info["gateway_connections"], info["dns_blocked"]):
            return info
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        pass
    raise CutError()


def _number(value):
    if type(value) not in (int, float) or not math.isfinite(value):
        raise CutError()
    return value


def _check(metadata, spans):
    proof = metadata["proof"]
    if not _isolated(proof["connections"], proof["dns_blocked"]) or _number(proof["cutter_ms"]) < 0:
        raise CutError()
    duration = _number(metadata["duration_s"])
    mapping = metadata["cut_map"]
    if not 0 < duration <= 600 or not isinstance(mapping, list) or len(mapping) != len(spans):
        raise CutError()
    cursor, day = 0, ""
    previous = {}
    redacted_count = 0
    for span, part in zip(spans, mapping):
        source = part["source"]
        if type(source) is not int or source != span["source"] or part["date"] != span["date"]:
            raise CutError()
        left, right = _number(part["source_start_s"]), _number(part["source_end_s"])
        # At a shared word timestamp the first/last authorized sample may
        # be fractionally inside the span. Never relax the neighbor limits.
        exact = part.get("boundary") == "word"
        if exact and not word_edges(span):
            raise CutError()
        inset = 1 / RATE if exact else 0
        if not (0 <= left < right and left - inset <= span["start_s"] < span["end_s"] <= right + inset):
            raise CutError()
        keep = _number(span.get("keep_pause_s", 0))
        if not 0 <= keep <= 1.5:
            raise CutError()
        earliest = span["start_s"] - max(.4, keep) - .001
        if left < max(previous.get(source, 0), span["prev_end_s"] or 0, earliest):
            raise CutError()
        if right > min(span["next_start_s"] or math.inf, span["end_s"] + .401):
            raise CutError()
        previous[source] = right
        cue = transition(span, day)
        if part["transition_before"] != cue or part["role"] != span.get("role", "current"):
            raise CutError()
        bars = part["waveform"]
        if (not isinstance(bars, list) or len(bars) != 32
                or any(type(bar) is not int or not 0 <= bar <= 100 for bar in bars)):
            raise CutError()
        if part.get("redacted") != clipped_redactions(span, left, right):
            raise CutError()
        redacted_count += len(part["redacted"])
        cursor += CUES[cue]
        if abs(_number(part["start_s"]) - cursor) > .001:
            raise CutError()
        cursor += right - left
        if abs(_number(part["end_s"]) - cursor) > .001:
            raise CutError()
        day = part["date"]
    if spans and (abs(cursor - duration) > .02 or type(proof.get("redacted_count")) is not int
                  or proof["redacted_count"] != redacted_count):
        raise CutError()


async def _render(path, spans, **kwargs):
    try:
        async with (
            _cutter_slot,
            httpx.AsyncClient(trust_env=False, timeout=55) as client,
            client.stream("POST", CUTTER + path, **kwargs) as response,
        ):
            if response.status_code in (413, 422, 429):
                raise CutError(429 if response.status_code == 429 else 422)
            response.raise_for_status()
            data = bytearray()
            async for chunk in response.aiter_raw():
                if len(data) + len(chunk) > MAX_REPLY:
                    raise CutError()
                data.extend(chunk)
            if path in ("/inspect", "/analyze"):
                info = json.loads(data)
                _check(info, [])
                return None, info
            fields = parts(response.headers["content-type"], bytes(data), 2)
        audio = fields["audio"]
        if not audio or len(fields["meta"]) > 128_000:
            raise CutError()
        metadata = json.loads(fields["meta"])
        _check(metadata, spans)
        return audio, metadata
    except (httpx.HTTPError, ValueError, KeyError, TypeError, OverflowError, RecursionError):
        raise CutError() from None


async def cut(sources: list[bytes], spans: list[dict]) -> tuple[bytes, dict]:
    if not 1 <= len(sources) <= MAX_SOURCES or not 1 <= len(spans) <= MAX_SPANS:
        raise CutError(422)
    files = {"spans": (None, json.dumps(spans, allow_nan=False), "application/json")}
    files.update({f"source{i}": ("clip", data, "application/octet-stream")
                  for i, data in enumerate(sources)})
    return await _render("/cut", spans, files=files)


async def inspect(audio: bytes) -> dict:
    _, info = await _render("/inspect", [], content=audio, headers={"Content-Type": "application/octet-stream"})
    if info["duration_s"] > 180:
        raise CutError(422)
    return info


async def analyze(audio: bytes, spans: list[dict]) -> list[dict]:
    if not 1 <= len(spans) <= MAX_ANALYSIS:
        raise CutError(422)
    _, info = await _render("/analyze", [], files={
        "source0": ("clip", audio, "application/octet-stream"),
        "spans": (None, json.dumps(spans, allow_nan=False), "application/json")})
    metrics = info.get("acoustics")
    keys = {"duration_s", "wpm", "pause_before_s", "energy_db", "room_floor_dbfs", "pace_delta_pct"}
    if not isinstance(metrics, list) or len(metrics) != len(spans):
        raise CutError()
    for item, span in zip(metrics, spans):
        if not isinstance(item, dict) or set(item) != keys:
            raise CutError()
        for value in item.values():
            _number(value)
        pause = 0 if span["prev_end_s"] is None else span["start_s"] - span["prev_end_s"]
        if (abs(item["duration_s"] - (span["end_s"] - span["start_s"])) > .001
                or item["wpm"] < 0 or abs(item["pause_before_s"] - pause) > .001):
            raise CutError()
    return metrics


async def normalize(audio: bytes, *, visitor: bool = False) -> tuple[bytes, dict]:
    media, info = await _render("/normalize", [], params={"visitor": visitor},
                                content=audio, headers={"Content-Type": "application/octet-stream"})
    if visitor and info["duration_s"] > 15:
        raise CutError(422)
    return media, info
