"""Small SQLite state. Recordings are never written here."""
import json
import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path

DATA = Path(os.environ.get("SPOOL_DATA", "data"))
ORIGIN = os.getenv("SPOOL_PUBLIC_ORIGIN", "http://localhost:8080").rstrip("/")


class DeskError(RuntimeError):
    def __init__(self, message, status=503):
        super().__init__(message)
        self.status = status


def init():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    with db() as con:
        con.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS demo_runs (
          id TEXT PRIMARY KEY, kind TEXT, started REAL, outcome TEXT, elapsed_ms INTEGER
        );
        CREATE INDEX IF NOT EXISTS runs_by_kind_time ON demo_runs(kind, started);
        CREATE TABLE IF NOT EXISTS kv_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)


@contextmanager
def db(*, write=False, name="spool.db"):
    con = sqlite3.connect(DATA / name, timeout=3)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    con.execute("PRAGMA secure_delete=ON")
    try:
        with con:
            if write:
                con.execute("BEGIN IMMEDIATE")
            yield con
    finally:
        con.close()


def uid():
    return secrets.token_hex(16)


def put(con, key, value):
    con.execute("INSERT OR REPLACE INTO kv_state VALUES (?, ?)", (key, json.dumps(value)))


def get(con, key, default=None):
    row = con.execute("SELECT value FROM kv_state WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else default
