import test from "node:test";
import assert from "node:assert/strict";

// api.js installs a hashchange listener at import time.
globalThis.window = { addEventListener() {} };
const { bellSamples, Engine } = await import("../static/engine.js");
delete globalThis.window;

const peak = samples => samples.reduce((p, x) => Math.max(p, Math.abs(x)), 0);

test("the strike fades before the first voice and both bells start and end at zero", () => {
  const rate = 24000;
  const opening = bellSamples(false), closing = bellSamples(true);
  assert.equal(opening.length, rate * 5);
  assert.equal(closing.length, rate * 6);
  assert.ok(Math.abs(20 * Math.log10(peak(opening)) + 8.7) < 1);
  // The first voice starts 2.5 s after the strike.
  assert.ok(peak(opening.subarray(rate * 2.5)) + 10 ** (-1 / 20) < 1);
  assert.ok(Math.abs(20 * Math.log10(peak(closing)) + 9) < 1);
  for (const samples of [opening, closing]) {
    assert.equal(samples[0], 0);
    assert.equal(samples.at(-1), 0);
    assert.ok(peak(samples.subarray(-rate / 10)) < .002);
  }
});

test("bells cue once against the clip clock, seek after a jump and stop on power off", () => {
  const starts = [], stops = [], master = {};
  const context = {
    currentTime: 3, state: "running",
    createBuffer: (_, length, rate) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) }),
    createBufferSource: () => ({
      connect() {}, start: (...args) => starts.push(args), stop: time => stops.push(time)
    }),
    createGain: () => ({ gain: { setTargetAtTime() {} }, connect: node => assert.equal(node, master) })
  };
  const engine = Object.assign(Object.create(Engine.prototype), { context, master });
  const show = { starts_at_ms: 1000, ends_at_ms: 9100 };
  const tick = ms => engine.bells(show, () => ms);
  tick(649);
  assert.equal(starts.length, 0);
  tick(750);
  context.currentTime += .3;
  tick(1050);
  assert.deepEqual(starts, [[3.25, 0]]);
  tick(2540);
  assert.deepEqual(starts.at(-1), [3.3, 1.54]);
  tick(8900);
  assert.deepEqual(starts.at(-1), [3.5, 0]);
  engine.bells(null, () => 9000);
  assert.equal(stops.length, 3);
  tick(13400);
  assert.deepEqual(starts.at(-1), [3.3, 4.3]);
  engine.bells(null, () => 13400);
  assert.equal(stops.length, 4);
  tick(15100);
  assert.equal(starts.length, 4);
});
