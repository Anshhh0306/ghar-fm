import test from "node:test";
import assert from "node:assert/strict";
import { nearestStation, snap, signalStrength, jump, clockOffset, broadcastPosition } from "../static/tuner.js";

const a = { freq: 91.4 };
const b = { freq: 100 };
const stations = [b, a];

test("nearest station works with an empty or unsorted dial", () => {
  assert.equal(nearestStation(98, []), null);
  assert.equal(nearestStation(94, stations), a);
  assert.equal(nearestStation(108, stations), b);
  assert.equal(nearestStation(88, stations), a);
});

test("snap is inclusive and handles binary floating point", () => {
  for (const offset of [-.15, 0, .15]) assert.equal(snap(91.4 + offset, a), a.freq);
  assert.equal(snap(91.551, a), 91.551);
  assert.equal(snap(110, null), 108);
  assert.equal(snap(85, null), 88);
});

test("strength rises continuously towards lock from either side", () => {
  assert.equal(signalStrength(97, null), 0);
  assert.equal(signalStrength(90, a), 0);
  assert.equal(signalStrength(91.4, a), 1);
  for (let i = 1; i < 120; i++) {
    const s = signalStrength(100 - i / 100, b);
    assert.ok(s >= 0 && s <= 1);
    assert.equal(s, signalStrength(100 + i / 100, b));
    assert.ok(s <= signalStrength(100 - (i - 1) / 100, b));
  }
});

test("station jumps wrap, sorted by frequency without mutating", () => {
  assert.equal(jump(91.4, stations, 1), 100);
  assert.equal(jump(91.4, stations, -1), 100);
  assert.equal(jump(100, stations, 1), 91.4);
  assert.equal(jump(95, stations, -1), 91.4);
  assert.equal(jump(95, [], 1), 95);
  assert.deepEqual(stations, [b, a]);
});

test("broadcast intervals include their start, exclude their end and preserve gaps", () => {
  const first = { offset_ms: 0, duration_ms: 900 };
  const last = { offset_ms: 2100, duration_ms: 700 };
  const show = { starts_at_ms: 1000, ends_at_ms: 3800, items: [first, last] };
  assert.equal(broadcastPosition(null, 0), null);
  assert.equal(broadcastPosition(show, 999), null);
  assert.deepEqual(broadcastPosition(show, 1000), { item: first, position: 0 });
  assert.equal(broadcastPosition(show, 1900).item, null);
  assert.equal(broadcastPosition(show, 3099).item, null);
  assert.deepEqual(broadcastPosition(show, 3560), { item: last, position: 460 });
  assert.equal(broadcastPosition(show, 3800), null);
});

test("best round trip gives midpoint correction in either direction", () => {
  assert.equal(clockOffset([]), 0);
  assert.equal(clockOffset([{ start: 0, end: 90, now_ms: 0 }, { start: 100, end: 110, now_ms: 120 }]), 15);
  assert.equal(clockOffset([{ start: 200, end: 206, now_ms: 190 }]), -13);
});
