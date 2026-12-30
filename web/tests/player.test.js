import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { Player } from "../static/player.js";

function radio(t) {
  const requests = new Map();
  const heard = [];
  const engine = {
    load(id) {
      if (!requests.has(id)) requests.set(id, Promise.withResolvers());
      return requests.get(id).promise;
    },
    stop() {},
    play(id, offset, end, delay) { heard.push({ id, offset, end, delay }); }
  };
  const clock = { now: 0 };
  const reports = [];
  const player = new Player(engine, () => clock.now, status => reports.push(status));
  t.after(() => player.reset());
  return { player, clock, reports, heard, requests };
}

const station = (...ids) => ({ id: "a", messages: ids.map(id => ({ id })) });

test("a stale fetch cannot interrupt another station", async t => {
  const { player, requests, heard } = radio(t);
  player.listen(station("old"));
  player.listen({ id: "b", messages: [{ id: "new" }] });
  requests.get("new").resolve("new");
  requests.get("old").resolve("old");
  await flush();
  assert.deepEqual(heard.map(p => p.id), ["new"]);
});

test("a new arrival plays next without cutting off the current message", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { player, requests, heard } = radio(t);
  player.listen(station("current", "older"));
  requests.get("current").resolve("current");
  await flush();
  player.listen(station("new", "current", "older"));
  assert.equal(heard.length, 1);
  heard[0].end();
  t.mock.timers.tick(400);
  requests.get("new").resolve("new");
  await flush();
  assert.equal(heard[1].id, "new");
});

test("a broken recording is skipped and the playlist loops after a pause", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { player, requests, heard, reports } = radio(t);
  player.listen(station("broken", "ok"));
  requests.get("broken").reject(new Error("badAudio"));
  requests.get("ok").resolve("ok");
  await flush();
  assert.equal(reports.at(-1), "badAudio");
  t.mock.timers.tick(1800);
  t.mock.timers.tick(380);
  await flush();
  assert.equal(heard[0].id, "ok");
  heard[0].end();
  t.mock.timers.tick(380);
  t.mock.timers.tick(1600);
  await flush();
  assert.equal(reports.at(-1), "badAudio");
});

test("broadcast seeks after decode, rejoins on wake and drops expired items", async t => {
  const { player, requests, heard, clock } = radio(t);
  const item = { message_id: "one", offset_ms: 0, duration_ms: 8000 };
  const show = { items: [item], starts_at_ms: 100, ends_at_ms: 8100 };
  clock.now = 100;
  player.broadcast(show, item);
  clock.now = 1600;
  requests.get("one").resolve("one");
  await flush();
  assert.equal(heard[0].offset, 1.5);
  clock.now = 6600;
  player.broadcast(show, item, true);
  await flush();
  assert.equal(heard[1].offset, 6.5);
  player.broadcast(show, item, true);
  clock.now = 8100;
  await flush();
  assert.equal(heard.length, 2);
});

test("queued clips keep their first syllable when the display ticks late", async t => {
  const { player, requests, heard, clock } = radio(t);
  const first = { message_id: "a", offset_ms: 0, duration_ms: 800 };
  const next = { message_id: "b", offset_ms: 2000, duration_ms: 500 };
  const show = { starts_at_ms: 1000, ends_at_ms: 3500, items: [first, next] };
  clock.now = 700;
  player.broadcast(show, first);
  requests.get("a").resolve("a");
  requests.get("b").resolve("b");
  clock.now = 750;
  await flush();
  clock.now = 1098;
  player.broadcast({ ...show }, first);
  await flush();
  clock.now = 1850;
  player.broadcast(show, next);
  await flush();
  clock.now = 3036;
  player.broadcast(show, next);
  await flush();
  assert.deepEqual(heard.map(p => [p.id, p.offset, p.delay]), [["a", 0, .25], ["b", 0, 1.15]]);
});

test("clock corrections reschedule a queued voice before or after its start", async t => {
  const { player, requests, heard, clock } = radio(t);
  const item = { message_id: "a", offset_ms: 1200, duration_ms: 2000 };
  const show = { starts_at_ms: 100, ends_at_ms: 3300, items: [item] };
  clock.now = 900;
  player.broadcast(show, item);
  requests.get("a").resolve("a");
  await flush();
  clock.now = 1100;
  player.broadcast(show, item, true);
  await flush();
  clock.now = 1400;
  player.broadcast(show, item, true);
  await flush();
  assert.deepEqual(heard.map(p => [p.offset, p.delay]), [[0, .4], [0, .2], [.1, 0]]);
});
