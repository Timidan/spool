"""The caption endpoint requires separate consent and sends one bounded WAV."""
import datetime as dt
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

import captions
import editor
import listener
import store
from tests.test_cutter import tone


class Captions(unittest.IsolatedAsyncioTestCase):
    async def test_caption_requires_its_own_consent(self):
        self.enterContext(patch.object(store, "DATA", Path(self.enterContext(tempfile.TemporaryDirectory()))))
        store.init()
        today = dt.datetime.now(dt.UTC).date().isoformat()
        self.enterContext(patch.dict(os.environ, SPOOL_CAPTIONS_APPROVED="1", SPOOL_PUBLIC_PRIVACY_VERIFIED="1",
                                     SPOOL_DEEPGRAM_CONNECTION_ID="speech", SPOOL_DEEPGRAM_FREE_SECONDS="1",
                                     SPOOL_CREDITS_UNTIL=today, SPOOL_FREE_ONLY_VERIFIED="1",
                                     SPOOL_BUDGET_STOP="0", SPOOL_VISITOR_CONTACT="test", SPOOL_VISITOR_METADATA="test",
                                     SPOOL_VISITOR_LOCATIONS="test", SPOOL_VISITOR_TRANSFER="test"))
        words = [{"word": "Bonjour.", "start": .25, "end": .75}]
        speech = self.enterContext(patch("providers.transcribe", return_value=words))
        headers = {"Origin": store.ORIGIN, "Content-Type": "application/octet-stream",
                   "X-Spool-Language": "fr", "X-Spool-Permission": "yes"}
        wav = tone()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=listener.app),
                                     base_url=store.ORIGIN, headers=headers) as client:
            response = await client.post("/api/captions", content=wav[44:], headers={"X-Spool-Consent": editor.NOTICE})
            self.assertEqual(response.status_code, 400)
            speech.assert_not_awaited()
            response = await client.post("/api/captions", content=wav[44:], headers={"X-Spool-Consent": captions.NOTICE})
            self.assertFalse((await client.get("/api/captions")).json()["available"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"text": "Bonjour.", "words": words, "duration_s": 1})
        speech.assert_awaited_once_with(wav, "audio/wav", "fr", duration_s=1)
