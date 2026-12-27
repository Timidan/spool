"""Public Spool player with an independently enabled visitor recorder."""
import asyncio
import json
import os
import re
import sqlite3
import time
import xml.etree.ElementTree as ET
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from email.utils import formatdate
from html import escape
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response

import editor
import store as s
import visitor
import weave

PUBLIC = Path(__file__).with_name("public")
STUDIO = PUBLIC.parent / "studio"
ORIGIN = os.getenv("SPOOL_PUBLIC_ORIGIN", "http://127.0.0.1:8080").rstrip("/")
PUB_FIELDS = ("title", "kind", "date_range", "transcript", "cut_map", "proof",
              "pinecone_matches", "duration_s")
# One public worker. Only owner-approved samples can have playback links.
links = {}


@asynccontextmanager
async def lifespan(app):
    s.init()
    yield
    links.clear()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def headers(request: Request, call_next):
    response = await call_next(request)
    recorder = request.url.path == "/record/" or (request.url.path == "/try" and visitor.enabled())
    response.headers.update({
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "microphone=(self)" if recorder else "microphone=()",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'"
                                   + ("; media-src 'self' blob:" if recorder or request.url.path == "/listen" else ""),
    })
    return response


@app.exception_handler(s.DeskError)
@app.exception_handler(sqlite3.Error)
@app.exception_handler(OSError)
async def unavailable(request, exc):
    return JSONResponse({"detail": "Playback temporarily unavailable."}, status_code=503)


@app.get("/spool.svg")
async def icon():
    return FileResponse(Path(__file__).with_name("spool.svg"))


@app.get("/")
def home():
    return FileResponse(PUBLIC / "landing.html")


@app.get("/listen")
async def index(request: Request):
    link = ""
    if (os.getenv("SPOOL_LOCAL_PREVIEW") == "1" and request.client
            and request.client.host == "127.0.0.1" and request.url.hostname == "127.0.0.1"):
        link = '<a href="http://127.0.0.1:8081/">Studio</a><a href="http://127.0.0.1:8081/try">Try Spool</a>'
    elif visitor.enabled():
        with s.db() as con:
            if visitor.available(con, "clips"):
                link = '<a href="/try">Try Spool</a>'
    return HTMLResponse((PUBLIC / "index.html").read_text().replace(
        "<!-- recorder -->", '<a href="/record/">Record</a>' + link))


@app.get("/record/")
def pocket_recorder():
    return HTMLResponse((PUBLIC / "record.html").read_text())


@app.get("/record/{asset}")
def recorder_asset(asset: str):
    if asset == "capture.js":
        return FileResponse(STUDIO / asset)
    if asset not in {"device.js", "captions.js", "words.js", "record.js", "story.js", "record.css", "app.webmanifest", "worker.js",
                     "icon-192.png", "icon-512.png", "shore.webp", "moonbay.webp"}:
        raise HTTPException(404)
    return FileResponse(PUBLIC / asset, media_type="application/manifest+json" if asset == "app.webmanifest" else None)


@app.get("/try")
@app.get("/studio.css")
@app.get("/transport.css")
@app.get("/transport.js")
@app.get("/rehearsal.js")
@app.get("/capture.js")
async def recorder(request: Request):
    if not visitor.enabled():
        raise HTTPException(404)
    if request.url.path == "/try":
        with s.db() as con:
            if not visitor.available(con, "clips"):
                raise HTTPException(404)
        page = (STUDIO / "rehearsal.html").read_text().replace('data-mode="local"', 'data-mode="hosted"')
        details = "".join(f"<p><strong>{label}</strong> {escape(value)}</p>"
                          for label, value in visitor.disclosures().items())
        return HTMLResponse(page.replace("<!-- hosted disclosure -->", details))
    return FileResponse(STUDIO / request.url.path.rsplit("/", 1)[-1])


@app.get("/coast.js")
@app.get("/thread.js")
@app.get("/stage.css")
@app.get("/poltawski.woff2")
@app.get("/daylight-map.png")
@app.get("/sunlight-map.png")
@app.get("/shore-map.png")
@app.get("/note-1.mp3")
@app.get("/note-2.mp3")
@app.get("/note-3.mp3")
@app.get("/cloud.webp")
@app.get("/landing.js")
@app.get("/landing.css")
@app.get("/daylight.webp")
@app.get("/evening.webp")
@app.get("/sunlight.webp")
@app.get("/twilight.webp")
@app.get("/balloon.webp")
@app.get("/example.mp3")
@app.get("/player.js")
@app.get("/player.css")
@app.get("/surface.css")
@app.get("/surface.js")
@app.get("/reels.js")
@app.get("/onest.woff2")
async def asset(request: Request):
    return FileResponse(PUBLIC / request.url.path.rsplit("/", 1)[-1])


def _iso(timestamp):
    return datetime.fromtimestamp(timestamp, UTC).isoformat()


def _episodes(con):
    rows = con.execute("""SELECT id, metadata, published, size FROM episodes
        WHERE status='published' ORDER BY published DESC, id""").fetchall()
    if rows or s.get(con, "synced") is not None:
        s.require_fresh(con)
    return rows


