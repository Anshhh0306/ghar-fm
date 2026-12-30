import test from "node:test";
import assert from "node:assert/strict";
import { neighbour, volumeStep } from "../static/controls.js";
import { photoSize } from "../static/photo.js";

test("side keys name the jump destination on either side and wrap", () => {
  const stations = [{ name: "Sunita", freq: 101.2 }, { name: "Rajesh", freq: 93.2 }, { name: "Aarav", freq: 97.4 }];
  assert.equal(neighbour(97.4, stations, -1).name, "Rajesh");
  assert.equal(neighbour(97.4, stations, 1).name, "Sunita");
  assert.equal(neighbour(93.2, stations, -1).name, "Sunita");
  assert.equal(neighbour(101.2, stations, 1).name, "Rajesh");
  assert.equal(neighbour(97, stations, 1).name, "Aarav");
});

test("no destination for an empty dial or the only station when tuned", () => {
  const station = { name: "मीरा", freq: 89.6 };
  for (const direction of [-1, 1]) {
    assert.equal(neighbour(98, [], direction), null);
    assert.equal(neighbour(89.6, [station], direction), null);
    assert.equal(neighbour(98, [station], direction), station);
  }
});

test("each volume key changes one segment and stops at the end", () => {
  assert.equal(volumeStep(0, -1), 0);
  assert.equal(volumeStep(100, 1), 100);
  for (let level = 0; level < 100; level += 10) {
    assert.equal(volumeStep(level, 1), level + 10);
    assert.equal(volumeStep(level + 10, -1), level);
  }
});

test("photos fit a 1600 pixel square without enlarging or losing a dimension", () => {
  assert.deepEqual(photoSize(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(photoSize(1000, 3000), { width: 533, height: 1600 });
  assert.deepEqual(photoSize(640, 480), { width: 640, height: 480 });
  assert.deepEqual(photoSize(1600, 1600), { width: 1600, height: 1600 });
  assert.deepEqual(photoSize(1, 5000), { width: 1, height: 1600 });
});
