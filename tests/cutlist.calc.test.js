// Cut List: the math. Pure logic, no emulator needed.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLen, fmtIn, fmtFtIn, fmtStock, packSticks, bestSticks, packSheets, material, weightLb, MATERIALS } from '../src/cutlist/calc.js';

const near = (a, b, tol = 0.001) => assert.ok(Math.abs(a - b) <= tol, `got ${a}, want ${b}`);

describe('Cut List lengths', () => {
  test('reads the ways people type lengths', () => {
    const cases = [
      ['34', 34], ['34.5', 34.5], ['34 1/2', 34.5], ['34-1/2', 34.5], ['34½', 34.5], ['34 ½', 34.5],
      ['1/2', 0.5], ['.75', 0.75], ['3/4"', 0.75], ['34 1/2"', 34.5], ['34 1/2 in', 34.5],
      ["2'", 24], ["2' 10\"", 34], ["2' 10 1/2\"", 34.5], ["2'10-1/2", 34.5], ['2ft 10in', 34], ['3 ft', 36],
      ['8 feet', 96], ['2′ 10″', 34], ['254mm', 10], ['25.4 cm', 10], ['1 m', 39.3701], ['34,5', 34.5],
    ];
    for (const [t, v] of cases) near(parseLen(t), v, 0.001);
  });
  test('rejects junk', () => {
    for (const t of ['', 'abc', '0', 'ft', '12 x']) assert.ok(Number.isNaN(parseLen(t)), t);
  });
  test('writes fractions to the nearest 1/16', () => {
    assert.equal(fmtIn(34.5), '34½″');
    assert.equal(fmtIn(73.375), '73⅜″');
    assert.equal(fmtIn(1.25), '1¼″');
    assert.equal(fmtIn(0.0625), '¹⁄₁₆″');
    assert.equal(fmtIn(10.3125), '10⁵⁄₁₆″');
    assert.equal(fmtIn(22.49), '22½″');
    assert.equal(fmtIn(12, { mark: false }), '12');
    assert.equal(fmtFtIn(171.875), '14′ 3⅞″');
    assert.equal(fmtFtIn(96), '8′');
    assert.equal(fmtFtIn(5.5), '5½″');
    assert.equal(fmtStock(240), '20 ft');
  });
});

describe('Cut List sticks', () => {
  const bench = [{ len: 60, qty: 2, label: 'Top rails' }, { len: 34.5, qty: 4, label: 'Legs' }, { len: 22.5, qty: 6, label: 'Shelf supports' }];

  test('workbench: 5 × 8 ft 2×4s', () => {
    const r = packSticks({ pieces: bench, stock: 96, kerf: 0.125 });
    assert.equal(r.newCount, 5);
    assert.equal(r.tooLong.length, 0);
    const lefts = r.sticks.map((s) => s.left).sort((a, b) => a - b);
    near(lefts[0], 1.25); near(lefts[1], 1.25);
    // every cut is on a stick, and none overfills it
    assert.equal(r.sticks.reduce((n, s) => n + s.cuts.length, 0), 12);
    for (const s of r.sticks) assert.ok(s.cuts.reduce((t, c) => t + c.len, 0) + (s.cuts.length - 1) * 0.125 <= s.len + 1e-9);
    near(r.cutLen, 120 + 138 + 135);
    // the long leftover is kept, the short ones are scrap
    assert.equal(r.offcuts.length, 1);
    assert.ok(r.offcuts[0] > 60);
  });

  test('a cut ending at the end of the stick needs no kerf after it', () => {
    const r = packSticks({ pieces: [{ len: 48, qty: 2 }], stock: 96.125, kerf: 0.125 });
    assert.equal(r.newCount, 1);
    near(r.sticks[0].left, 0);
    const r2 = packSticks({ pieces: [{ len: 48, qty: 2 }], stock: 96, kerf: 0.125 });
    assert.equal(r2.newCount, 2);
  });

  test('scrap pieces are used first', () => {
    const r = packSticks({ pieces: bench, stock: 96, kerf: 0.125, drops: [{ id: 'd1', len: 73.375 }, { id: 'd2', len: 10 }] });
    assert.equal(r.dropsUsed.d1, 1);
    assert.equal(r.dropsUsed.d2, undefined);
    assert.equal(r.newCount, 4);
    assert.equal(r.sticks[0].src, 'drop');
  });

  test('too long for the stick', () => {
    const r = packSticks({ pieces: [{ len: 100, qty: 1, label: 'Beam' }, { len: 10, qty: 1 }], stock: 96, kerf: 0 });
    assert.equal(r.tooLong.length, 1);
    assert.equal(r.tooLong[0].label, 'Beam');
    assert.equal(r.newCount, 1);
  });

  test('metal frame: 2 sticks of 20 ft, or 20 ft + 6 ft', () => {
    const r = packSticks({ pieces: [{ len: 48, qty: 2 }, { len: 30, qty: 2 }, { len: 34, qty: 4 }], stock: 240, kerf: 0.0625, stocks: [240, 288, 120, 96, 72, 48, 36] });
    assert.equal(r.newCount, 2);
    assert.deepEqual(r.alt, [{ len: 240, n: 1 }, { len: 72, n: 1 }]);
  });

  test('no qty or zero length is skipped', () => {
    const r = packSticks({ pieces: [{ len: 0, qty: 3 }, { len: 10, qty: 0 }], stock: 96 });
    assert.equal(r.newCount, 0);
    assert.equal(r.sticks.length, 0);
  });
});

