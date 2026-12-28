<div align="center">

<img src="public/spool.svg" width="72" alt="">

# Spool

**Your day, in your own voice.**

Spool is a voice diary with an agent that lives on a Fly.io Sprite. Talk during the day. While you sleep, it listens back, finds the days that belong together, and cuts them into one story from your own recordings.

**[Watch one night](https://spool.timidan.xyz/#night)** · **[Open Spool](https://spool.timidan.xyz/record/)**

[![Built on Fly.io](https://img.shields.io/badge/built%20on-Fly.io%20Sprites-7c3aed)](https://fly.io/sprites/)
[![Hack-mas 2026](https://img.shields.io/badge/Hack--mas-2026-e2452c)](https://fly.io/hackmas/)
![Python 3.12](https://img.shields.io/badge/python-3.12-3776ab)
![No build step](https://img.shields.io/badge/frontend-no%20build%20step-0b1b33)

<img src="docs/spool.jpg" width="100%" alt="Three voice notes from three days, on a painted coast">

</div>

## One night

Once an hour Fly wakes the Sprite. For everyone whose morning is close, who said yes to nights and has a new note, Claude gets six tools and decides what to do next:

| Tool | What happens |
|---|---|
| `read_note` | Unlocks one note and reads its words |
| `search_notes` | Asks Pinecone which other days are about the same thing |
| `make_story` | Fetches the locked sound from Box, Deepgram times the words, the sealed Sprite cuts them out |
| `keep_story` | Reads the result back and leaves it for the morning, with the reason |
| `ask` | Leaves one question about something still open |
| `rest` | Leaves nothing, and a note to itself for the next night |

Most nights should end in `rest`. The code around Claude decides what it may touch: only that person's notes, ten turns, two attempts at a story, seven cents. Then the Sprite goes back to sleep.

The front page runs one real night on a sample week, step by step. Five notes go in, and nobody tells it that two of them have nothing to do with the bread. It takes about 25 seconds, and Claude’s part costs under four cents.

## What it does

- **Record or import.** Up to 90 seconds a note. Works offline, installs like an app, needs no account.
- **Nights.** Off until you turn them on. In the morning there is a story, a question, or nothing.
- **Weave it yourself.** Pick one to three notes. Claude chooses the best parts from the words, and a sealed Sprite cuts them out of the sound. Every second of the story is something you said.
- **Back up with a passkey.** No email, no password. Every note is locked with its own key before Box stores it, and opens on any device with your passkey.
- **Find the days that go together.** Pinecone spots older notes on the same subject and offers them for the next story.
- **Delete for real.** Deleting a note destroys its key, so nothing left behind can be opened.

## Built with

| | What it does here |
|---|---|
| [**Fly.io Sprites**](https://fly.io/sprites/) | One Sprite is the agent's home: it sleeps, wakes for a visitor or for the night, and keeps its memory on disk. A second one, with its network switched off, runs FFmpeg on people's sound. Fly's connectors hold every provider key, so the app never sees one. |
| [**Deepgram**](https://deepgram.com/) | Live captions, and word timings accurate enough to cut on |
| [**Claude Sonnet 5.6**](https://www.anthropic.com/claude) | Runs the night with tools, and picks the parts of every story. It reads words and never gets the sound. |
| [**Box**](https://www.box.com/) | Stores the locked copies |
| [**Pinecone**](https://www.pinecone.io/) | Finds the days on the same subject, for the agent and for you. Text storage is off. |
| [**FFmpeg**](https://ffmpeg.org/) | Cuts and levels the story |

## How it works

```mermaid
flowchart LR
  A["Fly automation<br/>every hour"] -- wakes --> E
  D["Your device<br/>notes, words, stories"] -- "chosen notes, with permission,<br/>through Cloudflare" --> E
  subgraph Fly.io
    E["spool-editor<br/>Sprite"] -- "sound + cut list" --> C["spool-cutter<br/>Sprite, no internet"]
    C -- "MP3" --> E
  end
  E -- sound --> DG[Deepgram]
  E <-- "words, tools" --> CL[Claude]
  E -- "locked files" --> B[Box]
  E -- "masked words" --> P[Pinecone]
  E -- "story, transcript" --> D
```

**Privacy**

- Notes live in the browser. Captions, stories, backup and nights each ask first.
- What the agent remembers of past nights is locked like a note. Deleting any recording clears it.
- `spool.timidan.xyz` is a Cloudflare Worker (`deploy/relay.js`). It opens the pages while the Sprite wakes up and passes everything else to it. Its logs are off.
- Each backed-up note gets a random AES-256-GCM key, wrapped by a key only the app's Sprite holds. Box sees bytes, not notes.
- Every search is limited to the signed-in person's own notes, and Pinecone's answers are checked against that list.
- A paid step that fails is never repeated on its own.

## Run it

```bash
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements-desk.txt
SPOOL_PUBLIC_ORIGIN=http://localhost:8080 .venv/bin/python -m uvicorn listener:app --port 8080
```

Open [localhost:8080](http://localhost:8080). Recording, playing, searching and exporting work straight away. Captions, stories and backup switch on when the Fly connectors are set up.

```bash
.venv/bin/python -m unittest discover -s tests
```

`deploy/prepare.py` builds the two Sprite packages and `deploy/start` runs them. `deploy/night.json` is the Fly automation that wakes the agent. `deploy/relay.js` gives it its address, and `deploy/pages.py` gathers the pages for it.

| Path | |
|---|---|
| `public/` | The app and the landing page, in plain HTML, CSS and JavaScript |
| `listener.py` | Serves both |
| `visitor.py` `editor.py` `weave.py` | From chosen notes to a story |
| `night.py` | The agent: its tools, its limits, its memory |
| `vault.py` | Passkeys, locked backup, related days |
| `cutter.py` | The sealed Sprite |
| `providers.py` `budget.py` | The connectors, and the credit limits in front of them |

## Credits

Type: [Poltawski Nowy](https://fonts.google.com/specimen/Poltawski+Nowy) and [Onest](https://fonts.google.com/specimen/Onest). Icons: [Phosphor](https://phosphoricons.com/). The coast was painted with OpenAI's image model, and the sample notes are read by [VoxCPM2](https://huggingface.co/openbmb/VoxCPM2).
