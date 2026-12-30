# Ghar FM: build spec

A family radio. Every station on the dial is a family member. A grandparent opens one link, turns one
knob, hears static, then a grandchild's voice. One big button records a reply. At a time the
family picks, the whole family hears the same broadcast at the same moment.

Built for hackmas (30-31 Dec 2026). Original code only. Libraries are allowed if permissively licensed
and listed in the README. Never copy code from another project.

## Ground rules

- The core must work with no AI and no third-party service at runtime.
- Backend: Python 3.13, FastAPI, stdlib `sqlite3`, files on disk. No ORM, no other runtime dependency.
- Frontend: plain HTML, CSS and ES modules in `web/`. No build step, no framework, no CDN. Fonts are self-hosted.
- One process serves the API and `web/`.
- Small functions, type hints, comments only for a non-obvious "why".
- Do not commit, do not touch git. Stay inside your own folders (see Ownership).

## Ownership

| Part | Folders |
|---|---|
| Server | `server/`, `tests/`, `requirements.txt`, `requirements-dev.txt`, `Dockerfile` |
| Web | `web/` |

## Links and keys

A family has two secret keys (`secrets.token_urlsafe(24)`), stored only as SHA-256 hashes:

- `studio` key: family members. Can add stations, record, delete, read replies, schedule a broadcast.
- `radio` key: the grandparent, and anyone she shares it with. Can listen, reply, add a new voice (a station and
  its first message) and start a family broadcast. Can't change or delete what is there, or replace a planned show.

The browser that made a family remembers both keys (`localStorage`), so its radio also links to the Studio.

Pages read the key from the URL **fragment** (`/radio#KEY`, `/studio#KEY`), so it never reaches server
logs, and send it as the `X-Ghar-Key` header. No accounts, no cookies.

## API (JSON unless noted)

A reply names its speaker in an `X-Ghar-By` header (percent-encoded UTF-8), so names stay out of server logs.

Errors are `{"error": "short_code", "message": "plain sentence"}`. A missing or wrong key is 401.
A valid key with the wrong role is 403. Something belonging to another family is 404, never 403.

| Method and path | Role | Body | Returns |
|---|---|---|---|
| `GET /healthz` | - | | `{"ok": true}` |
| `GET /api/time` | - | | `{"now_ms": 1767090000000}` |
| `POST /api/families` | - | `{"name": "Sharma"}` | 201 `{"radio_key", "studio_key"}` |
| `POST /api/demo` | - | | 201, same shape. A fresh private family seeded from `server/seed/`, deleted after 24 h |
| `GET /api/family` | both | | the Family object below |
| `PUT /api/links/{radio or studio}` | studio | `{"key": "32 random characters"}` | 204, the old link stops working |
| `POST /api/stations` | both | `{"name": "Aarav", "relation": "Grandson, Pune"}` | 201 Station |
| `DELETE /api/stations/{id}` | studio; radio only if empty | | 204, removes its messages and files |
| `POST /api/stations/{id}/messages?duration_ms=9500` | studio; radio only the first | raw audio bytes | 201 Message |
| `POST /api/replies?duration_ms=9500&to=STATION_ID&about=MESSAGE_ID` | radio | raw audio bytes | 201 Message |
| `DELETE /api/messages/{id}` | studio | | 204 |
| `GET /api/audio/{id}` | both | | audio bytes, correct content type, `Cache-Control: private` |
| `PUT /api/broadcast` | studio; radio if nothing is planned | `{"starts_at_ms": 0, "title": "New Year"}` | Broadcast |
| `DELETE /api/broadcast` | studio; radio if the radio key started it | | 204 |
| `PUT /api/wallpaper` | studio | `{"wallpaper": "marigold"}` | `{"wallpaper", "photo"}` |
| `POST /api/wallpaper/photo` | studio | raw JPEG bytes | 201 `{"wallpaper": "photo", "photo": "id"}` |
| `DELETE /api/wallpaper/photo` | studio | | 204, back to plain if the photo was showing |
| `GET /api/wallpaper/photo/{id}` | both | | `image/jpeg`, `Cache-Control: private` |

```jsonc
// Family
{ "name": "Sharma", "role": "radio", "version": 12, "demo": false,
  "stations": [ { "id": "..", "name": "Aarav", "relation": "Grandson, Pune", "freq": 91.4,
                  "messages": [ { "id": "..", "duration_ms": 9500, "created_at_ms": 0 } ] } ],
  "replies": [],            // a Message plus "to": a station name, "" for everyone, null if unknown;
                            // "by": who spoke, or null; "about_ms": when the message it answers was made, or null
  "wallpaper": "plain",     // plain, marigold, cracker, wood or photo
  "photo": null,            // id of the family photo, which changes with every upload
  "broadcast": null }       // or the object below
// Broadcast: the playlist is frozen when it is scheduled
{ "title": "New Year", "starts_at_ms": 0, "ends_at_ms": 0,
  "items": [ { "message_id": "..", "station_id": "..", "offset_ms": 0, "duration_ms": 9500 } ] }
```

