// Model 2, level M. Data codewords, number of blocks, parity bytes per block.
const layouts = [
  [16, 1, 10], [28, 1, 16], [44, 1, 26], [64, 2, 18], [86, 2, 24],
  [108, 4, 16], [124, 4, 18], [154, 4, 22], [182, 5, 22], [216, 5, 26]
];

function multiply(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    b >>= 1;
    a <<= 1;
    if (a & 256) a ^= 0x11d;
  }
  return result;
}

export function reedSolomon(data, count) {
  const generator = [1];
  let root = 1;
  for (let i = 0; i < count; i++) {
    generator.push(0);
    for (let j = i + 1; j > 0; j--) generator[j] ^= multiply(generator[j - 1], root);
    root = multiply(root, 2);
  }
  const work = [...data, ...Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = work[i];
    for (let j = 0; j <= count; j++) work[i + j] ^= multiply(generator[j], factor);
  }
  return work.slice(data.length);
}

function codewords(bytes, version) {
  const [capacity, count, parity] = layouts[version - 1];
  // The mode and terminator are four bits each. Version 10 has a 16-bit length.
  const data = [];
  let half = 4;
  const length = version === 10 ? [0, bytes.length] : [bytes.length];
  for (const byte of [...length, ...bytes]) {
    data.push((half << 4) | (byte >> 4));
    half = byte & 15;
  }
  data.push(half << 4);
  for (let i = 0; data.length < capacity; i++) data.push(i % 2 ? 0x11 : 0xec);

  const blocks = [];
  const short = Math.floor(capacity / count);
  for (let i = 0; i < count; i++) {
    const size = i < count - capacity % count ? short : short + 1;
    blocks.push(data.splice(0, size));
  }
  const result = [];
  for (const group of [blocks, blocks.map(block => reedSolomon(block, parity))]) {
    for (let i = 0; i < group.at(-1).length; i++) {
      for (const block of group) if (i < block.length) result.push(block[i]);
    }
  }
  return result;
}

function bch(value, bits, polynomial) {
  const data = value << bits;
  let remainder = data;
  for (let i = 31 - Math.clz32(value); i >= 0; i--) {
    if (remainder & (1 << (i + bits))) remainder ^= polynomial << i;
  }
  return data | remainder;
}

function patterns(version, mask) {
  const n = 17 + 4 * version;
  const grid = Array.from({ length: n }, () => Array(n).fill(null));
  function target(x, y, radius) {
    for (let r = Math.max(0, y - radius); r <= Math.min(n - 1, y + radius); r++) {
      for (let c = Math.max(0, x - radius); c <= Math.min(n - 1, x + radius); c++) {
        const d = Math.max(Math.abs(c - x), Math.abs(r - y));
        grid[r][c] = radius === 4 ? d < 2 || d === 3 : d !== 1;
      }
    }
  }
  target(3, 3, 4);
  target(n - 4, 3, 4);
  target(3, n - 4, 4);
  const centers = version < 2 ? [] : version < 7 ? [6, n - 7] : [6, (n - 1) / 2, n - 7];
  for (const y of centers) {
    for (const x of centers) if (grid[y][x] === null) target(x, y, 2);
  }
  for (let i = 8; i < n - 8; i++) grid[6][i] = grid[i][6] = i % 2 === 0;

  // M has format prefix 00. Both copies start at the least significant bit.
  const format = bch(mask, 10, 0x537) ^ 0x5412;
  const around = [0, 1, 2, 3, 4, 5, 7, 8];
  for (let i = 0; i < 15; i++) {
    const bit = !!(format & (1 << i));
    if (i < 8) grid[around[i]][8] = grid[8][n - 1 - i] = bit;
    else grid[8][around[14 - i]] = grid[n - 15 + i][8] = bit;
  }
  grid[n - 8][8] = true;
  if (version >= 7) {
    const info = bch(version, 12, 0x1f25);
    for (let i = 0; i < 18; i++) {
      const r = Math.floor(i / 3), c = n - 11 + i % 3;
      grid[r][c] = grid[c][r] = !!(info & (1 << i));
    }
  }
  return grid;
}

const masks = [
  (x, y) => (x + y) % 2,
  (x, y) => y % 2,
  x => x % 3,
  (x, y) => (x + y) % 3,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
  (x, y) => x * y % 2 + x * y % 3,
  (x, y) => (x * y % 2 + x * y % 3) % 2,
  (x, y) => ((x + y) % 2 + x * y % 3) % 2
];

function place(grid, words, mask) {
  const n = grid.length;
  let index = 0, up = true;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < n; i++) {
      const y = up ? n - 1 - i : i;
      for (let x = right; x >= right - 1; x--) {
        if (grid[y][x] !== null) continue;
        const byte = words[index >> 3] ?? 0;
        const dark = !!(byte & (128 >> (index % 8)));
        grid[y][x] = dark !== (mask(x, y) === 0);
        index++;
      }
    }
    up = !up;
  }
}

function linePenalty(line) {
  const runs = [0];
  let color = false;
  for (const dark of line) {
    if (dark !== color) runs.push(0);
    color = dark;
    runs[runs.length - 1]++;
  }
  let score = 0;
  for (const length of runs) if (length >= 5) score += length - 2;
  // Include the white border when looking for 1:1:3:1:1 finder-like runs.
  if (color) runs.push(0);
  runs[0] += line.length;
  runs[runs.length - 1] += line.length;
  for (let i = 1; i + 5 < runs.length; i += 2) {
    const unit = runs[i];
    if (runs[i + 1] !== unit || runs[i + 2] !== 3 * unit ||
        runs[i + 3] !== unit || runs[i + 4] !== unit) continue;
    const before = runs[i - 1], after = runs[i + 5];
    if (before >= unit && after >= 4 * unit) score += 40;
    if (after >= unit && before >= 4 * unit) score += 40;
  }
  return score;
}

function penalty(grid) {
  const n = grid.length;
  let score = 0, dark = 0;
  grid.forEach((row, y) => {
    score += linePenalty(row) + linePenalty(grid.map(r => r[y]));
    row.forEach((bit, x) => {
      if (bit) dark++;
      if (x && y && row[x - 1] === bit && grid[y - 1][x] === bit && grid[y - 1][x - 1] === bit) score += 3;
    });
  });
  return score + 10 * Math.floor(Math.abs(20 * dark - 10 * n * n) / (n * n));
}

export function qr(text) {
  const bytes = new TextEncoder().encode(text);
  const version = 1 + layouts.findIndex(([size], i) => bytes.length + (i === 9 ? 3 : 2) <= size);
  if (!version) throw new RangeError("QR input too long");
  const words = codewords(bytes, version);
  let best, minimum = Infinity;
  masks.forEach((mask, index) => {
    const grid = patterns(version, index);
    place(grid, words, mask);
    const score = penalty(grid);
    if (score < minimum) {
      best = grid;
      minimum = score;
    }
  });
  return best;
}