@app.get("/health")
def health():
    with s.db() as con:
        try:
            count = len(_episodes(con))
            ok = True
        except s.DeskError:
            ok, count = False, 0
        used = con.execute("SELECT COUNT(*) FROM demo_runs").fetchone()[0]
        return {"ok": ok, "published_episodes": count,
                "clips_available": visitor.available(con, "clips"),
                "live_available": bool(_live(con)),
                "demo_runs_used": used, "demo_runs_cap": visitor.CAP,
                "connectors_connected": s.get(con, "connectors_connected")}


@app.get("/api/episodes")
def episodes():
    with s.db() as con:
        result = []
        groups = {}
        for row in _episodes(con):
            meta = json.loads(row["metadata"])
            item = {**{k: meta[k] for k in PUB_FIELDS}, "lens": meta.get("lens"),
                           "id": row["id"], "published_at": _iso(row["published"]),
                           "audio_url": f"/audio/{row['id']}.mp3"}
            result.append(item)
            if item["lens"] and meta.get("private_scope"):
                group = groups.setdefault((meta["kind"], tuple(meta["private_scope"])), {})
                group.setdefault(item["lens"], row["id"])
                item["versions"] = group
        return result


@app.get("/feed.xml")
def feed():
    url = urlsplit(ORIGIN)
    local = url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1", "::1")
    if not (local or url.scheme == "https") or not url.hostname or url.username is not None \
            or url.path or url.query or url.fragment:
        raise HTTPException(503, "Feed origin unavailable.")
    rss = ET.Element("rss", version="2.0")
    channel = ET.SubElement(rss, "channel")
    ET.SubElement(channel, "title").text = "Spool"
    ET.SubElement(channel, "link").text = ORIGIN + "/listen"
    ET.SubElement(channel, "description").text = "An audio journal from Lagos."
    with s.db() as con:
        for row in _episodes(con):
            item = ET.SubElement(channel, "item")
            ET.SubElement(item, "title").text = json.loads(row["metadata"])["title"]
            ET.SubElement(item, "guid", isPermaLink="false").text = "spool:" + row["id"]
            ET.SubElement(item, "pubDate").text = formatdate(row["published"], usegmt=True)
            ET.SubElement(item, "enclosure", url=f"{ORIGIN}/audio/{row['id']}.mp3",
                          length=str(row["size"]), type="audio/mpeg")
    return Response(ET.tostring(rss, encoding="utf-8", xml_declaration=True),
                    media_type="application/rss+xml")


def _mp3(request, data):
    size = len(data)
    first, stop, status = 0, size, 200
    headers = {"Accept-Ranges": "bytes"}
    # No validators are issued, so If-Range cannot match.
    if "range" in request.headers and "if-range" not in request.headers:
        value = ",".join(request.headers.getlist("range")).strip()
        match = re.fullmatch(r"bytes=([0-9]{0,19})-([0-9]{0,19})", value, re.IGNORECASE)
        if match:
            start, end = match.groups()
            if start:
                first = int(start)
                if end:
                    stop = min(size, int(end) + 1)
            else:
                first = max(0, size - int(end or 0))
        if not match or first >= stop:
            headers["Content-Range"] = f"bytes */{size}"
            return Response(status_code=416, headers=headers)
        status = 206
        headers["Content-Range"] = f"bytes {first}-{stop - 1}/{size}"
    headers["Content-Length"] = str(stop - first)
    return Response(b"" if request.method == "HEAD" else data[first:stop],
                    status_code=status, headers=headers, media_type="audio/mpeg")


def _approved(con, episode_id):
    row = con.execute("""SELECT path, digest FROM episodes
                       WHERE status='published' AND id=?""", (episode_id,)).fetchone()
    if row is None:
        raise HTTPException(404)
    s.require_fresh(con)
    return row


@app.api_route("/audio/{episode_id}.mp3", methods=["GET", "HEAD"])
def audio(episode_id: str, request: Request):
    with s.db() as con:
        record = _approved(con, episode_id)
        data = s.media(record)
        if _approved(con, episode_id)["digest"] != record["digest"]:
            raise HTTPException(404)
    return _mp3(request, data)


def _samples(con):
    rows = con.execute("SELECT value FROM kv_state WHERE key LIKE 'sample:%'").fetchall()
    if rows or s.get(con, "synced") is not None:
        s.require_fresh(con)
    for row in rows:
        record = json.loads(row["value"])
        if record.get("saved_id") and s.sample_valid(con, record):
            yield record


def _live(con):
    if not visitor.available(con, "live"):
        return []
    try:
        return weave.live_sources(con)
    except s.DeskError:
        return []


@app.get("/api/demo/samples")
def samples():
    with s.db() as con:
        items = {r["target"]: {"id": r["target"], "label": r["metadata"]["title"], "date": r["date"],
                              "actions": ["saved"], "saved_id": r["saved_id"]} for r in _samples(con)}
        for row in _live(con):
            target = row["sample_id"]
            item = items.setdefault(target, {"id": target, "date": weave.day(row["recorded"]), "actions": []})
            item["label"] = "Voice note"
            item["actions"].append("live")
        return list(items.values())


