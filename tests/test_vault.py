"""One person's backup is closed to everyone else, and a deleted note can't be opened by anyone."""
import base64
import datetime as dt
import hashlib
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import cbor2
import httpx
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec

import listener
import store
import vault
import visitor
from tests.test_cutter import tone

ORIGIN = "https://test"


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Passkey:
    def __init__(self):
        self.id, self.key, self.uses = os.urandom(16), ec.generate_private_key(ec.SECP256R1()), 0

    def _data(self, flags):
        self.uses += 1
        return hashlib.sha256(b"test").digest() + bytes([flags]) + self.uses.to_bytes(4, "big")

    def _reply(self, kind, options, **response):
        client = json.dumps({"type": kind, "challenge": options["challenge"], "origin": ORIGIN}).encode()
        return client, {"id": b64(self.id), "rawId": b64(self.id), "type": "public-key",
                        "response": {"clientDataJSON": b64(client), **response}}

    def make(self, options):
        self.user = options["user"]["id"]
        point = self.key.public_key().public_numbers()
        public = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: point.x.to_bytes(32, "big"), -3: point.y.to_bytes(32, "big")})
        data = self._data(0x45) + bytes(16) + len(self.id).to_bytes(2, "big") + self.id + public
        return self._reply("webauthn.create", options,
                           attestationObject=b64(cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": data})))[1]

    def use(self, options, flags=0x05):
        data = self._data(flags)
        client, reply = self._reply("webauthn.get", options, authenticatorData=b64(data), userHandle=self.user)
        signed = self.key.sign(data + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
        reply["response"]["signature"] = b64(signed)
        return reply


class Vault(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(store, "DATA", self.data))
        self.enterContext(patch.object(store, "ORIGIN", ORIGIN))
        self.enterContext(patch.dict(os.environ, {
            "SPOOL_VAULT_KEY": base64.b64encode(bytes(range(32))).decode(), "SPOOL_BACKUP_APPROVED": "1",
            "SPOOL_PUBLIC_PRIVACY_VERIFIED": "1", "SPOOL_FREE_ONLY_VERIFIED": "1", "SPOOL_BUDGET_STOP": "0",
            "SPOOL_LOCAL_PREVIEW": "0", "SPOOL_DEEPGRAM_FREE_SECONDS": "1000",
            "SPOOL_CREDITS_UNTIL": dt.datetime.now(dt.UTC).date().isoformat(),
            **{f"SPOOL_VISITOR_{name}": "test" for name in ("LOCATIONS", "TRANSFER", "METADATA", "CONTACT")},
            **{f"SPOOL_{name}_CONNECTION_ID": "pinned" for name in ("BOX", "DEEPGRAM", "PINECONE")}}))
        self.addCleanup(lambda: [starts.clear() for starts in visitor._starts.values()])
        self.box, self.index = {}, {}

        async def upload(name, data, *, replace=None):
            self.box[name] = data
            return {"name": name}

        async def download(file):
            return self.box[file["name"]]

        async def index(rows):
            self.index.update({row["id"]: row for row in rows})

        async def forget(ids):
            for ident in ids:
                self.index.pop(ident, None)

        async def search(text, versions):
            self.searched = versions
            return [(row["version"], ident, .9) for ident, row in self.index.items() if row["version"] in versions]

        async def gone(ids):
            self.assertFalse(set(ids) & set(self.index))

        self.speech = self.enterContext(patch("providers.transcribe", return_value=[
            {"word": "Grandma’s", "start": .1, "end": .5}, {"word": "bread.", "start": .5, "end": .9}]))
        for name, fake in (("upload", upload), ("download", download), ("index_sentences", index),
                           ("delete_sentences", forget), ("search", search), ("verify_removal", gone)):
            self.enterContext(patch("providers." + name, fake))
        self.enterContext(patch("cut_client.normalize", return_value=(b"mp3", {"duration_s": 1})))
        store.init()
        vault.init()

    def client(self):
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=listener.app), base_url=ORIGIN,
                                   headers={"Origin": ORIGIN})
        self.addAsyncCleanup(client.aclose)
        return client

    async def join(self):
        client, passkey = self.client(), Passkey()
        options = (await client.post("/api/account/new", json={"notice": vault.NOTICE})).json()
        reply = await client.post("/api/account/new/done", json=passkey.make(options))
        self.assertEqual(reply.status_code, 200, reply.text)
        return client, passkey

    async def keep(self, client, ident, sound):
        meta = json.dumps({"kind": "take", "name": "Flat as a plate", "language": "en"})
        reply = await client.put(f"/api/backup/{ident}", files={"meta": (None, meta), "audio": ("a", sound)})
        self.assertEqual(reply.status_code, 201, reply.text)

    async def test_a_backup_is_closed_to_everyone_else(self):
        ann, passkey = await self.join()
        ben, _ = await self.join()
        first, second, other = "a" * 32, "b" * 32, "c" * 32
        sound = tone()
        await self.keep(ann, first, sound)
        await self.keep(ann, second, sound)
        await self.keep(ben, other, sound)
        for client, ident in ((ann, first), (ann, second), (ben, other)):
            self.assertEqual((await client.post(f"/api/backup/{ident}/read")).json()["parts"][0]["text"],
                             "Grandma’s bread.")
        self.assertEqual((await ann.get(f"/api/backup/{first}/audio")).content, sound)

        for who, code in ((ben, 404), (self.client(), 401)):
            self.assertEqual((await who.get(f"/api/backup/{first}/audio")).status_code, code)
            self.assertEqual((await who.post(f"/api/backup/{first}/read")).status_code, code)
            self.assertEqual((await who.delete(f"/api/backup/{first}")).status_code, code)
        self.assertEqual([note["id"] for note in (await ben.get("/api/backup")).json()["notes"]], [other])
        self.assertNotIn("notes", (await self.client().get("/api/backup")).json())
        # Ben can use the same note ID. It is his own note, and Ann's is untouched.
        self.assertEqual((await ben.put(f"/api/backup/{first}", files={"meta": (None, "{}")})).status_code, 404)

        with store.db(name="vault.db") as con:
            refs = {row["id"]: row["ref"] for row in con.execute("SELECT id, ref FROM notes")}
        self.assertEqual((await ben.post("/api/related", json={"ids": [first]})).json(), {"notes": []})
        found = (await ann.post("/api/related", json={"ids": [first]})).json()["notes"]
        self.assertEqual(found, [{"id": second, "said": "Grandma’s bread."}])
        self.assertEqual(self.searched, [refs[second]])

        # Nothing readable is stored, and another site can't act for someone who is signed in.
        kept = b"".join(path.read_bytes() for path in self.data.glob("vault.db*"))
        loud = sound[len(sound) // 2:][:64]
        self.assertGreater(len(set(loud)), 16)
        for secret in (loud, "Grandma’s".encode(), b"Flat as a plate"):
            self.assertFalse(secret in kept + b"".join(self.box.values()), secret[:12])
        for origin in ("https://evil.test", "null"):
            reply = await ann.delete("/api/backup", headers={"Origin": origin})
            self.assertEqual(reply.status_code, 403)

        # A tab that still shows Ann's backup can't delete the one that was opened since.
        shown = {"X-Spool-Account": (await ann.get("/api/backup")).json()["account"]}
        self.assertEqual((await ben.delete("/api/backup", headers=shown)).status_code, 409)
        self.assertEqual((await self.client().post("/api/account/new", headers=shown, json={"notice": vault.NOTICE})).status_code, 401)

        # A passkey opens the same backup elsewhere. The same answer never works twice, nor does one without the person.
        phone = self.client()
        options = (await phone.post("/api/account/open")).json()
        self.assertEqual((await phone.post("/api/account/open/done", json=passkey.use(options, flags=1))).status_code, 400)
        options = (await phone.post("/api/account/open")).json()
        answer = passkey.use(options)
        self.assertEqual((await phone.post("/api/account/open/done", json=answer)).status_code, 200)
        self.assertEqual(len((await phone.get("/api/backup")).json()["notes"]), 2)
        await phone.post("/api/account/open")
        self.assertEqual((await phone.post("/api/account/open/done", json=answer)).status_code, 400)
        await phone.post("/api/account/close")
        self.assertEqual((await phone.get(f"/api/backup/{first}/audio")).status_code, 401)

    async def test_a_passkey_step_outlives_a_sleeping_sprite(self):
        phone = self.client()
        await phone.post("/api/account/open")
        spec = importlib.util.spec_from_file_location("vault_after_waking", vault.__file__)
        awake = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(awake)
        self.assertEqual(len(awake._finish(phone, "open")[0]), 64)
        with self.assertRaises(vault.HTTPException):
            awake._finish(phone, "open")

    async def test_deleting_destroys_the_key_the_file_and_the_search_entries(self):
        ann, _ = await self.join()
        ident = "d" * 32
        await self.keep(ann, ident, tone())
        await ann.post(f"/api/backup/{ident}/read")
        with store.db(name="vault.db") as con:
            row = con.execute("SELECT * FROM notes").fetchone()
        self.assertTrue(self.index)
        self.assertEqual((await ann.delete(f"/api/backup/{ident}")).status_code, 200)
        await vault.sweep()
        self.assertEqual((self.box[row["ref"] + ".spool"], self.index), (b"\0", {}))
        left = b"".join(path.read_bytes() for path in self.data.glob("vault.db*"))
        for part in ("key", "meta", "words"):
            self.assertFalse(row[part] in left, part)
        self.assertFalse(row["ref"].encode() in left)
        # What was used up today stays used up.
        with patch.object(vault, "SPACE", len(tone()) + 1):
            again = await ann.put(f"/api/backup/{ident}", files={"meta": (None, "{}"), "audio": ("a", tone())})
        self.assertEqual(again.status_code, 422)
        self.assertEqual((await ann.delete("/api/backup")).status_code, 200)
        self.assertFalse((await ann.get("/api/backup")).json()["open"])
        self.assertEqual((await ann.delete("/api/backup")).status_code, 401)
        with store.db(name="vault.db") as con:
            for table in ("accounts", "passkeys", "sessions", "notes", "gone"):
                self.assertFalse(con.execute(f"SELECT 1 FROM {table}").fetchone(), table)

    async def test_a_failed_paid_step_is_not_sent_again(self):
        ann, _ = await self.join()
        await self.keep(ann, "e" * 32, tone())
        self.speech.side_effect = vault.providers.ProviderError("down")
        self.assertEqual((await ann.post(f"/api/backup/{'e' * 32}/read")).status_code, 503)
        self.assertEqual((await ann.post(f"/api/backup/{'e' * 32}/read")).json(), {"parts": None})
        self.speech.assert_awaited_once()

    async def test_keep_passkey_enforces_ten_passkey_limit_atomically(self):
        ann, _ = await self.join()
        account = (await ann.get("/api/backup")).json()["account"]
        # Mint a challenge while the account has fewer than 10 passkeys.
        options = (await ann.post("/api/account/new", headers={"X-Spool-Account": account},
                                  json={"notice": vault.NOTICE})).json()
        # Fill up to 10 passkeys before finishing the registration.
        with store.db(write=True, name="vault.db") as con:
            for i in range(9):
                con.execute("INSERT INTO passkeys VALUES (?,?,?,?,?)",
                            (os.urandom(16), account, os.urandom(32), 0, 1.0 + i))
        extra = Passkey()
        reply = await ann.post("/api/account/new/done", json=extra.make(options))
        self.assertEqual(reply.status_code, 422, reply.text)
        with store.db(name="vault.db") as con:
            self.assertEqual(con.execute("SELECT count(*) FROM passkeys WHERE account=?", (account,)).fetchone()[0], 10)
