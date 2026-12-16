// Riv Nut Chart data and helpers (src/rivnut/rivnut.js).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { INCH, METRIC, inchDrill, findSize, parseThickness, gripFor } from '../src/rivnut/rivnut.js';

describe('Riv Nut Chart', () => {
  test('drills match the manufacturer holes (+.006/-.000)', () => {
    const want = { 0.266: '17/64″', 0.297: '19/64″', 0.391: '25/64″', 0.531: '17/32″', 0.688: '11/16″', 0.25: '1/4″', 0.281: '9/32″', 0.375: '3/8″', 0.5: '1/2″' };
    for (const [h, d] of Object.entries(want)) assert.equal(inchDrill(+h).drill, d, h);
    for (const r of INCH) for (const [k, h] of Object.entries(r.d)) {
      if (k === 'hex') continue;
      const d = inchDrill(h);
      assert.ok(d.size >= h - 0.0006 && d.size <= h + 0.006, `${r.size} ${k}`);
    }
  });
  test('finds sizes however they are typed', () => {
    assert.equal(findSize('1/4-20').row.size, '1/4-20');
    assert.equal(findSize('1/4 20').row.size, '1/4-20');
    assert.equal(findSize('#10-32').row.size, '10-32');
    assert.equal(findSize('5/16').row.size, '5/16-18');
    assert.equal(findSize('m8x1.25').row.size, 'M8');
    assert.equal(findSize('M7'), null);
    assert.equal(findSize('7/16-14'), null);
  });
  test('reads sheet thickness', () => {
    assert.equal(parseThickness('14 ga'), 0.0747);
    assert.equal(parseThickness('1/8'), 0.125);
    assert.equal(parseThickness('.060"'), 0.06);
    assert.ok(Math.abs(parseThickness('3 mm') - 0.1181) < 1e-4);
    assert.ok(Number.isNaN(parseThickness('thick')));
  });
  test('picks the grip range', () => {
    const g = INCH.find((r) => r.size === '1/4-20').grips.knurled;
    assert.deepEqual(gripFor(g, 0.0747), { i: 0, fits: true });
    assert.deepEqual(gripFor(g, 0.1875), { i: 1, fits: true });
    assert.deepEqual(gripFor(g, 0.02), { fits: false, why: 'thin' });
    assert.deepEqual(gripFor(g, 0.3), { fits: false, why: 'thick' });
    const m6 = METRIC.find((r) => r.size === 'M6').grips;
    assert.deepEqual(gripFor(m6, 2 / 25.4, true), { i: 0, fits: true });
    assert.equal(gripFor(null, 0.1), null);
  });
});
