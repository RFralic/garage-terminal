// shop-email-due.mjs: when a daily shop email is due (scripts/send-shop-emails.mjs; tested in
// tests/shop.daily.test.js). Same idea as the Morning Brief: on a chosen day, the first run
// after the chosen time, once a day, and not more than 4 hours late (so switching it on in the
// afternoon doesn't send one right away). A test ("Send a test now") goes at once.

import { dateKey, isValidTimeZone, zonedParts, zonedToMs } from '../../src/brief/time.js';
import { DEFAULT_DAYS, DEFAULT_TIME } from '../../src/shop/daily.js';

export const LATE_HOURS = 4;

/** { due, test, today } for a shopEmails doc `s` and its status doc `st`. */
export function shouldSend(s, st, nowMs) {
  const tz = isValidTimeZone(s.tz) ? s.tz : 'America/New_York';
  const today = dateKey(nowMs, tz);
  const local = zonedParts(nowMs, tz);
  const hour = Number.isInteger(s.hour) ? s.hour : DEFAULT_TIME.hour;
  const minute = Number.isInteger(s.minute) ? s.minute : DEFAULT_TIME.minute;
  const days = Array.isArray(s.days) ? s.days : DEFAULT_DAYS;
  const dueAt = zonedToMs(local.y, local.m, local.d, hour, minute, 0, tz);
  const due = s.enabled === true && days.includes(local.dow) && (st || {}).lastSentDate !== today && nowMs >= dueAt && nowMs < dueAt + LATE_HOURS * 3600000;
  return { due, test: s.sendNow === true && !due, today };
}
