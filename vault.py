"""Backup for anyone who asks. A passkey opens it, and every note is locked with a key of its own.

The sound goes to Box locked. The words, names and keys stay in this database, locked too. Pinecone gets masked
sentences to compare and hands back only IDs. Deleting a note destroys its key first, so what is left in Box
can't be opened, and then clears the leftovers.
"""
import asyncio
import base64
import hashlib
import json
import math
import os
import re
import secrets
import sqlite3
import sys
import time
from collections import defaultdict
from contextlib import AsyncExitStack, asynccontextmanager, contextmanager
from urllib.parse import urlsplit

import webauthn
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

import budget
import cut_client
import providers
import store as s
import visitor
import weave

NOTICE = "backup-v1"
SESSION, TRY = "__Host-spool", "__Host-spool-try"
STAY, WAIT = 30 * 86400, 300
NOTES, SPACE = 100, 200_000_000                                    # for one account
READS, SEARCHES = 30, 100                                          # for one account, per day
JOINS, DAY_SPACE, ALL_SPACE = 100, 400_000_000, 8_000_000_000      # for everyone: per day, per day, ever
SPARE = .5   # of a day's credit, left for stories and captions
AUDIO, META, LONGEST = 12_000_000, 64_000, 90
# ponytail: a fixed bar, measured with made-up notes on the real index. Whole notes compared far better than single sentences.
CLOSE = .25

router = APIRouter()
_busy, _vault_key = set(), None
_locks = defaultdict(asyncio.Lock)
_uploads, _downloads, _reader, _sweeper = asyncio.Semaphore(4), asyncio.Semaphore(4), asyncio.Lock(), asyncio.Lock()
_tasks = set()
_holds, _lease = 0, asyncio.Lock()


