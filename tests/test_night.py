"""At night Claude only gets what the code allows, and a person's yes, no and delete all reach what Spool remembers."""
import datetime as dt
import json
import os
from functools import partial
from unittest.mock import patch

import httpx

import budget
import cut_client
import cutter
import editor
import night
import store
import vault
from tests.test_cutter import tone
from tests.test_vault import Vault as Backup


def call(name, **given):
    return {"type": "tool_use", "id": name, "name": name, "input": given}


class Night(Backup):
    # Only this file's tests, with the backup tests' own setup and helpers.
    test_a_backup_is_closed_to_everyone_else = test_a_passkey_step_outlives_a_sleeping_sprite = None
    test_deleting_destroys_the_key_the_file_and_the_search_entries = None

    def setUp(self):
        super().setUp()
        self.enterContext(patch.dict(os.environ, SPOOL_NIGHT_APPROVED="1", SPOOL_CLAUDE_CONNECTION_ID="pinned",
                                     SPOOL_EDITOR_ENABLED="1", SPOOL_EDITOR_VERIFIED="1", SPOOL_CLAUDE_FREE_CENTS="100"))
        # The real cutter, reached inside this process.
        self.enterContext(patch("cut_client.httpx.AsyncClient", partial(httpx.AsyncClient, transport=httpx.ASGITransport(app=cutter.app))))
        self.enterContext(patch("cutter._isolation", return_value=(0, True)))
        self.enterContext(patch("cut_client.normalize", return_value=(tone(), {"duration_s": 1})))
        self.enterContext(patch("editor.select", side_effect=lambda items, **settings: [item["id"] for item in items]))
        self.enterContext(patch("editor.ask", self.claude))
        night.init()

    async def claude(self, *, messages, **request):
        """Plays the turns it was given, and keeps what it was told."""
        budget.note("claude_sent"), budget.note("claude_told"), budget.note("claude_input_tokens", 1000)
        self.told = messages
        blocks = self.turns.pop(0)
        return {"stop_reason": "tool_use", "content": blocks}

    def answers(self):
        return [json.loads(part["content"]) for part in self.told[-1]["content"]]

    async def write(self, client, ident, days_ago=0):
        meta = json.dumps({"kind": "take", "name": "x", "language": "en",
                           "created": 1000 * (dt.datetime.now() - dt.timedelta(days=days_ago)).timestamp()})
        self.assertEqual((await client.put(f"/api/backup/{ident}", files={"meta": (None, meta), "audio": ("a", tone())})).status_code, 201)
        self.assertTrue((await client.post(f"/api/backup/{ident}/read")).json()["parts"])

    async def on(self, client, zone=0):
        return await client.put("/api/night", json={"on": True, "notice": night.NOTICE, "zone": zone})

    async def now(self, client, *turns):
        self.turns = list(turns)
        reply = await client.post("/api/night/now")
        self.assertEqual(reply.status_code, 200, reply.text)
        return [json.loads(line) for line in reply.text.splitlines()]

    async def test_a_story_is_checked_kept_locked_and_never_told_twice(self):
        ann, _ = await self.join()
        first, second = "a" * 32, "b" * 32
        await self.write(ann, second)
        await self.write(ann, first, 2)   # backed up later, spoken earlier
        self.assertEqual((await ann.post("/api/night/now")).status_code, 409)   # nobody listens without a yes
        self.assertEqual((await self.on(ann)).json(), {"on": True})
        make = call("make_story", notes=["n2", "n1"], title="Flat as a plate", detail="balanced")
        *steps, end = await self.now(
            ann, [make], [call("read_note", note="n1"), call("read_note", note="n2"), call("read_note", note="n9")],
            [make, call("keep_story", why="Too soon")], [call("keep_story", why="It took two days. https://evil.test")])
        self.assertEqual([step["step"]["do"] for step in steps], ["read", "read", "cut", "made", "story"])
        self.assertEqual(self.answers()[1], "Make a story and read it back first.")
        self.assertEqual(end["end"] | {"id": 0}, {"outcome": "story", "title": "Flat as a plate", "why": "It took two days.", "id": 0})
        story = next(note for note in (await ann.get("/api/backup")).json()["notes"] if note["id"] == end["end"]["id"])["meta"]
        self.assertEqual([source["id"] for source in story["made"]["sources"]], [first, second])
        self.assertEqual(len((await ann.get(f"/api/backup/{story['id']}/audio")).content), story["bytes"])
        kept = b"".join(path.read_bytes() for path in self.data.glob("vault.db*"))
        self.assertFalse(b"It took two days" in kept)
        # Deleted, it leaves no words behind, and Spool still won't make it again.
        await ann.delete(f"/api/backup/{story['id']}")
        await self.now(ann, [call("read_note", note="n1"), call("read_note", note="n2")], [make], [call("rest", note_to_self="Done.")])
        self.assertIn("told before", self.answers()[0])
        with store.db() as con:
            self.assertEqual(budget.free_status(con, "claude")["used"], 7 * 2000)

    async def test_the_alarm_wakes_only_those_who_asked_and_deleting_reaches_the_memory(self):
        local = dt.datetime.now(dt.UTC)
        zone = (night.FROM - local.hour) * 60   # where it is just past three in the morning
        ann, _ = await self.join()
        ben, _ = await self.join()
        for who in (ann, ben):
            await self.write(who, "a" * 32)
        real = night._local
        with patch("night._local", lambda zone: real(zone) - dt.timedelta(hours=2)):   # turned on after midnight, for that same night
            await self.on(ann, zone if -900 <= zone else zone + 1440)
        ring = partial(self.client().post, "/api/night/all")
        self.assertEqual((await ring()).status_code, 404)
        key = {"X-Spool-Night": (self.data / "night.key").read_text()}
        today = (local + dt.timedelta(minutes=zone)).date().isoformat()
        self.turns = [[call("ask", note="n1", question="Did the bread rise?", morning=today)]]
        self.assertEqual((await ring(headers=key)).json(), {"due": 1, "question": 1})
        self.assertEqual((await ring(headers=key)).json(), {"due": 0})
        self.assertEqual((await ann.get("/api/night")).json()["question"]["text"], "Did the bread rise?")
        self.assertFalse((await ben.get("/api/night")).json()["on"])
        await ann.delete("/api/backup/" + "a" * 32)
        self.assertNotIn("question", (await ann.get("/api/night")).json())
        # A night that fails is written down, and isn't tried again by itself.
        await self.write(ann, "b" * 32)
        with patch("editor.ask", side_effect=editor.EditorError()):
            self.assertEqual([json.loads(line)["end"]["outcome"] for line in (await ann.post("/api/night/now")).text.splitlines()], ["failed"])
        with store.db(write=True, name="vault.db") as con:
            self.assertEqual([row["outcome"] for row in con.execute("SELECT outcome FROM nights")], ["failed"])
        await ann.put("/api/night", json={"on": False})
        with store.db(name="vault.db") as con:
            self.assertFalse(con.execute("SELECT 1 FROM nights UNION SELECT 1 FROM nightly").fetchone())

    async def test_sample_replay_shifts_morning_and_saves_unique_temp_file(self):
        today = dt.datetime.now(dt.UTC).date()
        two_days_ago = today - dt.timedelta(days=2)
        saved = self.data / "sample.json"
        saved.write_text(json.dumps({
            "when": round((dt.datetime.now(dt.UTC) - dt.timedelta(days=2)).timestamp() * 1000),
            "steps": [[0, {"do": "question", "question": "Still baking?", "morning": two_days_ago.isoformat()}]],
            "end": {"outcome": "question", "question": "Still baking?", "morning": two_days_ago.isoformat()},
        }))
        with patch("night.enabled", return_value=False):
            reply = await self.client().post("/api/night/sample")
        self.assertEqual(reply.status_code, 200, reply.text)
        lines = [json.loads(line) for line in reply.text.splitlines()]
        question_step = next(row["step"] for row in lines if "step" in row and row["step"]["do"] == "question")
        self.assertEqual(question_step["morning"], today.isoformat())
        self.assertEqual(lines[-1]["end"]["morning"], today.isoformat())

        # Verify concurrent live sample saves use unique temp filenames instead of shared sample.part.
        seen_names = []
        real_replace = night.Path.replace

        def spy_replace(path_obj, target):
            seen_names.append(path_obj.name)
            return real_replace(path_obj, target)

        fake_story = {"outcome": "story", "title": "t", "why": "w"}
        with patch("night.enabled", return_value=True), patch("night._sample", return_value=fake_story), \
                patch.object(night.Path, "replace", spy_replace):
            r1 = await self.client().post("/api/night/sample")
            r2 = await self.client().post("/api/night/sample")
        self.assertEqual((r1.status_code, r2.status_code), (200, 200))
        self.assertEqual(len(seen_names), 2)
        self.assertNotEqual(seen_names[0], seen_names[1])
        self.assertTrue(all(name.startswith(".sample.") and name.endswith(".part") for name in seen_names))


del Backup
