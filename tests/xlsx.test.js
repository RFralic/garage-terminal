// The in-house spreadsheet writer (src/lib/xlsx.js) used by the Expense Tracker's export.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { colName, dateSerial, makeXlsx, sheetName } from '../src/lib/xlsx.js';

const text = (b) => new TextDecoder().decode(b);

describe('xlsx writer', () => {
  test('column letters', () => {
    assert.deepEqual([0, 1, 25, 26, 27, 51, 52, 701, 702].map(colName), ['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
  test('dates become day numbers', () => {
    assert.equal(dateSerial('1900-03-01'), 61);
    assert.equal(dateSerial('2026-12-12'), 46368);
    assert.equal(dateSerial('12/12/2026'), null);
  });
  test('sheet names Excel accepts, unique', () => {
    const used = new Set();
    assert.equal(sheetName('Farm: fuel/oil [2026]', used), 'Farm fuel oil 2026');
    assert.equal(sheetName('Summary', used), 'Summary');
    assert.equal(sheetName('summary', used), 'summary (2)');
    assert.equal(sheetName('x'.repeat(40), used).length, 31);
    assert.equal(sheetName('', used), 'Sheet');
  });
  test('a zip with one sheet file per sheet, text escaped', () => {
    const b = makeXlsx([{ name: 'A & B', rows: [['<tag> & "q"', 1.5, { v: '2026-01-02', s: 'date' }]] }, { name: 'Two', rows: [] }]);
    assert.deepEqual([...b.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]); // PK..
    const t = text(b);
    assert.ok(t.includes('xl/worksheets/sheet2.xml'));
    assert.ok(t.includes('<sheet name="A &amp; B"'));
    assert.ok(t.includes('&lt;tag&gt; &amp; &quot;q&quot;'));
    assert.ok(t.includes('<v>1.5</v>'));
    assert.ok(t.includes('<v>46024</v>'));
  });
});
