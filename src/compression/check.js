// Compression Check (apps/compression): what a cranking compression reading or a leak-down
// percentage means. Pure functions, tested in tests/compression.check.test.js.
//
// The manual's spec always wins. Without one, the ranges below are rules of thumb gathered from
// manufacturer service manuals and mechanics' forums, not specs:
//   - Tecumseh: new engines at least 80 psi, at least 60 psi acceptable (with the compression release,
//     cranking normally); Honda's small-engine manuals list about 70 psi as a minimum.
//   - 2-strokes (chainsaws, trimmers, blowers): healthy saws often read 130-180 psi; 120 psi is
//     the usual minimum quoted for a saw, and trimmers often run fine lower.
//   - Kohler (and others) say a compression release makes a gauge reading unreliable, and recommend
//     a leak-down test instead; Kohler's leak-down gauge reads in green / yellow / red zones.
// Readings are in psi inside this file; the page converts bar and kPa.

export const PSI_PER_BAR = 14.5038;
export const PSI_PER_KPA = 0.145038;

/** Engine types, with the rule-of-thumb bands in psi (null: no rule of thumb, use the spec). */
export const ENGINES = {
  acr: {
    name: '4-stroke with a compression release',
    sub: 'Most mowers, tillers, generators and riding mowers: Briggs, Kohler, Honda, Tecumseh, Kawasaki',
    good: 80, worn: 60,
  },
  two: {
    name: '2-stroke',
    sub: 'Chainsaws, trimmers, blowers, older dirt bikes and outboards',
    good: 120, worn: 90,
  },
  plain: {
    name: '4-stroke, no compression release',
    sub: 'Older engines and many ATVs, motorcycles and small diesels: use the manual\'s spec',
    good: null, worn: null,
  },
};

const round = (n) => Math.round(n);

/** Rough share of sea-level air pressure at an altitude in feet (standard atmosphere). */
export function altitudeFactor(feet) {
  const m = Math.max(0, Number(feet) || 0) * 0.3048;
  return Math.pow(1 - 2.25577e-5 * m, 5.25588);
}

/** Readings in another unit → psi. */
export function toPsi(v, unit) {
  const n = Number(v);
  if (!isFinite(n) || n < 0) return NaN;
  return unit === 'bar' ? n * PSI_PER_BAR : unit === 'kPa' ? n * PSI_PER_KPA : n;
}

/** The bands a reading is judged against: {good, worn, from: 'spec'|'rule'} in psi, or null. */
export function bandsFor(engine, specPsi, feet = 0) {
  const f = altitudeFactor(feet);
  if (specPsi > 0) return { good: specPsi * 0.9 * f, worn: specPsi * 0.75 * f, spec: specPsi * f, from: 'spec' };
  const e = ENGINES[engine];
  if (!e || e.good == null) return null;
  return { good: e.good * f, worn: e.worn * f, from: 'rule' };
}

/** One reading: 'good' | 'worn' | 'low', or '' when there's nothing to judge it by. */
export function verdict(psi, bands) {
  if (!(psi >= 0) || !bands) return '';
  return psi >= bands.good ? 'good' : psi >= bands.worn ? 'worn' : 'low';
}

/**
 * Several cylinders: the spread between the best and the worst, and which are more than 10% under
 * the best one (a weak cylinder stands out even when the numbers look fine on their own).
 */
export function spread(readings) {
  const r = readings.map(Number).filter((n) => n > 0);
  if (r.length < 2) return null;
  const best = Math.max(...r);
  const pct = ((best - Math.min(...r)) / best) * 100;
  const weak = readings.map((n, i) => (Number(n) > 0 && Number(n) < best * 0.9 ? i : -1)).filter((i) => i >= 0);
  return { best, pct: round(pct), weak };
}

/**
 * Wet test (a teaspoon of oil in the cylinder, then test again): the oil seals the rings for a
 * moment, so a big jump points at rings and cylinder; little change points elsewhere.
 * Returns {rise (psi), pct, cause: 'rings' | 'top' | 'both'} or null.
 */
export function wetTest(dry, wet, engine) {
  const d = Number(dry), w = Number(wet);
  if (!(d >= 0) || !(w >= 0) || (!d && !w)) return null;
  const rise = w - d;
  const pct = d > 0 ? (rise / d) * 100 : 100;
  // a clear rise: 10% or more and at least 10 psi
  const rings = rise >= 10 && pct >= 10;
  // still very low even wet: something big is open (hole, gasket, stuck valve), whatever the rings do
  const bands = bandsFor(engine, 0);
  const stillLow = bands ? w < bands.worn : false;
  return { rise: round(rise), pct: round(pct), cause: rings && stillLow ? 'both' : rings ? 'rings' : 'top' };
}

/** Leak-down percentage: 'good' (under 10%), 'worn' (10-20%) or 'bad' (over 20%); rule of thumb. */
export function leakdown(pct) {
  const p = Number(pct);
  if (!isFinite(p) || p < 0 || p > 100) return '';
  return p < 10 ? 'good' : p <= 20 ? 'worn' : 'bad';
}

/** Where you hear or see the air during a leak-down test, and what it points to. */
export const LEAKS = [
  { id: 'carb', where: 'Carburetor or air filter', means: 'Intake valve not sealing', what: 'Check valve clearance first (a tight valve holds open), then look for a burned or bent valve or a worn seat.', not2: true },
  { id: 'exhaust', where: 'Muffler or exhaust', means: 'Exhaust valve not sealing', what: 'Check valve clearance first, then look for a burned valve or seat. Exhaust valves burn more often than intake valves.', not2: true },
  { id: 'crank', where: 'Breather, dipstick or oil fill', means: 'Rings or cylinder worn', what: 'Rings, a scored cylinder or a worn piston. A wet test that jumps up confirms it.' },
  { id: 'gasket', where: 'Between the head and cylinder, or into the next cylinder', means: 'Head gasket leaking', what: 'Look for oil or soot at the gasket line. Replace the gasket and check the head is flat and the bolts are torqued in order.' },
  { id: 'ports', where: 'Exhaust port or carburetor (2-stroke)', means: 'Rings, piston or cylinder', what: 'On a 2-stroke there are no valves: air out the ports means it\'s getting past the piston. Pull the muffler and look at the piston for scoring.', only2: true },
];
