// Fleet mode rules (src/fleet/fleet.js). Pure logic, no emulator needed.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { addIssue, addReading, askGap, fixIssue, fixedIssues, openIssues, cfgOf, isUnit, lastAskDay, meterNow, nextAskDay, nextUnit, perDay, readingProblem, readingState, unitCompare, hasOilLife, oilPctOf, oilState, oilProblem } from '../src/fleet/fleet.js';

const at = (key, h = 12) => new Date(`${key}T${String(h).padStart(2, '0')}:00:00`).toISOString();
const ms = (key, h = 12) => Date.parse(at(key, h));

describe('settings', () => {
  test('defaults and bad values', () => {
    assert.deepEqual(cfgOf(null), { days: [1, 4], hour: 7, estimate: true, lateDays: 2, remind: true, lateEmail: true, tz: 'America/New_York', qrNext: 1 });
    assert.deepEqual(cfgOf({ days: [4, 1, 9, 4], hour: 30, estimate: false, lateDays: -1, remind: false, tz: 'Evil<script>' }), { days: [1, 4], hour: 7, estimate: false, lateDays: 2, remind: false, lateEmail: true, tz: 'America/New_York', qrNext: 1 });
    assert.equal(cfgOf({ tz: 'America/Chicago' }).tz, 'America/Chicago');
  });
  test('reading days (Mon + Thu)', () => {
    const c = cfgOf({ days: [1, 4] });
    assert.equal(lastAskDay(c, '2026-11-30'), '2026-11-30'); // a Monday
    assert.equal(lastAskDay(c, '2026-12-02'), '2026-11-30'); // Wednesday
    assert.equal(lastAskDay(c, '2026-12-04'), '2026-12-03'); // Friday -> Thursday
    assert.equal(nextAskDay(c, '2026-11-30'), '2026-12-03');
    assert.equal(askGap(c), 4); // Thu -> Mon
    assert.equal(askGap(cfgOf({ days: [1] })), 7);
    assert.equal(lastAskDay(cfgOf({ days: [] }), '2026-11-30'), '');
  });
});

describe('units', () => {
  test('own machines only', () => {
    assert.equal(isUnit({ kind: 'engine' }), true);
    assert.equal(isUnit({ kind: 'vehicle' }), true);
    assert.equal(isUnit({ kind: 'part' }), false);
    assert.equal(isUnit({ kind: 'vehicle', owner: { id: 'c1', name: 'Cory' } }), false);
  });
  test('unit numbers sort and suggest', () => {
    assert.deepEqual(['T-10', '', 'T-2', 'TR-1'].sort(unitCompare), ['T-2', 'T-10', 'TR-1', '']);
    assert.equal(nextUnit([]), 'U-01');
    assert.equal(nextUnit(['T-04', 'T-07', 'TR-12']), 'T-08');
    assert.equal(nextUnit(['t-9']), 'T-10');
  });
});

describe('readings', () => {
  const tractor = { kind: 'engine', hours: '3212', readings: [{ at: at('2026-11-02'), v: 3088 }, { at: at('2026-11-30', 8), v: 3212 }] };
  test('average use and estimate', () => {
    const pd = perDay(tractor, ms('2026-11-30', 9));
    assert.ok(Math.abs(pd - 124 / 27.83) < 0.1, String(pd));
    const now = meterNow(tractor, cfgOf({}), ms('2026-12-02', 8));
    assert.equal(now.est, true);
    assert.ok(now.v > 3212 && now.v < 3225, String(now.v));
    assert.deepEqual(meterNow(tractor, cfgOf({ estimate: false }), ms('2026-12-02', 8)).v, 3212);
    assert.equal(meterNow({ kind: 'engine', hours: '40' }, cfgOf({}), ms('2026-12-02')).v, 40);
  });
  test('status against reading days', () => {
    const c = cfgOf({ days: [1, 4], lateDays: 2 });
    assert.equal(readingState(tractor, c, '2026-11-30'), 'in');
    assert.equal(readingState(tractor, c, '2026-12-03'), 'due');   // Thursday, last read Monday
    assert.equal(readingState(tractor, c, '2026-12-07'), 'late');  // 7 days > 4 + 2
    assert.equal(readingState({ kind: 'engine' }, c, '2026-12-03'), 'never');
  });
  test('a new reading', () => {
    assert.equal(readingProblem(tractor, 3100), 'Lower than the last reading (3,212 hrs).');
    assert.equal(readingProblem(tractor, null), 'Type the number on the meter.');
    assert.equal(readingProblem(tractor, 3268), '');
    const p = addReading(tractor, 3268, { by: 'u1', name: 'Jake', at: at('2026-12-03') });
    assert.equal(p.hours, '3268');
    assert.equal(p.readings.length, 3);
    assert.equal(p.readings[2].v, 3268);
    const many = { readings: Array.from({ length: 60 }, (_, i) => ({ at: at('2026-01-01'), v: i })) };
    assert.equal(addReading(many, 99).readings.length, 60);
  });
});

