"""Private desk state. Only a complete Box comparison may publish an episode."""
import asyncio
import fcntl
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import ExitStack, asynccontextmanager, contextmanager, suppress
from pathlib import Path

DATA = Path(os.environ.get("SPOOL_DATA", "data"))
FRESH_FOR = 65 * 60
OWNER_WAIT = 12


class DeskError(RuntimeError):
    def __init__(self, message, status=503):
        super().__init__(message)
        self.status = status


def init():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    with db() as con:
        con.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS memos (
          id TEXT PRIMARY KEY, version TEXT NOT NULL, box TEXT NOT NULL, filename TEXT NOT NULL,
          recorded REAL, active INTEGER DEFAULT 1, sample_id TEXT NOT NULL, demo_sample INTEGER DEFAULT 0,
          path TEXT, digest TEXT, words TEXT, ingested REAL, UNIQUE(box, version)
        );
        CREATE TABLE IF NOT EXISTS utterances (
          id TEXT PRIMARY KEY, memo TEXT REFERENCES memos(id), ordinal INTEGER,
          first INTEGER, last INTEGER, text TEXT, indexed INTEGER DEFAULT 0, UNIQUE(memo, ordinal)
        );
        CREATE TABLE IF NOT EXISTS episodes (
          id TEXT PRIMARY KEY, job TEXT UNIQUE NOT NULL, kind TEXT, origin TEXT, created REAL,
          filename TEXT, path TEXT, digest TEXT, checksum TEXT, size INTEGER, sources TEXT,
          metadata TEXT, draft TEXT, version TEXT, status TEXT DEFAULT 'draft', published REAL
        );
        CREATE TABLE IF NOT EXISTS demo_runs (
          id TEXT PRIMARY KEY, kind TEXT, started REAL, outcome TEXT, elapsed_ms INTEGER
        );
        CREATE TABLE IF NOT EXISTS kv_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)
        # Studio and the public player can start against the same older desk.
        con.execute("BEGIN IMMEDIATE")
        columns = {row["name"] for row in con.execute("PRAGMA table_info(memos)")}
        for name, definition in (("duration", "REAL"), ("ingest_status", "TEXT"), ("first_seen", "REAL"),
                                 ("schedule_ok", "INTEGER DEFAULT 0"), ("live_ok", "INTEGER DEFAULT 0"),
                                 ("live_id", "TEXT"), ("schedule_id", "TEXT"),
                                 ("ask_ok", "INTEGER DEFAULT 0"), ("ask_id", "TEXT"),
                                 ("analysis", "TEXT"),
                                 ("suspended", "INTEGER DEFAULT 0")):
            if name not in columns:
                con.execute(f"ALTER TABLE memos ADD COLUMN {name} {definition}")
        con.execute("UPDATE memos SET live_id=lower(hex(randomblob(16))) WHERE live_id IS NULL")
        con.execute("UPDATE memos SET schedule_id=lower(hex(randomblob(16))) WHERE schedule_id IS NULL")
        con.execute("UPDATE memos SET ask_id=lower(hex(randomblob(16))) WHERE ask_id IS NULL")
        if get(con, "schema") == 2:
            # The new notice adds measured speech cues to the model input.
            con.execute("""UPDATE memos SET schedule_ok=0,live_ok=0,
                        live_id=lower(hex(randomblob(16))),schedule_id=lower(hex(randomblob(16)))""")
        put(con, "schema", 3)
    # A crashed writer may have stopped between publishing a file and its row.
    with suppress(DeskError), lock("weave"), db(write=True) as con:
        _cleanup(con, "staged:")


@contextmanager
def db(*, write=False):
    con = sqlite3.connect(DATA / "spool.db", timeout=3)
    con.row_factory = sqlite3.Row
    try:
        with con:
            if write:
                con.execute("BEGIN IMMEDIATE")
            yield con
        if write:
            # A rollback must never remove the previous, still-approved preview.
            with con:
                _cleanup(con, "retired:")
    finally:
        con.close()


