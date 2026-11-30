// Fleet reminders and late alerts (src/fleet/remind.js). Pure logic, no emulator needed.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cfgOf } from '../src/fleet/fleet.js';
import { hasLate, lateFor, lateKey, remindersFor, renderLate, renderReminder } from '../src/fleet/remind.js';

const cfg = cfgOf({ days: [1, 4], lateDays: 2 });
const R = (id, unit, extra) => ({ id, kind: 'engine', make: 'John Deere', model: id, unit, ...extra });
const read = (day) => [{ at: `${day}T12:00:00Z`, v: 100 }];
const records = [
  R('t4', 'T-04', { assigned: ['m1'], readings: read('2026-11-26') }),           // last Thu: due Monday
  R('c2', 'C-02', { assigned: ['m1', 'm9'], readings: read('2026-11-30') }),     // in today
  R('tr9', 'TR-09', { kind: 'vehicle', assigned: ['m2'], readings: read('2026-11-19') }), // late
  R('m3', 'M-03'),                                                                // never, nobody
  R('s1', 'S-01', { down: { on: true }, readings: read('2026-11-01') }),          // out of service
  R('x', 'X', { assigned: ['gone'], readings: read('2026-11-26'), issues: [{ id: 'i1', text: 'Brakes gone', sev: 'stop', at: '2026-11-29' }] }),
  { id: 'p', kind: 'part', name: 'Oil filter' },
];

describe('reading-day reminders', () => {
  test('each person gets their units not in yet; unassigned (or not emailable) go to the owner', () => {
    const out = Object.fromEntries(remindersFor({ records, cfg, today: '2026-11-30', people: ['owner', 'm1', 'm2'] }).map((x) => [x.id, x.units.map((r) => r.unit)]));
    assert.deepEqual(out, { m1: ['T-04'], m2: ['TR-09'], owner: ['M-03', 'X'] });
  });
  test('a unit with no hour meter is never asked or late', () => {
    const nm = records.map((r) => ({ ...r, noMeter: true }));
    assert.deepEqual(remindersFor({ records: nm, cfg, today: '2026-11-30', people: ['owner', 'm1', 'm2'] }), []);
    const x = lateFor({ records: nm, cfg, today: '2026-11-30' });
    assert.equal(x.late.length + x.missing.length, 0);
  });
  test('the email', () => {
    const m = renderReminder({ fleetName: 'Hartwell Farms', units: [records[0], records[3]], firstName: 'Jake' });
    assert.equal(m.subject, 'Readings due today: T-04, M-03');
    assert.match(m.html, /Jake, it's a reading day at <b>Hartwell Farms<\/b>/);
    assert.match(m.text, /shop\?tab=readings/);
  });
});

describe('late alerts', () => {
  test('late, missing and don\'t-run issues; out of service skipped', () => {
    const x = lateFor({ records, cfg, today: '2026-11-30', names: { m2: 'Dana' } });
    assert.deepEqual(x.late.map((y) => [y.r.unit, y.days, y.who]), [['TR-09', 11, 'Dana']]);
    assert.deepEqual(x.missing.map((y) => y.r.unit), ['M-03']);
    assert.deepEqual(x.stop.map((y) => y.i.text), ['Brakes gone']);
    assert.equal(hasLate(x), true);
    assert.equal(lateKey(x), 'ltr9,mm3,si1');
    const m = renderLate({ fleetName: 'Hartwell Farms', ...x });
    assert.equal(m.subject, "Fleet: 1 late, 1 missing, 1 don't run");
    assert.match(m.html, /11 days since the last reading/);
  });
  test('nothing late: nothing to send', () => {
    assert.equal(hasLate(lateFor({ records: [R('a', 'A', { readings: read('2026-11-30') })], cfg, today: '2026-11-30' })), false);
  });
});
