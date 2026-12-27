import json
import os
import unittest
from functools import partial
from unittest.mock import patch

import httpx

import editor
import providers
import redaction
import store
import weave


class EditorTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SPOOL_EDITOR_ENABLED="1", SPOOL_EDITOR_VERIFIED="1",
                                     SPOOL_LOCAL_PREVIEW="0", SPOOL_CLAUDE_CONNECTION_ID="pinned"))
        self.items = [{"id": "a", "text": "The old idea."}, {"id": "b", "text": "The correction."}]

    async def test_anthropic_selection(self):
        base = providers.GATEWAY + "/anthropic/pinned"

        def respond(request):
            if str(request.url) == providers.GATEWAY + "/list":
                return httpx.Response(200, json={"connections": [
                    {"gateway_base_url": base, "connection_type": "api_key"}]})
            self.assertEqual((request.method, str(request.url)), ("POST", base + "/v1/messages"))
            self.assertNotIn("x-api-key", request.headers)
            self.assertNotIn("authorization", request.headers)
            body = json.loads(request.content)
            self.assertEqual(body["model"], "claude-sonnet-5-6")
            self.assertEqual(json.loads(body["messages"][0]["content"]), self.items)
            return httpx.Response(200, json={
                "type": "message", "role": "assistant", "model": body["model"], "stop_reason": "end_turn",
                "content": [{"type": "thinking"}, {"type": "text", "text": '{"ids":["b"]}'}],
            })

        client = partial(httpx.AsyncClient, transport=httpx.MockTransport(respond))
        with patch("providers.httpx.AsyncClient", client):
            self.assertEqual(await editor.select(self.items, "test", consent=editor.NOTICE), ["b"])

    async def test_missing_required_recording_stops_before_cut(self):
        rows = [{"memo": m, "text": m} for m in ("Earlier", "Latest")]
        def omit_earlier(items, kind, **options):
            self.assertEqual([i["source"] for i in items], ["s0", "s1"])
            self.assertTrue(options["include_all"])
            return [items[-1]["id"]]
        with (patch("weave.check_use"), patch("editor.select", side_effect=omit_earlier) as select,
              patch("weave._assemble") as cut, self.assertRaisesRegex(store.DeskError, "required recording")):
            await weave.render(rows, {"Latest"}, "test", None, editor.NOTICE, include_all=True)
        select.assert_awaited_once()
        cut.assert_not_awaited()

    async def test_no_fallback_to_linked_billing_or_another_key(self):
        gateway = providers.GATEWAY
        with patch("providers._request", return_value={"connections": [
            {"gateway_base_url": gateway + "/claude/pinned", "connection_type": "oauth"},
            {"gateway_base_url": gateway + "/anthropic/other", "connection_type": "api_key"},
        ]}), self.assertRaises(providers.ProviderError):
            await providers._gateway("claude")

    async def test_refuse_before_discovery(self):
        with patch("providers._request") as request:
            with self.assertRaises(editor.EditorError):
                await editor.select(self.items, "test")
            with patch.dict(os.environ, SPOOL_LOCAL_PREVIEW="1"), self.assertRaises(editor.EditorError):
                await editor.select(self.items, "test", consent=editor.NOTICE)
            request.assert_not_called()

    def test_masked_flashback(self):
        words = [{"word": text, "start": i, "end": i + .8}
                 for i, text in enumerate(["Call", "Míra", "on", "eight", "four", "nine", "two."])]
        cuts = redaction.detect(words, ["Mi\u0301ra"])
        self.assertEqual([cut["label"] for cut in cuts], ["WATCHLIST", "NUMBER/PIN"])
        self.assertEqual([w["word"] for w in redaction.mask(words, cuts) if not w["word"].startswith("[")],
                         ["Call", "on"])
        sources = {"e_1": "s0", "c_1": "s1", "c_2": "s1"}
        order = ["c_1", "e_1", "c_2"]
        self.assertEqual(editor.selected_ids(list(sources), order, sources=sources), order)
        with self.assertRaises(ValueError):
            editor.selected_ids(list(sources), order[::-1], sources=sources)
