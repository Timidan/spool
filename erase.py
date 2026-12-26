"""Private, scoped erasure. Never changes Box or deletes a whole index."""
import argparse
import asyncio
import getpass
import hashlib
import json
import os
import secrets

import providers
import store as s


def plan(con, ids):
    ids = set(ids)
    memos = [dict(row) for row in con.execute(
        "SELECT id,box,version,path,digest FROM memos ORDER BY id") if row["id"] in ids]
    if not ids or len(memos) != len(ids):
        raise s.DeskError("Choose known desk memo IDs.", 400)
    episodes, previews = [], []
    for row in con.execute("SELECT * FROM episodes ORDER BY id"):
        scope = set(json.loads(row["sources"])) | set(json.loads(row["metadata"]).get("private_scope", []))
        if ids & scope:
            episodes.append({k: row[k] for k in ("id", "draft", "version", "checksum", "digest", "path")})
    for key, value in con.execute("SELECT key,value FROM kv_state WHERE key GLOB 'sample:*' ORDER BY key"):
        record = json.loads(value)
        if ids.intersection(record["grants"]) or ids.intersection(record["metadata"].get("private_scope", [])):
            previews.append({"key": key, "path": record["path"], "digest": record["digest"]})
    # Include uncertain upserts. A lost acknowledgement can leave indexed=0.
    sentences = [key for key, memo in con.execute("SELECT id,memo FROM utterances ORDER BY id") if memo in ids]
    result = {"memos": memos, "episodes": episodes, "previews": previews, "sentences": sentences}
    result["plan"] = hashlib.sha256(json.dumps(result, sort_keys=True).encode()).hexdigest()
    return result


def suspend(con, ids, digest):
    if s.get(con, "erasure"):
        raise s.DeskError("An erasure is already pending. Check status.", 409)
    request = plan(con, ids)
    if request["plan"] != digest:
        raise s.DeskError("Scope changed. Review a new plan.", 409)
    for memo in request["memos"]:
        s.withdraw(con, memo["id"])
        con.execute("UPDATE memos SET suspended=1 WHERE id=?", (memo["id"],))
    for ep in request["episodes"]:
        con.execute("UPDATE episodes SET status='suspended' WHERE id=?", (ep["id"],))
    for sample in request["previews"]:
        con.execute("UPDATE kv_state SET key='hold:'||key WHERE key=?", (sample["key"],))
    request.update(phase="suspended", box=None)
    s.put(con, "erasure", request)
    return request


def compare(con, files):
    """Only a complete post-suspension scan can clear the Box hold."""
    request = s.get(con, "erasure")
    if not request or request["phase"] != "suspended":
        return
    versions = {(m["box"], m["version"]) for m in request["memos"]}
    drafts = {ep["draft"] for ep in request["episodes"]}
    checksums = {ep["checksum"] for ep in request["episodes"]}
    result = {"originals": [], "published": [], "other_copies": []}
    for ident, (folder, item) in files.items():
        if (ident, item["file_version"]["id"]) in versions:
            result["originals"].append(ident)
        if ident in drafts or item["sha1"].lower() in checksums:
            result["published" if folder == "Published" else "other_copies"].append(ident)
    request["box"] = result
    s.put(con, "erasure", request)


