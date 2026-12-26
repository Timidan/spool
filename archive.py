"""Box is the only publication authority. The desk never moves or deletes files."""
import asyncio
import datetime as dt
import hashlib
import json
import re
import time
from pathlib import Path
from zoneinfo import ZoneInfo

import budget
import erase
import providers
import store as s

ZONE = ZoneInfo("Africa/Lagos")
TYPES = {".m4a": "audio/mp4", ".mp4": "audio/mp4", ".mp3": "audio/mpeg",
         ".wav": "audio/wav", ".webm": "audio/webm", ".ogg": "audio/ogg",
         ".flac": "audio/flac", ".aac": "audio/aac"}


def recorded(name):
    # Owner-confirmed Lagos time, never Box upload time.
    match = re.match(r"^(\d{4})-?(\d\d)-?(\d\d)[ _T-](\d\d)[:-]?(\d\d)(?:[:-]?(\d\d))?(?=[ _.-])", name)
    if match:
        try:
            return dt.datetime(*(int(part or 0) for part in match.groups()), tzinfo=ZONE).timestamp()
        except ValueError:
            pass
    return None


def _original(name, item):
    return name in ("Inbox", "Archive") and Path(item["name"]).suffix.lower() in TYPES


def _suppress_observed(con, observations):
    """On an incomplete scan only direct evidence can revoke access."""
    for name, item in observations:
        memo = con.execute("SELECT id,version FROM memos WHERE active AND box=?", (item["id"],)).fetchone()
        if memo and (not _original(name, item) or item["file_version"]["id"] != memo["version"]):
            s.withdraw(con, memo["id"])
        for row in con.execute("SELECT * FROM episodes WHERE status='published' AND draft=?",
                               (item["id"],)).fetchall():
            if name != "Published" or not s.match(item, row):
                con.execute("UPDATE episodes SET status='unpublished' WHERE id=?", (row["id"],))
    s.purge_revoked(con)


async def sync():
    with s.lock("sync"):
        observed = []
        with s.db(write=True) as con:
            s.put(con, "syncing", True)
        try:
            async with asyncio.timeout(55):
                folders = await providers.folders()
                with s.db() as con:
                    expected = s.get(con, "folders", {})
                    if any(folders.get(k) != v for k, v in expected.items()):
                        raise s.DeskError("Box folders changed. Review before syncing.")
                files = {}
                for name in ("Published", "Drafts", "Inbox", "Archive"):
                    if name in folders:
                        try:
                            items = await providers.list_files(folders[name])
                        except BaseException as exc:
                            observed.extend((name, item) for item in getattr(exc, "partial_files", ()))
                            raise
                        observed.extend((name, item) for item in items)
                        for item in items:
                            if item["id"] in files:
                                raise s.DeskError("Box changed during sync. Try again.")
                            files[item["id"]] = (name, item)
                published = {key: f for key, (name, f) in files.items() if name == "Published"}
                originals = {key: f for key, (name, f) in files.items() if _original(name, f)}
                now = time.time()
                with s.db(write=True) as con:
                    for row in con.execute("SELECT * FROM memos WHERE active=1").fetchall():
                        item = originals.get(row["box"])
                        if not item or item["file_version"]["id"] != row["version"]:
                            s.withdraw(con, row["id"])
                    for item in originals.values():
                        con.execute("""INSERT INTO memos(id,box,version,filename,recorded,sample_id,live_id,
                            schedule_id,ask_id,first_seen) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(box,version) DO UPDATE SET
                            active=1,filename=excluded.filename, recorded=excluded.recorded
                            WHERE NOT memos.suspended""",
                            (s.uid(), item["id"], item["file_version"]["id"], item["name"],
                             recorded(item["name"]), s.uid(), s.uid(), s.uid(), s.uid(), now))
                    s.purge_revoked(con)
                    changes = s.sync_publications(con, published, now)
                    erase.compare(con, files)
                    s.put(con, "folders", folders)
                    s.put(con, "synced", now)
                    s.put(con, "sync_error", False)
                    s.put(con, "syncing", False)
                return changes, originals
        except BaseException:
            with s.db(write=True) as con:
                _suppress_observed(con, observed)
                s.put(con, "sync_error", True)
                s.put(con, "syncing", False)
            raise


def _delivery_check(con, episode):
    s.require_synced(con)
    if not con.execute("SELECT 1 FROM episodes WHERE id=? AND status='draft' AND draft IS NULL",
                       (episode["id"],)).fetchone():
        raise s.DeskError("This edit is no longer awaiting upload.", 409)
    meta = json.loads(episode["metadata"])
    scope = set(json.loads(episode["sources"])) | set(meta.get("private_scope", ()))
    s.sources_active(con, scope)
    if episode["origin"] == "scheduled" or meta.get("private_schedule"):
        grants = meta.get("private_schedule", {})
        if not scope.issubset(grants) or not all(con.execute(
                "SELECT 1 FROM memos WHERE active AND schedule_ok AND id=? AND schedule_id=?",
                (memo, grant)).fetchone() for memo, grant in grants.items()):
            raise s.DeskError("Schedule permission changed. Review the pending draft.", 409)


async def deliver(episode):
    if episode["status"] == "suspended":
        raise s.DeskError("This edit is suspended.", 409)
    if episode["draft"]:
        return

    def authorized():
        with s.db() as con:
            _delivery_check(con, episode)

    with budget.guard(authorized):
        await _transfer(episode)


async def _transfer(episode):
    with s.db() as con:
        _delivery_check(con, episode)
        folders = s.get(con, "folders")
    matches = []
    for folder in ("Drafts", "Published"):
        matches.extend(item for item in await providers.list_files(folders[folder])
                       if item["name"] == episode["filename"])
    with s.db() as con:
        _delivery_check(con, episode)
    if matches:
        if len(matches) != 1:
            raise s.DeskError("Ambiguous upload. Check Box.", 409)
        file = matches[0]
        # A copy in Published cannot establish the original draft ID.
        if file["parent"]["id"] != folders["Drafts"]:
            raise s.DeskError("Return the unconfirmed upload to Drafts for review.", 409)
        audio = await providers.download(file)
        if hashlib.sha256(audio).hexdigest() != episode["digest"]:
            raise s.DeskError("Unexpected file with this draft name.", 409)
    else:
        file = await providers.upload(folders["Drafts"], episode["filename"], s.media(episode))
    with s.db(write=True) as con:
        _delivery_check(con, episode)
        con.execute("UPDATE episodes SET draft=?,version=? WHERE id=? AND draft IS NULL",
                    (file["id"], file["file_version"]["id"], episode["id"]))
