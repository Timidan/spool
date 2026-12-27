"""Private Studio. Run as a distinct loopback or Fly-admin-only service."""
import datetime as dt
import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

import archive
import budget
import editor
import jobs
import store as s
import weave

STUDIO = Path(__file__).with_name("studio")
LOCAL = os.getenv("SPOOL_LOCAL_PREVIEW") == "1"
if LOCAL:
    import rehearsal


@asynccontextmanager
async def lifespan(app):
    if not LOCAL:
        s.init()
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def private(request, call_next):
    origin = os.getenv("SPOOL_STUDIO_ORIGIN", "http://127.0.0.1:8081").rstrip("/")
    if request.headers.get("host") != urlsplit(origin).netloc:
        return Response(status_code=403)
    path = request.url.path
    if LOCAL:
        if (not request.client or request.client.host != "127.0.0.1"
                or urlsplit(origin).hostname != "127.0.0.1"):
            return Response(status_code=403)
        if path not in {"/", "/try", "/spool.svg", "/studio.css", "/rehearsal.js", "/capture.js",
                         "/surface.css", "/surface.js", "/reels.js", "/thread.js", "/onest.woff2", "/poltawski.woff2",
                         "/transport.css", "/transport.js",
                         "/api/local-caption", "/api/local-preview"}:
            return Response(status_code=404)
    if request.method not in ("GET", "HEAD"):
        media = "multipart/form-data" if LOCAL else "application/json"
        if (request.headers.get("x-spool-studio") != "1" or request.headers.get("origin") != origin
                or request.headers.get("content-type", "").split(";")[0] != media):
            return Response(status_code=403)
        length = request.headers.get("content-length", "")
        if not length.isdigit() or len(length) > 9 or int(length) > (rehearsal.LIMIT + 16384 if LOCAL else 4096):
            return Response(status_code=413)
    reply = await call_next(request)
    mic = (LOCAL and path in ("/", "/try")) or path == "/record/"
    reply.headers.update({"Cache-Control":"no-store", "Referrer-Policy":"no-referrer",
                          "Content-Security-Policy":"default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'",
                          "Permissions-Policy":"microphone=(self)" if mic else "microphone=()",
                          "X-Content-Type-Options":"nosniff"})
    return reply


@app.exception_handler(s.DeskError)
async def failure(request, exc):
    return JSONResponse({"detail":str(exc)}, status_code=exc.status)


@app.get("/spool.svg")
async def icon():
    return FileResponse(Path(__file__).with_name("spool.svg"))


@app.get("/surface.css")
@app.get("/surface.js")
@app.get("/reels.js")
@app.get("/thread.js")
@app.get("/onest.woff2")
@app.get("/poltawski.woff2")
async def surface(request: Request):
    return FileResponse(STUDIO.parent / "public" / request.url.path.rsplit("/", 1)[-1])


@app.get("/")
async def home():
    if not LOCAL:
        return FileResponse(STUDIO / "index.html")
    page = (STUDIO / "rehearsal.html").read_text()
    if not rehearsal.multilingual():
        page = page.replace('data-mode="local"', 'data-mode="local" data-english-only')
    return HTMLResponse(page)


if LOCAL:
    app.add_api_route("/try", home, methods=["GET"])

    @app.get("/capture.js")
    @app.get("/rehearsal.js")
    async def local_script(request: Request):
        return FileResponse(STUDIO / request.url.path.rsplit("/", 1)[-1])

    @app.post("/api/local-caption")
    async def caption(request: Request):
        return await rehearsal.caption(request)

    @app.post("/api/local-preview")
    async def local_preview(request: Request):
        return await rehearsal.preview(request)


@app.get("/studio.js")
@app.get("/studio.css")
@app.get("/transport.css")
@app.get("/transport.js")
async def asset(request: Request):
    return FileResponse(STUDIO / request.url.path.rsplit("/",1)[-1])


if not LOCAL:
    import listener

    app.add_api_route("/record/", listener.pocket_recorder, methods=["GET"])
    app.add_api_route("/record/{asset}", listener.recorder_asset, methods=["GET"])
    for path in ("/coast.js", "/stage.css", "/daylight.webp", "/evening.webp", "/sunlight.webp", "/twilight.webp",
                 "/daylight-map.png", "/sunlight-map.png", "/shore-map.png"):
        app.add_api_route(path, listener.asset, methods=["GET"])


