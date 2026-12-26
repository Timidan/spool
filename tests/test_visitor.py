"""Local loopback simulation, including real audio conversion and cutting."""
import hashlib
import json
import os
import tempfile
import time
import unittest
from functools import partial
from pathlib import Path
from unittest.mock import patch

import httpx

import cutter
import editor
import listener
import store
from tests.test_cutter import tone


class Visitor(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(store, "DATA", Path(self.enterContext(tempfile.TemporaryDirectory()))))
        self.enterContext(patch.dict(os.environ, SPOOL_EDITOR_ENABLED="1", SPOOL_EDITOR_VERIFIED="1",
                                     SPOOL_VISITOR_APPROVED="1", SPOOL_DEEPGRAM_CONNECTION_ID="speech", SPOOL_LOCAL_PREVIEW="0",
                                     SPOOL_CLAUDE_CONNECTION_ID="linked", SPOOL_PUBLIC_PRIVACY_VERIFIED="1",
                                     SPOOL_VISITOR_LOCATIONS="test", SPOOL_VISITOR_CONTACT="test",
                                     SPOOL_VISITOR_TRANSFER="test", SPOOL_VISITOR_METADATA="test",
                                     SPOOL_BUDGET_CENTS="1000", SPOOL_BUDGET_UNTIL="2099-01-01",
                                     SPOOL_CLIPS_CENTS="10", SPOOL_LIVE_CENTS="10"))
        store.init()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=listener.app),
                                        base_url=listener.ORIGIN, headers={"Origin": listener.ORIGIN,
                                        "X-Spool-Consent": editor.NOTICE})
        self.addAsyncCleanup(self.client.aclose)
        local = partial(httpx.AsyncClient, transport=httpx.ASGITransport(app=cutter.app))
        self.enterContext(patch("cut_client.httpx.AsyncClient", local))
        self.enterContext(patch("cutter._isolation", return_value=(0, True)))
        self.enterContext(patch("editor.health", return_value={"enabled": True}))
        self.fields = {"file0": ("a", tone()), "file1": ("b", tone()),
                       "permission": (None, "yes"), "consent": (None, editor.NOTICE)}

    async def test_stale_consent_stops_before_processing(self):
        self.fields["consent"] = (None, "expired")
        with patch("cut_client.normalize") as normalize:
            response = await self.client.post("/api/demo/weave-clips", files=self.fields)
        self.assertEqual(response.status_code, 400)
        normalize.assert_not_awaited()

    async def test_private_pair(self):
        self.fields.update(language0=(None, "fr"), language1=(None, "yo"))
        def choose(items, kind, *, consent):
            self.assertEqual((kind, consent), ("clips", editor.NOTICE))
            self.assertTrue(all(set(item) == {"id", "text", "cue"} and item["cue"]["wpm"] > 0 for item in items))
            return [item["id"] for item in items]
        speech = self.enterContext(patch("providers.transcribe", side_effect=[
            [{"word": word, "start": .25, "end": .75}] for word in ("Bonjour.", "Ẹ káàárọ̀.")]))
        self.enterContext(patch("editor.select", side_effect=choose))
        response = await self.client.post("/api/demo/weave-clips", files=self.fields)
        self.assertEqual(response.status_code, 200, response.text[:120])
        result = response.json()
        self.assertEqual([call.args[2] for call in speech.await_args_list], ["fr", "yo"])
        self.assertEqual([(p["source"], p["text"]) for p in result["cut_map"]], [(0, "Bonjour."), (1, "Ẹ káàárọ̀.")])
        self.assertTrue(result["audio_base64"])
        self.assertFalse({"audio_url", "run_id", "delete_url"} & result.keys())
        with store.db() as con:
            self.assertEqual(con.execute("SELECT outcome FROM demo_runs").fetchone()[0], "ok")

    def demo_sources(self):
        self.addCleanup(listener.links.clear)
        audio, now = tone(), time.time()
        path = store.save("memo.audio", audio)
        with store.db(write=True) as con:
            store.put(con, "synced", now)
            for ident, text, live in [("old", "Private.", 0), ("new", "Approved.", 1)]:
                words = json.dumps([{"word": text, "start": .25, "end": .75}])
                con.execute("""INSERT INTO memos(id,version,box,filename,recorded,sample_id,demo_sample,
                    live_ok,live_id,words,path,digest,analysis)
                    VALUES (?,1,?,'private.wav',?,?,1,?,'grant',?,?,?,'{"ranges":[],"cues":[]}')""",
                    (ident, ident, now - (1-live)*86400, ident, live, words, path, hashlib.sha256(audio).hexdigest()))
                con.execute("INSERT INTO utterances VALUES (?,?,0,0,0,?,1)", (ident, ident, text))

    async def test_ask_only_searches_separately_approved_versions(self):
        self.enterContext(patch.dict(os.environ, SPOOL_ASK_APPROVED="1", SPOOL_ASK_CENTS="10"))
        self.demo_sources()
        with store.db(write=True) as con:
            con.execute("UPDATE memos SET ask_ok=1,ask_id='answer' WHERE id='old'")
        def select(items, kind, *, question, consent):
            self.assertEqual((kind, question, consent), ("ask", "Which?", editor.NOTICE))
            self.assertEqual([x["text"] for x in items], ["Private."])
            return [items[0]["id"]]
        with patch("providers.search", return_value=["old", "new"]) as search, patch(
                "editor.select", side_effect=select):
            result = await self.client.post("/api/demo/ask", json={"question":"Which?", "consent":editor.NOTICE})
            search.assert_awaited_once_with("Which?", ["old"])
        url = result.json()["audio_url"]
        self.assertEqual((await self.client.head(url)).status_code, 200)
        with store.db(write=True) as con:
            con.execute("UPDATE memos SET ask_ok=0")
        self.assertEqual((await self.client.head(url)).status_code, 404)

    async def test_live_sample_last_slot_and_withdrawal(self):
        self.enterContext(patch.dict(os.environ, SPOOL_LIVE_APPROVED="1"))
        self.demo_sources()
        with store.db(write=True) as con:
            con.executemany("INSERT INTO demo_runs VALUES (?, 'clips', 1, 'ok', 10)", [(i,) for i in range(149)])
        def choose(items, kind, *, consent):
            self.assertEqual((kind, consent, [i["text"] for i in items]), ("sample", editor.NOTICE, ["Approved."]))
            return [items[0]["id"]]
        self.enterContext(patch("editor.select", side_effect=choose))
        self.enterContext(patch("providers.search", side_effect=AssertionError("No authorized earlier memo")))
        sample, = (await self.client.get("/api/demo/samples")).json()
        response = await self.client.post("/api/demo/weave-sample", json={"mode":"live","sample_memo_id":sample["id"]})
        self.assertEqual(response.status_code, 200, response.text[:120])
        self.assertNotIn("private_", response.text)
        self.assertFalse(response.json()["cached"])
        url = response.json()["audio_url"]
        self.assertEqual((await self.client.get(url, headers={"Range":"bytes=1-3"})).status_code, 206)
        self.assertEqual((await self.client.post("/api/demo/weave-clips", files=self.fields)).status_code, 429)
        with store.db(write=True) as con:
            con.execute("UPDATE memos SET live_id='new-grant' WHERE id='new'")
        self.assertEqual((await self.client.head(url)).status_code, 404)
