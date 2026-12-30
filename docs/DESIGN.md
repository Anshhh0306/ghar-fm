# Ghar FM: design

**Feeling:** a dark living room, late evening, 31 December. The only light is an old valve radio.

**The hook:** the radio *is* the interface. It fills the screen and there is no app around it.
**The signature:** a working **magic eye**, the green tuning tube on 1950s radios. Its glowing fan is wide
open on static and closes to a thin line as you reach a person. It is the one thing on the page that is
green, and people will remember it. Everything else stays quiet.

This is an original radio. Do not reproduce a real brand, model or logo.

## Colour

| Token | Hex | Use |
|---|---|---|
| `--room` | `#14100e` | the dark room, page background |
| `--teak` | `#5b3320` | cabinet |
| `--teak-lit` | `#8a5433` | cabinet edges that catch the light |
| `--cloth` | `#c9b48a` | speaker cloth |
| `--ivory` | `#f3e6c8` | dial glass, keys, main text |
| `--lamp` | `#ffb454` | dial backlight, needle glow |
| `--eye` | `#6dffa0` | the magic eye only |
| `--onair` | `#e2452f` | recording and "on air" only |

The light has one source: the dial. It spills warm onto the cloth, the cabinet edge and a little of the
table below. Shadows agree with it. When the radio is off, everything is nearly dark.

## Type

- **Rozha One**: station names and the wordmark. It has Latin and Devanagari in one voice and feels like
  old Indian signage.
- **Mukta** 400/600: everything else, both scripts.
- Dial numerals: Mukta 600, tabular.

Both are SIL OFL. The `.woff2` files are already in `web/static/fonts/`; use those.
Body text is at least 18px, and station names are at least 40px on a phone. These are older eyes.

## Layout

```
phone (390)                      desktop
+--------------------+           +----------------------------------------+
| GHAR FM      हिंदी |           | GHAR FM                          हिंदी |
| +----------------+ |           |  +----------------------------------+  |
| | 88 . 96 . 104  | |  dial     |  |  cloth      |  88 . 92 .|96 . 108 |  |
| |      |  (eye)  | |           |  |  grille     |           |  (eye)  |  |
| +----------------+ |           |  |             |  AARAV              |  |
| AARAV              |  name     |  |             |  Grandson, Pune     |  |
| Grandson, Pune     |           |  | (o) volume              tuning (O) |  |
| ~~~ cloth ~~~~~~~~ |           |  +----------------------------------+  |
| <  ( big knob )  > |           |      [ Speak back to Aarav ]           |
| [ Speak back ]     |           +----------------------------------------+
+--------------------+
```

- Station names are lettered on the dial glass itself at their frequencies, the way old sets listed cities.
- On a phone the knob is at least 150px across and sits where a thumb reaches.
- The reply button is the only solid ivory block, and turns `--onair` while recording.
- Nothing scrolls on the radio page at 390x844 or 1440x900.

## Material

Build it in CSS and inline SVG: no stock images. Wood grain from an SVG turbulence filter, kept subtle.
Cloth is a woven repeating gradient. The dial is glass: one soft reflection, not several. The knob has a
knurled edge and an indicator, and turns with a little inertia.

## Motion

- Power on: lamp flickers once, the dial warms up over about 900 ms, then the eye opens.
- Tuning: needle, eye and sound all come from the same signal-strength number, so they always agree.
- Voice: the cloth and the lamp breathe very slightly with the loudness.
- Broadcast: at zero a bell rings alone and fireworks fill the screen for six seconds, then the first voice. They return with a rising bell phrase at the end.
- Nothing else moves. With `prefers-reduced-motion`, keep state changes and drop the flicker, breathing and fireworks.

## Sound

- Static: looped noise, band-passed, with slow random swells. Never harsh; peak well below the voice.
- Voice chain: high-pass 160 Hz, low-pass 5.5 kHz, gentle saturation, compressor. It should sound like a
  warm radio and stay completely intelligible.
- Heterodyne whistle: very quiet, only near the edge of a station.
- A small mechanical click when a station locks and when the power switch turns.

## Words

Plain, warm and short, for someone who does not use apps.
"Turn the knob to find your family." / "अपनों को ढूँढने के लिए घुंडी घुमाइए।"
"Speak back to Aarav" / "Recording. Tap when you are done." / "Sent to your family."
Never: submit, upload, sync, user, content, permission denied.

## Avoid

Purple gradients, glass cards, emoji as icons, a row of three feature cards, em dashes in the interface,
confetti, and any text on the radio page explaining what the radio is.
