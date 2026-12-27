"""Spool's desk-only Sprites 2 connectors. No provider credentials on the Sprite."""

import asyncio
import hashlib
import json
import logging
import math
import os
import re

import httpx

import budget

GATEWAY = "http://sprite.internal/v1/gateway"
BOX_FIELDS = "id,type,name,parent,file_version,size,sha1"
PC_HEADERS = {"X-Pinecone-Api-Version": "2026-10"}
PC_INDEX = "/indexes/spool-memos"
PC_DOCUMENTS = PC_INDEX + "/namespaces/spool/documents"
PC_MODEL = "llama-text-embed-v2"
SPOKEN = frozenset({"auto", "en", "es", "fr", "de", "pt", "yo", "ha"})

# HTTPX's default INFO line includes Box's signed download URL.
logging.getLogger("httpx").setLevel(logging.WARNING)


class ProviderError(RuntimeError):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def _check(condition, message="Invalid provider response"):
    if not condition:
        raise ProviderError(message)


async def _request(url, *, method="GET", status=200, limit=4_000_000,
                   audio=False, box_redirect=False, **kwargs):
    """Bound both body and wall time. Never leak an upstream body, URL or header."""
    try:
        async with asyncio.timeout(40), httpx.AsyncClient(trust_env=False, timeout=30) as client:
            request = client.build_request(method, url, **kwargs)
            if method == "POST":
                _check(int(request.headers["content-length"]) < 32_000_000, "Upload too large")
            budget.check()
            response = await client.send(request, stream=True)
            try:
                if response.status_code == 302 and box_redirect:
                    target = httpx.URL(response.headers.get("location", ""))
                    _check(target.scheme == "https" and target.host == "dl.boxcloud.com"
                           and not target.userinfo and target.port in (None, 443)
                           and target.path.startswith("/d/"), "Unexpected Box download host")
                    # Independent client. Do not forward gateway headers, cookies or auth.
                    return await _request(target, limit=limit, audio=True)
                if response.status_code != status:
                    code = response.status_code
                    raise ProviderError(f"Connector returned HTTP {code}", code)
                body = bytearray()
                async for part in response.aiter_bytes():
                    _check(len(body) + len(part) <= limit, "Provider response too large")
                    body.extend(part)
            finally:
                await response.aclose()
        if audio:
            return bytes(body)
        value = json.loads(body)
        _check(isinstance(value, dict))
        return value
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError, ValueError, KeyError, RecursionError):
        raise ProviderError("Connector unavailable or invalid response") from None


async def _gateways():
    _check(os.getenv("SPOOL_LOCAL_PREVIEW") != "1", "Connectors disabled in preview")
    connections = (await _request(GATEWAY + "/list")).get("connections")
    _check(isinstance(connections, list), "Invalid connector list")
    routes = {}
    for provider in ("box", "deepgram", "pinecone", "claude"):
        pin = os.getenv(f"SPOOL_{provider.upper()}_CONNECTION_ID")
        if not pin:
            continue
        # Fly exposes Claude API keys under anthropic and linked billing under claude.
        route = "anthropic" if provider == "claude" else provider
        prefix = f"{GATEWAY}/{route}/"
        choices = set()
        for item in connections:
            _check(isinstance(item, dict))
            url = item.get("gateway_base_url")
            if not isinstance(url, str) or not url.startswith(prefix):
                continue
            ident = url[len(prefix):].removesuffix("/")
            if provider == "claude" and item.get("connection_type") != "api_key":
                continue
            if re.fullmatch(r"[a-zA-Z0-9_-]+", ident) and ident == pin:
                choices.add(prefix + ident)
        if len(choices) == 1:
            routes[provider] = choices.pop()
    return routes


async def connected():
    return len(await _gateways())


async def _gateway(provider):
    route = (await _gateways()).get(provider)
    _check(route, f"{provider} connector missing or ambiguous")
    return route


def _box_id(value):
    _check(isinstance(value, str) and re.fullmatch(r"[0-9]+", value), "Invalid Box ID")
    return value


def _box_file(entry, parent):
    _check(isinstance(entry, dict) and entry.get("type") == "file")
    version = entry.get("file_version")
    _check(isinstance(version, dict) and isinstance(entry.get("parent"), dict))
    _check(entry["parent"].get("id") == parent and isinstance(entry.get("name"), str))
    _check(type(entry.get("size")) is int and entry["size"] >= 0)
    _check(re.fullmatch("[0-9a-fA-F]{40}", str(entry.get("sha1"))))
    return {"id": _box_id(entry.get("id")), "type": "file", "name": entry["name"],
            "parent": {"id": parent}, "file_version": {"id": _box_id(version.get("id"))},
            "size": entry["size"], "sha1": entry["sha1"].lower()}


