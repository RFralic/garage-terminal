// qr.js: QR codes with no libraries (byte mode, versions 1-10; error correction level M, up to
// 213 bytes, plenty for a link like https://garageterminal.com/shop?qr=GT-U0001; or level H, which
// still reads with up to 30% covered, for a logo in the middle).
// Follows ISO/IEC 18004: Reed-Solomon error correction over GF(256), block interleaving, the
// eight masks scored by the standard penalty rules, format and version information.
// Tested by tests/qr.test.js (structure) and by decoding the output with a real QR reader.
//
//   qrMatrix(text, {ec: 'M' | 'H'}) -> { size, version, get(row, col) -> true for a dark module }   (no quiet zone)

// Per version (1-10), level M: [EC codewords per block, [blocks, data codewords per block], ...]
const BLOCKS_M = [null,
  [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]],
  [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]],
];
// Level H: the same, with more error correction (a logo can cover the middle)
const BLOCKS_H = [null,
  [17, [1, 9]], [28, [1, 16]], [22, [2, 13]], [16, [4, 9]], [22, [2, 11], [2, 12]],
  [28, [4, 15]], [26, [4, 13], [1, 14]], [26, [4, 14], [2, 15]], [24, [4, 12], [4, 13]], [28, [6, 15], [2, 16]],
];
const TABLES = { M: BLOCKS_M, H: BLOCKS_H };
const EC_BITS = { M: 0b00, H: 0b10 };
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const REMAINDER = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

// ---- GF(256) and Reed-Solomon (primitive polynomial 0x11D) ----
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; }
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
function rsGenerator(n) {
  let g = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); }
    g = next;
  }
  return g;
}
/** The n error correction codewords for data (a list of bytes). */
export function rsEncode(data, n) {
  const gen = rsGenerator(n);
  const res = new Array(n).fill(0);
  for (const d of data) {
    const f = d ^ res[0];
    res.shift(); res.push(0);
    for (let i = 0; i < n; i++) res[i] ^= mul(gen[i + 1], f);
  }
  return res;
}

const dataCapacity = (v, ec = 'M') => { const [, ...groups] = TABLES[ec][v]; return groups.reduce((s, [b, d]) => s + b * d, 0); };
/** The smallest version (1-10) that holds this many bytes, or 0 when it's too long. */
export function versionFor(byteLen, ec = 'M') {
  for (let v = 1; v <= 10; v++) { const bits = 4 + (v < 10 ? 8 : 16) + byteLen * 8; if (bits <= dataCapacity(v, ec) * 8) return v; }
  return 0;
}

function codewords(bytes, v, ecl) {
  const cap = dataCapacity(v, ecl);
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, v < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, cap * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let p = 0; data.length < cap; p++) data.push(p % 2 ? 0x11 : 0xec);
  // split into blocks, add error correction, interleave
  const [ec, ...groups] = TABLES[ecl][v];
  const blocks = [];
  let at = 0;
  for (const [n, len] of groups) for (let i = 0; i < n; i++) { const d = data.slice(at, at + len); at += len; blocks.push({ d, e: rsEncode(d, ec) }); }
  const out = [];
  const maxD = Math.max(...blocks.map((b) => b.d.length));
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];
const bch = (data, poly, polyBits) => { let v = data << (polyBits - 1); for (let i = 31 - Math.clz32(v); i >= polyBits - 1; i--) if ((v >>> i) & 1) v ^= poly << (i - (polyBits - 1)); return v; };
/** 15 format bits for an error correction level (M or H) and a mask. */
export const formatBits = (mask, ec = 'M') => { const d = (EC_BITS[ec] << 3) | mask; return ((d << 10) | bch(d, 0x537, 11)) ^ 0x5412; };
const versionBits = (v) => (v << 12) | bch(v, 0x1f25, 13);

