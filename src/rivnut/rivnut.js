// Riv Nut Chart: the hole to drill for a riv nut (rivet nut), and which grip range fits the sheet.
// Pure data and helpers; the page is apps/rivnut-chart (src/pages/rivnut.js). Tests: tests/rivnut.test.js.
//
// Hole sizes are the manufacturer's (Sherex by PEM rivet nut catalog and hole size chart; the common
// flat-head knurled riv nuts in hardware-store and import kits use the same holes):
//   inch holes are +.006 / -.000 (never smaller, at most .006 over); metric round holes ±0.1 mm.
// Steel, aluminum and stainless riv nuts of the same size and style use the same hole.

/** Inch. hole = hole diameter (in); hex = full hex across flats (in). grips in inches. */
export const INCH = [
  { size: '6-32', d: { knurled: 0.266, smooth: 0.250, halfhex: 0.250 }, grips: { knurled: [[0.020, 0.080], [0.080, 0.130]], smooth: [[0.020, 0.080]] } },
  { size: '8-32', d: { knurled: 0.266, smooth: 0.250, halfhex: 0.250 }, grips: { knurled: [[0.020, 0.080], [0.080, 0.130]], smooth: [[0.020, 0.080]] } },
  { size: '10-24', d: { knurled: 0.297, smooth: 0.281, halfhex: 0.281, hex: 0.224 }, grips: { knurled: [[0.020, 0.130], [0.130, 0.225]], smooth: [[0.020, 0.130]], hex: [[0.010, 0.085], [0.085, 0.135], [0.135, 0.185]] } },
  { size: '10-32', d: { knurled: 0.297, smooth: 0.281, halfhex: 0.281, hex: 0.224 }, grips: { knurled: [[0.020, 0.130], [0.130, 0.225]], smooth: [[0.020, 0.130]], hex: [[0.010, 0.085], [0.085, 0.135], [0.135, 0.185]] } },
  { size: '1/4-20', d: { knurled: 0.391, smooth: 0.375, halfhex: 0.375, hex: 0.297 }, grips: { knurled: [[0.027, 0.165], [0.165, 0.260]], smooth: [[0.030, 0.165]] } },
  { size: '1/4-28', d: { knurled: 0.391, smooth: 0.375, halfhex: 0.375 }, grips: { knurled: [[0.027, 0.165], [0.165, 0.260]], smooth: [[0.030, 0.165]] } },
  { size: '5/16-18', d: { knurled: 0.531, smooth: 0.500, halfhex: 0.500, hex: 0.369 }, grips: { knurled: [[0.027, 0.150], [0.150, 0.312]], smooth: [[0.040, 0.200]] } },
  { size: '5/16-24', d: { knurled: 0.531, smooth: 0.500, halfhex: 0.500 }, grips: { knurled: [[0.027, 0.150], [0.150, 0.312]], smooth: [[0.040, 0.200]] } },
  { size: '3/8-16', d: { knurled: 0.531, smooth: 0.500, halfhex: 0.500, hex: 0.438 }, grips: { knurled: [[0.027, 0.150], [0.150, 0.312]], smooth: [[0.040, 0.200]] } },
  { size: '3/8-24', d: { knurled: 0.531, smooth: 0.500, halfhex: 0.500 }, grips: { knurled: [[0.027, 0.150], [0.150, 0.312]], smooth: [[0.040, 0.200]] } },
  { size: '1/2-13', d: { knurled: 0.688 }, grips: { knurled: [[0.063, 0.200], [0.200, 0.350]] } },
];

/** Metric round body (knurled or smooth): hole (mm, ±0.1), the drill, grips in mm (null = see the package). */
export const METRIC = [
  { size: 'M3', hole: 5.1, drill: '5.1 mm', inch: '13/64″', grips: null },
  { size: 'M4', hole: 6.1, drill: '6 mm', inch: 'B (0.238″)', grips: [[0.25, 3.0]] },
  { size: 'M5', hole: 7.1, drill: '7 mm', inch: '9/32″', grips: [[0.25, 3.0]] },
  { size: 'M6', hole: 9.1, drill: '9 mm', inch: '23/64″', grips: [[0.5, 3.0]] },
  { size: 'M8', hole: 11.1, drill: '11 mm', inch: '7/16″', grips: [[0.5, 3.0]] },
  { size: 'M10', hole: 13.1, drill: '13 mm', inch: '33/64″', grips: [[0.5, 3.5]] },
  { size: 'M12', hole: 16.1, drill: '16 mm', inch: '', grips: null },
];

export const STYLES = [
  ['knurled', 'Round, knurled', 'The usual kit riv nut: round body with ribs that bite so it won\'t spin.'],
  ['smooth', 'Round, smooth', 'Plain round body. Spins more easily in a sloppy hole.'],
  ['halfhex', 'Half hex', 'Hex near the head, round below. Fits the round hole shown.'],
  ['hex', 'Full hex', 'Needs a hex hole (punched, or a round hole filed to hex). The size is across the flats.'],
];

