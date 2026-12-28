"""Turn timed words into whole, masked passages and safe places to cut."""
import math
import re
import unicodedata

import cut_client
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


def protected(words, terms=(), *, correction=None):
    transcript = words
    try:
        ranges = redaction.detect(words, terms)
        if correction is not None:
            transcript = redaction.correct(words, correction)
            revised = [w for w in transcript if w["word"]]
            ranges = redaction.merge(ranges + redaction.detect(revised, terms))
    except ValueError:
        raise s.DeskError("Check word timings and private terms before editing.", 422) from None
    masked = redaction.mask(transcript, ranges)
    rows = [(a, b, " ".join(w["word"] for w in masked[a:b+1] if w["word"])) for a, b, _ in sentences(words)]
    if any(not text.strip() for _, _, text in rows):
        raise s.DeskError("Keep each spoken passage in the corrected transcript.", 422)
    return ranges, rows


async def measure(audio, words, rows):
    return await cut_client.analyze(audio, [
        {"start_s": words[a]["start"], "end_s": words[b]["end"], "word_count": b-a+1,
         "prev_end_s": words[a-1]["end"] if a else None} for a, b, _ in rows])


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
