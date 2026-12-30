import test from "node:test";
import assert from "node:assert/strict";
import { ListeningHistory } from "../static/history.js";

const station = (...ids) => ({ messages: ids.map(id => ({ id })) });

function storage(t, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  });
}

test("jewels clear only after every message has played and return for new arrivals", t => {
  let value = null;
  storage(t, { getItem: () => value, setItem: (_, ids) => { value = ids; } });
  const history = new ListeningHistory();
  assert.equal(history.hasNew(station()), false);
  assert.equal(history.hasNew(station("a", "b")), true);
  history.remember("a");
  assert.equal(history.hasNew(station("a", "b")), true);
  history.remember("b");
  const reloaded = new ListeningHistory();
  assert.equal(reloaded.hasNew(station("a", "b")), false);
  assert.equal(reloaded.hasNew(station("c", "a", "b")), true);
  assert.equal(reloaded.remember("a"), false);
});

test("history is bounded and keeps recent messages", t => {
  let value = JSON.stringify(Array.from({ length: 600 }, (_, i) => String(i)));
  storage(t, { getItem: () => value, setItem: (_, ids) => { value = ids; } });
  const history = new ListeningHistory();
  history.remember("latest");
  assert.equal(JSON.parse(value).length, 600);
  assert.equal(history.hasNew(station("0")), true);
  assert.equal(history.hasNew(station("latest")), false);
});

test("private browsing still tracks what played in memory", t => {
  const deny = () => { throw new Error("disabled"); };
  storage(t, { getItem: deny, setItem: deny });
  const history = new ListeningHistory();
  history.remember("one");
  assert.equal(history.hasNew(station("one")), false);
  assert.equal(history.hasNew(station("two")), true);
});