- `version` rises on every change to that family. `GET /api/family` sends it as an `ETag` and honours
  `If-None-Match` with 304. Pages poll every 2 s; that is the whole "live" mechanism.
  Radios poll on even seconds of the server clock, so a change such as a new wallpaper reaches all of them together.
- Messages are newest first. `freq` is assigned by the server: 88.0-108.0 MHz, one decimal, at least
  1.2 MHz between stations. At most 12 stations per family.
- Broadcast items: the newest message of each station in frequency order, 1200 ms of gap between them,
  first offset 2500 ms so the New Year bell rings alone. No messages gives 409. Deleting a message or station that is in the playlist removes
  the broadcast.

## Limits and safety

- Audio: 4 MB and 90 s at most, 500 ms at least. Read the body as a stream and stop at the limit.
  Detect the type from magic bytes (webm/EBML, ogg, mp4 `ftyp`, wav, mp3) and ignore the client's header.
  Anything else is 415.
- Wallpaper photo: JPEG only (magic bytes), 2 MB at most, one per family. A new one replaces the old file.
  The browser shrinks it to 1600 px and re-encodes it first, which also removes location data. Choosing
  `photo` without one is 409. An unknown wallpaper is 400.
- File names are server-generated ids, never client input. Names are 1-40 characters and relations 0-60
  after trimming; reject control characters.
- Rate limits, per IP and in memory: family and demo creation 40 per hour (judges may share one connection), uploads 20 per minute.
- At most 200 messages per family.
- Headers on every response: a CSP with `default-src 'self'`, `media-src 'self' blob:`, `img-src 'self' blob:`, no inline script
  or style; `Referrer-Policy: no-referrer`; `X-Content-Type-Options: nosniff`;
  `Permissions-Policy: microphone=(self)`; `X-Robots-Tag: noindex` on `/radio` and `/studio`.
- `GHAR_DATA_DIR` sets where the database and audio live (default `./data`). Expired demos are deleted
  when a new demo is created.
- SQLite: one connection per request, rollback journal (WAL is unsafe on network drives), foreign keys on, writes in transactions. If the database write
  fails after the file is saved, remove the file.

## Pages

`/` landing, `/radio` the radio, `/studio` the family side. Static files are under `/static/`
(`web/static/`). `web/index.html`, `web/radio.html` and `web/studio.html` are the three pages.

## Radio behaviour

1. The first tap turns the radio on, which also unlocks audio. The tubes warm up for about a second.
2. Turning the knob moves the needle. Between stations: static. Approaching one: static thins, a faint
   whistle slides in pitch, the voice emerges. Within 0.15 MHz the dial snaps gently and locks.
3. On lock the station's messages play newest first, then loop after a pause. The name and relation
   appear large. A new message for the locked station plays next, with no reload.
4. The reply button: press to start, press again to stop, hear "sent". Three clear states. Ask for the
   microphone only on the first press. If it is refused, say what to do in one plain sentence.
5. Broadcast: from 60 s before the start the dial shows a countdown. At the start every open radio
   retunes by itself and plays the item for the current server time, joining midway if it is late.
   Estimate the clock offset from the best round trip of 5 calls to `/api/time`. Afterwards control returns.
6. Everything works by touch, mouse, wheel and keyboard. The knob is a real `role="slider"` with arrow
   keys, Page Up/Down to jump station to station, and `aria-valuetext` such as "91.4, Aarav, playing".
7. Two large "previous station / next station" buttons for people who cannot turn a knob.
8. Interface text in English and Hindi from one dictionary, with a visible toggle that is remembered.

## Studio behaviour

- From 1000px wide and 560px tall, the Studio fits one screen: links and wallpaper are menus, each station is a
  row that opens, and only a long list scrolls inside its own card.
- With no key: name the family, then show the two links with copy buttons and a WhatsApp share link for
  the radio link. Say plainly that anyone with a link can use it.
- Add a station (name, relation). Record or pick a file for it, preview, then "Put on air".
- Shows each station's messages with delete, the grandparent's replies with a play button, and a form to
  schedule the broadcast (default: "Family time" at the next 8 pm, local time). A title with "New Year" in it
  adds the bells and fireworks.

## Landing

One screen: the radio itself, the line "Every station is someone you love.", a primary button
"Try the radio" (creates a demo and opens `/radio` in the same tab, offering the demo's studio link too)
and a secondary "Start your family's radio".
