# Ghar FM

**A radio where every station is someone you love.** Try it: **https://ghar-fm.azurewebsites.net**

![The radio tuned to Aarav](docs/images/radio.png)

Dadi knows how to use a radio. So her family became the stations. She turns one knob, hears static, and then her
grandson. One red button lets her speak back. She never types, logs in or searches for a chat.

The family also picks a time: Sunday evening, her birthday, Diwali, New Year. At that moment every radio in the family
tunes itself to the same broadcast, in every city.

> **One radio. One moment. The whole family in the same room.**

![The family broadcast on air](docs/images/on-air.png)

## Try it in one minute

1. Open **https://ghar-fm.azurewebsites.net** and press **Try the radio**. No account is needed, and you get your own
   private demo family.
2. Turn it on, then drag the big knob until a voice comes through the static.
3. Press **Add your voice**, talk, and say who you are. You are now a station on the dial.
4. On a laptop, press **Use your phone as a second radio** and scan the code.
5. Press **Hear the whole family together**. Both devices count down together, and your voice is in the show.
   The demo plays the New Year special, with bells and fireworks. Other broadcasts keep to the voices.

![Adding your voice](docs/images/add-voice.png)

## Made for her, not for us

- Whoever is speaking is the biggest thing on the screen. The keys use words, and the side keys carry the next person's name.
- Everything works with single taps. Turning the knob is a pleasure, never a requirement.
- The keys never move: not during a broadcast, not when the family changes the wallpaper.
- The family picks the wallpaper from the Studio, even their own photo, and every radio changes together.
- If a link leaks, the family makes a new one and the old one stops working. Nothing else is lost.
- Anyone with the radio link can add their voice, with no app or account. Only the Studio link can delete.
- Anyone can step out of a family broadcast and back in. Whoever started it can stop it for everyone.
- Everyone can hear the replies. Each one says who spoke, to whom, when, and which message it answers.
- The first visit asks for a language, then offers a short guide that points at the real buttons and moves on as you use them. The Studio has its own. **Guide** at the top brings it back.
- One language at a time. In Hindi, the demo family's names, relations and cities are in Hindi too.
- On a laptop, the radio and the Studio each fit on one screen.

![The family side, with the wallpaper menu open](docs/images/studio.png)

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
| `tests/`, `web/tests/` | 56 server tests and 39 browser logic tests. GitHub runs them on every push. |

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
- One real family has tried it, for one evening: a grandmother, an uncle, an aunt and cousins. They found bugs that
  the tests had missed, now fixed. Nobody has used it for weeks yet.

## How it was made

Built during hackmas, 30 to 31 December 2026. AI tools wrote much of the code: OpenAI Codex (the web pages),
Google Antigravity (the server) and Claude (specification, review, testing and fixes). The demo family is
fictional, and its voices are AI-generated. Real families record their own.

Font: Mukta, under the SIL Open Font License. Code: [MIT](LICENSE).