async def apply(digest, confirmation):
    expected = os.getenv("SPOOL_ERASE_CODEWORD", "")
    if not expected.strip() or not secrets.compare_digest(confirmation.encode(), expected.encode()):
        raise s.DeskError("The owner's erasure codeword is required.", 403)
    with s.db(write=True) as con:
        request = s.get(con, "erasure")
        if not request or request["plan"] != digest:
            raise s.DeskError("Check the suspended plan.", 409)
        if request["phase"] == "suspended":
            s.require_synced(con)
            box = request["box"]
            if not box or box["originals"] or box["published"]:
                raise s.DeskError("Move originals and withdraw releases in Box, then sync.", 409)
            con.execute("PRAGMA secure_delete=ON")
            for memo in request["memos"]:
                con.execute("DELETE FROM utterances WHERE memo=?", (memo["id"],))
                con.execute("DELETE FROM memos WHERE id=? AND suspended", (memo["id"],))
            for ep in request["episodes"]:
                con.execute("DELETE FROM episodes WHERE id=? AND status='suspended'", (ep["id"],))
            for sample in request["previews"]:
                con.execute("DELETE FROM kv_state WHERE key=?", ("hold:" + sample["key"],))
            files = request["memos"] + request["episodes"] + request["previews"]
            for entry in files:
                s.retire_preview(con, entry)
            # Retain only opaque retry information across a crash or partial provider failure.
            request = {"phase": "cleanup", "plan": digest, "sentences": request["sentences"],
                       "paths": [r["path"] for r in files if r["path"]], "box": box}
            s.put(con, "erasure", request)
    with s.db() as con:
        if con.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] or any(
                (s.DATA / path).exists() for path in request["paths"]):
            raise s.DeskError("Desk cleanup incomplete. Check files and retry this plan.")
    if request["sentences"]:
        await providers.delete_sentences(request["sentences"])
    with s.db(write=True) as con:
        s.put(con, "verify:" + digest, {"sentences": request["sentences"],
                                       "synced": s.get(con, "synced"),
                                       "connector": os.getenv("SPOOL_PINECONE_CONNECTION_ID")})
        con.execute("DELETE FROM kv_state WHERE key='erasure'")
    return {"desk": "removed", "box_unchanged": request["box"],
            "pinecone": "verify after propagation" if request["sentences"] else "no sentence IDs",
            "next": "Sync again and verify the reviewed scope."}


async def verify(digest):
    key = "verify:" + digest
    with s.db() as con:
        record = s.get(con, key)
        if not record:
            raise s.DeskError("No pending verification for this plan.", 404)
        s.require_synced(con)
        if s.get(con, "synced") <= record["synced"]:
            raise s.DeskError("Sync Box again after cleanup.", 409)
    if record["sentences"]:
        if not record["connector"] or record["connector"] != os.getenv("SPOOL_PINECONE_CONNECTION_ID"):
            raise s.DeskError("Check the original Pinecone connection.", 409)
        await providers.verify_removal(record["sentences"])
    with s.db(write=True) as con:
        con.execute("DELETE FROM kv_state WHERE key=?", (key,))
    return {"remaining_document_ids": 0, "next": "Review any remaining copies in Box separately."}


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    for action in ("list", "plan", "suspend", "status", "apply", "verify"):
        sub = actions.add_parser(action)
        if action in ("plan", "suspend"):
            sub.add_argument("ids", nargs="+", help="Version-specific desk memo IDs")
        if action in ("suspend", "apply", "verify"):
            sub.add_argument("--plan", required=True, help="Reviewed SHA-256 plan identifier")
    args = parser.parse_args()
    if not (s.DATA / "spool.db").is_file():
        raise s.DeskError("Choose an existing desk with SPOOL_DATA.")
    if args.action in ("list", "plan", "status"):
        with s.db() as con:
            con.execute("BEGIN")
            if args.action == "list":
                return [dict(row) for row in con.execute(
                    "SELECT id,box,version,active FROM memos ORDER BY box,version")]
            if args.action == "plan":
                return plan(con, args.ids)
            return {**s.get(con, "erasure", {"phase": "none"}),
                    "pending_checks": [row[0][7:] for row in con.execute(
                        "SELECT key FROM kv_state WHERE key GLOB 'verify:*'")]}
    if args.action == "verify":
        return await verify(args.plan)
    if args.action == "apply":
        if not os.getenv("SPOOL_ERASE_CODEWORD", "").strip():
            raise s.DeskError("Set SPOOL_ERASE_CODEWORD privately for this operator session.", 403)
        confirmation = getpass.getpass("Owner erasure codeword: ")
    async with s.edit_lock(owner=True):
        with s.lock("sync"):
            if args.action == "apply":
                return await apply(args.plan, confirmation)
            with s.db(write=True) as con:
                return suspend(con, args.ids, args.plan)


if __name__ == "__main__":
    try:
        print(json.dumps(asyncio.run(main()), indent=2))
    except (s.DeskError, providers.ProviderError) as exc:
        raise SystemExit(str(exc)) from None
