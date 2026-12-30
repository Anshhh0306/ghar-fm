# Security

## How access works

Each family has two random keys, one for the radio and one for the studio. The key is the part of the link after
`#`, which browsers do not send in page requests. The app sends it in the `X-Ghar-Key` header, and the server stores
only its SHA-256 hash. A lost link cannot be recovered. Demo keys start with `demo`, so the page can say that a demo
has ended.

**Anyone holding a link can use it.** Treat it like a house key. If one leaks, press **Make a new link** in the
Studio: the old link stops working and nothing else is lost. Studio keys can delete, so share that link least.

## What the server checks

- Every request is limited to the family its key belongs to. A radio key can listen,
  reply, hear replies, add a new voice and start a broadcast. It cannot delete a voice, change the wallpaper, or stop a
  broadcast that someone else started.
- Uploads are recognised by their content, not their name or declared type. Limit: 4 MB and 90 seconds.
- The family photo is JPEG only, 2 MB at most, and opens only with that family's key. The browser re-encodes it before
  upload, which removes the location saved in the original.
- The QR code for a second radio is drawn in the browser, so no other service sees the private link.
- Family creation and uploads are rate limited. Names are length-checked and shown as text, never as HTML.
- Pages use a strict content security policy: no inline scripts and nothing loaded from other sites.
- Demo families are deleted after 72 hours, when the next demo is created.

Recordings are not end-to-end encrypted. Whoever runs the server can reach the files.

## Reporting a problem

Please open a GitHub issue without including a real family link.
