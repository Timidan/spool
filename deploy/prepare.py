#!/usr/bin/env python3
"""Build separate Spool installation trees in a new local directory."""
import argparse
import hashlib
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHARED = ("requirements.txt", "cut_client.py", "deploy/start")
FILES = {
    "cutter": (*SHARED, "cutter.py"),
    "desk": (
        *SHARED, "requirements-desk.txt", "budget.py", "captions.py", "editor.py", "jobs.py", "listener.py", "night.py", "sample.json",
        "providers.py", "redaction.py", "store.py", "vault.py", "visitor.py", "weave.py",
        "public/landing.html", "public/landing.css", "public/landing.js", "public/spool.svg",
        "public/privacy.html", "public/404.html", "public/spool-share.jpg",
        "public/surface.css", "public/surface.js", "public/stage.css", "public/coast.js", "public/thread.js", "public/night.js",
        "public/onest.woff2", "public/Onest-OFL.txt", "public/poltawski.woff2", "public/Poltawski-OFL.txt",
        "public/daylight.webp", "public/evening.webp", "public/sunlight.webp", "public/twilight.webp",
        "public/shore.webp", "public/moonbay.webp", "public/cloud.webp", "public/balloon.webp",
        "public/daylight-map.png", "public/sunlight-map.png", "public/shore-map.png",
        "public/note-1.mp3", "public/note-2.mp3", "public/note-3.mp3", "public/note-4.mp3", "public/note-5.mp3", "public/example.mp3",
        "public/record.html", "public/record.css", "public/record.js", "public/device.js", "public/capture.js",
        "public/backup.js", "public/captions.js", "public/words.js", "public/story.js",
        "public/worker.js", "public/app.webmanifest", "public/icon-192.png", "public/icon-512.png",
    ),
}


def prepare(dest):
    for names in FILES.values():
        for name in names:
            source = ROOT / name
            if not source.is_file() or source.resolve() != source:
                raise SystemExit(f"Missing or linked source file: {name}")
    dest.mkdir(mode=0o700, exist_ok=False)
    for role, names in FILES.items():
        base = dest / role / "app"
        hashes = []
        for name in names:
            path = base / ("start" if name == "deploy/start" else name)
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, path)
            path.chmod(0o700 if path.name == "start" else 0o600)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            hashes.append(f"{digest}  {path.relative_to(base)}\n")
        manifest = base / "SHA256SUMS"
        manifest.write_text("".join(hashes), encoding="ascii")
        print(role, hashlib.sha256(manifest.read_bytes()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="new directory, never merged or overwritten")
    prepare(parser.parse_args().destination)