async def _items(base, parent):
    markers, seen = set(), set()
    params = {"fields": BOX_FIELDS, "usemarker": "true", "limit": 500}
    while True:
        page = await _request(f"{base}/2.0/folders/{_box_id(parent)}/items", params=params)
        _check(isinstance(page.get("entries"), list))
        # Box can omit the terminal marker. Never infer completion on a full
        # or offset-paginated page, since an incomplete scan can withdraw audio.
        if "next_marker" not in page:
            _check(page.get("limit") == params["limit"] and len(page["entries"]) < params["limit"]
                   and "offset" not in page and "total_count" not in page,
                   "Incomplete Box page")
        for item in page["entries"]:
            _check(isinstance(item, dict) and item.get("type") in ("file", "folder", "web_link"))
            identity = (item["type"], _box_id(item.get("id")))
            _check(identity not in seen, "Box folder changed during sync")
            seen.add(identity)
            yield item
        marker = page.get("next_marker")
        if marker is None or marker == "":
            return
        _check(isinstance(marker, str) and marker not in markers, "Invalid Box cursor")
        markers.add(marker)
        params["marker"] = marker


async def folders(*, create=False):
    """Resolve exact folder names. Creation is an explicit owner setup step."""
    base = await _gateway("box")
    result = {}
    parent = "0"
    for names in (("Spool",), ("Inbox", "Archive", "Drafts", "Published")):
        async for item in _items(base, parent):
            if item["type"] == "folder" and item.get("name") in names:
                name = item["name"]
                _check(name not in result and isinstance(item.get("parent"), dict)
                       and item["parent"].get("id") == parent, "Ambiguous Box folder")
                result[name] = item["id"]
        for name in names:
            if name in result:
                continue
            if not create:
                if name == "Archive":
                    continue
                raise ProviderError(f"Missing Box folder: {name}")
            item = await _request(base + "/2.0/folders", method="POST", status=201,
                                  json={"name": name, "parent": {"id": parent}})
            _check(item.get("type") == "folder" and item.get("name") == name and
                   isinstance(item.get("parent"), dict) and item["parent"].get("id") == parent)
            result[name] = _box_id(item.get("id"))
        parent = result["Spool"]
    return result


async def list_files(folder_id):
    files = []
    try:
        async for entry in _items(await _gateway("box"), folder_id):
            if entry["type"] == "file":
                files.append(_box_file(entry, folder_id))
    except BaseException as exc:
        exc.partial_files = files
        raise
    return files


def _verify_content(file, audio):
    _check(len(audio) == file["size"] and hashlib.sha1(audio).hexdigest() == file["sha1"],
           "Box content mismatch")


async def download(file):
    file = _box_file(file, _box_id(file["parent"]["id"]))
    _check(0 < file["size"] <= 64 * 1024 * 1024, "Unsupported Box file size")
    url = await _gateway("box") + f"/2.0/files/{file['id']}/content"
    audio = await _request(url, params={"version": file["file_version"]["id"]},
                           limit=file["size"], audio=True, box_redirect=True)
    _verify_content(file, audio)
    return audio


async def upload(folder_id, name, audio):
    _check(audio and re.fullmatch(r"[a-zA-Z0-9_.-]+\.mp3", name), "Invalid draft")
    attrs = json.dumps({"name": name, "parent": {"id": _box_id(folder_id)}})
    fields = [("attributes", (None, attrs)), ("file", (name, audio, "audio/mpeg"))]
    result = await _request(await _gateway("box") + "/upload/files/content", method="POST",
                            status=201, files=fields, params={"fields": BOX_FIELDS})
    entries = result.get("entries")
    _check(isinstance(entries, list) and len(entries) == 1)
    file = _box_file(entries[0], folder_id)
    _check(file["name"] == name)
    _verify_content(file, audio)
    return file


def _number(value):
    return type(value) is int or (type(value) is float and math.isfinite(value))


async def transcribe(audio, content_type, language="auto", *, duration_s):
    _check(language in SPOKEN, "Unsupported speech language")
    _check(_number(duration_s) and duration_s > 0, "Invalid decoded duration")
    _check(0 < len(audio) < 32_000_000, "Unsupported audio size")
    content_type = content_type.partition(";")[0].strip().lower()
    _check(re.fullmatch(r"(audio/[a-z0-9.+-]+|video/(mp4|webm))", content_type),
           "Unsupported audio type")
    result = await _request(
        await _gateway("deepgram") + "/v1/listen", method="POST", content=audio,
        headers={"Content-Type": content_type},
        params={"model": "nova-3", "language": "multi" if language == "auto" else language,
                "punctuate": "true", "utterances": "true",
                "filler_words": "true", "mip_opt_out": "true"})
    try:
        duration = result["metadata"]["duration"]
        channels = result["results"]["channels"]
        _check(_number(duration) and duration > 0 and len(channels) == 1)
        _check(result["metadata"]["channels"] in (1, 2), "Unsupported speech channel count")
        budget.note("deepgram_channel_seconds", math.ceil(duration) * result["metadata"]["channels"])
        # MP3 padding can make the provider's duration longer than decoded playback.
        duration = min(duration, duration_s)
        words = []
        timings = channels[0]["alternatives"][0]["words"]
        _check(isinstance(timings, list))
        for index, item in enumerate(timings):
            text = item.get("punctuated_word") or item["word"]
            start, end = item["start"], item["end"]
            _check(isinstance(text, str) and text.strip() and _number(start) and _number(end))
            # Nova can place the final word's end in padding past the actual clip.
            if index == len(timings) - 1:
                end = min(end, duration)
            _check((words[-1]["end"] if words else 0) <= start < end <= duration,
                   "Invalid speech timing")
            words.append({"word": text, "start": start, "end": end})
        _check(words, "No speech detected")
        return words
    except (KeyError, IndexError, TypeError, AttributeError):
        raise ProviderError("Invalid speech response") from None


