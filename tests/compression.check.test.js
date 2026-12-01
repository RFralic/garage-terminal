// Compression Check rules (src/compression/check.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { altitudeFactor, bandsFor, verdict, spread, wetTest, leakdown, toPsi } from '../src/compression/check.js';

describe('compression check', () => {
  test('units', () => {
    assert.equal(Math.round(toPsi(10, 'bar')), 145);
    assert.equal(Math.round(toPsi(600, 'kPa')), 87);
    assert.equal(toPsi(90, 'psi'), 90);
    assert.ok(Number.isNaN(toPsi(-1, 'psi')));
  });

  test('altitude lowers what to expect, about 3.5% per 1,000 ft', () => {
    assert.equal(altitudeFactor(0), 1);
    const f = altitudeFactor(5000);
    assert.ok(f > 0.82 && f < 0.84, String(f));
  });

  test('rules of thumb by engine type', () => {
    const acr = bandsFor('acr', 0);
    assert.equal(verdict(95, acr), 'good');
    assert.equal(verdict(70, acr), 'worn');
    assert.equal(verdict(45, acr), 'low');
    const two = bandsFor('two', 0);
    assert.equal(verdict(150, two), 'good');
    assert.equal(verdict(100, two), 'worn');
    assert.equal(verdict(80, two), 'low');
    assert.equal(bandsFor('plain', 0), null); // needs the manual's spec
    assert.equal(verdict(120, null), '');
  });

  test('the manual spec wins: 90% of spec or more is good, under 75% is low', () => {
    const b = bandsFor('plain', 150);
    assert.equal(b.from, 'spec');
    assert.equal(verdict(140, b), 'good');
    assert.equal(verdict(120, b), 'worn');
    assert.equal(verdict(100, b), 'low');
  });

  test('a weak cylinder stands out', () => {
    const s = spread([150, 148, 120, 151]);
    assert.equal(s.best, 151);
    assert.deepEqual(s.weak, [2]);
    assert.equal(spread([150]), null);
    assert.deepEqual(spread([150, 140]).weak, []);
  });

  test('wet test', () => {
    assert.equal(wetTest(60, 85, 'acr').cause, 'rings');  // big jump: rings
    assert.equal(wetTest(60, 63, 'acr').cause, 'top');    // little change: valves / gasket
    assert.equal(wetTest(20, 40, 'acr').cause, 'both');   // jumps but still very low
    assert.equal(wetTest(0, 0, 'acr'), null);
  });

  test('leak-down', () => {
    assert.equal(leakdown(6), 'good');
    assert.equal(leakdown(15), 'worn');
    assert.equal(leakdown(35), 'bad');
    assert.equal(leakdown(''), 'good'); // empty reads as 0 only after the page checks it's filled
    assert.equal(leakdown(120), '');
  });
});
