# MemoPet 🐱

[![CI](https://github.com/Nice0o0/memopet/actions/workflows/ci.yml/badge.svg)](https://github.com/Nice0o0/memopet/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)

**A virtual pet whose brain is one RWKV-7 recurrent-state tensor: its whole memory is a 12.8 MB tensor** (6.4 MB on the 0.4B tier — the HUD computes it from the base model). Save it, fork it, carry it away.

**English** | [中文](README.zh-CN.md)

![MemoPet](docs/screenshot.png)

## Gameplay in pictures

| | |
|---|---|
| ![Streaming replies](docs/demo-streaming.png) | **Token-by-token streaming**: the bubble fills as it speaks (▌ is the streaming cursor) |
| ![Dream mechanic](docs/demo-dream.png) | **Dreams**: leave for more than 6 hours and it dreams before responding — the dream is written into the state and becomes a real memory (it shows up in the diary as "做了一个梦" and it will retell it after waking) |
| ![Fork](docs/demo-fork.png) | **🧬 Fork**: one click copies this instant's brain into a new pet (the "小饼·镜像体" in the shot is AGE 0D yet carries all 14 memories and meter values, growing independently); **⬇️ Export / 📥 Import**: the save file *is* the cat — download it, hand it to a friend |

Feed it, play with it, scold it — every experience is genuinely written into its
recurrent state and slowly shapes its personality. Leave it alone too long and it
gets hungry and dreams; **fork = copy the tensor** (two parallel universes for the
same cat, growing independently from then on); **save = store the tensor** (a
12.8 MB `.pt` file — copy it away and you have given it away). KV-cache models
cannot do this toy: their memory grows without bound with conversation length and
is tied to token positions. RWKV's memory is constant-size — save it, slice it,
carry it around.

## What you can do

| Action | Effect |
|---|---|
| 🍖 Feed / 🎾 Play / 🫳 Pet / 🙀 Scold / 🛁 Bathe (it hates this) / ✨ Brush | The experience is written into the brain; hunger and mood shift |
| 💬 Chat | Free conversation; the last 3 events stay visible as "memories" |
| 🌙 Leave it alone | Come back after 6+ hours (configurable): it dreams first, the dream becomes memory; hunger decays with time |
| 🧬 Fork | Copy this instant's brain into a new pet; each grows independently afterwards |
| 📈 Growth profile | Per-layer cosine between current and birth brain — "what did you raise this cat into"; the layer most changed by experience is obvious at a glance |
| 🕰️ Time travel | An automatic snapshot every day (last 3 kept); one click returns to the previous one — everything after it rolls back |
| ⬇️ Export / 📥 Import | The save *is* the cat (a 12.8 MB `.pt`); download to give away, import to adopt |
| 🙏 Release | Delete its state tensor — this cat's personality disappears from the universe (unrecoverable) |
| Choose a persona at adoption | Inject an S₀ trained by stateswap: born catgirl vs blank slate |

## Running it

Prerequisites: NVIDIA GPU (≥8 GB), a Python 3.12 environment, and a local
[stateswap](https://github.com/Nice0o0/stateswap) checkout (provides the RWKV-7
weight conversion, the World vocabulary and the engine dependency) with the
converted 1.5B weights (`pip install -e <stateswap dir>` once).

```bash
# Option 1: one-click launcher (double-click start_pet.bat on Windows, bash start_pet.sh on Linux)
# Option 2: from the memopet repo root, reusing stateswap's venv:
python -m memopet.server --port 8001
# open http://127.0.0.1:8001 — pick a name and adopt
```

Common flags: `--model/--vocab` override the weight paths (default to the sibling
`../rwkv/`); `--dream-gap-hours 6` sets the dream trigger (`0.001` demoes it
immediately); `--s0-dir` sets the birth-persona directory.

## How it "remembers"

- **Brain**: one fla Cache per cat (24 layers of recurrent state), evolving token by
  token with every interaction and **persistent across restarts**
- **Genesis**: at adoption the "who it is" is pre-filled into the state, so that
  experience is there forever; optionally a **birth persona** (an S₀ injected from
  stateswap — born with a personality vs raised from a blank slate are two play styles)
- **Recent-event replay**: the last 3 events are pasted into the prompt as visible
  text (the 1.5B base is weak at holding state facts — a measured result from the
  stateswap project; bounded replay compensates in the engineering layer)
- **Degeneration guard**: the brain is snapshotted before each turn; a reply that
  collapses into repetition or garbage is rolled back so poisoned content never
  enters long-term memory
- **Dreams**: once the gap since the last interaction passes the threshold it
  dreams first — the dream is generated from the current brain state and written
  back as a real memory; content varies with hunger, mood and absence length, and
  never quotes the previous dream
- **The cost of time passing**: hunger decays every hour and mood drifts slowly
  back to the midpoint — not coming back to play really does starve it
- **State management**: at most 8 cats resident on the GPU (LRU-evicted to CPU);
  the birth brain is kept rank-4 compressed (~1.6 MB per cat) for growth-profile
  comparison
- **Automatic snapshots**: one snapshot per day of cohabitation (last 3 kept),
  supporting time travel
- **Base fingerprint**: saves are bound to the base model (1.5B / 0.4B kept apart);
  mismatched saves are skipped at startup — launch with the corresponding base to
  bring that cat home

## Research

- [Idle-drift experiment](docs/idle-drift.md) — a state pet left alone for 9 days:
  **wall-clock idling causes zero decay of the persisted state** (drawing a clear
  boundary against HART's in-sequence Placeholder Idling Decay); but the state
  memorizes conversational scaffolding verbatim, so unanchored probes trigger
  fragment playback; and a dream is a state-conditioned memory recombination.
  Raw data in `docs/idle-drift.json`. (Report is in Chinese.)

## Architecture and API

```
memopet/pet.py     PetHome: persistent-state engine (genesis/interact/dream/save-load/fork/guard)
memopet/server.py  FastAPI: REST API + hosting the dependency-free WebUI
web/               single-page frontend (cat bay / stage / diary)
pets/<id>.pt       save = meta + diary + 24 layers of state tensors (~13 MB per cat)
```

```bash
# Adopt a born-catgirl, then feed it
curl -X POST localhost:8001/api/pets -H "Content-Type: application/json" \
  -d '{"name":"年糕","persona_id":"neko-1.5b-mt"}'
curl -X POST localhost:8001/api/pets/<id>/interact -H "Content-Type: application/json" \
  -d '{"action":"feed"}'
```

Other endpoints: `GET /api/pets` · `GET /api/personas` · `POST /api/pets/{id}/interact/stream`
(SSE, token by token) · `POST /api/pets/{id}/fork` · `GET /api/pets/{id}/save` (export) ·
`POST /api/pets/import` (import; raw body holds the `.pt` bytes — trusted sources only) ·
`DELETE /api/pets/{id}`

## Roadmap

- [x] Birth personas: inject a trained S₀ at adoption (the neko family is an out-of-the-box catgirl; factory-generated custom corpora await an LLM key)
- [x] Dream mechanic: come back after a long absence and it dreams first; the dream is written into the state as memory
- [x] Save export/import (send a fork to a friend)
- [x] 0.4B tier (`--model models/rwkv7-0.4b-world-hf`; saves are isolated by base fingerprint, each tier grows its own)

## Acknowledgements

Built on [stateswap](https://github.com/Nice0o0/stateswap) (RWKV-7 S₀ state tuning
and serving stack), [flash-linear-attention](https://github.com/fla-org/flash-linear-attention),
and [BlinkDL/RWKV-LM](https://github.com/BlinkDL/RWKV-LM).

## License

MIT
