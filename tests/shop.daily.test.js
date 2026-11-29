// Daily shop email: what goes in it (src/shop/daily.js). Pure logic (no emulator needed),
// but runs with the rest via:  npm test

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildShopDay, renderShopDay, renderConfirm, fmtHm } from '../src/shop/daily.js';
import { shouldSend } from '../scripts/lib/shop-email-due.mjs';

const TZ = 'America/New_York';
const NOW = Date.UTC(2026, 10, 30, 11, 40); // Mon Nov 30 2026, 6:40 AM in New York
const job = (o) => ({ kind: 'customer', status: 'In progress', tasks: [], parts: [], ...o, customer: { name: 'Dana Miller', ...(o.customer || {}) } });

const projects = [
  job({ jobNo: 14, machine: 'Craftsman YT3000', status: 'Not started', customer: { dropOff: '2026-11-30', dropTime: '08:00' } }),
  job({ jobNo: 15, machine: 'Toro Recycler', customer: { name: 'Kim Ortiz', dropOff: '2026-11-30', dropTime: '07:30', inBy: 'collect', address: '12 Oak St' } }),
  job({ jobNo: 12, machine: 'Stihl MS 250', status: 'Ready for pickup', customer: { name: 'Rob Hayes', pickup: '2026-11-30', pickupTime: '15:00' } }),
  job({ jobNo: 9, machine: 'Honda HRX', status: 'Waiting on parts', customer: { name: 'Sam Patel', promised: '2026-11-27' } }),
  job({ jobNo: 10, machine: 'Ariens snowblower', customer: { name: 'Lee Chen', promised: '2026-12-02' }, parts: [{ name: 'Belt', number: '07200300', status: 'To order' }] }),
  job({ jobNo: 11, machine: 'Echo trimmer', customer: { name: 'Pat Doe', promised: '2026-12-02' }, parts: [{ name: 'Line head', status: 'In stock' }] }),
  job({ jobNo: 8, machine: 'Husqvarna', status: 'Ready for pickup', customer: { name: 'Ann Lee' } }),
  job({ jobNo: 7, machine: 'Briggs 500', customer: { name: 'Tom Ray' }, tasks: [{ parts: [{ name: 'Carb', status: 'Ordered', expected: '2026-11-25' }] }] }),
  job({ jobNo: 6, status: 'Done', customer: { name: 'Old Job', dropOff: '2026-11-30', promised: '2026-11-01' } }),
  { kind: 'mine', title: 'My tractor', status: 'In progress', tasks: [], parts: [{ name: 'Mine', status: 'To order' }] },
];
const records = [
  { kind: 'part', name: 'Spark plug', number: 'BR2LM', qty: 1, reorderAt: 4 },
  { kind: 'part', name: 'Air filter', qty: 9, reorderAt: 2 },
];

describe('Daily shop email: the day', () => {
  const day = buildShopDay({ projects, records, shop: { name: 'Northside Small Engine', dayLimit: 4, delivery: true }, nowMs: NOW, tz: TZ });

  test('today: coming in and going back, by time, customer jobs only', () => {
    assert.deepEqual(day.comingIn.map((x) => x.title), ['Pick up from Kim Ortiz', 'Dana Miller drops off']);
    assert.match(day.comingIn[0].detail, /12 Oak St/);
    assert.deepEqual(day.goingBack.map((x) => x.title), ['Rob Hayes picks up']);
    assert.equal(day.goingBack[0].notReady, false);
  });

  test('promised: overdue first, then at risk when parts are not in; not when they are', () => {
    assert.deepEqual(day.promised.map((x) => [x.state, x.title]), [['over', 'J-009 · Sam Patel'], ['risk', 'J-010 · Lee Chen']]);
  });

  test('ready with no pickup booked', () => {
    assert.deepEqual(day.ready.map((x) => x.title), ['J-008 · Ann Lee']);
    assert.match(day.ready[0].detail, /no pickup booked/);
  });

  test('parts: to order and late on customer jobs (task parts too), low on the shelf; never My equipment', () => {
    assert.deepEqual(day.parts.toOrder.map((x) => x.title), ['Belt']);
    assert.deepEqual(day.parts.late.map((x) => x.title), ['Carb']);
    assert.deepEqual(day.parts.low.map((x) => x.name), ['Spark plug']);
  });

  test('summary and subject', () => {
    assert.equal(day.summary, '2 coming in · 1 going back · 1 overdue · 1 at risk · 1 part to order');
    const { subject, html, text } = renderShopDay(day, { siteUrl: 'https://example.com' });
    assert.equal(subject, 'Northside Small Engine · Mon, Nov 30 · 2 coming in · 1 going back · 1 overdue · 1 at risk · 1 part to order');
    assert.match(html, /2 of 4 coming in/);
    assert.match(html, /https:\/\/example\.com\/shop\?tab=settings/);
    assert.match(text, /OVERDUE: J-009 · Sam Patel/);
    assert.doesNotMatch(html + text, /Old Job|My tractor|\$/);
  });

  test('a test is marked; delivery off reads as drop-offs and pickups', () => {
    assert.match(renderShopDay(day, { test: true }).subject, /^\[Test\] /);
    const plain = buildShopDay({ projects, records, shop: {}, nowMs: NOW, tz: TZ });
    assert.deepEqual(plain.comingIn.map((x) => x.title), ['Kim Ortiz drops off', 'Dana Miller drops off']);
    assert.equal(plain.shopName, 'Your shop');
  });

  test('a quiet day still sends a short, friendly email', () => {
    const quiet = buildShopDay({ projects: [], records: [], shop: { name: 'X' }, nowMs: NOW, tz: TZ });
    assert.match(quiet.summary, /quiet day/);
    assert.match(renderShopDay(quiet).text, /Nothing booked in or out today/);
  });

  test('times and the confirm email', () => {
    assert.equal(fmtHm('06:30'), '6:30 AM');
    assert.equal(fmtHm('15:05'), '3:05 PM');
    assert.equal(fmtHm(''), '');
    const c = renderConfirm({ shopName: 'Northside', token: 'abc123', siteUrl: 'https://example.com' });
    assert.match(c.html, /https:\/\/example\.com\/shop\?confirmemail=abc123/);
  });
});

describe('Daily shop email: when it goes out', () => {
  const base = { enabled: true, hour: 6, minute: 30, days: [1, 2, 3, 4, 5, 6], tz: TZ };
  test('due after the chosen time on a chosen day, once a day, within 4 hours', () => {
    assert.equal(shouldSend(base, {}, NOW).due, true);                                       // Mon 6:40
    assert.equal(shouldSend(base, { lastSentDate: '2026-11-30' }, NOW).due, false);          // already sent
    assert.equal(shouldSend(base, {}, Date.UTC(2026, 10, 30, 11, 10)).due, false);           // 6:10, too early
    assert.equal(shouldSend(base, {}, Date.UTC(2026, 10, 30, 16, 0)).due, false);            // 11:00, too late
    assert.equal(shouldSend(base, {}, Date.UTC(2026, 10, 29, 11, 40)).due, false);           // Sunday
    assert.equal(shouldSend({ ...base, enabled: false }, {}, NOW).due, false);
  });
  test('a test goes out at once, and is the real one when both are due', () => {
    assert.deepEqual(shouldSend({ ...base, enabled: false, sendNow: true }, {}, NOW), { due: false, test: true, today: '2026-11-30' });
    assert.deepEqual(shouldSend({ ...base, sendNow: true }, {}, NOW), { due: true, test: false, today: '2026-11-30' });
  });
});
