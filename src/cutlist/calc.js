// Cut List: what to buy and where to cut. Pure functions, tested in tests/cutlist.calc.test.js.
//
// Lengths are inches inside. Typed lengths can be 34 1/2, 34-1/2, 34.5, 34½, 2' 10", 2ft 10 1/2in,
// 900mm, 90cm or 1.2m; answers are shown to the nearest 1/16".
//
// Sticks (lumber, tube, angle, bar): each cut takes its length plus one blade width (kerf), except
// a cut that ends exactly at the end of the stick. Cuts go longest first into the stick or scrap
// piece where they fit tightest (best fit decreasing), opening a new stick only when none fits.
// Sheets (plywood, OSB, MDF): straight-through (guillotine) cuts, biggest parts first, turned
// when that fits better unless the grain has to run the long way.

// ---------- materials -----------------------------------------------------------------------

const FT = 12;
const LUMBER_STOCK = [8, 10, 12, 14, 16].map((f) => f * FT);
const BOARD_STOCK = [6, 8, 10, 12].map((f) => f * FT);
const METAL_STOCK = [20, 24, 10, 8, 6, 4, 3].map((f) => f * FT);

const lum = (key, label, actual, stocks = LUMBER_STOCK) => ({ key, kind: 'stick', type: 'wood', group: 'Lumber', label, short: label, actual, stocks });
const sheet = (key, label, short, actual) => ({ key, kind: 'sheet', type: 'wood', group: 'Sheet goods', label, short, actual, w: 48, h: 96 });

export const WOOD = [
  lum('2x4', '2×4', '1½ × 3½'),
  lum('2x6', '2×6', '1½ × 5½'),
  lum('2x8', '2×8', '1½ × 7¼'),
  lum('2x10', '2×10', '1½ × 9¼'),
  lum('2x12', '2×12', '1½ × 11¼'),
  lum('4x4', '4×4', '3½ × 3½', [8, 10, 12].map((f) => f * FT)),
  lum('1x2', '1×2', '¾ × 1½', BOARD_STOCK),
  lum('1x4', '1×4', '¾ × 3½', BOARD_STOCK),
  lum('1x6', '1×6', '¾ × 5½', BOARD_STOCK),
  lum('1x8', '1×8', '¾ × 7¼', BOARD_STOCK),
  sheet('ply34', '¾ plywood 4×8', '¾ ply', '23⁄32 × 48 × 96'),
  sheet('ply12', '½ plywood 4×8', '½ ply', '15⁄32 × 48 × 96'),
  sheet('ply14', '¼ plywood 4×8', '¼ ply', '7⁄32 × 48 × 96'),
  sheet('osb', '7⁄16 OSB 4×8', 'OSB', '7⁄16 × 48 × 96'),
  sheet('mdf34', '¾ MDF 4×8', '¾ MDF', '¾ × 48 × 96'),
];

// Steel weight: 0.2836 lb per cubic inch, so lb/ft = cross-section (sq in) × 3.403.
const LBFT = 0.2836 * 12;
const sqTube = (s, t) => s * s - (s - 2 * t) ** 2;
const rectTube = (a, b, t) => a * b - (a - 2 * t) * (b - 2 * t);
const angle = (a, t) => t * (2 * a - t);
const rTube = (od, t) => (Math.PI / 4) * (od * od - (od - 2 * t) ** 2);
const GA = { 16: 0.065, 14: 0.083, 11: 0.12 };

const steel = (shape, key, label, size, area, extra = {}) => ({
  key, kind: 'stick', type: 'metal', group: shape, label, short: label, actual: size,
  stocks: METAL_STOCK, lbft: extra.lbft ?? Math.round(area * LBFT * 100) / 100,
});

export const SHAPES = [
  ['sq', 'Square tube'], ['rect', 'Rectangle tube'], ['angle', 'Angle iron'], ['flat', 'Flat bar'],
  ['round', 'Round tube & pipe'], ['channel', 'Channel'], ['solid', 'Solid bar & rebar'],
];

