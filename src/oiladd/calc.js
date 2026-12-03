// Oil Additive: how much oil and how much additive fill a crankcase when the additive is a
// percentage of the oil capacity. Pure functions, tested in tests/oiladd.calc.test.js.
//
// Additive = capacity x percent; oil = capacity - additive, so the two together fill it to the
// capacity (10% of 2 qt = 0.2 qt additive + 1.8 qt oil). US quarts, gallons and fluid ounces.

export const ML = { qt: 946.352946, gal: 3785.411784, L: 1000, oz: 29.5735295625, mL: 1 };
export const UNITS = [
  ['qt', 'Quarts', 'qt'],
  ['gal', 'Gallons', 'gal'],
  ['L', 'Liters', 'L'],
  ['oz', 'Fluid ounces', 'fl oz'],
  ['mL', 'Milliliters', 'mL'],
];
export const unitLabel = (u) => (UNITS.find((x) => x[0] === u) || UNITS[0])[2];

/** The percentages on the wheel: 1-30% by 1, then 35-50% by 5. */
export const PCTS = [...Array.from({ length: 30 }, (_, i) => i + 1), 35, 40, 45, 50];
export const DEFAULT_PCT = 10;

/** amount in `from` -> amount in `to`. */
export const convert = (v, from, to) => (v * ML[from]) / ML[to];

/**
 * Split a capacity into oil + additive.
 * -> {total, oil, add} in the capacity's unit, plus {ml: {total, oil, add}}; null if it can't.
 */
export function split(capacity, unit, pct) {
  if (!(capacity > 0) || !ML[unit] || !(pct > 0) || pct >= 100) return null;
  const add = (capacity * pct) / 100;
  const oil = capacity - add;
  const k = ML[unit];
  return { total: capacity, oil, add, ml: { total: capacity * k, oil: oil * k, add: add * k } };
}

/** One amount for showing: mL whole, fl oz one decimal (two under 1), the rest up to two decimals. */
export function fmt(v, unit) {
  if (!isFinite(v)) return '';
  if (unit === 'mL') return String(Math.round(v));
  if (unit === 'oz') return v < 1 ? String(Math.round(v * 100) / 100) : (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
  return String(Math.round(v * 100) / 100);
}

const WORDS = [
  [/^(?:us\s*)?(?:qt|qts|quarts?)\b/, 'qt'],
  [/^(?:gal|gals|gallons?)\b/, 'gal'],
  [/^(?:fl\.?\s*oz|oz|ounces?|fluid\s*ounces?)\b/, 'oz'],
  [/^(?:ml|milliliters?|millilitres?|cc)\b/, 'mL'],
  [/^(?:l|ltr|liters?|litres?)\b/, 'L'],
];

/**
 * The Logbook's Oil capacity is typed text ("8.8 qt with filter", "0.58 qt (0.55 L)", "20 oz",
 * "1 1/2 quarts", "1,7 L"). -> {amount, unit} from the first number with a unit after it,
 * {amount, unit: ''} when there's a number but no unit, or null.
 */
export function parseCapacity(text) {
  const s = String(text ?? '').toLowerCase().replace(/(\d),(\d)/g, '$1.$2');
  const re = /(\d+\s+\d+\/\d+|\d+\/\d+|\d*\.\d+|\d+)\s*/g;
  let m, first = null;
  while ((m = re.exec(s))) {
    const raw = m[1].trim();
    let n;
    if (/\s/.test(raw)) { const [w, f] = raw.split(/\s+/); const [a, b] = f.split('/'); n = +w + +a / +b; }
    else if (raw.includes('/')) { const [a, b] = raw.split('/'); n = +a / +b; }
    else n = parseFloat(raw);
    if (!(n > 0) || !isFinite(n)) continue;
    const rest = s.slice(re.lastIndex);
    const w = WORDS.find(([r]) => r.test(rest));
    if (w) return { amount: n, unit: w[1] };
    if (!first) first = { amount: n, unit: '' };
  }
  return first;
}
