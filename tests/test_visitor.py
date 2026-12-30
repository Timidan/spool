"""Local loopback simulation, including real audio conversion and cutting."""
import datetime as dt
import hashlib
import io
import os
import tempfile
import unittest
import wave
from functools import partial
from pathlib import Path
from unittest.mock import patch

import httpx

import budget
import cutter
import editor
import listener
import store
import visitor
from tests.test_cutter import tone


class Visitor(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.object(store, "DATA", Path(self.enterContext(tempfile.TemporaryDirectory()))))
        soon = (dt.datetime.now(dt.UTC) + dt.timedelta(days=1)).date().isoformat()
        self.enterContext(patch.dict(os.environ, SPOOL_EDITOR_ENABLED="1", SPOOL_EDITOR_VERIFIED="1",
                                     SPOOL_PUBLIC_STORIES_APPROVED="1", SPOOL_PUBLIC_PRIVACY_VERIFIED="1",
                                     SPOOL_DEEPGRAM_CONNECTION_ID="speech", SPOOL_CLAUDE_CONNECTION_ID="linked",
                                     SPOOL_VISITOR_LOCATIONS="test", SPOOL_VISITOR_CONTACT="test",
                                     SPOOL_VISITOR_TRANSFER="test", SPOOL_VISITOR_METADATA="test",
                                     SPOOL_FREE_ONLY_VERIFIED="1", SPOOL_CREDITS_UNTIL=soon, SPOOL_BUDGET_STOP="0",
                                     SPOOL_DEEPGRAM_FREE_SECONDS="200", SPOOL_CLAUDE_FREE_CENTS="200",
                                     SPOOL_LOCAL_PREVIEW="0"))
        self.addCleanup(visitor._starts["story"].clear)
        store.init()
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=listener.app),
                                        base_url=store.ORIGIN, headers={"Origin": store.ORIGIN,
                                        "X-Spool-Consent": editor.NOTICE})
        self.addAsyncCleanup(self.client.aclose)
        local = partial(httpx.AsyncClient, transport=httpx.ASGITransport(app=cutter.app))
        self.enterContext(patch("cut_client.httpx.AsyncClient", local))
        self.enterContext(patch("cutter._isolation", return_value=(0, True)))
        self.enterContext(patch("editor.health", return_value={"enabled": True}))
        self.fields = {"file0": ("a", tone()), "file1": ("b", tone()),
                       "permission": (None, "yes"), "consent": (None, editor.NOTICE),
                       "detail": (None, "balanced"), "include_all": (None, "yes"), "target_s": (None, "30")}

    async def test_limits_follow_the_address_fly_gives(self):
        async def ask(address, claimed):
            return (await self.client.post("/api/story", headers={"Fly-Client-IP": address, "X-Forwarded-For": claimed})).status_code
        self.assertNotIn(429, [await ask("192.0.2.1", "198.51.100.1"), await ask("192.0.2.1", "198.51.100.2")])
        self.assertEqual(await ask("192.0.2.1", "198.51.100.3"), 429)
        self.assertNotEqual(await ask("192.0.2.2", "198.51.100.3"), 429)
        # Only the relay may name its visitor.
        async def through(key, visitor_address):
            return (await self.client.post("/api/story", headers={"Fly-Client-IP": "192.0.2.1", "X-Spool-Relay": key,
                                                                  "X-Spool-Visitor": visitor_address})).status_code
        with patch.dict(os.environ, SPOOL_RELAY_PRINT=hashlib.sha256(b"key").hexdigest()):
            self.assertNotEqual(await through("key", "192.0.2.3"), 429)
            self.assertEqual(await through("guess", "192.0.2.4"), 429)

    async def test_stale_consent_stops_before_processing(self):
        self.fields["consent"] = (None, "expired")
        with patch("cut_client.normalize") as normalize:
            response = await self.client.post("/api/story", files=self.fields)
        self.assertEqual(response.status_code, 400)
        normalize.assert_not_awaited()

    async def test_story_keeps_all_three_sources_within_target(self):
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", ""))
            wav.writeframes(tone()[44:] * 16)
        self.fields.update({f"file{i}": (f"private-{i}.wav", buf.getvalue()) for i in range(3)})
        words = [{"word": "Opening.", "start": .25, "end": 7.75},
                 {"word": "Closing.", "start": 8.25, "end": 15.75}]
        def choose(items, **settings):
            self.assertEqual((settings["detail"], settings["target_s"]), ("balanced", 30))
            self.assertEqual([item["source"] for item in items], ["s0", "s0", "s1", "s1", "s2", "s2"])
            return [item["id"] for item in items]
        with patch("providers.transcribe", return_value=words), patch("editor.select", side_effect=choose) as select:
            response = await self.client.post("/api/story", files=self.fields)
        self.assertEqual(response.status_code, 200, response.text[:120])
        select.assert_awaited_once()
        result = response.json()
        self.assertTrue(result["audio_base64"])
        self.assertLessEqual(result["duration_s"], 30)
        self.assertEqual(result["source_transcripts"], ["Opening. Closing."] * 3)
        self.assertEqual([p["source"] for p in result["cut_map"]], [0, 1, 2])

    async def test_overlong_last_recording_stops_before_spend(self):
        with patch("cut_client.normalize", side_effect=[(b"x", {"duration_s": n}) for n in (1, 91)]), \
                patch("providers.transcribe") as speech:
            response = await self.client.post("/api/story", files=self.fields)
        self.assertEqual(response.status_code, 422)
        speech.assert_not_awaited()
        with store.db() as con:
            self.assertEqual(budget.free_status(con, "deepgram")["used"], 0)
        # Silence never reaches Claude, so its share of the day is given back.
        with patch("providers.transcribe", side_effect=visitor.providers.ProviderError("No speech detected")):
            self.assertEqual((await self.client.post("/api/story", files=self.fields)).status_code, 422)
        with store.db() as con:
            self.assertEqual(budget.free_status(con, "claude")["used"], 0)

    async def test_story_spends_only_verified_credit(self):
        self.fields.update(text0=(None, "Hello."), text_consent=(None, visitor.CORRECTION_NOTICE))
        def choose(items, **settings):
            self.assertEqual([row["text"] for row in items], ["Hello.", "Hi."])
            budget.note("claude_input_tokens", 500)
            budget.note("claude_output_tokens", 30)
            budget.note("claude_sent"), budget.note("claude_told")
            return [item["id"] for item in items]
        with patch("providers.transcribe", return_value=[{"word": "Hi.", "start": .25, "end": .75}]), \
                patch("editor.select", side_effect=choose):
            response = await self.client.post("/api/story", files=self.fields)
        self.assertEqual(response.status_code, 200, response.text[:120])
        with store.db(write=True) as con:
            self.assertEqual(budget.free_status(con, "claude")["used"], 1300)
            self.assertEqual(budget.free_status(con, "deepgram")["used"], 4)
            store.put(con, "budget_stop", True)
        self.assertFalse((await self.client.get("/api/story")).json()["available"])
        with patch("cut_client.normalize") as normalize:
            self.assertEqual((await self.client.post("/api/story", files=self.fields)).status_code, 503)
            normalize.assert_not_awaited()

    async def test_connected_ignores_non_disconnect_and_prefers_completed_work(self):
        import asyncio
        events = iter([{"type": "http.request", "body": b""}, {"type": "http.disconnect"}])

        class FakeRequest:
            async def receive(self):
                await asyncio.sleep(0.01)
                return next(events)

        async def fast():
            await asyncio.sleep(0.015)
            return "ok"

        self.assertEqual(await visitor.connected(FakeRequest(), fast()), "ok")

        class ImmediateDisconnect:
            async def receive(self):
                return {"type": "http.disconnect"}

        async def instant():
            return "done"

        self.assertEqual(await visitor.connected(ImmediateDisconnect(), instant()), "done")

    async def test_privacy_404_and_share_card_headers(self):
        home = await self.client.get("/")
        self.assertEqual(home.status_code, 200)
        self.assertEqual(home.headers.get("cross-origin-resource-policy"), "same-origin")
        share = await self.client.get("/spool-share.jpg")
        self.assertEqual(share.status_code, 200)
        self.assertEqual(share.headers.get("cross-origin-resource-policy"), "cross-origin")
        privacy = await self.client.get("/privacy/")
        self.assertEqual(privacy.status_code, 200)
        self.assertIn("Privacy at Spool", privacy.text)
        missing = await self.client.get("/does-not-exist")
        self.assertEqual(missing.status_code, 404)
        self.assertIn("This thread ends here.", missing.text)
