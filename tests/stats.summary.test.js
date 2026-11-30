// /mod → Stats: the numbers (functions/stats-summary.js). Pure logic, no emulator needed.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../functions/stats-summary.js';

const NOW = Date.parse('2026-11-29T18:00:00Z');
const D = 86400000;
const users = [
  { uid: 'a', created: NOW - 2 * D, lastActive: NOW - 1 * D },
  { uid: 'b', created: NOW - 20 * D, lastActive: NOW - 15 * D },
  { uid: 'c', created: NOW - 60 * D, lastActive: NOW - 50 * D },
  { uid: 'd', created: NOW - 90 * D, lastActive: 0 },
];

describe('Stats', () => {
  const s = summarize({
    users, nowMs: NOW,
    seen: { c: { day: '2026-11-27', installed: true }, d: { day: '2026-11-10' } },
    modes: { a: 'home', b: 'shop', c: 'shop' },
    shops: ['b'], members: 2,
    emails: { shop: 1, maintenance: 2, morningBrief: 3 },
    interest: ['pro', 'pro', 'homePlus'],
    views: { '2026-11-29': 5, '2026-11-25': 4, '2026-11-01': 10, '2026-10-01': 99 },
  });
  test('accounts and activity (the daily note counts as activity)', () => {
    assert.deepEqual(s.accounts, { total: 4, new7: 1, new30: 2 });
    assert.deepEqual(s.active, { d7: 2, d30: 4 });
    assert.equal(s.installed, 1);
  });
  test('home garage vs shop, shops with employees, emails', () => {
    assert.deepEqual(s.modes, { shop: 2, home: 1, none: 1 });
    assert.deepEqual(s.shops, { withEmployees: 1, members: 2 });
    assert.equal(s.emails.morningBrief, 3);
    assert.deepEqual(s.interest, { homePlus: 1, pro: 2, proEmployees: 0 });
  });
  test('landing views and the last 14 days', () => {
    assert.deepEqual(s.landing, { views7: 9, views30: 19, signups7: 1, signups30: 2 });
    assert.equal(s.days.length, 14);
    assert.equal(s.days[13].day, '2026-11-29');
    assert.equal(s.days[13].views, 5);
    assert.equal(s.days[11].signups, 1);
    assert.equal(s.days[11].active, 1);
  });
});