def _saved(con, sample_id, saved_id):
    for record in _samples(con):
        if record["target"] == sample_id and record["saved_id"] == saved_id:
            return record
    raise HTTPException(404)


@app.post("/api/demo/weave-clips")
async def clips(request: Request):
    return await visitor.edit(request, ORIGIN, _samples)


async def _params(request):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 1024:
            raise HTTPException(413)
        body.extend(chunk)
    try:
        params = editor.parse_json(body)
    except (ValueError, TypeError, RecursionError):
        raise HTTPException(400) from None
    return params


@app.get("/api/demo/ask/prompts")
def prompts():
    ask, drill = False, None
    with s.db() as con:
        try:
            if visitor.available(con, "ask"):
                ask = 0 < len(weave.ask_grants(con)) <= 32
            if visitor.available(con, "drill"):
                visitor.drill_source(con)
                drill = os.getenv("SPOOL_DRILL_EPISODE")
        except s.DeskError:
            pass
    return {"available": ask, "drill_episode": drill,
            "details": visitor.disclosures() if ask else {},
            "prompts": ["What changed?", "What was the plan?", "What worked?"] if ask else []}


@app.post("/api/demo/darkroom-drill")
async def drill(request: Request):
    if not visitor.enabled("drill"):
        raise HTTPException(503)
    if await _params(request):
        raise HTTPException(400)
    with s.db() as con:
        digest = visitor.drill_source(con)["digest"]
    return await visitor.edit(request, ORIGIN, _samples, target=digest, kind="drill")


@app.post("/api/demo/ask")
async def ask(request: Request):
    params = await _params(request)
    question = params.get("question")
    if (set(params) != {"question", "consent"} or not isinstance(question, str)
            or not 1 <= len(question.strip()) <= 140 or params["consent"] != editor.NOTICE):
        raise HTTPException(400, "Enter a short question and confirm the current notice.")
    result = await visitor.edit(request, ORIGIN, _samples, target=question.strip(), kind="ask")
    if isinstance(result, JSONResponse):
        return result
    _check_live(result["grants"], "ask")
    return _link({"grants": result["grants"], "data": result["data"]}, result["metadata"], "ask")


@app.post("/api/demo/weave-sample")
async def sample(request: Request):
    params = await _params(request)
    target, mode = params.get("sample_memo_id"), params.get("mode")
    if not isinstance(target, str) or not target or mode not in ("saved", "live"):
        raise HTTPException(400)
    if mode == "live":
        if set(params) != {"mode", "sample_memo_id"}:
            raise HTTPException(400)
        result = await visitor.edit(request, ORIGIN, _samples, target=target, kind="live")
        if isinstance(result, JSONResponse):
            return result
        grants = result["grants"]
        _check_live(grants)
        link = {"grants": grants, "data": result["data"]}
        meta = dict(result["metadata"], title="Live edit")
    else:
        saved_id = params.get("saved_id")
        with s.db() as con:
            record = _saved(con, target, saved_id)
        link = {"target": target, "saved_id": saved_id, "digest": record["digest"]}
        meta = record["metadata"]
    return _link(link, meta, mode)


def _link(link, meta, mode):
    now = time.monotonic()
    while links and (len(links) >= 1024 or links[next(iter(links))]["expires"] <= now):
        links.pop(next(iter(links)))
    run = s.uid()
    links[run] = {**link, "mode": mode, "expires": now + 300}
    if mode != "saved":
        asyncio.get_running_loop().call_later(300, links.pop, run, None)
    path = "/api/demo/audio/" + run
    return {**{k: meta[k] for k in PUB_FIELDS}, "run_id": run, "cached": mode == "saved",
            "audio_url": path, "delete_url": path, "expires_at": _iso(time.time() + 300),
            "evidence": "historical" if mode == "saved" else "live",
            "timings_ms": meta.get("timings_ms", {}), "recall_method": meta.get("recall_method")}


def _check_live(grants, mode="live"):
    if not visitor.enabled(mode):
        raise HTTPException(404)
    try:
        weave.check_live_in_db(grants)
    except s.DeskError as exc:
        if exc.status == 503:
            raise
        raise HTTPException(404) from None


@app.api_route("/api/demo/audio/{run_id}", methods=["GET", "HEAD"])
def sample_audio(run_id: str, request: Request):
    link = links.get(run_id)
    if not link or link["expires"] <= time.monotonic():
        raise HTTPException(404)
    if "grants" in link:
        _check_live(link["grants"], link["mode"])
        data = link["data"]
    else:
        target, saved_id = link["target"], link["saved_id"]
        with s.db() as con:
            record = _saved(con, target, saved_id)
            if record["digest"] != link["digest"]:
                raise HTTPException(404)
            data = s.media(record)
            if _saved(con, target, saved_id)["digest"] != link["digest"]:
                raise HTTPException(404)
    if links.get(run_id) is not link or link["expires"] <= time.monotonic():
        raise HTTPException(404)
    return _mp3(request, data)


@app.delete("/api/demo/audio/{run_id}")
async def delete_link(run_id: str):
    links.pop(run_id, None)
    return {"deleted": True}
