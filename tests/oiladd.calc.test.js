// Oil Additive: the math. Pure logic, no emulator needed.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { split, convert, fmt, parseCapacity, PCTS, DEFAULT_PCT } from '../src/oiladd/calc.js';

const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `got ${a}, want ${b}`);

describe('Oil Additive', () => {
  test('10% of 2 qt: 0.2 qt additive, 1.8 qt oil', () => {
    const r = split(2, 'qt', 10);
    near(r.add, 0.2); near(r.oil, 1.8); near(r.total, 2);
    near(convert(r.add, 'qt', 'oz'), 6.4);
  });
  test('units', () => {
    near(convert(1, 'gal', 'qt'), 4);
    near(convert(1, 'qt', 'oz'), 32);
    near(convert(1, 'L', 'mL'), 1000);
    near(convert(1, 'qt', 'L'), 0.946);
    assert.equal(fmt(convert(0.58 * 0.1, 'qt', 'mL'), 'mL'), '55');
  });
  test('nothing to split', () => {
    assert.equal(split(0, 'qt', 10), null);
    assert.equal(split(2, 'qt', 0), null);
    assert.equal(split(2, 'qt', 100), null);
    assert.equal(split(2, 'cups', 10), null);
  });
  test('reads the Logbook\'s typed oil capacity', () => {
    assert.deepEqual(parseCapacity('8.8 qt with filter'), { amount: 8.8, unit: 'qt' });
    assert.deepEqual(parseCapacity('0.58 qt (0.55 L)'), { amount: 0.58, unit: 'qt' });
    assert.deepEqual(parseCapacity('20 oz'), { amount: 20, unit: 'oz' });
    assert.deepEqual(parseCapacity('20 fl. oz'), { amount: 20, unit: 'oz' });
    assert.deepEqual(parseCapacity('1 1/2 quarts'), { amount: 1.5, unit: 'qt' });
    assert.deepEqual(parseCapacity('1,7 L'), { amount: 1.7, unit: 'L' });
    assert.deepEqual(parseCapacity('600 ml'), { amount: 600, unit: 'mL' });
    assert.deepEqual(parseCapacity('5W-30, 4.5 quarts'), { amount: 4.5, unit: 'qt' });
    assert.deepEqual(parseCapacity('2'), { amount: 2, unit: '' });
    assert.equal(parseCapacity('see manual'), null);
  });
  test('the wheel starts at 10%', () => {
    assert.equal(DEFAULT_PCT, 10);
    assert.ok(PCTS.includes(10) && PCTS[0] === 1 && PCTS.at(-1) === 50);
  });
});
