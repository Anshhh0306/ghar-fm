import test from "node:test";
import assert from "node:assert/strict";
import { qr, reedSolomon } from "../static/qr.js";

const capacities = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
const formats = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
const versions = [0x07c94, 0x085bc, 0x09a99, 0x0a4d3];
const bits = list => list.reduce((word, bit) => word * 2 + Number(bit), 0);

test("byte mode chooses the smallest M version and returns a square of booleans", () => {
  for (const [i, limit] of capacities.entries()) {
    for (const length of [i ? capacities[i - 1] + 1 : 0, limit]) {
      const grid = qr("x".repeat(length));
      assert.equal(grid.length, 21 + 4 * i);
      for (const row of grid) {
        assert.equal(row.length, grid.length);
        assert.ok(row.every(bit => typeof bit === "boolean"));
      }
    }
  }
  assert.throws(() => qr("x".repeat(214)), RangeError);
  assert.throws(() => qr("आ".repeat(72)), RangeError);
});

test("finder patterns, separators, timing, dark module and both copies of metadata", () => {
  for (const [i, limit] of capacities.entries()) {
    const grid = qr("a".repeat(limit)), n = grid.length;
    for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      const rows = grid.slice(y, y + 7).map(row => bits(row.slice(x, x + 7)));
      assert.deepEqual(rows, [127, 65, 93, 93, 93, 65, 127]);
      for (let k = 0; k < 8; k++) {
        assert.equal(grid[y ? y - 1 : 7][x ? n - 1 - k : k], false);
        assert.equal(grid[y ? n - 1 - k : k][x ? x - 1 : 7], false);
      }
    }
    for (let k = 8; k < n - 8; k++) {
      assert.equal(grid[6][k], k % 2 === 0);
      assert.equal(grid[k][6], k % 2 === 0);
    }
    assert.equal(grid[n - 8][8], true);
    const col = grid.map(row => row[8]);
    const format = bits([...grid[8].slice(0, 6), grid[8][7], grid[8][8], col[7], ...col.slice(0, 6).reverse()]);
    assert.ok(formats.includes(format));
    assert.equal(bits([...col.slice(-7).reverse(), ...grid[8].slice(-8)]), format);
    if (i >= 6) {
      const top = grid.slice(0, 6).flatMap(row => row.slice(-11, -8));
      const left = Array.from({ length: 18 }, (_, k) => grid[n - 11 + k % 3][Math.floor(k / 3)]);
      assert.deepEqual(top, left);
      assert.equal(bits(top.reverse()), versions[i - 6]);
    }
  }
});

test("Reed-Solomon parity for the QR 1-M HELLO WORLD example", () => {
  const words = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(reedSolomon(words, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});