export const METAL = [
  steel('sq', 'sq1-16', '1″ sq tube 16 ga', '1 × 1 × .065', sqTube(1, GA[16])),
  steel('sq', 'sq1-14', '1″ sq tube 14 ga', '1 × 1 × .083', sqTube(1, GA[14])),
  steel('sq', 'sq15-14', '1½″ sq tube 14 ga', '1½ × 1½ × .083', sqTube(1.5, GA[14])),
  steel('sq', 'sq2-14', '2″ sq tube 14 ga', '2 × 2 × .083', sqTube(2, GA[14])),
  steel('sq', 'sq2-11', '2″ sq tube 11 ga', '2 × 2 × .120', sqTube(2, GA[11])),
  steel('sq', 'sq3-11', '3″ sq tube 11 ga', '3 × 3 × .120', sqTube(3, GA[11])),
  steel('rect', 'rt21-14', '2×1 rect tube 14 ga', '2 × 1 × .083', rectTube(2, 1, GA[14])),
  steel('rect', 'rt32-11', '3×2 rect tube 11 ga', '3 × 2 × .120', rectTube(3, 2, GA[11])),
  steel('angle', 'an1-18', '1″ angle ⅛', '1 × 1 × ⅛', angle(1, 0.125)),
  steel('angle', 'an15-18', '1½″ angle ⅛', '1½ × 1½ × ⅛', angle(1.5, 0.125)),
  steel('angle', 'an15-316', '1½″ angle 3⁄16', '1½ × 1½ × 3⁄16', angle(1.5, 0.1875)),
  steel('angle', 'an2-18', '2″ angle ⅛', '2 × 2 × ⅛', angle(2, 0.125)),
  steel('angle', 'an2-316', '2″ angle 3⁄16', '2 × 2 × 3⁄16', angle(2, 0.1875)),
  steel('angle', 'an2-14', '2″ angle ¼', '2 × 2 × ¼', angle(2, 0.25)),
  steel('angle', 'an3-14', '3″ angle ¼', '3 × 3 × ¼', angle(3, 0.25)),
  steel('flat', 'fb18-1', '⅛ × 1 flat bar', '⅛ × 1', 0.125),
  steel('flat', 'fb14-1', '¼ × 1 flat bar', '¼ × 1', 0.25),
  steel('flat', 'fb14-15', '¼ × 1½ flat bar', '¼ × 1½', 0.375),
  steel('flat', 'fb14-2', '¼ × 2 flat bar', '¼ × 2', 0.5),
  steel('flat', 'fb38-2', '⅜ × 2 flat bar', '⅜ × 2', 0.75),
  steel('flat', 'fb14-3', '¼ × 3 flat bar', '¼ × 3', 0.75),
  steel('round', 'rt1-14', '1″ round tube 14 ga', '1 OD × .083', rTube(1, GA[14])),
  steel('round', 'rt15-14', '1½″ round tube 14 ga', '1½ OD × .083', rTube(1.5, GA[14])),
  steel('round', 'p1-40', '1″ pipe sch 40', '1.315 OD × .133', rTube(1.315, 0.133)),
  steel('round', 'p15-40', '1½″ pipe sch 40', '1.900 OD × .145', rTube(1.9, 0.145)),
  steel('round', 'p2-40', '2″ pipe sch 40', '2.375 OD × .154', rTube(2.375, 0.154)),
  steel('channel', 'c3', '3″ channel', 'C3 × 4.1', 0, { lbft: 4.1 }),
  steel('channel', 'c4', '4″ channel', 'C4 × 5.4', 0, { lbft: 5.4 }),
  steel('solid', 'rd12', '½″ round bar', '½ dia', (Math.PI / 4) * 0.25),
  steel('solid', 'rd34', '¾″ round bar', '¾ dia', (Math.PI / 4) * 0.5625),
  steel('solid', 'rd1', '1″ round bar', '1 dia', Math.PI / 4),
  steel('solid', 'sb12', '½″ square bar', '½ × ½', 0.25),
  steel('solid', 'sb1', '1″ square bar', '1 × 1', 1),
  steel('solid', 'rb4', '#4 rebar (½″)', '½ dia', 0, { lbft: 0.668 }),
  steel('solid', 'rb5', '#5 rebar (⅝″)', '⅝ dia', 0, { lbft: 1.043 }),
];

export const MATERIALS = [...WOOD, ...METAL];
export const material = (key) => MATERIALS.find((m) => m.key === key) || null;

