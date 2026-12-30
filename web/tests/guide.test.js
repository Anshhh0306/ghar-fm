import test from "node:test";
import assert from "node:assert/strict";
import { place } from "../static/guide.js";

const phone = { width: 390, height: 844 }, laptop = { width: 1366, height: 695 }, box = { width: 370, height: 170 };
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const covers = (spot, t) => spot.left < t.right && spot.left + box.width > t.left && spot.top < t.bottom && spot.top + box.height > t.top;

test("the guide sits next to its control, on screen, and never covers it", () => {
  for (const [view, target] of [
    [phone, rect(15, 480, 360, 88)], [phone, rect(15, 740, 170, 68)], [phone, rect(310, 10, 65, 46)],
    [laptop, rect(1180, 20, 90, 46)], [laptop, rect(660, 100, 680, 560)], [laptop, rect(20, 60, 700, 600)]
  ]) {
    const spot = place(target, box, view);
    assert.equal(covers(spot, target), false);
    assert.ok(spot.left >= 8 && spot.top >= 8 && spot.left + box.width <= view.width - 8 && spot.top + box.height <= view.height - 8);
  }
});

test("a control that fills the screen still gets a guide on screen", () => {
  assert.deepEqual(place(rect(0, 0, 390, 844), box, phone), { left: 10, top: 666 });
});