@asynccontextmanager
async def awake():
    """Work that goes on after its request has ended. Without a request open, Fly puts the Sprite to sleep in 30 seconds."""
    global _holds

    async def ask(*what):
        async with _lease:
            try:
                sprite = await asyncio.create_subprocess_exec(
                    "/.sprite/bin/sprite-env", "keep-awake", *what, env={},
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
                await asyncio.wait_for(sprite.wait(), 5)
            except (OSError, TimeoutError):
                pass   # not on a Sprite, or it didn't answer: the work goes on as before
    _holds += 1
    try:
        await ask("--for", "20m")   # each lease replaces the last, and one night takes at most 15 minutes
        yield
    finally:
        _holds -= 1
        if not _holds:
            await ask("--release")


def init():
    global _vault_key
    with _db() as con:
        con.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, notice TEXT NOT NULL, created REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS passkeys (
          id BLOB PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
          key BLOB NOT NULL, uses INTEGER NOT NULL, created REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token BLOB PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, expires REAL NOT NULL
        );
        -- A passkey step someone has begun. Kept here because the Sprite may fall asleep while they look at the prompt.
        CREATE TABLE IF NOT EXISTS tries (
          token BLOB PRIMARY KEY, kind TEXT NOT NULL, challenge BLOB NOT NULL, account TEXT NOT NULL, expires REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS notes (
          ref TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES accounts, id TEXT NOT NULL,
          key BLOB NOT NULL, meta BLOB NOT NULL, box TEXT NOT NULL, bytes INTEGER NOT NULL, created REAL NOT NULL,
          read TEXT, words BLOB, passages TEXT NOT NULL DEFAULT '[]', indexed INTEGER NOT NULL DEFAULT 0,
          UNIQUE (account, id)
        );
        -- Leftovers of deleted notes: where they are, with nothing that says whose they were or opens them.
        CREATE TABLE IF NOT EXISTS gone (ref TEXT PRIMARY KEY, box TEXT NOT NULL, passages TEXT NOT NULL);
        -- People who asked Spool to listen back at night, and what it remembers of the nights before.
        CREATE TABLE IF NOT EXISTS nightly (
          account TEXT PRIMARY KEY REFERENCES accounts ON DELETE CASCADE, notice TEXT NOT NULL,
          zone INTEGER NOT NULL, seen REAL NOT NULL, night TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS nights (
          id TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES nightly ON DELETE CASCADE, started REAL NOT NULL,
          outcome TEXT NOT NULL, morning TEXT, story TEXT, sources TEXT NOT NULL DEFAULT '[]', sealed BLOB
        );
        -- What was used up, which deleting never gives back. An empty day means ever.
        CREATE TABLE IF NOT EXISTS used (day TEXT, what TEXT, amount INTEGER NOT NULL, PRIMARY KEY (day, what));
        CREATE TABLE IF NOT EXISTS lock (one INTEGER PRIMARY KEY CHECK (one = 1), sealed BLOB NOT NULL);
        """)
    with _db(write=True) as con:
        _vault_key = _fitting(con)
    _later(sweep())


@contextmanager
def _db(*, write=False):
    with s.db(write=write, name="vault.db") as con:
        yield con


def _later(work):
    try:
        task = asyncio.get_running_loop().create_task(work)
    except RuntimeError:  # no server is running
        return work.close()
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


def _fitting(con):
    """The key this backup was started with. With any other one, backup stays paused."""
    try:
        key = base64.b64decode(os.getenv("SPOOL_VAULT_KEY", ""), validate=True)
    except ValueError:
        return None
    if len(key) != 32:
        return None
    lock = con.execute("SELECT sealed FROM lock").fetchone()
    note = con.execute("SELECT * FROM notes LIMIT 1").fetchone()
    try:
        if lock:
            _open(key, lock["sealed"], "lock")
        elif note:
            _open(key, note["key"], f"key:{note['account']}:{note['ref']}")
    except InvalidTag:
        print("SPOOL_VAULT_KEY doesn't open the notes that are here. Backup stays paused.", file=sys.stderr)
        return None
    if not lock:
        con.execute("INSERT INTO lock VALUES (1,?)", (_seal(key, b"spool", "lock"),))
    return key


def _used(con, what, *, ever=False):
    return con.execute("SELECT coalesce(sum(amount),0) FROM used WHERE day=? AND what=?",
                       ("" if ever else time.strftime("%F", time.gmtime()), what)).fetchone()[0]


def _use(con, what, amount=1, *, ever=False):
    today = time.strftime("%F", time.gmtime())
    con.execute("DELETE FROM used WHERE day NOT IN ('',?)", (today,))
    con.execute("INSERT INTO used VALUES (?,?,?) ON CONFLICT DO UPDATE SET amount=amount+excluded.amount",
                ("" if ever else today, what, amount))


@asynccontextmanager
async def _turn(account):
    """One note at a time each way for one backup, so nobody can fill the memory alone."""
    if account in _busy:
        raise HTTPException(429, "Another device is using this backup.", headers={"Retry-After": "3"})
    _busy.add(account)
    try:
        yield
    finally:
        _busy.discard(account)


def enabled():
    return (os.getenv("SPOOL_BACKUP_APPROVED") == "1" and visitor.cleared() and _vault_key is not None
            and all(os.getenv(f"SPOOL_{name}_CONNECTION_ID") for name in ("BOX", "PINECONE", "DEEPGRAM")))


# ---- locks

def _seal(key, data, label):
    nonce = os.urandom(12)
    return nonce + AESGCM(key).encrypt(nonce, data, label.encode())


def _open(key, data, label):
    return AESGCM(key).decrypt(data[:12], data[12:], label.encode())


def _key(row):
    if not _vault_key:
        raise HTTPException(503, "Backup is paused. Your notes are safe on this device.")
    return _open(_vault_key, row["key"], f"key:{row['account']}:{row['ref']}")


# ---- passkeys

def _site():
    return urlsplit(s.ORIGIN).hostname


def _cookie(response, name, value, age):
    response.set_cookie(name, value, max_age=age, path="/", secure=True, httponly=True, samesite="strict")


def _begin(response, kind, options, account):
    token, now = secrets.token_urlsafe(32), time.time()
    with _db(write=True) as con:
        con.execute("DELETE FROM tries WHERE expires<=?", (now,))
        if con.execute("SELECT count(*) FROM tries").fetchone()[0] >= 1000:
            raise HTTPException(429, "Try again shortly.", headers={"Retry-After": "60"})
        con.execute("INSERT INTO tries VALUES (?,?,?,?,?)", (hashlib.sha256(token.encode()).digest(), kind,
                    options.challenge, json.dumps(account), now + WAIT))
    _cookie(response, TRY, token, WAIT)
    return json.loads(webauthn.options_to_json(options))


def _finish(request, kind):
    """A challenge works once, for the browser and the step it was made for."""
    with _db(write=True) as con:
        found = con.execute("DELETE FROM tries WHERE token=? RETURNING *",
                            (hashlib.sha256(request.cookies.get(TRY, "").encode()).digest(),)).fetchall()
    if not found or found[0]["kind"] != kind or found[0]["expires"] <= time.time():
        raise HTTPException(400, "That took too long. Try again.")
    return found[0]["challenge"], json.loads(found[0]["account"])


async def _json(request, limit=16_384):
    body = bytearray()
    async for part in request.stream():
        if len(body) + len(part) > limit:
            raise HTTPException(413, "Too large.")
        body.extend(part)
    try:
        value = json.loads(body)
        if not isinstance(value, dict):
            raise ValueError()
        return value
    except (ValueError, RecursionError):
        raise HTTPException(400, "Invalid request.") from None


def _whose(request):
    token = request.cookies.get(SESSION)
    if not token:
        return None
    with _db() as con:
        row = con.execute("SELECT account FROM sessions WHERE token=? AND expires>?",
                          (hashlib.sha256(token.encode()).digest(), time.time())).fetchone()
    return row and row["account"]


def signed(request: Request):
    if not (account := _whose(request)):
        raise HTTPException(401, "Open your backup with your passkey.")
    # A tab that still shows another backup can't change this one.
    if request.headers.get("x-spool-account", account) != account:
        raise HTTPException(409, "Another backup was opened in this browser. Try again.")
    return account


def _enter(con, response, account):
    token, now = secrets.token_urlsafe(32), time.time()
    con.execute("DELETE FROM sessions WHERE expires<=?", (now,))
    con.execute("INSERT INTO sessions VALUES (?,?,?)", (hashlib.sha256(token.encode()).digest(), account, now + STAY))
    _cookie(response, SESSION, token, STAY)
    response.delete_cookie(TRY, path="/", secure=True, httponly=True, samesite="strict")


def _ready():
    if not enabled():
        raise HTTPException(503, "Backup is paused. Your notes are safe on this device.")


@router.post("/api/account/new")
async def new_passkey(request: Request, response: Response):
    """A new backup, or another passkey for the one that is open."""
    _ready()
    visitor.throttle(visitor.peer(request), "account")
    if (await _json(request)).get("notice") != NOTICE:
        raise HTTPException(400, "Read the current backup notice first.")
    # Adding to a backup names it. Without a name this is always a new one, whatever another tab has open.
    account, held = signed(request) if "x-spool-account" in request.headers else None, []
    with _db() as con:
        if account:
            held = [row["id"] for row in con.execute("SELECT id FROM passkeys WHERE account=?", (account,))]
        elif _used(con, "joins") >= JOINS:
            raise HTTPException(503, "Backup is full for today. Your notes are safe on this device.")
    if len(held) >= 10:
        raise HTTPException(422, "This backup already has ten passkeys.")
    options = webauthn.generate_registration_options(
        rp_id=_site(), rp_name="Spool", user_id=bytes.fromhex(account or s.uid()),
        user_name=time.strftime("Spool notes, %d %b %Y"), user_display_name="Spool notes",
        exclude_credentials=[PublicKeyCredentialDescriptor(id=ident) for ident in held],
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED, user_verification=UserVerificationRequirement.REQUIRED))
    return _begin(response, "new", options, (options.user.id.hex(), bool(account)))


@router.post("/api/account/new/done")
async def keep_passkey(request: Request, response: Response):
    challenge, (account, known) = _finish(request, "new")
    if known and _whose(request) != account:
        raise HTTPException(401, "Open your backup with your passkey.")
    try:
        made = webauthn.verify_registration_response(
            credential=await _json(request), expected_challenge=challenge, expected_rp_id=_site(),
            expected_origin=s.ORIGIN, require_user_verification=True)
    except (WebAuthnException, ValueError, KeyError, TypeError):
        raise HTTPException(400, "That passkey didn’t work. Try again.") from None
    now = time.time()
    with _db(write=True) as con:
        if not known:
            if _used(con, "joins") >= JOINS:
                raise HTTPException(503, "Backup is full for today. Your notes are safe on this device.")
            con.execute("INSERT INTO accounts VALUES (?,?,?)", (account, NOTICE, now))
            _use(con, "joins")
        elif con.execute("SELECT count(*) FROM passkeys WHERE account=?", (account,)).fetchone()[0] >= 10:
            raise HTTPException(422, "This backup already has ten passkeys.")
        try:
            con.execute("INSERT INTO passkeys VALUES (?,?,?,?,?)",
                        (made.credential_id, account, made.credential_public_key, made.sign_count, now))
        except sqlite3.IntegrityError:
            raise HTTPException(400, "That passkey is already in use.") from None
        if not known:
            _enter(con, response, account)
    return {"account": account}


@router.post("/api/account/open")
async def ask_passkey(request: Request, response: Response):
    visitor.throttle(visitor.peer(request), "account")
    return _begin(response, "open", webauthn.generate_authentication_options(
        rp_id=_site(), user_verification=UserVerificationRequirement.REQUIRED), None)


@router.post("/api/account/open/done")
async def open_passkey(request: Request, response: Response):
    challenge, _ = _finish(request, "open")
    credential = await _json(request)
    try:
        ident = webauthn.base64url_to_bytes(credential["rawId"])
        owner = webauthn.base64url_to_bytes(credential["response"]["userHandle"]).hex()
        with _db(write=True) as con:
            row = con.execute("SELECT * FROM passkeys WHERE id=? AND account=?", (ident, owner)).fetchone()
            if not row:
                raise HTTPException(404, "No backup uses that passkey.")
            seen = webauthn.verify_authentication_response(
                credential=credential, expected_challenge=challenge, expected_rp_id=_site(),
                expected_origin=s.ORIGIN, credential_public_key=row["key"],
                credential_current_sign_count=row["uses"], require_user_verification=True)
            con.execute("UPDATE passkeys SET uses=? WHERE id=?", (seen.new_sign_count, ident))
            _enter(con, response, row["account"])
    except (WebAuthnException, ValueError, KeyError, TypeError):
        raise HTTPException(400, "That passkey didn’t work. Try again.") from None
    return {"account": row["account"]}


@router.post("/api/account/close")
def close(request: Request, response: Response):
    with _db(write=True) as con:
        con.execute("DELETE FROM sessions WHERE token=?",
                    (hashlib.sha256(request.cookies.get(SESSION, "").encode()).digest(),))
    response.delete_cookie(SESSION, path="/", secure=True, httponly=True, samesite="strict")
    return {"open": False}


# ---- notes. Every query names the account that is signed in.

def _own(con, account, ident):
    row = con.execute("SELECT * FROM notes WHERE account=? AND id=?", (account, ident)).fetchone()
    if not row:
        raise HTTPException(404, "No such note in this backup.")
    return row


def _meta(raw):
    if len(raw) > META:
        raise HTTPException(413, "One note has too many words to back up.")
    try:
        if not isinstance(json.loads(raw.decode()), dict):
            raise ValueError()
    except (ValueError, RecursionError):
        raise HTTPException(400, "Invalid note.") from None
    return raw


@router.get("/api/backup")
def listing(request: Request):
    state = {"available": enabled(), "notice": NOTICE, "details": visitor.disclosures()}
    if not (account := _whose(request)) or not _vault_key:
        return {**state, "open": False}
    with _db() as con:
        rows = con.execute("SELECT * FROM notes WHERE account=? ORDER BY created", (account,)).fetchall()
        passkeys = con.execute("SELECT count(*) FROM passkeys WHERE account=?", (account,)).fetchone()[0]
    # The details go out as they came in. Taking a hundred of them apart costs far more memory than their text.
    notes = []
    for row in rows:
        try:
            meta = _open(_key(row), row["meta"], "meta:" + row["ref"]).decode()
        except InvalidTag:   # one damaged note doesn't close the others
            print("Damaged note", row["ref"], file=sys.stderr)
            continue
        notes.append('{"id":%s,"read":%s,"meta":%s}' % (json.dumps(row["id"]), json.dumps(row["read"]), meta))
    state = json.dumps({**state, "open": True, "account": account, "passkeys": passkeys})
    return Response(state[:-1] + ',"notes":[' + ",".join(notes) + "]}", media_type="application/json")


@router.put("/api/backup/{ident}")
async def keep(ident: str, request: Request, account: str = Depends(signed)):
    """Lock a note in memory and store it, or store new words and a new name for one that is there."""
    _ready()
    if not re.fullmatch(r"[0-9a-f-]{32,36}", ident):
        raise HTTPException(400, "Invalid note.")
    async with _turn(account), _uploads:
        body = bytearray()
        try:
            async with asyncio.timeout(90):
                async for part in request.stream():
                    if len(body) + len(part) > AUDIO + META + 4096:
                        raise HTTPException(413, "Notes can be up to 12 MB.")
                    body.extend(part)
        except TimeoutError:
            raise HTTPException(408, "That took too long. Spool will try again.") from None
        try:
            fields = cut_client.parts(request.headers.get("content-type", ""), bytes(body), 2)
            meta, audio = _meta(fields.pop("meta")), fields.pop("audio", None)
        except (KeyError, ValueError):
            raise HTTPException(400, "Invalid note.") from None
        del body
        async with _locks[account]:
            with _db(write=True) as con:
                row = con.execute("SELECT * FROM notes WHERE account=? AND id=?", (account, ident)).fetchone()
                if row:
                    con.execute("UPDATE notes SET meta=? WHERE ref=?", (_seal(_key(row), meta, "meta:" + row["ref"]), row["ref"]))
                    return {"read": row["read"]}
            if not audio:
                raise HTTPException(404, "No such note in this backup.")
            await _store(account, ident, meta, audio)
    return JSONResponse({"read": None}, status_code=201)


async def _store(account, ident, meta, audio, also=lambda con: None):
    """Lock a new note and keep it. `also` runs in the same step, and stops it by raising."""
    if len(audio) > AUDIO:
        raise HTTPException(413, "Notes can be up to 12 MB.")
    with _db() as con:
        count, held = con.execute("SELECT count(*), coalesce(sum(bytes),0) FROM notes WHERE account=?", (account,)).fetchone()
        sent, today, ever = (_used(con, "bytes:" + account), _used(con, "bytes"), _used(con, "bytes", ever=True))
    if count >= NOTES or held + len(audio) > SPACE:
        raise HTTPException(422, "Your backup is full. Delete a note you don’t need.")
    # Box keeps what was sent before, so a deleted note still takes up room there.
    if max(sent - SPACE, today - DAY_SPACE, ever - ALL_SPACE) + len(audio) > 0:
        raise HTTPException(422, "Backup is full for now. Your notes are safe on this device.")
    ref, key = s.uid(), os.urandom(32)
    # If this is cut off, Box is left with bytes whose key was never stored.
    box = await providers.upload(ref + ".spool", _seal(key, audio, "audio:" + ref))
    with _db(write=True) as con:
        also(con)
        con.execute("INSERT INTO notes (ref,account,id,key,meta,box,bytes,created) VALUES (?,?,?,?,?,?,?,?)",
                    (ref, account, ident, _seal(_vault_key, key, f"key:{account}:{ref}"),
                     _seal(key, meta, "meta:" + ref), json.dumps(box), len(audio), time.time()))
        for what, ever in (("bytes:" + account, False), ("bytes", False), ("bytes", True)):
            _use(con, what, len(audio), ever=ever)


async def _sound(row):
    return _open(_key(row), await providers.download(json.loads(row["box"])), "audio:" + row["ref"])


class Sound(Response):
    """A whole note in memory. Its place goes to the next one when it has been sent."""
    media_type = "application/octet-stream"   # never the type someone uploaded: this address also serves the app

    async def __call__(self, scope, receive, send):
        # In pieces, and let go here: a reader who stalls keeps only the piece they are on, not the whole note.
        body, self.body = memoryview(self.body), b""
        async with self.place, asyncio.timeout(90):
            await send({"type": "http.response.start", "status": self.status_code, "headers": self.raw_headers})
            for at in range(0, len(body), 65536):
                await send({"type": "http.response.body", "body": bytes(body[at:at + 65536]), "more_body": True})
            await send({"type": "http.response.body", "body": b""})


@router.get("/api/backup/{ident}/audio")
async def sound(ident: str, account: str = Depends(signed)):
    with _db() as con:
        row = _own(con, account, ident)
    async with AsyncExitStack() as place:
        await place.enter_async_context(_turn(account))
        await place.enter_async_context(_downloads)
        reply = Sound(await _sound(row), headers={"Content-Disposition": "attachment"})
        reply.place = place.pop_all()
    return reply


@router.post("/api/backup/{ident}/read")
async def read(ident: str, account: str = Depends(signed)):
    """Write down the words of a stored note, once. A paid step that failed is never tried again."""
    _ready()
    if _reader.locked():
        raise HTTPException(429, "Reading another note.", headers={"Retry-After": "5"})
    try:
        async with _reader, _locks[account], asyncio.timeout(80):
            with _db() as con:
                row = _own(con, account, ident)
                today = _used(con, "read:" + account)
            with s.db() as ledger:
                left = budget.left(ledger, "deepgram", SPARE)
            key = _key(row)
            meta = json.loads(_open(key, row["meta"], "meta:" + row["ref"]))
            if row["read"] == "done":
                return {"parts": json.loads(_open(key, row["words"], "words:" + row["ref"]))["parts"]}
            if row["read"] or meta.get("kind") != "take":
                return {"parts": None}
            if today >= READS or left < LONGEST + 2:
                raise HTTPException(429, "That’s enough for today.", headers={"Retry-After": "3600"})
            try:
                audio, info = await cut_client.normalize(await _sound(row))
                if info["duration_s"] > LONGEST + 1:
                    raise cut_client.CutError(422)
            except cut_client.CutError as error:
                if error.status_code != 422:
                    raise
                with _db(write=True) as con:   # silence, or a file nobody can decode
                    con.execute("UPDATE notes SET read='failed' WHERE ref=?", (row["ref"],))
                return {"parts": None}
            language = meta.get("language")
            language = language if language in providers.SPOKEN else "auto"
            with _db(write=True) as con, s.db(write=True) as ledger:
                budget.reserve_free(ledger, "deepgram", math.ceil(info["duration_s"] + .2), SPARE)
                con.execute("UPDATE notes SET read='failed' WHERE ref=?", (row["ref"],))
                _use(con, "read:" + account)
            with budget.usage("deepgram"):
                words = await providers.transcribe(audio, "audio/mpeg", language, duration_s=info["duration_s"])
            _, masked = weave.protected(words)
            parts = [{"start_s": words[a]["start"], "end_s": words[b]["end"], "text": text}
                     for a, b, text in weave.sentences(words)]
            text = [line for _, _, line in masked]
            with _db(write=True) as con:
                con.execute("UPDATE notes SET read='done', words=?, passages=? WHERE ref=?",
                            (_seal(key, json.dumps({"parts": parts, "masked": text}).encode(), "words:" + row["ref"]),
                             json.dumps([s.uid()] if text else []), row["ref"]))
            await _index(account)
            return {"parts": parts}
    except cut_client.CutError as error:
        if error.status_code == 429:
            raise HTTPException(429, "Busy.", headers={"Retry-After": "10"}) from None
        raise HTTPException(503, "This note couldn’t be read. It is still backed up.") from None
    except (providers.ProviderError, TimeoutError, s.DeskError):
        raise HTTPException(503, "This note couldn’t be read. It is still backed up.") from None


async def _index(account):
    """Give Pinecone the masked words of the notes it doesn't have yet. Free, so it is tried again whenever one is missing."""
    with _db() as con:
        rows = con.execute("SELECT * FROM notes WHERE account=? AND read='done' AND NOT indexed", (account,)).fetchall()
    missed = 0
    for row in rows:
        lines = json.loads(_open(_key(row), row["words"], "words:" + row["ref"]))["masked"]
        try:
            await providers.index_sentences([{"id": ident, "version": row["ref"], "text": _short(lines)}
                                             for ident in json.loads(row["passages"])])
        except providers.ProviderError:
            missed += 1
            if missed > 2:   # Pinecone is away, not just unhappy with one note
                return
            continue
        with _db(write=True) as con:
            con.execute("UPDATE notes SET indexed=1 WHERE ref=?", (row["ref"],))


def _short(lines):
    return " ".join(lines).encode()[:6000].decode(errors="ignore")


def _line(lines, query):
    """The sentence that shares most with the chosen notes. A bare “Okay.” says nothing."""
    about = {word for word in re.findall(r"\w{4,}", query.lower())}
    return max(lines, key=lambda line: (len(about.intersection(re.findall(r"\w{4,}", line.lower()))), len(line)))


@router.post("/api/related")
async def related(request: Request, account: str = Depends(signed)):
    """Other notes in the same backup that talk about the same thing, and the sentence that says so."""
    ids = (await _json(request)).get("ids")
    if not isinstance(ids, list) or not 1 <= len(ids) <= 3 or not all(isinstance(one, str) for one in ids):
        raise HTTPException(400, "Choose up to three notes.")
    visitor.throttle(account, "related")
    with _db(write=True) as con:
        if _used(con, "related:" + account) >= SEARCHES:
            raise HTTPException(429, "That’s enough for today.", headers={"Retry-After": "3600"})
        _use(con, "related:" + account)
    async with _locks[account]:
        await _index(account)
    with _db() as con:
        rows = {row["ref"]: row for row in con.execute(
            "SELECT * FROM notes WHERE account=? AND read='done' AND indexed", (account,))}
    said = {ref: json.loads(_open(_key(row), row["words"], "words:" + ref))["masked"] for ref, row in rows.items()}
    query = _short([line for ref, row in rows.items() if row["id"] in ids for line in said[ref]])
    others = [ref for ref, row in rows.items() if row["id"] not in ids]
    if not query or not others:
        return {"notes": []}
    try:
        matches = await providers.search(query, others)
    except providers.ProviderError:
        raise HTTPException(503, "Spool couldn’t look for related days.") from None
    found = [ref for ref, passage, score in sorted(matches, key=lambda match: -match[2])
             if score >= CLOSE and passage in json.loads(rows[ref]["passages"])]
    return {"notes": [{"id": rows[ref]["id"], "said": _line(said[ref], query)} for ref in found[:2]]}


# ---- deleting

def _retire(account, ident=None):
    """The key goes first. From here on nobody can open what is left."""
    with _db(write=True) as con:
        rows = [_own(con, account, ident)] if ident else con.execute(
            "SELECT * FROM notes WHERE account=?", (account,)).fetchall()
        for row in rows:
            con.execute("INSERT INTO gone VALUES (?,?,?)", (row["ref"], row["box"], row["passages"]))
            con.execute("DELETE FROM notes WHERE ref=?", (row["ref"],))
        # Its memory may repeat what a deleted note said. Of a story it made, it only keeps which notes not to join again.
        if ident and con.execute("UPDATE nights SET outcome='deleted', sealed=NULL, story=NULL WHERE account=? AND story=?",
                                 (account, ident)).rowcount == 0:
            con.execute("DELETE FROM nights WHERE account=?", (account,))
        if not ident:
            con.execute("DELETE FROM accounts WHERE id=?", (account,))
            con.execute("DELETE FROM used WHERE what LIKE '%:'||?", (account,))
    with _db() as con:
        con.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    _later(sweep())
    return len(rows)


@awake()
async def sweep():
    """Blank the files and clear the search entries of deleted notes. What fails stays listed for the next time."""
    async with _sweeper:
        with _db() as con:
            rows, late = con.execute("SELECT * FROM gone").fetchall(), False
        for row in rows:
            box, passages = json.loads(row["box"]), json.loads(row["passages"])
            try:
                await providers.upload(box["name"], b"\0", replace=box)
                await providers.delete_sentences(passages)
                for wait in (0, 2, 5, 10):
                    await asyncio.sleep(wait)
                    try:
                        await providers.verify_removal(passages)
                        break
                    except providers.ProviderError:
                        if wait == 10:
                            raise
            except providers.ProviderError:
                late = True
                continue
            with _db(write=True) as con:
                con.execute("DELETE FROM gone WHERE ref=?", (row["ref"],))
    if late:
        asyncio.get_running_loop().call_later(600, lambda: _later(sweep()))


@router.delete("/api/backup/{ident}")
async def delete(ident: str, account: str = Depends(signed)):
    async with _locks[account]:
        _retire(account, ident)
    return {"deleted": True}


@router.delete("/api/backup")
async def turn_off(response: Response, account: str = Depends(signed)):
    async with _locks[account]:
        count = _retire(account)
    _locks.pop(account, None)
    response.delete_cookie(SESSION, path="/", secure=True, httponly=True, samesite="strict")
    return {"deleted": count}
