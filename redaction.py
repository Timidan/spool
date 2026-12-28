"""Suggest private spans in timed speech. Always review the resulting edit."""
import math
import re
import unicodedata
from bisect import bisect_left, bisect_right
from difflib import SequenceMatcher

_DIGITS = {"zero", "oh", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"}
_DIGIT = "(?:" + "|".join(sorted(_DIGITS)) + ")"
_OCTET = rf"(?:\d{{1,3}}|ten|{_DIGIT}(?:\s+{_DIGIT}){{0,2}})"
_ADDRESS = re.compile(
    r"(?:https?://|www\.)\S+"
    r"|(?<![\w.%+-])[\w.%+-]+(?:\s*@\s*|\s+at\s+)[\w-]+(?:(?:\.|\s+dot\s+)[\w-]+)+"
    r"|(?<![\w-])[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b\S*"
    rf"|\b{_OCTET}(?:(?:\s*\.\s*|\s+dot\s+){_OCTET}){{3}}\b"
)


def _normal(text):
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Missing speech or watchlist term.")
    return unicodedata.normalize("NFKC", text.casefold())


def _terms(text):
    # Keep combining marks in e.g. Yorùbá names, including those without an NFC form.
    return "".join(c if c.isalnum() or unicodedata.category(c).startswith("M") else " "
                   for c in text).split()


def detect(words, watchlist=()):
    """Match against whole recordings before grouping, indexing or selecting sentences."""
    tokens, owners, offsets, ends, hits = [], [], [], [], []
    parts = []
    for i, word in enumerate(words):
        a, b = word.get("start"), word.get("end")
        if (any(type(x) not in (float, int) or not math.isfinite(x) for x in (a, b))
                or not (words[i-1]["end"] if i else 0) <= a < b):
            raise ValueError("Unsafe speech timing.")
        text = _normal(word.get("word"))
        parts.append(text)
        offsets.append(ends[-1] + 1 if ends else 0)
        ends.append(offsets[-1] + len(text))
        terms = _terms(text)
        tokens.extend(terms)
        owners.extend([i] * len(terms))
        if re.search(r"\d{4}", text):
            hits.append((i, i, "NUMBER/PIN"))

    for match in _ADDRESS.finditer(" ".join(parts)):
        hits.append((bisect_right(ends, match.start()), bisect_left(offsets, match.end()) - 1, "ADDRESS/ID"))
    digits = 0
    for i, token in enumerate(tokens + [""]):
        if token.isdecimal() or token in _DIGITS:
            if not digits:
                first = owners[i]
            digits += len(token) if token.isdecimal() else 1
        else:
            if digits >= 4:
                hits.append((first, owners[i-1], "NUMBER/PIN"))
            digits = 0
    for term in watchlist:
        phrase = _terms(_normal(term))
        if not phrase:
            raise ValueError("Empty watchlist phrase.")
        for i in range(len(tokens) - len(phrase) + 1):
            if tokens[i:i+len(phrase)] == phrase:
                hits.append((owners[i], owners[i+len(phrase)-1], "WATCHLIST"))

    ranges = []
    for first, last, label in sorted(hits):
        a = max(words[first-1]["end"] if first else 0, words[first]["start"] - .04)
        b = words[last]["end"] + .04
        if last + 1 < len(words):
            b = min(b, words[last+1]["start"])
        if ranges and a <= ranges[-1]["end_s"]:
            ranges[-1]["end_s"] = max(b, ranges[-1]["end_s"])
        else:
            ranges.append({"start_s": a, "end_s": b, "label": label})
    return ranges


def correct(words, edit):
    """Anchor edits to the existing timeline. Insertions share a neighbor's time."""
    raw = [w["word"] for w in words]
    revised = edit.split()
    mapped = [[] for _ in raw]
    for _, a, b, c, d in SequenceMatcher(None, raw, revised, autojunk=False).get_opcodes():
        for k in range(d-c):
            slot = a + k * (b-a) // (d-c)
            mapped[min(slot, len(raw)-1)].append(revised[c+k])
    return [dict(w, word=" ".join(tokens)) for w, tokens in zip(words, mapped)]


def merge(ranges):
    combined = []
    for item in sorted(ranges, key=lambda x: x["start_s"]):
        if combined and item["start_s"] <= combined[-1]["end_s"]:
            combined[-1]["end_s"] = max(combined[-1]["end_s"], item["end_s"])
        else:
            combined.append(dict(item))
    return combined


def within(ranges, start_s, end_s):
    """Keep the exact overlap with a selected cut, including partial padding."""
    return [{"start_s": max(r["start_s"], start_s), "end_s": min(r["end_s"], end_s), "label": r["label"]}
            for r in ranges if r["start_s"] < end_s and r["end_s"] > start_s]


def mask(words, ranges):
    """Preserve word indices for audio edits. Drop all alternate raw transcript fields."""
    masked = []
    i = 0
    for w in words:
        while i < len(ranges) and ranges[i]["end_s"] <= w["start"]:
            i += 1
        text = w["word"]
        if i < len(ranges) and ranges[i]["start_s"] < w["end"]:
            mark = text[-1] if text and text[-1] in ".,;:!?" else ""
            text = f"[REDACTED: {ranges[i]['label']}]" + mark
        masked.append({"word": text, "start": w["start"], "end": w["end"]})
    return masked