describe('Cut List sheets', () => {
  test('four 24 × 48 quarters fill one sheet', () => {
    const r = packSheets({ pieces: [{ w: 24, h: 48, qty: 4 }], sheet: { w: 48, h: 96 }, kerf: 0 });
    assert.equal(r.newCount, 1);
    assert.equal(r.sheets[0].parts.length, 4);
  });
  test('kerf pushes the fourth quarter to a second sheet', () => {
    const r = packSheets({ pieces: [{ w: 24, h: 48, qty: 4 }], sheet: { w: 48, h: 96 }, kerf: 0.125 });
    assert.equal(r.newCount, 2);
  });
  test('parts never overlap or leave the sheet', () => {
    const r = packSheets({ pieces: [{ w: 11.25, h: 30, qty: 6 }, { w: 23.25, h: 16, qty: 5 }, { w: 30, h: 72, qty: 1 }], sheet: { w: 48, h: 96 }, kerf: 0.125 });
    for (const s of r.sheets) {
      for (const p of s.parts) assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= s.w + 1e-9 && p.y + p.h <= s.h + 1e-9);
      for (let i = 0; i < s.parts.length; i++) for (let j = i + 1; j < s.parts.length; j++) {
        const a = s.parts[i], b = s.parts[j];
        assert.ok(a.x + a.w <= b.x + 1e-9 || b.x + b.w <= a.x + 1e-9 || a.y + a.h <= b.y + 1e-9 || b.y + b.h <= a.y + 1e-9, 'overlap');
      }
    }
    assert.equal(r.sheets.reduce((n, s) => n + s.parts.length, 0), 12);
  });
  test('turns parts unless the grain has to run the long way', () => {
    const turned = packSheets({ pieces: [{ w: 90, h: 20, qty: 1 }], sheet: { w: 48, h: 96 } });
    assert.equal(turned.newCount, 1);
    assert.equal(turned.sheets[0].parts[0].turned, true);
    const grain = packSheets({ pieces: [{ w: 90, h: 20, qty: 1 }], sheet: { w: 48, h: 96 }, grain: true });
    assert.equal(grain.tooBig.length, 1);
  });
  test('uses a scrap piece of sheet first', () => {
    const r = packSheets({ pieces: [{ w: 20, h: 40, qty: 1 }], sheet: { w: 48, h: 96 }, drops: [{ id: 'q', w: 24, h: 48 }] });
    assert.equal(r.newCount, 0);
    assert.equal(r.dropsUsed.q, 1);
  });
});

