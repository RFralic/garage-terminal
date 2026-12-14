// Expense Tracker backup email (src/apps/expense-backup.js): when it's due, the CSV, the email.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { backupCsv, backupDue, backupFilename, backupSummary, renderBackupEmail, taxLabel } from '../src/apps/expense-backup.js';

const NY = 'America/New_York';
// Monday 2026-12-07 and Tuesday 2026-12-01, New York time (EST, UTC-5)
const at = (day, h, m = 0) => Date.UTC(2026, 11, day, h + 5, m);
const weekly = { enabled: true, kind: 'weekly', hour: 7, weekday: 1, tz: NY, sendNow: false };
const monthly = { ...weekly, kind: 'monthly' };

describe('Expense backup email: when it goes', () => {
  test('weekly: on the chosen weekday, after the hour, within 4 hours, once', () => {
    assert.equal(backupDue(weekly, {}, at(7, 7, 7)).due, true);
    assert.equal(backupDue(weekly, {}, at(7, 6, 59)).due, false); // too early
    assert.equal(backupDue(weekly, {}, at(7, 11, 1)).due, false); // too late
    assert.equal(backupDue(weekly, {}, at(8, 7, 7)).due, false); // Tuesday
    assert.equal(backupDue(weekly, { lastSentDate: '2026-12-07' }, at(7, 7, 37)).due, false); // already sent
    assert.equal(backupDue({ ...weekly, enabled: false }, {}, at(7, 7, 7)).due, false);
  });

  test('monthly: on the 1st only', () => {
    assert.equal(backupDue(monthly, {}, at(1, 7, 7)).due, true);
    assert.equal(backupDue(monthly, {}, at(7, 7, 7)).due, false);
  });

  test('a test goes at once, even when off', () => {
    const r = backupDue({ ...weekly, enabled: false, sendNow: true }, {}, at(9, 15));
    assert.deepEqual(r, { due: false, test: true, today: '2026-12-09' });
  });
});

const cats = [{ id: 'c1', name: 'Farm' }, { id: 'c2', name: 'Rental, Main St' }];
const subs = [{ id: 's1', catId: 'c1', name: 'Fuel', taxLine: 'F-19' }, { id: 's2', catId: 'c2', name: 'Repairs' }];
const entries = [
  { id: 'e2', catId: 'c2', subId: 's2', date: '2026-03-01', title: 'Faucet "new"', amount: 80, receiptId: 'r2' },
  { id: 'e1', catId: 'c1', subId: 's1', date: '2025-11-02', title: 'Diesel', purpose: 'Planting', amount: 120.5, miles: 10 },
  { id: 'e3', catId: 'c1', subId: 's1', date: '2026-05-10', title: 'Gas', amount: '20' },
];

describe('Expense backup email: the CSV and the email', () => {
  test('tax labels', () => {
    assert.equal(taxLabel(subs[0]), 'Schedule F line 19');
    assert.equal(taxLabel(subs[1]), '');
  });

  test('every expense from every year, oldest first, quoted where needed', () => {
    const lines = backupCsv({ cats, subs, entries, rate: 0.7 }).split('\n');
    assert.equal(lines.length, 4);
    assert.ok(lines[0].startsWith('Date,Title,Bought for,Category'));
    assert.equal(lines[1], '2025-11-02,Diesel,Planting,Farm,Fuel,Schedule F line 19,,120.50,10,7.00,,,,');
    assert.equal(lines[2], '2026-03-01,"Faucet ""new""",,"Rental, Main St",Repairs,,,80.00,,,,,,yes');
  });

  test('summary and email', () => {
    const nowMs = at(7, 7, 7);
    const s = backupSummary({ cats, entries, nowMs, tz: NY });
    assert.equal(s.count, 3);
    assert.equal(s.total, 220.5);
    assert.equal(s.yearTotal, 100);
    assert.deepEqual(s.byCat.map((c) => c.name), ['Rental, Main St', 'Farm']);
    assert.equal(s.receipts, 1);
    const m = renderBackupEmail({ cats, entries, nowMs, tz: NY, kind: 'weekly' });
    assert.equal(m.subject, 'Weekly expense backup · 3 expenses · $220.50');
    assert.ok(m.html.includes('Download my backup'));
    assert.ok(m.html.includes('https://garageterminal.com/apps/expenses'));
    assert.ok(m.text.includes('Farm: $20.00 (1)'));
    assert.ok(renderBackupEmail({ cats, entries: [], nowMs, tz: NY, kind: 'monthly', test: true }).subject.startsWith('[Test] Monthly'));
    assert.equal(backupFilename(nowMs, NY), 'expenses-backup-2026-12-07.csv');
  });
});
