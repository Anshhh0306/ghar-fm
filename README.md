# Ghar FM

**A radio where every station is someone you love.**

![The radio tuned to Aarav](docs/images/radio.png)

Dadi knows how to use a radio. So her family became the stations. She turns one knob, hears static, and then her
grandson. One big button lets her speak back. She never types, logs in or searches for a chat.

On New Year's Eve every radio in the family tunes itself to the same broadcast, at the same moment, in every city.

> **One radio. One midnight. The whole family in the same room.**

![The family broadcast on air](docs/images/on-air.png)

## Try it in one minute

1. Open the site and press **Try the radio**. No account is needed.
2. Turn it on, then drag the big knob until a voice comes through the static.
3. Press **Hear the midnight broadcast now**.
4. Press **Copy radio link** and open it on a second device to hear both together.

## Why

HelpAge India's 2026 report found that among older people living alone, only 37% regularly talk with their family.
A call is better whenever both people are free. Ghar FM is for the hours when they are not.

| | Both must be free | One knob, no chat to find | Whole family hears it together |
|---|:-:|:-:|:-:|
| Phone or video call | Yes | No | Only if everyone joins |
| Voice note | No | No | No |
| **Ghar FM** | **No** | **Yes** | **Yes** |

## How everyone hears the same second

Phone clocks are often wrong, so no radio trusts its own. Each one asks the server for the time five times, keeps the
fastest answer, and works out the difference. It then calculates which clip should be playing and how far into it.
A late radio joins in the middle, like real radio.

We tested three radios in one browser: a normal one, one with its clock 7 seconds wrong, and one that joined late with
its clock 4 seconds wrong. **All scheduled their clips within 3 ms of the intended time.** Separate devices will differ
more, because of the network and speaker delay (Bluetooth especially).

## What is inside

| Part | What it does |
|---|---|
| `web/` | Plain HTML, CSS and JavaScript with no build step. The static, whistle and warm voice are made live with Web Audio. |
| `server/` | FastAPI and SQLite. Audio is stored as files. |
| `tests/`, `web/tests/` | 38 server tests and 19 browser logic tests. |

No AI runs in the app, so there is no quota to run out. English and Hindi throughout. Works with a keyboard and
respects reduced motion. Privacy details are in [SECURITY.md](SECURITY.md).

## Run it

```sh
python -m venv .venv
.venv/bin/pip install -r requirements-dev.txt        # Windows: .venv\Scripts\pip
.venv/bin/python -m uvicorn server.app:app --port 8000
```

Open http://localhost:8000. Tests: `python -m pytest` and `node --test web/tests`.

## Known limits

- The radio must be open and switched on to join a broadcast. Browsers do not allow a page to start sound by itself.
- A lost family link cannot be recovered.
- It has not been tested with real grandparents yet. That is the next step.

## How it was made

Built during hackmas, 30 to 31 December 2026. AI tools wrote much of the code: OpenAI Codex (the web pages),
Google Antigravity (the server) and Claude (specification, review, testing and fixes). The demo family is
fictional, and its voices are AI-generated. Real families record their own.

Fonts: Rozha One and Mukta, under the SIL Open Font License. Code: [MIT](LICENSE).
