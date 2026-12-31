import test from "node:test";
import assert from "node:assert/strict";

globalThis.window = { addEventListener() {} };
const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
const { publication, drawCode } = await import("../static/demo.js");
const { sendClip } = await import("../static/api.js");
const { typed } = await import("../static/replies.js");
if (storage) Object.defineProperty(globalThis, "localStorage", storage);
else delete globalThis.localStorage;
delete globalThis.window;

const clip = { duration: 1600, blob: new Blob(["voice"]) };
const details = { name: "Meera", relation: "Friend" };
const station = { id: "new", ...details };
const family = { demo: true, role: "radio", stations: [station] };

function api(t, ...responses) {
  const calls = [];
  globalThis.location = { hash: "#listener" };
  t.after(() => { delete globalThis.location; });
  t.mock.method(globalThis, "fetch", async (url, { method, headers, body }) => {
    calls.push([method, url, headers["X-Ghar-Key"], body]);
    const reply = responses.shift();
    return typeof reply === "number" ? new Response(null, { status: reply }) : Response.json(reply);
  });
  return calls;
}

test("demo voice waits for submit, uses Studio for both writes and radio for the refresh and replies", async t => {
  const calls = api(t, station, {}, family, {});
  const job = publication(clip, "studio");
  assert.equal(calls.length, 0);
  assert.deepEqual(await job.submit(details), { family, id: "new" });
  await sendClip("replies", { ...clip, reply: { to: "a&b", by: "दादी" } });
  assert.deepEqual(calls, [
    ["POST", "/api/stations", "studio", JSON.stringify(details)],
    ["POST", "/api/stations/new/messages?duration_ms=1600", "studio", clip.blob],
    ["GET", "/api/family", "listener", undefined],
    ["POST", "/api/replies?duration_ms=1600&to=a%26b", "listener", clip.blob]
  ]);
});

test("a failed upload deletes only the newly created station and keeps the clip for retry", async t => {
  const calls = api(t, station, 500, 204, { id: "retry" }, {}, family);
  const job = publication(clip, "studio");
  await assert.rejects(job.submit(details), /connection/);
  assert.deepEqual(calls[2], ["DELETE", "/api/stations/new", "studio", undefined]);
  assert.equal(job.saved, false);
  await job.submit(details);
  assert.deepEqual(calls[4], ["POST", "/api/stations/retry/messages?duration_ms=1600", "studio", clip.blob]);
});

test("a voice goes into the station that was waiting for it, which a failed upload never deletes", async t => {
  const calls = api(t, 500, {}, family);
  const job = publication(clip, "listener");
  await assert.rejects(job.submit(details, "waiting"), /connection/);
  assert.deepEqual(await job.submit(details, "waiting"), { family, id: "waiting" });
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [
    ["POST", "/api/stations/waiting/messages?duration_ms=1600"],
    ["POST", "/api/stations/waiting/messages?duration_ms=1600"],
    ["GET", "/api/family"]
  ]);
});

test("typed names are offered again in the same place, without repeats or the elders' own buttons", () => {
  const elders = ["Dadi", "Dada", "Nani", "Nana"];
  assert.deepEqual(typed(["Dadi"], elders), []);
  assert.deepEqual(typed(["", "Rohan", "दादी", "Thami", "Rohan"], elders), ["Rohan", "Thami"]);
  assert.deepEqual(typed(["A", "B", "C", "D", "E"], elders), ["B", "C", "D", "E"]);
});

test("if cleanup loses its connection, retry removes the empty station before posting again", async t => {
  const calls = api(t, station, 500, 503, 404, station, {}, family);
  const job = publication(clip, "studio");
  await assert.rejects(job.submit(details), /cleanupFailed/);
  await job.submit(details);
  assert.deepEqual(calls.map(call => call[0]), ["POST", "POST", "DELETE", "DELETE", "POST", "POST", "GET"]);
});

test("a full dial does not trigger an upload or cleanup", async t => {
  const calls = api(t, 409);
  await assert.rejects(publication(clip, "studio").submit(details), /stationLimit/);
  assert.equal(calls.length, 1);
});

test("a failed family refresh retries only the read", async t => {
  const calls = api(t, station, {}, 503, family);
  const job = publication(clip, "studio");
  await assert.rejects(job.submit(details), /connection/);
  assert.equal(job.saved, true);
  assert.deepEqual(await job.submit(details), { family, id: "new" });
  assert.deepEqual(calls.map(call => call[0]), ["POST", "POST", "GET", "GET"]);
});

test("the QR path leaves four clear modules on every edge", () => {
  const attrs = {};
  const svg = {
    querySelector(selector) { assert.equal(selector, "path"); return this; },
    setAttribute(key, value) { attrs[key] = value; }
  };
  drawCode(svg, "https://example.org/radio#" + "x".repeat(32));
  assert.equal(attrs.viewBox, "-4 -4 41 41");
  assert.match(attrs.d, /^M0 0h7v1H0Z/);
  assert.match(attrs.d, /M26 0h7v1H26Z/);
  assert.match(attrs.d, /M0 32h7v1H0Z/);
});