describe('issues', () => {
  test('log, sort and fix', () => {
    let r = { kind: 'engine' };
    assert.equal(addIssue(r, { text: '  ' }), null);
    r = { ...r, ...addIssue(r, { text: 'Seat torn', sev: 'note', id: 'a', at: '2026-11-01T10:00:00Z' }) };
    r = { ...r, ...addIssue(r, { text: 'PTO slipping', sev: 'stop', id: 'b', at: '2026-11-02T10:00:00Z' }) };
    r = { ...r, ...addIssue(r, { text: 'Leaking hydraulic line', sev: 'bogus', id: 'c', at: '2026-11-03T10:00:00Z' }) };
    assert.deepEqual(openIssues(r).map((x) => x.id), ['b', 'c', 'a']);
    assert.equal(openIssues(r)[1].sev, 'soon');
    r = { ...r, ...fixIssue(r, 'b', { note: 'New clutch pack', name: 'Luis', at: '2026-11-04T10:00:00Z' }) };
    assert.deepEqual(openIssues(r).map((x) => x.id), ['c', 'a']);
    assert.equal(fixedIssues(r)[0].fixed.note, 'New clutch pack');
  });
  test('open issues are always kept, fixed ones trimmed', () => {
    let r = { issues: Array.from({ length: 40 }, (_, i) => ({ id: 'f' + i, text: 'x', at: '2026-01-01', fixed: { at: `2026-01-${String(i % 28 + 1).padStart(2, '0')}` } })) };
    r = { ...r, ...addIssue(r, { text: 'Open one', id: 'o' }) };
    assert.equal(openIssues(r).length, 1);
    assert.equal(fixedIssues(r).length, 30);
  });
});

describe('fleet QR codes', async () => {
  const { qrKey, qrLink, qrRun, nextQrNumber, qrCsv, unitByQr, cfgOf: cfg2 } = await import('../src/fleet/fleet.js');
  test('our links and plain codes', () => {
    assert.equal(qrKey('https://garageterminal.com/shop?qr=GT-U0007'), 'GT-U0007');
    assert.equal(qrKey(' https://www.garageterminal.com/shop?qr=GT-U0012\n'), 'GT-U0012');
    assert.equal(qrKey('https://example.com/x?qr=GT-U0001'), 'https://example.com/x?qr=GT-U0001'); // someone else's link: the whole thing
    assert.equal(qrKey('ASSET-4471'), 'ASSET-4471');
    assert.equal(qrLink('GT-U0001'), 'https://garageterminal.com/shop?qr=GT-U0001');
  });
  test('numbered runs for the print shop', () => {
    assert.deepEqual(qrRun(9, 3), ['GT-U0009', 'GT-U0010', 'GT-U0011']);
    assert.equal(qrRun(1, 9999).length, 500);
    assert.equal(nextQrNumber(['GT-U0004', 'ASSET-1', 'GT-U0010']), 11);
    assert.equal(nextQrNumber([], 26), 26);
    assert.equal(qrCsv(['GT-U0001']), 'Code,QR link\r\nGT-U0001,https://garageterminal.com/shop?qr=GT-U0001\r\n');
    assert.equal(cfg2({ qrNext: 26 }).qrNext, 26);
    assert.equal(cfg2({}).qrNext, 1);
  });
  test('find the unit', () => {
    const list = [{ id: 'a', qr: 'GT-U0001' }, { id: 'b' }];
    assert.equal(unitByQr(list, 'GT-U0001').id, 'a');
    assert.equal(unitByQr(list, ''), undefined);
    assert.equal(unitByQr(list, 'GT-U0002'), undefined);
  });
});

describe('oil life %', () => {
  const truck = { kind: 'vehicle', hours: '1000', oilLife: true };
  test('setting needs a meter', () => {
    assert.equal(hasOilLife(truck), true);
    assert.equal(hasOilLife({ ...truck, oilLife: false }), false);
    assert.equal(hasOilLife({ ...truck, noMeter: true }), false);
  });
  test('stored value is clamped', () => {
    assert.equal(oilPctOf({ oilPct: '42' }), 42);
    assert.equal(oilPctOf({ oilPct: '140' }), 100);
    assert.equal(oilPctOf({}), null);
  });
  test('warning levels', () => {
    assert.equal(oilState(null), '');
    assert.equal(oilState(50), '');
    assert.equal(oilState(15), 'soon');
    assert.equal(oilState(5), 'now');
    assert.equal(oilProblem(101), 'Oil life is 0 to 100%.');
    assert.equal(oilProblem(-1), 'Oil life is 0 to 100%.');
    assert.equal(oilProblem(0), '');
  });
  test('a reading can carry oil life', () => {
    const p = addReading(truck, 1200, { by: 'u1', name: 'Jake', at: at('2026-12-17'), oil: 42 });
    assert.equal(p.hours, '1200');
    assert.equal(p.oilPct, '42');
    assert.equal(p.oilPctAt, '2026-12-17');
    assert.equal(p.readings.at(-1).oil, 42);
    const q = addReading(truck, 1300, { at: at('2026-12-18') });
    assert.equal(q.oilPct, undefined);
    assert.equal(q.readings.at(-1).oil, undefined);
  });
});
