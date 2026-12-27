"""Synthetic owner rehearsal. Only external services and isolation evidence are simulated."""
import datetime as dt
import hashlib
import json
import os
import tempfile
import unittest
from array import array
from functools import partial
from pathlib import Path
from unittest.mock import patch

import httpx

import archive
import cutter
import editor
import listener
import owner
import providers
import rehearsal
import store
from tests.test_cutter import tone


class Story(unittest.IsolatedAsyncioTestCase):
    def test_story_detail_keeps_every_requested_recording(self):
        tracks = [{"date": "2026-12-27", "text": name, "ranges": [],
                   "units": [{"text": name}, {"text": name + " ending"}]}
                  for name in ("Train", "Breakfast", "Journey")]
        def selected(detail):
            parts, _, _ = rehearsal._arrange(tracks, "story", detail, True)
            return [u["text"] for _, units in parts for u in units]
        self.assertEqual(selected("concise"), ["Train", "Breakfast", "Journey ending"])
        self.assertEqual(len(selected("balanced")), 4)
        self.assertEqual(len(selected("detailed")), 6)

    def test_local_join_preserves_corrections_and_one_pause(self):
        rate = rehearsal.RATE
        pad = array("h", [0]) * (rate // 2)
        words = [{"word": "Train.", "start": .5, "end": 1.5}]
        tracks = [rehearsal._track(dt.datetime(2026, 1, 1), pad + array("h", [x]) * rate + pad,
                                   words, None, "Blue train.") for x in (1600, 5400)]
        mix, rows, _, _ = rehearsal._mix(tracks, "original")
        self.assertEqual(rows[0]["text"], "Blue train.")
        self.assertAlmostEqual(rows[1]["start_s"] + .12 - (rows[0]["end_s"] - .18), .34)
        self.assertEqual(mix[rate // 2], mix[-rate // 2])
        self.assertAlmostEqual(rows[1]["end_s"], len(mix) / rate)

    def test_correction_cannot_remove_an_audio_mask(self):
        words = [{"word": "4219", "start": .1, "end": .4}]
        track = rehearsal._track(dt.datetime(2026, 1, 1), array("h", [700]) * rehearsal.RATE,
                                 words, [], "No number.")
        self.assertEqual(track["units"][0]["text"], "[Masked statement]")
        self.assertEqual(track["ranges"][0]["end_s"], 1)

    async def test_owner_release(self):
        self.enterContext(patch.object(store, "DATA", Path(self.enterContext(tempfile.TemporaryDirectory()))))
        self.enterContext(patch.dict(os.environ, SPOOL_OWNER_APPROVED="1", SPOOL_CLAUDE_CONNECTION_ID="linked",
                                     SPOOL_BOX_CONNECTION_ID="box", SPOOL_DEEPGRAM_CONNECTION_ID="speech",
                                     SPOOL_BUDGET_CENTS="1000", SPOOL_BUDGET_UNTIL="2099-01-01",
                                     SPOOL_OWNER_CENTS="10", SPOOL_EDITOR_ENABLED="1", SPOOL_EDITOR_VERIFIED="1"))
        store.init()
        desk = httpx.AsyncClient(transport=httpx.ASGITransport(app=owner.app),
                                 base_url="http://127.0.0.1:8081", headers={
                                     "Origin":"http://127.0.0.1:8081","X-Spool-Studio":"1"})
        player = httpx.AsyncClient(transport=httpx.ASGITransport(app=listener.app), base_url="http://test")
        self.addAsyncCleanup(desk.aclose)
        self.addAsyncCleanup(player.aclose)
        today = dt.datetime.now(archive.ZONE).date()
        folders = {"Inbox":"1", "Drafts":"2", "Published":"3"}
        files = {key:[] for key in folders.values()}
        media = {}
        async def add(folder, name, data):
            media[name] = data
            entry = {"id": name, "name": name, "parent": {"id":folder}, "file_version": {"id":"1"},
                         "size": len(data), "sha1": hashlib.sha1(data).hexdigest()}
            files[folder].append(entry)
            return entry
        for date in [today-dt.timedelta(days=2), today-dt.timedelta(days=1), today]:
            await add("1", f"{date} 00-00.wav", tone() + bytes([date.day]))
        self.enterContext(patch("providers.folders",return_value=folders))
        self.enterContext(patch("providers.list_files",side_effect=files.get))
        self.enterContext(patch("providers.download",side_effect=lambda file: media[file["name"]]))
        async def lost_reply(*args):
            await add(*args)
            raise providers.ProviderError("Lost upload response")
        upload = self.enterContext(patch("providers.upload",side_effect=lost_reply))
        self.enterContext(patch("providers.index_sentences"))
        def search(query, versions):
            self.assertEqual(len(versions), 2)
            with store.db() as con:
                return [con.execute("SELECT id FROM utterances WHERE text='Empty.'").fetchone()[0]]
        self.enterContext(patch("providers.search", side_effect=search))
        self.enterContext(patch("providers.transcribe",side_effect=[
            [{"word": "Battery.","start": .25,"end": .45},{"word": "Empty.","start": .5,"end": .75}],
            [{"word": "Lunch.","start": .25,"end": .75}],
            [{"word": "Battery.","start": .25,"end": .45},{"word": "Actually, charged.","start": .5,"end": .75}]]))
        self.enterContext(patch("editor.health",return_value={"enabled":True}))
        def choose(items, kind, *, consent):
            self.assertEqual(consent, editor.NOTICE)
            self.assertEqual([item["text"] for item in items], ["Battery.", "Empty.", "Battery. Actually, charged."])
            return [item["id"] for item in items]
        selection = self.enterContext(patch("editor.select", side_effect=choose))
        self.enterContext(patch("cutter._isolation",return_value=(0,True)))
        client = partial(httpx.AsyncClient, transport=httpx.ASGITransport(app=cutter.app))
        self.enterContext(patch("cut_client.httpx.AsyncClient", client))
        refused = await desk.post("/api/run-weave", json={"kind": "nightly"})
        self.assertEqual(refused.status_code, 403)
        self.assertFalse(files["2"])
        await desk.post("/api/sync-box", json={})
        memos = (await desk.get("/api/state")).json()["memos"]
        body = {"kind":"test", "memo_ids":[m["id"] for m in memos], "consent":editor.NOTICE}
        self.assertEqual((await desk.post("/api/run-weave", json=body)).status_code, 503)
        store.init()
        self.assertEqual((await desk.post("/api/run-weave", json=body)).status_code, 409)
        with store.db() as con:
            pending, = con.execute("SELECT * FROM episodes")
        meta = json.loads(pending["metadata"])
        self.assertEqual(meta["private_trace"][1]["rank"], 1)
        hit = meta["pinecone_matches"][0]
        self.assertAlmostEqual(hit["start_s"], .5 - meta["private_cuts"][0]["source_start_s"], places=5)
        result = await desk.post(f"/api/episodes/{pending['id']}/recover", json={})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual((len(files["2"]), upload.await_count, selection.await_count), (1, 1, 1))
        self.assertEqual((await player.get("/api/episodes")).json(),[])
        file = files["2"].pop()
        file["parent"]["id"] = "3"
        files["3"].append(file)
        await desk.post("/api/sync-box",json={})
        episode, = (await player.get("/api/episodes")).json()
        self.assertEqual(episode["cut_map"][1]["recall_index"],0)
        self.assertFalse(any(k.startswith("private_") for k in episode))
        self.assertEqual(len(episode["cut_map"][0]["waveform"]), 32)
        self.assertGreater(episode["cut_map"][0]["acoustics"]["wpm"], 0)
        await desk.post("/api/budget", json={"stopped": True})
        self.assertEqual((await desk.post("/api/run-weave", json=body)).status_code, 503)
        self.assertEqual(selection.await_count, 1)
        url = episode["audio_url"]
        self.assertIn(url,(await player.get("/feed.xml")).text)
        headers = {"range":"bytes=0-11"}
        excerpt = await player.get(url, headers=headers)
        self.assertEqual((excerpt.status_code,len(excerpt.content)),(206,12))
        self.assertEqual((await player.head(url)).headers["content-length"],str(file["size"]))
        file["file_version"]["id"] = "2"
        await desk.post("/api/sync-box",json={})
        self.assertEqual((await player.get(url,headers=headers)).status_code,404)
        self.assertNotIn(url,(await player.get("/feed.xml")).text)
        self.assertEqual((await player.post("/api/demo/weave-clips",content=b"audio")).status_code,503)
        self.assertEqual((await player.get("/api/state")).status_code,404)