/** Blade widths, inches. */
export const KERFS = {
  wood: [[0.125, 'Table / circular saw ⅛″'], [0.09375, 'Thin-kerf blade 3⁄32″'], [0.0625, 'Hand / band saw 1⁄16″'], [0, 'None']],
  metal: [[0.0625, 'Band saw 1⁄16″'], [0.09375, 'Cold saw / plasma 3⁄32″'], [0.125, 'Abrasive chop saw ⅛″'], [0, 'None']],
};

// ---------- reading and writing lengths -------------------------------------------------------

const VULGAR = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8', '⅓': '1/3', '⅔': '2/3', '⅙': '1/6', '⅚': '5/6', '⅕': '1/5' };

/** A number like 34, 34.5, 1/2, 34 1/2, 34-1/2 at the start of s -> [value, rest] or null. */
function readNumber(s) {
  const m = s.match(/^(\d+(?:\.\d*)?|\.\d+)(?:(?:\s+|-)(\d+)\/(\d+)|\/(\d+))?/);
  if (!m) return null;
  let v;
  if (m[4]) v = +m[1] / +m[4];
  else { v = +m[1]; if (m[2]) v += +m[2] / +m[3]; }
  if (!isFinite(v)) return null;
  return [v, s.slice(m[0].length).trimStart()];
}

/**
 * Typed length -> inches (NaN if it can't be read). A bare number is inches.
 * 34 1/2 · 34-1/2 · 34.5 · 34½ · 2' 10" · 2ft 10 1/2in · 2' · 3 ft · 900mm · 90 cm · 1.2 m
 */
