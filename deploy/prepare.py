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
        *SHARED, "archive.py", "budget.py", "editor.py", "erase.py", "jobs.py",
        "listener.py", "owner.py", "providers.py", "redaction.py", "store.py", "visitor.py", "weave.py",
        "spool.svg", "public/index.html", "public/Onest-OFL.txt", "public/onest.woff2",
        "public/landing.html", "public/landing.css", "public/landing.js", "public/example.mp3",
        "public/daylight.webp", "public/evening.webp", "public/balloon.webp",
        "public/coast.js", "public/thread.js", "public/stage.css", "public/cloud.webp",
        "public/sunlight.webp", "public/twilight.webp",
        "public/Poltawski-OFL.txt", "public/poltawski.woff2",
        "public/daylight-map.png", "public/sunlight-map.png", "public/shore-map.png",
        "public/note-1.mp3", "public/note-2.mp3", "public/note-3.mp3",
        "public/player.css", "public/player.js", "public/reels.js", "public/surface.css",
        "public/record.html", "public/record.css", "public/record.js", "public/device.js",
        "public/captions.js", "public/words.js", "public/story.js",
        "public/shore.webp", "public/moonbay.webp",
        "public/worker.js", "public/app.webmanifest", "public/icon-192.png", "public/icon-512.png",
        "public/surface.js", "studio/index.html", "studio/rehearsal.html", "studio/capture.js",
        "studio/rehearsal.js", "studio/studio.css", "studio/studio.js", "studio/transport.css",
        "studio/transport.js",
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