/** The drill bit for an inch hole: fractions first, then letter sizes, within the +.006 / -.000 window. */
const FRAC = [];
for (let n = 1; n < 64; n++) FRAC.push([n / 64, fracName(n, 64)]);
function fracName(n, d) { while (n % 2 === 0 && d > 1) { n /= 2; d /= 2; } return `${n}/${d}`; }
const LET = { A: 0.234, B: 0.238, C: 0.242, D: 0.246, E: 0.25, F: 0.257, G: 0.261, H: 0.266, I: 0.272, J: 0.277, K: 0.281, L: 0.29, M: 0.295, N: 0.302, O: 0.316, P: 0.323, Q: 0.332, R: 0.339, S: 0.348, T: 0.358, U: 0.368, V: 0.377, W: 0.386, X: 0.397, Y: 0.404, Z: 0.413 };

/** -> { drill: '25/64″', size: 0.3906, letter: 'H' | '' } (the bit that makes the hole, never undersize). */
export function inchDrill(hole) {
  const ok = (v) => v >= hole - 0.0006 && v <= hole + 0.006;
  const f = FRAC.filter(([v]) => ok(v)).sort((a, b) => Math.abs(a[0] - hole) - Math.abs(b[0] - hole))[0];
  // a letter drill as a second choice only when it's within .003 (bits cut a little big)
  const l = Object.entries(LET).filter(([, v]) => v >= hole - 0.0006 && v <= hole + 0.003).sort((a, b) => Math.abs(a[1] - hole) - Math.abs(b[1] - hole))[0];
  if (f) return { drill: `${f[1]}″`, size: f[0], letter: l ? l[0] : '' };
  if (l) return { drill: `Letter ${l[0]}`, size: l[1], letter: l[0] };
  return { drill: `${hole.toFixed(3)}″`, size: hole, letter: '' };
}

/** "1/4-20", "1/4 20", "#10-24", "10-32", "m6", "M8x1.25" -> { kind: 'inch'|'metric', row } or null. */
export function findSize(text) {
  const t = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/^#/, '');
  if (!t) return null;
  const m = t.match(/^m\s?(\d+)/);
  if (m) { const row = METRIC.find((r) => r.size === `M${m[1]}`); return row ? { kind: 'metric', row } : null; }
  const n = t.replace(/[″"]/g, '').replace(/\s*[- ]\s*/, '-');
  let row = INCH.find((r) => r.size === n);
  if (!row && /^(6|8|10|1\/4|5\/16|3\/8|1\/2)$/.test(n)) row = INCH.find((r) => r.size.startsWith(n + '-')); // coarse thread
  return row ? { kind: 'inch', row } : null;
}

/** Sheet thickness typed as 0.125, .060", 1/8, 3 mm, 1.5mm, 14 ga -> inches (NaN if unreadable). */
const GAUGE = { 7: 0.1793, 8: 0.1644, 9: 0.1495, 10: 0.1345, 11: 0.1196, 12: 0.1046, 13: 0.0897, 14: 0.0747, 15: 0.0673, 16: 0.0598, 17: 0.0538, 18: 0.0478, 19: 0.0418, 20: 0.0359, 22: 0.0299, 24: 0.0239, 26: 0.0179 };
export function parseThickness(text) {
  const t = String(text || '').trim().toLowerCase().replace(/,/g, '.');
  if (!t) return NaN;
  let m;
  if ((m = t.match(/^(\d+)\s*(ga|gauge|gage)\b/))) return GAUGE[+m[1]] ?? NaN;
  if ((m = t.match(/^(\d*\.?\d+)\s*mm$/))) return +m[1] / 25.4;
  if ((m = t.match(/^(\d+)\/(\d+)\s*(?:"|″|in)?$/))) return +m[2] ? +m[1] / +m[2] : NaN;
  if ((m = t.match(/^(\d*\.?\d+)\s*(?:"|″|in)?$/))) return +m[1];
  return NaN;
}
export const GAUGES = GAUGE;

/**
 * Which grip range holds a sheet this thick (inches). grips in the row's units (in for inch, mm for metric).
 * -> { i, fits: true } | { fits: false, why: 'thin' | 'thick' } | null (no grip data)
 */
export function gripFor(grips, inches, metric = false) {
  if (!grips || !grips.length || !(inches > 0)) return null;
  const v = metric ? inches * 25.4 : inches;
  const i = grips.findIndex(([a, b]) => v >= a - 1e-9 && v <= b + 1e-9);
  if (i >= 0) return { i, fits: true };
  return { fits: false, why: v < grips[0][0] ? 'thin' : 'thick' };
}