def iso(value):
    return dt.datetime.fromtimestamp(value, dt.UTC).isoformat() if value else None


def late(row):
    if row["recorded"] is None or row["first_seen"] is None:
        return False
    night = dt.datetime.fromtimestamp(row["recorded"], archive.ZONE).replace(
        hour=21, minute=0, second=0, microsecond=0)
    return row["first_seen"] > night.timestamp()


@app.get("/api/state")
def state():
    with s.db() as con:
        memos = [{"id": r["id"], "box": r["box"], "filename": r["filename"], "version": r["version"], "recorded": iso(r["recorded"]),
                      "duration_s": r["duration"], "ingest_status": r["ingest_status"], "late": late(r),
                      "schedule_ok": bool(r["schedule_ok"]), "schedule_id": r["schedule_id"],
                      "live_ok": bool(r["live_ok"]), "live_id": r["live_id"],
                      "ask_ok": bool(r["ask_ok"]), "ask_id": r["ask_id"],
                      "ingested": bool(r["words"] and r["analysis"]), "demo_sample": bool(r["demo_sample"]), "sample_id": r["sample_id"]}
                 for r in con.execute("SELECT * FROM memos WHERE active ORDER BY recorded DESC")]
        episodes = []
        for row in con.execute("SELECT * FROM episodes WHERE status!='suspended' ORDER BY created DESC"):
            meta = json.loads(row["metadata"])
            episodes.append({"id": row["id"],"kind": row["kind"],"title": meta["title"],
                                 "filename": row["filename"], "created": iso(row["created"]),
                                 "status": row["status"] if row["draft"] else "upload pending",
                                 "cut_map": meta["cut_map"], "origin": row["origin"],
                                 "transcript": meta["transcript"], "date_range": meta["date_range"],
                                 "audio_url": "/api/preview/episode/"+row["id"]})
            if row["kind"] == "test" and meta.get("lens") == "story" and meta.get("private_scope"):
                episodes[-1].update(detail=meta.get("private_detail", "concise"),
                                    include_all=meta.get("private_include_all", False),
                                    used_count=len(json.loads(row["sources"])),
                                    selected_count=len(meta["private_scope"]))
        samples = []
        for row in con.execute("SELECT value FROM kv_state WHERE key LIKE 'sample:%'"):
            sample = json.loads(row[0])
            if s.sample_valid(con, sample):
                preview_id = sample.get("preview_id", sample["digest"])
                samples.append({"target": sample["target"], "preview_id": preview_id, "title": sample["metadata"]["title"],
                                    "cut_map": sample["metadata"]["cut_map"],
                                    "transcript": sample["metadata"]["transcript"], "digest": sample["digest"],
                                    "saved_id": sample["saved_id"],"audio_url": "/api/preview/sample/"+preview_id})
        return {"synced": iso(s.get(con,"synced")), "sync_error": s.get(con,"sync_error",False),
                    "budget": {**budget.status(con), "usage": s.get(con,"usage",{}),
                            "reservations": s.get(con,"reservations",{})},
                    "editing": weave.editing() and budget.available(con, "owner"), "folders": s.get(con,"folders",{}),
                    "runs_used": con.execute("SELECT COUNT(*) FROM demo_runs").fetchone()[0],
                    "jobs": [dict(job,at=iso(job["at"])) for job in s.get(con,"jobs",[])],
                    "watchlist": s.get(con, "watchlist", []),
                    "memos": memos, "episodes": episodes, "samples": samples}


@app.get("/api/preview/{kind}/{identifier}")
def preview(kind: str, identifier: str):
    with s.db() as con:
        if kind == "episode":
            row = con.execute("SELECT * FROM episodes WHERE id=? AND status!='suspended'", (identifier,)).fetchone()
            if row:
                data = s.media(row)
                if con.execute("""SELECT 1 FROM episodes WHERE id=? AND status!='suspended' AND digest=?""",
                               (identifier, row["digest"])).fetchone():
                    return Response(data, media_type="audio/mpeg")
        if kind == "sample":
            s.require_fresh(con)
            for key, value in con.execute("SELECT key,value FROM kv_state WHERE key LIKE 'sample:%'").fetchall():
                record = json.loads(value)
                if record.get("preview_id", record["digest"]) == identifier and s.sample_valid(con, record):
                    data = s.media(record)
                    if s.get(con, key) == record and s.sample_valid(con, record):
                        return Response(data, media_type="audio/mpeg")
    raise HTTPException(404)


