// Logbook bin barcodes (apps/logbook/index.html): the code format and the Code 128 bars.
// Pulls the functions out of the page by name, like scanner.test.js.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { decodeModules } from '../src/pantry/code128.js';

const page = readFileSync(new URL('../apps/logbook/index.html', import.meta.url), 'utf8');
const grab = (re, what) => { const m = page.match(re); assert.ok(m, `couldn't find ${what} in apps/logbook/index.html; update this test`); return m[0]; };
const code = [
  grab(/const BIN_RE=.*\n/, 'BIN_RE'), grab(/const isBinCode=.*\n/, 'isBinCode'), grab(/const binNo=.*\n/, 'binNo'),
  grab(/const binCode=.*\n/, 'binCode'), grab(/const binName=.*\n/, 'binName'), grab(/const binOf=.*\n/, 'binOf'),
  grab(/const C128=\([\s\S]*?\.split\(" "\);\n/, 'C128'), grab(/function c128c\(digits\)\{[\s\S]*?return mods\}\n/, 'c128c'),
].join('');
const ctx = {};
vm.runInNewContext(code + 'Object.assign(this,{isBinCode,binNo,binCode,binName,binOf,c128c});', ctx);

describe('bin barcodes', () => {
  test('format: 29 + 8 digits, shown as B-0001', () => {
    assert.equal(ctx.binCode(1), '2900000001');
    assert.equal(ctx.binName('2900000123'), 'B-0123');
    assert.equal(ctx.binNo('2900012345'), 12345);
    assert.ok(ctx.isBinCode(' 2900000001 '));
    assert.ok(!ctx.isBinCode('20000042'));      // a Pantry batch code
    assert.ok(!ctx.isBinCode('029000000001'));  // a UPC
    assert.equal(ctx.binOf({ barcodes: ['037551000586', '2900000007'] }), '2900000007');
  });
  test('the bars read back as the same digits', () => {
    const vals = decodeModules(ctx.c128c('2900000123'));
    assert.deepEqual(vals.slice(0, 6), [105, 29, 0, 0, 1, 23]);
    assert.equal(vals.at(-1), 106);
  });
});