function build(v, cw, mask, ec) {
  const size = 17 + 4 * v;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (r, c, on) => { m[r][c] = on; fn[r][c] = true; };
  // finder patterns + separators
  for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {
      const rr = fr + r, cc = fc + c;
      if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
      const on = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      set(rr, cc, on);
    }
  }
  // timing
  for (let i = 8; i < size - 8; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  // alignment patterns
  const al = ALIGN[v];
  for (const r of al) for (const c of al) {
    if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (r === al[al.length - 1] && c === 6)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  // format info (reserved now, written below), the dark module, version info
  const fmt = formatBits(mask, ec);
  const fb = (i) => ((fmt >>> i) & 1) === 1;
  // (row, col): the first copy down column 8 and along row 8 by the top-left finder; the second split
  // between the top-right (row 8) and bottom-left (column 8) finders
  for (let i = 0; i <= 5; i++) set(i, 8, fb(i));
  set(7, 8, fb(6)); set(8, 8, fb(7)); set(8, 7, fb(8));
  for (let i = 9; i < 15; i++) set(8, 14 - i, fb(i));
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, fb(i));
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, fb(i));
  set(size - 8, 8, true);
  if (v >= 7) {
    const vb = versionBits(v);
    for (let i = 0; i < 18; i++) { const on = ((vb >>> i) & 1) === 1; const a = size - 11 + (i % 3), b = Math.floor(i / 3); set(a, b, on); set(b, a, on); }
  }
  // data, zigzag from the bottom right, two columns at a time, skipping the vertical timing column
  const bits = [];
  for (const w of cw) for (let i = 7; i >= 0; i--) bits.push((w >>> i) & 1);
  for (let i = 0; i < REMAINDER[v]; i++) bits.push(0);
  let k = 0, up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let n = 0; n < size; n++) {
      const r = up ? size - 1 - n : n;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (fn[r][c]) continue;
        const bit = k < bits.length ? bits[k++] === 1 : false;
        m[r][c] = bit !== MASKS[mask](r, c);
      }
    }
    up = !up;
  }
  return m;
}

function penalty(m) {
  const n = m.length;
  let p = 0;
  // 1: runs of 5+ same color in rows and columns
  for (let i = 0; i < n; i++) for (const line of [(j) => m[i][j], (j) => m[j][i]]) {
    let run = 1;
    for (let j = 1; j < n; j++) { if (line(j) === line(j - 1)) run++; else { if (run >= 5) p += run - 2; run = 1; } }
    if (run >= 5) p += run - 2;
  }
  // 2: 2x2 blocks of one color
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) { const a = m[r][c]; if (a === m[r][c + 1] && a === m[r + 1][c] && a === m[r + 1][c + 1]) p += 3; }
  // 3: finder-like patterns 1011101 with 4 light on either side
  const pat1 = [true, false, true, true, true, false, true, false, false, false, false], pat2 = [...pat1].reverse();
  for (let i = 0; i < n; i++) for (let j = 0; j + 11 <= n; j++) for (const get of [(x) => m[i][x], (x) => m[x][i]]) {
    for (const pat of [pat1, pat2]) { let ok = true; for (let t = 0; t < 11 && ok; t++) ok = get(j + t) === pat[t]; if (ok) p += 40; }
  }
  // 4: balance of dark and light
  let dark = 0; for (const row of m) for (const x of row) if (x) dark++;
  p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return p;
}

/** The QR code for `text` (UTF-8) at level M (or H), the best of the eight masks. Throws when it's too long. */
export function qrMatrix(text, { ec = 'M' } = {}) {
  if (!TABLES[ec]) ec = 'M';
  const bytes = [...new TextEncoder().encode(String(text))];
  const v = versionFor(bytes.length, ec);
  if (!v) throw new Error(`Too long for a QR label (${ec === 'H' ? 119 : 213} bytes at most)`);
  const cw = codewords(bytes, v, ec);
  let best = null, bestP = Infinity;
  for (let mask = 0; mask < 8; mask++) { const mm = build(v, cw, mask, ec); const pp = penalty(mm); if (pp < bestP) { best = mm; bestP = pp; } }
  return { size: best.length, version: v, get: (r, c) => best[r][c] };
}
