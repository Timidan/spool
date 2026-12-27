import hashlib
import json
import os
import unittest
from functools import partial
from unittest.mock import patch

import httpx

import providers as p


class GatewayTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SPOOL_BOX_CONNECTION_ID="conn_1",
                                     SPOOL_DEEPGRAM_CONNECTION_ID="conn_1", SPOOL_PINECONE_CONNECTION_ID="conn_1"))
        self.audio = b"test audio"
        self.file = {"type": "file", "id": "42", "name": "a.mp3", "size": len(self.audio),
                     "sha1": hashlib.sha1(self.audio).hexdigest(), "file_version": {"id": "15"},
                     "parent": {"id": "7"}}
        self.location = "https://dl.boxcloud.com/d/1/opaque/download"
        transport = httpx.MockTransport(self.reply)
        client = partial(httpx.AsyncClient, transport=transport)
        self.enterContext(patch("providers.httpx.AsyncClient", client))

    def reply(self, request):
        path, params = request.url.path, request.url.params
        self.assertNotIn("authorization", request.headers)
        if path == "/v1/gateway/list":
            return httpx.Response(200, json={"connections": [
                {"gateway_base_url": f"{p.GATEWAY}/{name}/conn_1"}
                for name in ("box", "deepgram", "pinecone")]})
        if path.endswith("/folders/7/items"):
            if "marker" not in params:
                return httpx.Response(200, json={"entries": [], "next_marker": "second"})
            self.assertEqual(params["marker"], "second")
            return httpx.Response(200, json={"entries": [self.file], "limit": 500, "order": []})
        if path.endswith("/files/42/content"):
            self.assertEqual(params["version"], "15")
            return httpx.Response(302, headers={"location": self.location})
        if request.url.host == "dl.boxcloud.com":
            return httpx.Response(200, content=self.audio)
        if path.endswith("/v1/listen"):
            self.assertEqual(params["mip_opt_out"], "true")
            self.assertEqual(params["language"], "multi")
            self.assertEqual(request.content, self.audio)
            words = [{"word": "one", "punctuated_word": "One.", "start": 0, "end": 2}]
            return httpx.Response(200, json={"metadata": {"duration": 1, "channels": 1},
                "results": {"channels": [{"alternatives": [{"words": words}]}]}})
        if path.endswith("/upload/files/content"):
            self.assertLess(request.content.index(b'name="attributes"'), request.content.index(b'name="file"'))
            return httpx.Response(201, json={"entries": [self.file]})
        self.assertEqual(request.headers["X-Pinecone-Api-Version"], "2026-10")
        if path.endswith("/indexes/spool-memos"):
            field = {"type": "string", "embed": {"model": "llama-text-embed-v2"}, "store_text": False}
            return httpx.Response(200, json={"schema": {"fields": {"text": field}}, "status": {"ready": True}})
        body = json.loads(request.content)
        if path.endswith("/documents/upsert"):
            self.assertEqual(body["documents"], [{"_id": "i", "text": "One.", "version": "v"}])
            return httpx.Response(202, json={"upserted_count": 1})
        self.assertTrue(path.endswith("/documents/search"))
        self.assertEqual(body["filter"], {"version": {"$in": ["v"]}})
        self.assertEqual(body["include_fields"], ["version"])
        return httpx.Response(200, json={"matches": [{"_id": "i", "_score": .8, "version": "v"}]})

    async def test_owner_round_trip(self):
        file, = await p.list_files("7")
        audio = await p.download(file)
        word, = await p.transcribe(audio, "audio/mpeg", duration_s=.96)
        self.assertEqual(word["end"], .96)
        await p.index_sentences([{"id": "i", "text": word["word"], "version": "v"}])
        self.assertEqual(await p.search("Earlier", ["v"]), ["i"])
        self.assertEqual(await p.upload("7", "a.mp3", audio), self.file)

    async def test_refuse_ambiguous_box_page(self):
        with patch("providers._request", return_value={"entries": [], "limit": 500, "offset": 0}):
            with self.assertRaisesRegex(p.ProviderError, "Incomplete Box page"):
                _ = [item async for item in p._items("https://example.invalid", "7")]

    async def test_refuse_untrusted_redirect(self):
        self.location = "https://dl.boxcloud.com.example.org/d/1/opaque/download"
        with self.assertRaisesRegex(p.ProviderError, "^Unexpected Box download host$"):
            await p.download(self.file)
