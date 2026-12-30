"""Gather the pages Cloudflare serves for the Sprite: python deploy/pages.py <empty folder>

Only the files listener.py allows. Sound stays on the Sprite, because Cloudflare can't send part of a file.
Upload the folder as the Worker's static assets, with run_worker_first for "/", "/record", "/record/", "/privacy", "/privacy/", "/api/*" and "/health".
"""
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from listener import JOURNAL, SITE  # noqa: E402

# The same headers listener.py sends.
HEADERS = """/*
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Cross-Origin-Resource-Policy: same-origin
  Permissions-Policy: microphone=()
  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; base-uri 'none'; media-src 'self' blob:
/
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/record/
  Cache-Control: public, max-age=0, must-revalidate, no-transform
  ! Permissions-Policy
  Permissions-Policy: microphone=(self)
/privacy/
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/404.html
  Cache-Control: public, max-age=0, must-revalidate, no-transform
/spool-share.jpg
  ! Cross-Origin-Resource-Policy
  Cross-Origin-Resource-Policy: cross-origin
"""

if __name__ == "__main__":
    out = pathlib.Path(sys.argv[1])
    (out / "record").mkdir(parents=True)
    (out / "privacy").mkdir()
    files = {"landing.html": "index.html", "record.html": "record/index.html",
             **{name: name for name in SITE if not name.endswith(".mp3")},
             **{name: f"record/{name}" for name in JOURNAL},
             "privacy.html": "privacy/index.html"}
    for name, place in files.items():
        shutil.copyfile(ROOT / "public" / name, out / place)
    (out / "_headers").write_text(HEADERS)
    print(len(files), "files")