export function parseLen(text) {
  let s = String(text ?? '').trim().toLowerCase()
    .replace(/(\d)\s*([½¼¾⅛⅜⅝⅞⅓⅔⅙⅚⅕])/g, (_, d, f) => `${d} ${VULGAR[f]}`)
    .replace(/[½¼¾⅛⅜⅝⅞⅓⅔⅙⅚⅕]/g, (f) => VULGAR[f])
    .replace(/[’′]/g, "'").replace(/[”″]|''/g, '"').replace(/,/g, '.');
  if (!s) return NaN;
  let total = 0, any = false;
  while (s) {
    const r = readNumber(s);
    if (!r) return NaN;
    const [v, rest] = r;
    let m;
    if ((m = rest.match(/^(?:'|ft\b|feet\b|foot\b)/))) total += v * FT;
    else if ((m = rest.match(/^mm\b/))) total += v / 25.4;
    else if ((m = rest.match(/^cm\b/))) total += v / 2.54;
    else if ((m = rest.match(/^(?:m|meters?|metres?)\b/))) total += (v * 100) / 2.54;
    else if ((m = rest.match(/^(?:"|in\b|inch(?:es)?\b)/))) total += v;
    else { m = ['']; total += v; }
    any = true;
    s = rest.slice(m[0].length).replace(/^[\s.-]+/, '');
  }
  return any && total > 0 ? total : NaN;
}

const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹', SUB = '₀₁₂₃₄₅₆₇₈₉';
const FRAC = { '1/2': '½', '1/4': '¼', '3/4': '¾', '1/8': '⅛', '3/8': '⅜', '5/8': '⅝', '7/8': '⅞' };
const fracText = (n, d) => FRAC[`${n}/${d}`] || [...String(n)].map((c) => SUP[+c]).join('') + '⁄' + [...String(d)].map((c) => SUB[+c]).join('');

/** inches -> "34½″" (nearest 1/16"). `mark: false` leaves off the ″. */
export function fmtIn(v, { mark = true } = {}) {
  if (!isFinite(v)) return '';
  let n = Math.round(v * 16);
  const neg = n < 0; n = Math.abs(n);
  const whole = Math.floor(n / 16);
  let num = n % 16, den = 16;
  while (num && num % 2 === 0) { num /= 2; den /= 2; }
  const txt = (whole || !num ? String(whole) : '') + (num ? fracText(num, den) : '');
  return (neg ? '−' : '') + txt + (mark ? '″' : '');
}

/** inches -> "14′ 3⅞″" (or just inches under a foot). */
export function fmtFtIn(v) {
  if (!isFinite(v)) return '';
  const n = Math.round(v * 16) / 16;
  if (n < FT) return fmtIn(n);
  const ft = Math.floor(n / FT), inch = n - ft * FT;
  return inch ? `${ft}′ ${fmtIn(inch)}` : `${ft}′`;
}

/** A stock length for a dropdown: 96 -> "8 ft". */
export const fmtStock = (v) => (v % FT === 0 ? `${v / FT} ft` : fmtFtIn(v));

// ---------- sticks -----------------------------------------------------------------------------

const EPS = 1e-6;
// owned pieces first (boards you bought, then the scrap pile), then new stock
const SRC_ORDER = { bought: 0, drop: 1, new: 2 };
// owned sticks first, then new sticks fullest first
const sortSticks = (l) => l.sort((a, b) => (a.src === b.src ? a.left - b.left : SRC_ORDER[a.src] - SRC_ORDER[b.src]));
/** {dropId: how many of it were used} for owned pieces (bought boards and scrap). */
function usedOf(list) {
  const u = {};
  for (const s of list) if (s.src !== 'new' && s.dropId != null) u[s.dropId] = (u[s.dropId] || 0) + 1;
  return u;
}

/**
 * Lay out cuts on sticks.
 *   pieces: [{len, qty, label?, angle?}]   lengths in inches (angle is only carried through)
 *   stock:  the length of a new stick
 *   kerf:   blade width
 *   drops:  pieces you already have, used first [{id, len, qty?, src?: 'drop' (scrap, default) | 'bought'}]
 *   stocks: other lengths the store sells, for the "shorter sticks" suggestion
 *   keep:   offcuts at least this long are worth keeping (default 12")
 * -> { sticks: [{src: 'new'|'drop', len, dropId?, cuts: [{len, label, pi, angle}], used, left, keep}],
 *      tooLong: [{len, label, pi}], newCount, dropsUsed: {id: count}, cutLen, scrap, offcuts: [len],
 *      alt: [{len, n}] | null }   (left = what's past the last cut; keep = left is worth keeping)
 */
export function packSticks({ pieces, stock, kerf = 0, drops = [], stocks = [], keep = 12 }) {
  const list = [];
  pieces.forEach((p, pi) => {
    const n = Math.max(0, Math.floor(p.qty ?? 1));
    if (p.len > 0) for (let i = 0; i < n; i++) list.push({ len: p.len, label: p.label || '', pi, angle: p.angle || '' });
  });
  list.sort((a, b) => b.len - a.len || a.pi - b.pi);

  // each bin holds up to len + kerf when every cut costs len + kerf (the last one needs no kerf
  // if it ends exactly at the end)
  const bins = [];
  for (const d of drops) {
    const n = Math.max(1, Math.floor(d.qty ?? 1));
    for (let i = 0; i < n; i++) if (d.len > 0) bins.push({ src: d.src || 'drop', len: d.len, dropId: d.id, cuts: [], room: d.len + kerf });
  }
  const tooLong = [];
  for (const c of list) {
    const need = c.len + kerf;
    let best = null;
    for (const b of bins) if (b.room + EPS >= need && (!best || b.room < best.room)) best = b;
    if (!best) {
      if (c.len > stock + EPS) { tooLong.push(c); continue; }
      best = { src: 'new', len: stock, cuts: [], room: stock + kerf };
      bins.push(best);
    }
    best.cuts.push(c);
    best.room -= need;
  }

  const sticks = bins.filter((b) => b.cuts.length).map((b) => {
    const sum = b.cuts.reduce((s, c) => s + c.len, 0);
    const n = b.cuts.length;
    const exact = Math.abs(b.len - sum - (n - 1) * kerf) < EPS;
    const used = Math.min(b.len, sum + (exact ? n - 1 : n) * kerf);
    const left = Math.max(0, b.len - used);
    const out = { src: b.src, len: b.len, cuts: b.cuts, used, left, keep: left + EPS >= keep };
    if (b.dropId != null) out.dropId = b.dropId;
    return out;
  });
  sortSticks(sticks);
  const dropsUsed = usedOf(sticks);
  const cutLen = list.filter((c) => !tooLong.includes(c)).reduce((s, c) => s + c.len, 0);
  const scrap = sticks.reduce((s, b) => s + (b.keep ? 0 : b.left), 0);
  const offcuts = sticks.filter((b) => b.keep && b.left > 0).map((b) => b.left);

  // the same layout bought as the shortest stick each one fits on
  let alt = null;
  const fresh = sticks.filter((s) => s.src === 'new');
  const lens = [...new Set([stock, ...stocks])].filter((x) => x > 0).sort((a, b) => a - b);
  if (fresh.length && lens.length > 1) {
    const pick = fresh.map((s) => {
      const sum = s.cuts.reduce((t, c) => t + c.len, 0) + (s.cuts.length - 1) * kerf;
      return lens.find((x) => x + EPS >= sum) || stock;
    });
    if (pick.some((x) => x < stock)) {
      const m = new Map();
      pick.forEach((x) => m.set(x, (m.get(x) || 0) + 1));
      alt = [...m].sort((a, b) => b[0] - a[0]).map(([len, n]) => ({ len, n }));
    }
  }
  return { sticks, tooLong, newCount: fresh.length, dropsUsed, cutLen, scrap, offcuts, alt };
}

// ---------- picking the lengths to buy -------------------------------------------------------

/** One laid-out stick in the shape packSticks gives. */
function stickOut(src, len, cuts, kerf, keep, dropId) {
  cuts.sort((a, b) => b.len - a.len || a.pi - b.pi);
  const sum = cuts.reduce((t, c) => t + c.len, 0), n = cuts.length;
  const exact = Math.abs(len - sum - (n - 1) * kerf) < EPS;
  const used = Math.min(len, sum + (exact ? n - 1 : n) * kerf);
  const left = Math.max(0, len - used);
  const o = { src, len, cuts, used, left, keep: left + EPS >= keep };
  if (dropId != null) o.dropId = dropId;
  return o;
}

function summary(sticks, tooLong, cutLen) {
  sortSticks(sticks);
  const fresh = sticks.filter((s) => s.src === 'new');
  const m = new Map();
  for (const s of fresh) m.set(s.len, (m.get(s.len) || 0) + 1);
  return {
    sticks, tooLong, newCount: fresh.length, dropsUsed: usedOf(sticks), cutLen,
    scrap: sticks.reduce((t, b) => t + (b.keep ? 0 : b.left), 0),
    offcuts: sticks.filter((b) => b.keep && b.left > 0).map((b) => b.left),
    buy: [...m].sort((a, b) => b[0] - a[0]).map(([len, n]) => ({ len, n })),
    newLen: fresh.reduce((t, s) => t + s.len, 0),
  };
}

const U = 16; // work in 1/16" for the fitting
/**
 * The pieces from `items` that fill `cap` inches the most (0/1 knapsack in 1/16", each piece
 * taking its length plus a kerf; identical pieces are grouped so big counts stay quick).
 * -> the chosen items.
 */
function fillMost(items, cap, kerf) {
  const C = Math.round((cap + kerf) * U + EPS);
  const groups = new Map();
  for (const it of items) {
    const u = Math.ceil((it.len + kerf) * U - EPS);
    if (u > C) continue;
    if (!groups.has(u)) groups.set(u, []);
    groups.get(u).push(it);
  }
  const chunks = [];
  for (const [u, list] of groups) {
    let left = list.length, k = 1;
    while (left > 0) { const c = Math.min(k, left); chunks.push({ u, c, w: u * c, list }); left -= c; k *= 2; }
  }
  if (!chunks.length) return [];
  const reach = new Int32Array(C + 1).fill(-1);
  reach[0] = -2;
  for (let ci = 0; ci < chunks.length; ci++) {
    const w = chunks[ci].w;
    for (let t = C; t >= w; t--) if (reach[t] === -1 && reach[t - w] !== -1) reach[t] = ci;
  }
  let t = C;
  while (t > 0 && reach[t] === -1) t--;
  const take = new Map(); // list -> how many
  while (t > 0) { const ch = chunks[reach[t]]; take.set(ch.list, (take.get(ch.list) || 0) + ch.c); t -= ch.w; }
  const out = [];
  for (const [list, n] of take) out.push(...list.slice(0, n));
  return out;
}

/**
 * Pick which stick lengths to buy, for the least wood or steel bought.
 *   pieces, kerf, keep: as packSticks
 *   stocks: the lengths you can buy (e.g. 8, 10, 12, 14, 16 ft)
 *   drops:  pieces you already have, used first: boards you bought ({src: 'bought'}) and scrap
 * Tries every single length (each stick then cut down to the shortest length it fits on) and a
 * mix that fills one stick at a time with whichever length it fills best; keeps the one that
 * buys the fewest inches (then the fewest sticks).
 * -> packSticks' result plus buy: [{len, n}] (longest first) and newLen (inches bought).
 */
export function bestSticks({ pieces, stocks, kerf = 0, drops = [], keep = 12 }) {
  const lens = [...new Set(stocks)].filter((x) => x > 0).sort((a, b) => a - b);
  const list = [];
  pieces.forEach((p, pi) => {
    const n = Math.max(0, Math.floor(p.qty ?? 1));
    if (p.len > 0) for (let i = 0; i < n; i++) list.push({ len: p.len, label: p.label || '', pi, angle: p.angle || '' });
  });
  list.sort((a, b) => b.len - a.len || a.pi - b.pi);
  const cutLen = (tl) => list.filter((c) => !tl.includes(c)).reduce((t, c) => t + c.len, 0);
  if (!lens.length) return summary([], list.slice(), 0);

  const cands = [];
  // 1. one length, then each stick cut down to the shortest length that holds its cuts
  for (const s of lens) {
    const r = packSticks({ pieces, stock: s, kerf, drops, keep });
    const sticks = r.sticks.map((st) => {
      if (st.src !== 'new') return st;
      const need = st.cuts.reduce((t, c) => t + c.len, 0) + (st.cuts.length - 1) * kerf;
      const len = lens.find((x) => x + EPS >= need) || st.len;
      return stickOut('new', len, st.cuts, kerf, keep);
    });
    cands.push(summary(sticks, r.tooLong, r.cutLen));
  }
  // 2. one stick at a time: owned pieces first (longest first), then whichever length fills best
  if (list.length <= 400) {
    let rest = list.slice();
    const sticks = [];
    const owned = [];
    for (const d of drops) for (let i = 0; i < Math.max(1, Math.floor(d.qty ?? 1)); i++) if (d.len > 0) owned.push(d);
    owned.sort((a, b) => SRC_ORDER[a.src || 'drop'] - SRC_ORDER[b.src || 'drop'] || b.len - a.len);
    for (const d of owned) {
      const got = fillMost(rest, d.len, kerf);
      if (!got.length) continue;
      rest = rest.filter((c) => !got.includes(c));
      sticks.push(stickOut(d.src || 'drop', d.len, got, kerf, keep, d.id));
    }
    for (;;) {
      if (!rest.length) break;
      let best = null;
      for (const s of lens) {
        const got = fillMost(rest, s, kerf);
        if (!got.length) continue;
        const fill = got.reduce((t, c) => t + c.len + kerf, 0) / (s + kerf);
        if (!best || fill > best.fill + EPS || (Math.abs(fill - best.fill) <= EPS && s > best.s)) best = { s, got, fill };
      }
      if (!best) break;
      rest = rest.filter((c) => !best.got.includes(c));
      sticks.push(stickOut('new', best.s, best.got, kerf, keep));
    }
    cands.push(summary(sticks, rest, cutLen(rest)));
  }
  const kept = (r) => r.offcuts.reduce((t, x) => t + x, 0);
  cands.sort((a, b) => a.tooLong.length - b.tooLong.length || a.newLen - b.newLen || a.newCount - b.newCount || kept(b) - kept(a));
  return cands[0];
}

// ---------- sheets -----------------------------------------------------------------------------

/**
 * Lay out rectangles on sheets with straight-through cuts.
 *   pieces: [{w, h, qty, label?}]  inches; h runs along the sheet's long side (grain)
 *   sheet:  {w, h} (48 × 96)
 *   kerf, grain: true keeps every part the way it was typed (no turning)
 *   drops:  pieces of sheet you already have, used first [{id, w, h, qty?, src?: 'drop' | 'bought'}]
 * -> { sheets: [{src, w, h, dropId?, parts: [{x, y, w, h, label, pi, turned}], usedArea, free: {w,h}|null}],
 *      tooBig: [...], newCount, dropsUsed, partArea }
 */
export function packSheets({ pieces, sheet, kerf = 0, grain = false, drops = [] }) {
  const list = [];
  pieces.forEach((p, pi) => {
    const n = Math.max(0, Math.floor(p.qty ?? 1));
    if (p.w > 0 && p.h > 0) for (let i = 0; i < n; i++) list.push({ w: p.w, h: p.h, label: p.label || '', pi });
  });
  list.sort((a, b) => b.w * b.h - a.w * a.h || Math.max(b.w, b.h) - Math.max(a.w, a.h));

  const sheets = [];
  const open = (src, w, h, dropId) => {
    const s = { src, w, h, parts: [], free: [{ x: 0, y: 0, w, h }] };
    if (dropId != null) s.dropId = dropId;
    sheets.push(s);
    return s;
  };
  for (const d of drops) {
    const n = Math.max(1, Math.floor(d.qty ?? 1));
    for (let i = 0; i < n; i++) if (d.w > 0 && d.h > 0) open(d.src || 'drop', d.w, d.h, d.id);
  }
  const fits = (r, w, h) => w <= r.w + EPS && h <= r.h + EPS;
  const tooBig = [];

  function findSpot(c) {
    let best = null;
    for (const s of sheets) {
      for (const r of s.free) {
        for (const turned of grain || c.w === c.h ? [false] : [false, true]) {
          const w = turned ? c.h : c.w, h = turned ? c.w : c.h;
          if (!fits(r, w, h)) continue;
          // best short side fit; a scrap piece or an already-started sheet before a fresh one
          const score = Math.min(r.w - w, r.h - h) + (s.parts.length || s.src === 'drop' ? 0 : 1e4);
          if (!best || score < best.score) best = { s, r, w, h, turned, score };
        }
      }
    }
    return best;
  }

  for (const c of list) {
    let spot = findSpot(c);
    if (!spot) {
      const ok = fits(sheet, c.w, c.h) || (!grain && fits(sheet, c.h, c.w));
      if (!ok) { tooBig.push(c); continue; }
      open('new', sheet.w, sheet.h);
      spot = findSpot(c);
    }
    const { s, r, w, h, turned } = spot;
    s.parts.push({ x: r.x, y: r.y, w, h, label: c.label, pi: c.pi, turned });
    // cut the rest of this free piece in two, keeping the bigger leftover whole
    const rw = r.w - w - kerf, rh = r.h - h - kerf;
    s.free.splice(s.free.indexOf(r), 1);
    let a, b;
    if (rw * r.h > rh * r.w) { // the piece to the right runs the full height
      a = { x: r.x + w + kerf, y: r.y, w: rw, h: r.h };
      b = { x: r.x, y: r.y + h + kerf, w, h: rh };
    } else { // the piece below runs the full width
      a = { x: r.x, y: r.y + h + kerf, w: r.w, h: rh };
      b = { x: r.x + w + kerf, y: r.y, w: rw, h };
    }
    for (const f of [a, b]) if (f.w > EPS && f.h > EPS) s.free.push(f);
  }

  const out = sheets.filter((s) => s.parts.length).map((s) => {
    const big = s.free.reduce((m, f) => (!m || f.w * f.h > m.w * m.h ? f : m), null);
    const o = { src: s.src, w: s.w, h: s.h, parts: s.parts, usedArea: s.parts.reduce((t, p) => t + p.w * p.h, 0), free: big ? { w: big.w, h: big.h, x: big.x, y: big.y } : null };
    if (s.dropId != null) o.dropId = s.dropId;
    return o;
  });
  out.sort((a, b) => (a.src === b.src ? b.usedArea - a.usedArea : SRC_ORDER[a.src] - SRC_ORDER[b.src]));
  const dropsUsed = usedOf(out);
  return { sheets: out, tooBig, newCount: out.filter((s) => s.src === 'new').length, dropsUsed, partArea: list.filter((c) => !tooBig.includes(c)).reduce((t, c) => t + c.w * c.h, 0) };
}

/** Steel weight of `inches` of a metal material, lb. */
export const weightLb = (m, inches) => (m && m.lbft ? (m.lbft * inches) / FT : 0);