@app.post("/api/sync-box")
async def sync():
    return await jobs.execute("sync")


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["test","nightly","sunday"]
    lens: Literal["story", "chronological"] = "story"
    detail: Literal["concise", "balanced", "detailed"] = "concise"
    include_all: bool = False
    consent: str | None = None
    memo_ids: list[str] | None = Field(default=None, max_length=32)
    sample_memo_id: str | None = None


@app.post("/api/run-weave")
async def run(body: Edit):
    if body.sample_memo_id is not None and (body.memo_ids is not None or not body.sample_memo_id):
        raise HTTPException(400, "Select one sample or a set of private recordings.")
    return await jobs.execute(**body.model_dump())


@app.post("/api/episodes/{identifier}/recover")
async def recover(identifier: str):
    return await jobs.execute("recover", ident=identifier)


class Stop(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    stopped: bool


class Watchlist(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    terms: list[str] = Field(max_length=50)


@app.post("/api/watchlist")
def watchlist(body: Watchlist):
    terms = list(dict.fromkeys(term.strip() for term in body.terms))
    if any(not term or len(term) > 64 for term in terms):
        raise HTTPException(400, "Use names or phrases of up to 64 characters.")
    with s.lock("weave"), s.db(write=True) as con:
        weave.update_watchlist(con, terms)
    return {"ok": True}


@app.post("/api/budget")
def stop(body: Stop):
    with s.db(write=True) as con:
        s.put(con, "budget_stop", body.stopped)
        return budget.status(con)


class Grant(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: str
    grant_id: str
    enabled: bool
    consent: str | None = None


@app.post("/api/memos/{box}/permission/{purpose}")
def authorize(box: str, purpose: Literal["live", "schedule", "ask"], body: Grant):
    with s.db(write=True) as con:
        row = con.execute("SELECT * FROM memos WHERE box=? AND active", (box,)).fetchone()
        if not row or row["version"] != body.version or row[purpose + "_id"] != body.grant_id:
            raise HTTPException(409, "Recording permission changed. Refresh before reviewing it.")
        if body.enabled:
            s.require_synced(con)
            if body.consent != editor.NOTICE:
                raise HTTPException(403, "Confirm transcript processing and retention for this use.")
            if not row["recorded"] or (purpose in ("live", "ask") and not (row["demo_sample"] and row["words"]
                                                                            and row["analysis"])):
                raise HTTPException(409, "Check the recording date and sample eligibility.")
        con.execute(f"UPDATE memos SET {purpose}_ok=?,{purpose}_id=? WHERE id=?",
                    (body.enabled, s.uid(), row["id"]))
    return {"ok": True}


class Permission(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    demo_sample: bool
    version: str
    sample_id: str
    approve_digest: str | None = None
    preview_id: str | None = None


@app.post("/api/memos/{box}/sample")
def permission(box: str, body: Permission):
    with s.db(write=True) as con:
        row = con.execute("SELECT * FROM memos WHERE box=? AND active", (box,)).fetchone()
        if not row or row["version"] != body.version or row["sample_id"] != body.sample_id:
            raise HTTPException(409, "Recording changed. Review the new version.")
        if body.demo_sample:
            s.require_synced(con)
        if body.approve_digest is not None:
            key = "sample:" + body.sample_id
            record = s.get(con, key)
            if not (body.demo_sample and row["demo_sample"] and record and s.sample_valid(con, record)
                    and record["digest"] == body.approve_digest and not record.get("saved_id")
                    and record.get("preview_id", record["digest"]) == body.preview_id):
                raise HTTPException(409, "Preview expired. Review again.")
            s.media(record)
            record["saved_id"] = s.uid()
            s.put(con, key, record)
        elif bool(row["demo_sample"]) != body.demo_sample:
            con.execute("UPDATE memos SET demo_sample=?,sample_id=?,live_ok=0,live_id=?,ask_ok=0,ask_id=? WHERE id=?",
                        (body.demo_sample, s.uid(), s.uid(), s.uid(), row["id"]))
            s.purge_revoked(con)
    return {"ok":True}
