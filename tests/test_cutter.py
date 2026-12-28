import io
import math
import unittest
import wave
from array import array
from functools import partial
from unittest.mock import patch

import httpx

import cut_client
import cutter


def tone(hz=440):
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(array("h", (int(4000 * math.sin(2 * math.pi * hz * n / 16000))
                                    if 4000 <= n < 12000 else 0 for n in range(16000))))
    return out.getvalue()


class CutterTest(unittest.IsolatedAsyncioTestCase):
    def test_dns_refusal_is_distinct_from_resolver_failure(self):
        header = b";; ->>HEADER<<- opcode: QUERY, status: REFUSED, id: 58385"
        self.assertIs(cutter._dns_blocked(header), True)
        self.assertIsNone(cutter._dns_blocked(header.replace(b"REFUSED", b"SERVFAIL")))

    def setUp(self):
        client = partial(httpx.AsyncClient, transport=httpx.ASGITransport(app=cutter.app))
        self.enterContext(patch("cut_client.httpx.AsyncClient", client))

    async def test_cross_day_cut(self):
        with patch("cutter._isolation", return_value=(0, True)):
            self.assertEqual((await cut_client.inspect(tone()))["duration_s"], 1)
            audio, info = await cut_client.normalize(tone(), visitor=True)
            self.assertEqual(info["duration_s"], 1)
            spans = [{"source": i, "start_s": .25, "end_s": .79, "date": f"2026-12-2{i+6}",
                          "prev_end_s": .1, "next_start_s": .95} for i in range(2)]
            mp3, meta = await cut_client.cut([tone(), audio], spans)
        first, second = meta["cut_map"]
        self.assertGreater(len(mp3), 1000)
        self.assertGreaterEqual(first["source_start_s"], .1)
        self.assertLessEqual(second["source_end_s"], .95)
        self.assertAlmostEqual(second["start_s"] - first["end_s"], .5)
        self.assertAlmostEqual(meta["duration_s"], second["end_s"], places=3)

    async def test_masked_flashback(self):
        mark = {"start_s": .2, "end_s": .8, "label": "WATCHLIST"}
        span = {"start_s": .2, "end_s": .8, "prev_end_s": 0, "next_start_s": .99}
        spans = [dict(span, source=0, date="2026-12-27"),
                 dict(span, source=1, date="2026-12-26", transition_before="rewind",
                      role="flashback", redactions=[mark], keep_pause_s=.15)]
        with patch("cutter._isolation", return_value=(0, True)):
            cue, = await cut_client.analyze(tone(), [dict(span, word_count=2)])
            result, meta = await cut_client.cut([tone(), tone(880)], spans)
            changed, _ = await cut_client.cut([tone(), tone(1320)], spans)
        self.assertEqual((cue["wpm"], cue["pause_before_s"]), (200, .2))
        self.assertEqual(result, changed)  # Changing only masked speech cannot affect the MP3.
        first, second = meta["cut_map"]
        self.assertAlmostEqual(second["start_s"] - first["end_s"], .22)
        self.assertLess(second["source_start_s"], first["source_start_s"])
        self.assertEqual(len(second["waveform"]), 32)
        second["redacted"][0]["start_s"] += .1
        with self.assertRaises(cut_client.CutError):
            cut_client._check(meta, spans)

    async def test_unknown_isolation_refuses_before_decode(self):
        with (patch("cutter._isolation", return_value=(0, None)),
              patch("cutter._ffmpeg") as ffmpeg, self.assertRaises(cut_client.CutError) as error):
            await cut_client.normalize(tone(), visitor=True)
        self.assertEqual(error.exception.status_code, 503)
        ffmpeg.assert_not_awaited()

    async def test_private_word_cut_stays_inside_touching_speech(self):
        span = dict(source=0, date="2026-12-27", start_s=.30001, prev_end_s=.30001,
                    end_s=.62002, next_start_s=.7)
        with patch("cutter._isolation", return_value=(0, True)):
            with self.assertRaises(cut_client.CutError):
                await cut_client.cut([tone()], [span])
            span["allow_word_edges"] = True
            _, result = await cut_client.cut([tone()], [span])
        part, = result["cut_map"]
        self.assertEqual(part["boundary"], "word")
        self.assertEqual(part["source_start_s"], math.ceil(.30001 * cutter.RATE) / cutter.RATE)
        self.assertEqual(part["source_end_s"], math.floor(.62002 * cutter.RATE) / cutter.RATE)

    def test_word_cut_rejects_subsample_overlap(self):
        span = dict(start_s=.30001, prev_end_s=.30002, end_s=.7, next_start_s=None, allow_word_edges=True)
        with self.assertRaisesRegex(ValueError, "Overlapping speech"):
            cutter._extract(array("h", [1]) * cutter.RATE, [], 0, span)

    def test_private_cut_takes_the_quietest_moment_of_a_loud_gap(self):
        # 200 ms between two words, 10 dB over the quiet level, softest near its end.
        levels = [3000] * 10 + [700, 680, 660, 640, 620, 400, 390, 380, 370, 600] + [3000] * 10
        word, neighbor = 20 * cutter.FRAME, 10 * cutter.FRAME
        with self.assertRaisesRegex(ValueError, "No safe pause"):
            cutter._edge(levels, 200, word, neighbor, 0)
        sample, boundary = cutter._edge(levels, 200, word, neighbor, 0, allow_word=True)
        self.assertEqual((sample, boundary), (17 * cutter.FRAME, "word"))
        self.assertTrue(neighbor <= sample <= word)
