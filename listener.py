"""Spool for everyone: the landing page, the journal and its three services."""
import os
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

import captions
import editor
import night
import providers
import store as s
import vault
import visitor

PUBLIC = Path(__file__).with_name("public")
SITE = {"coast.js", "thread.js", "stage.css", "poltawski.woff2", "onest.woff2", "daylight-map.png", "sunlight-map.png",
        "shore-map.png", "note-1.mp3", "note-2.mp3", "note-3.mp3", "note-4.mp3", "note-5.mp3", "example.mp3", "cloud.webp", "landing.js", "night.js",
        "landing.css", "daylight.webp", "evening.webp", "sunlight.webp", "twilight.webp", "balloon.webp",
        "surface.css", "surface.js", "spool.svg", "spool-share.jpg", "privacy.html", "404.html"}
JOURNAL = {"capture.js", "device.js", "backup.js", "captions.js", "words.js", "record.js", "story.js", "record.css",
           "app.webmanifest", "worker.js", "icon-192.png", "icon-512.png", "shore.webp", "moonbay.webp"}


@asynccontextmanager
async def lifespan(app):
    s.init()
    vault.init()
    night.init()
    waking = providers.wake() if vault.enabled() else None
    yield
    if waking:
        waking.cancel()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(vault.router)
app.include_router(night.router)


@app.exception_handler(StarletteHTTPException)
async def missing_page(request: Request, exc: StarletteHTTPException):
    if exc.status_code == 404 and request.method == "GET" and not request.url.path.startswith("/api/"):
        return FileResponse(PUBLIC / "404.html", status_code=404)
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)


@app.middleware("http")
async def headers(request: Request, call_next):
    # Nothing on another site can act for a signed-in person, or spend credit.
    if request.method not in ("GET", "HEAD") and request.headers.getlist("origin") != [s.ORIGIN]:
        return JSONResponse({"detail": f"Open Spool at {s.ORIGIN.split('//')[1]}."}, status_code=403)
    response = await call_next(request)
    journal = request.url.path == "/record/"
    response.headers.update({
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "microphone=(self)" if journal else "microphone=()",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "cross-origin" if request.url.path == "/spool-share.jpg" else "same-origin",
        "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; media-src 'self' blob:",
    })
    return response


@app.exception_handler(s.DeskError)
@app.exception_handler(providers.ProviderError)
@app.exception_handler(sqlite3.Error)
@app.exception_handler(OSError)
async def unavailable(request, exc):
    return JSONResponse({"detail": "Spool is unavailable. Your notes are safe on this device."}, status_code=503)


@app.get("/")
def home(request: Request):
    # The Sprite's own address still answers, so notes kept there can be exported. New visitors go to the real one.
    if os.getenv("SPOOL_RELAY_PRINT") and not visitor.relayed(request):
        return RedirectResponse(s.ORIGIN + "/")
    return FileResponse(PUBLIC / "landing.html")


@app.get("/record")
def journal_address():
    return RedirectResponse("/record/")


@app.get("/record/")
def journal():
    return FileResponse(PUBLIC / "record.html")


@app.get("/privacy")
@app.get("/privacy/")
def privacy():
    return FileResponse(PUBLIC / "privacy.html")


@app.get("/record/{asset}")
def journal_asset(asset: str):
    if asset not in JOURNAL:
        raise HTTPException(404)
    return FileResponse(PUBLIC / asset, media_type="application/manifest+json" if asset == "app.webmanifest" else None)


@app.get("/api/story")
def story_details():
    with s.db() as con:
        ready = visitor.available(con)
    return {"available": ready, "notice": editor.NOTICE, "correction_notice": visitor.CORRECTION_NOTICE,
            "details": visitor.disclosures() if ready else {}}


@app.post("/api/story")
async def story(request: Request):
    return await visitor.edit(request)


@app.get("/api/captions")
def caption_details():
    with s.db() as con:
        ready = captions.enabled(con)
    return {"available": ready, "notice": captions.NOTICE, "details": visitor.disclosures() if ready else {}}


@app.post("/api/captions")
async def caption_chunk(request: Request):
    return await captions.caption(request)


@app.get("/health")
def health():
    with s.db() as con:
        return {"ok": True, "stories": visitor.available(con), "captions": captions.enabled(con),
                "backup": vault.enabled(), "night": night.enabled(con)}


@app.get("/{asset}")
def site_asset(asset: str):
    if asset not in SITE:
        raise HTTPException(404)
    return FileResponse(PUBLIC / asset)