async def _index(base, create=False):
    url = base + PC_INDEX
    try:
        index = await _request(url, headers=PC_HEADERS)
    except ProviderError as exc:
        if not create or exc.status != 404:
            raise
        # Metadata is filterable by default. Only ranking fields belong in schema.
        await _request(base + "/indexes", method="POST", status=201, headers=PC_HEADERS, json={
            "name": "spool-memos",
            "deployment": {"deployment_type": "managed", "cloud": "aws", "region": "us-east-1"},
            "schema": {"fields": {"text": {"type": "string", "store_text": False,
                                            "embed": {"model": PC_MODEL, "dimension": 512}}}},
        })
        index = await _request(url, headers=PC_HEADERS)
    try:
        # Only an explicit initialization may wait for a new index. Live callers
        # need a prompt failure so the desk can use its local candidates.
        if create:
            for _ in range(5):
                if index["status"]["ready"] is True:
                    break
                await asyncio.sleep(1)
                index = await _request(url, headers=PC_HEADERS)
        field = index["schema"]["fields"]["text"]
        _check(index["status"]["ready"] is True, "Pinecone index not ready")
        _check(field["type"] == "string" and field["store_text"] is False
               and field["embed"]["model"] == PC_MODEL, "Unexpected Pinecone schema")
    except (KeyError, TypeError):
        raise ProviderError("Invalid Pinecone index") from None


async def ensure_index(*, create=False):
    await _index(await _gateway("pinecone"), create)


async def index_sentences(rows):
    if not rows:
        return
    base = await _gateway("pinecone")
    await _index(base)
    for i in range(0, len(rows), 96):
        documents = [{"_id": r["id"], "version": r["version"], "text": r["text"]}
                     for r in rows[i:i + 96]]
        # Reserve room for generated dense vectors within the 2 MB upsert limit.
        payload = json.dumps({"documents": documents}, ensure_ascii=False).encode()
        _check(len(payload) <= 1_000_000, "Pinecone upsert too large")
        result = await _request(base + PC_DOCUMENTS + "/upsert", method="POST", status=202,
                                headers={**PC_HEADERS, "Content-Type": "application/json"},
                                content=payload)
        budget.note("pinecone_upserts", len(documents))
        _check(result.get("upserted_count") == len(documents), "Incomplete Pinecone upsert")


async def delete_sentences(ids):
    """Only explicit Spool document IDs from a reviewed erasure plan."""
    if not ids:
        return
    _check(all(isinstance(i, str) and re.fullmatch(r"[0-9a-f]{32}", i) for i in ids),
           "Invalid document IDs")
    base = await _gateway("pinecone")
    await _index(base)
    for offset in range(0, len(ids), 1000):
        await _request(base + PC_DOCUMENTS + "/delete", method="POST", status=202, headers=PC_HEADERS,
                       json={"ids": ids[offset:offset + 1000]})


async def verify_removal(ids):
    """Check only the reviewed IDs, without retrieving transcript content."""
    if not ids:
        return
    base = await _gateway("pinecone")
    await _index(base)
    for offset in range(0, len(ids), 1000):
        result = await _request(base + PC_DOCUMENTS + "/fetch", method="POST", headers=PC_HEADERS,
                                json={"ids": ids[offset:offset + 1000], "include_fields": ["version"]})
        _check(result.get("namespace") == "spool" and result.get("documents") == {}
               and not result.get("pagination"), "Pinecone removal not yet verified")


async def search(text, versions):
    if not versions:
        return []
    _check(0 < len(text.encode()) <= 10_000, "Invalid search length")
    base = await _gateway("pinecone")
    await _index(base)
    data = await _request(base + PC_DOCUMENTS + "/search", method="POST", headers=PC_HEADERS,
                          json={"top_k": 5, "include_fields": ["version"],
                                "filter": {"version": {"$in": versions}},
                                "score_by": [{"type": "embed", "fields": ["text"], "query": text}]})
    budget.note("pinecone_searches")
    _check(isinstance(data.get("matches"), list))
    ids = []
    for match in data["matches"]:
        _check(isinstance(match, dict) and match.get("version") in versions
               and isinstance(match.get("_id"), str) and match["_id"]
               and _number(match.get("_score")), "Unexpected Pinecone match")
        ids.append(match["_id"])
    return ids