describe('Cut List materials', () => {
  test('keys are unique and every stick has stock lengths', () => {
    const keys = MATERIALS.map((m) => m.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const m of MATERIALS) if (m.kind === 'stick') assert.ok(m.stocks.length > 0, m.key);
  });
  test('steel weights', () => {
    near(material('sq2-14').lbft, 2.17, 0.02);   // 2" 14 ga square tube ~2.17 lb/ft
    near(material('an2-14').lbft, 3.19, 0.02);   // 2 x 2 x 1/4 angle 3.19 lb/ft
    near(material('fb14-2').lbft, 1.7, 0.01);    // 1/4 x 2 flat 1.70 lb/ft
    near(weightLb(material('sq2-14'), 240), 43.4, 0.3);
    assert.equal(weightLb(material('2x4'), 96), 0);
  });
});

describe('Cut List best lengths', () => {
  const lumber = [96, 120, 144, 168, 192];
  const bench = [{ len: 60, qty: 2, label: 'Top rails' }, { len: 34.5, qty: 4, label: 'Legs' }, { len: 22.5, qty: 6, label: 'Shelf supports' }];
  const fits = (r, kerf) => { for (const s of r.sticks) assert.ok(s.cuts.reduce((t, c) => t + c.len, 0) + (s.cuts.length - 1) * kerf <= s.len + 1e-9, 'overfull'); };

  test('workbench buys less than five 8 ft boards', () => {
    const r = bestSticks({ pieces: bench, stocks: lumber, kerf: 0.125 });
    fits(r, 0.125);
    assert.equal(r.sticks.reduce((n, s) => n + s.cuts.length, 0), 12);
    assert.ok(r.newLen < 480, `bought ${r.newLen}`);
    assert.ok(r.newLen >= 393);
    assert.equal(r.buy.reduce((n, b) => n + b.n, 0), r.newCount);
  });

  test('picks the length that fits best', () => {
    // three 39 7/8" pieces: one 10 ft board (120 = 3 × 39 7/8 + 2 kerfs + a hair), not two 8 ft
    const r = bestSticks({ pieces: [{ len: 39.875, qty: 3 }], stocks: lumber, kerf: 0.125 });
    assert.deepEqual(r.buy, [{ len: 120, n: 1 }]);
    // a 15 ft piece needs a 16 ft board
    const r2 = bestSticks({ pieces: [{ len: 180, qty: 1 }], stocks: lumber, kerf: 0.125 });
    assert.deepEqual(r2.buy, [{ len: 192, n: 1 }]);
  });

  test('only the lengths you can buy', () => {
    const r = bestSticks({ pieces: [{ len: 39.875, qty: 3 }], stocks: [96], kerf: 0.125 });
    assert.deepEqual(r.buy, [{ len: 96, n: 2 }]);
    const r2 = bestSticks({ pieces: [{ len: 100, qty: 1 }], stocks: [96], kerf: 0 });
    assert.equal(r2.tooLong.length, 1);
  });

  test('boards you bought are used before buying more', () => {
    const r = bestSticks({ pieces: bench, stocks: lumber, kerf: 0.125, drops: [{ id: 'b:120', len: 120, qty: 4, src: 'bought' }] });
    fits(r, 0.125);
    assert.equal(r.newCount, 0);
    assert.ok(r.sticks.every((s) => s.src === 'bought'));
    assert.ok(r.dropsUsed['b:120'] <= 4);
  });

  test('big counts stay quick', () => {
    const t = Date.now();
    const r = bestSticks({ pieces: [{ len: 17.25, qty: 60 }, { len: 31, qty: 40 }, { len: 46.5, qty: 25 }], stocks: [240, 288, 120, 96, 72, 48, 36], kerf: 0.0625 });
    fits(r, 0.0625);
    assert.equal(r.sticks.reduce((n, s) => n + s.cuts.length, 0), 125);
    assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
  });
});