@contextmanager
def lock(name):
    with (DATA / (name + ".lock")).open("a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise DeskError("Desk busy. Try again shortly.", 429) from None
        yield


@asynccontextmanager
async def edit_lock(owner=False):
    # Hold admission while an owner waits for a running visitor. Subsequent
    # requests cannot jump the queue, and visitors never wait with audio.
    with ExitStack() as held:
        with lock("admission"):
            deadline = time.monotonic() + OWNER_WAIT
            while True:
                try:
                    held.enter_context(lock("weave"))
                    break
                except DeskError:
                    if not owner or time.monotonic() >= deadline:
                        raise
                    await asyncio.sleep(.1)
        try:
            yield
        finally:
            if owner:
                with db(write=True) as con:
                    _cleanup(con, "staged:")


def uid():
    return secrets.token_hex(16)


def put(con, key, value):
    con.execute("INSERT OR REPLACE INTO kv_state VALUES (?, ?)", (key, json.dumps(value)))


def get(con, key, default=None):
    row = con.execute("SELECT value FROM kv_state WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else default


def require_fresh(con):
    age = time.time() - get(con, "synced", 0)
    if not 0 <= age < FRESH_FOR:
        raise DeskError("Waiting for Box sync.")


def require_synced(con):
    require_fresh(con)
    if get(con, "sync_error") or get(con, "syncing"):
        raise DeskError("Complete a Box sync before editing.")


def save(name, content):
    path = DATA / name
    temp = DATA / (name + ".part")
    # Only owner edits save media. The exclusive edit lock sweeps unfinished
    # saves, including a previous interrupted run, after references commit.
    with db(write=True) as con:
        put(con, "staged:" + name, True)
    try:
        with temp.open("xb") as out:
            out.write(content)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    return name


def media(row):
    content = (DATA / row["path"]).read_bytes()
    if hashlib.sha256(content).hexdigest() != row["digest"]:
        raise DeskError("Stored recording changed.")
    return content


def match(file, episode):
    return (file["id"] == episode["draft"] and file["file_version"]["id"] == episode["version"]
            and file["size"] == episode["size"] and file["sha1"].lower() == episode["checksum"])


def sync_publications(con, published, now):
    changes = {"published": [], "unpublished": []}
    for row in con.execute("SELECT * FROM episodes WHERE draft IS NOT NULL AND status!='suspended'").fetchall():
        file = published.get(row["draft"])
        visible = file is not None and match(file, row)
        if visible == (row["status"] == "published"):
            continue
        status = "published" if visible else "unpublished"
        changes[status].append(row["id"])
        con.execute("UPDATE episodes SET status=?, published=coalesce(published,?) WHERE id=?",
                    (status, now if visible else None, row["id"]))
    return changes


def sources_active(con, ids):
    if not ids:
        raise DeskError("No sources available.", 422)
    for source_id in ids:
        if not con.execute("SELECT 1 FROM memos WHERE id=? AND active=1", (source_id,)).fetchone():
            raise DeskError("Recording withdrawn or replaced. Sync again.", 409)


def sample_valid(con, record):
    # Read every grant from one snapshot, including opt-outs in this transaction.
    allowed = dict(con.execute("SELECT id,sample_id FROM memos WHERE active AND demo_sample"))
    return bool(record.get("grants")) and all(
        grant and allowed.get(memo) == grant for memo, grant in record["grants"].items())


def withdraw(con, memo):
    con.execute("""UPDATE memos SET active=0,demo_sample=0,sample_id=?,live_ok=0,live_id=?,
                   ask_ok=0,ask_id=?,schedule_ok=0,schedule_id=? WHERE id=? AND active=1""",
                (uid(), uid(), uid(), uid(), memo))


def retire_preview(con, record):
    if record and record.get("path"):
        put(con, "retired:" + record["path"], True)


def _cleanup(con, prefix):
    keys = con.execute("SELECT key FROM kv_state WHERE key GLOB ?", (prefix + "*",)).fetchall()
    if not keys:
        return
    used = {row[0] for row in con.execute("SELECT path FROM memos UNION SELECT path FROM episodes")}
    used.update(json.loads(row[0]).get("path") for row in con.execute(
        "SELECT value FROM kv_state WHERE key GLOB 'sample:*' OR key GLOB 'hold:*'"))
    for (key,) in keys:
        name = key[len(prefix):]
        if re.fullmatch(r"[a-f0-9]{32}\.(mp3|audio)", name):
            try:
                if prefix == "staged:":
                    (DATA / (name + ".part")).unlink(missing_ok=True)
                if name not in used:
                    (DATA / name).unlink(missing_ok=True)
            except OSError:
                continue  # Keep a durable retry marker.
        con.execute("DELETE FROM kv_state WHERE key=?", (key,))


def purge_revoked(con):
    for key, value in con.execute("SELECT key,value FROM kv_state WHERE key LIKE 'sample:%'").fetchall():
        record = json.loads(value)
        if not sample_valid(con, record):
            retire_preview(con, record)
            con.execute("DELETE FROM kv_state WHERE key=?", (key,))
