// send-briefs.mjs: emails each member's Morning Brief when it's due.
//
// Run every 30 minutes by .github/workflows/morning-brief.yml. For each member
// who turned the brief on (briefs/{uid}, set on /apps/morning-brief, or in the shop app's
// Settings → Maintenance emails for a home garage):
//   - daily, or weekly on their chosen day (frequency, weekday)
//   - or "only maintenance alerts" (mode: 'maintenance'): checked every day at
//     their time, emailed only when something new or worse comes due, or once
//     a week while something stays due
//   - due when it's past their chosen hour in their time zone, it hasn't gone
//     out today, and it's no more than 4 hours late (so turning it on in the
//     evening doesn't send one right away); "Send a test now" sends at once
//   - reads their own Logbook records, Project Tracker projects and Home
//     Projects upkeep reminders, the items and shopping list of any pantry
//     they're in (apps/pantry), and their calendar's secret iCal address if
//     they gave one
//   - builds the email with src/brief/brief.js (same as the page's preview)
//     and sends it from brief@garageterminal.com through Resend
//     (scripts/lib/resend.mjs); replies go to support@garageterminal.com
//   - records what happened in briefStatus/{uid} (readable by the member)
//
// The brief only ever goes to the member's own verified Google address.
// Logs show counts only, never addresses or content (workflow logs are public).
//
// Needs: GOOGLE_APPLICATION_CREDENTIALS (deploy service account),
// RESEND_API_KEY (GitHub secret).

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { DEFAULT_SECTIONS, alertKey, buildAlert, buildBrief, calendarDaysFor, renderBrief } from '../src/brief/brief.js';
import { eventsInWindow, normalizeCalendarUrl } from '../src/brief/ics.js';
import { dateKey, daysBetween, isValidTimeZone, zonedParts, zonedToMs } from '../src/brief/time.js';
import { sendMail } from './lib/resend.mjs';

const SITE = 'https://garageterminal.com';
const LATE_HOURS = 4;
const FROM = 'Garage Terminal Morning Brief <brief@garageterminal.com>';
const REPLY_TO = 'support@garageterminal.com';
const apiKey = (process.env.RESEND_API_KEY || '').trim();
if (!apiKey) {
  console.error('Add the RESEND_API_KEY secret first (see README, Morning Brief).');
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId: 'garage-terminal-15499' });
const db = getFirestore();
const auth = getAuth();

async function fetchCalendar(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'follow', headers: { 'User-Agent': 'GarageTerminal-MorningBrief' } });
  if (!res.ok) throw new Error(`calendar ${res.status}`);
  const text = await res.text();
  if (text.length > 8 * 1024 * 1024) throw new Error('calendar too large');
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error('not a calendar');
  return text;
}

/** The member's Home Projects upkeep reminders (homeprojects/{uid}/projects, kind "upkeep"). */
async function readUpkeep(uid) {
  const snap = await db.collection(`homeprojects/${uid}/projects`).where('kind', '==', 'upkeep').get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** The pantries the member is in, each { name, items, shopping } (shopping: not ticked off yet). */
async function readPantries(uid) {
  const snap = await db.collection('pantries').where('memberIds', 'array-contains', uid).get();
  return Promise.all(snap.docs.map(async (p) => {
    const [items, shopping] = await Promise.all([
      p.ref.collection('items').get(),
      p.ref.collection('shopping').where('done', '==', false).get(),
    ]);
    return {
      name: String(p.get('name') || 'Pantry'),
      items: items.docs.map((d) => ({ id: d.id, ...d.data() })),
      shopping: shopping.docs.map((d) => ({ id: d.id, ...d.data() })),
    };
  }));
}

const docs = new Map();
for (const q of [db.collection('briefs').where('enabled', '==', true), db.collection('briefs').where('sendNow', '==', true)]) {
  for (const d of (await q.get()).docs) docs.set(d.id, d);
}

const nowMs = Date.now();
const tally = { checked: 0, sent: 0, notDue: 0, failed: 0 };

for (const [uid, snap] of docs) {
  tally.checked++;
  const b = snap.data();
  const tz = isValidTimeZone(b.tz) ? b.tz : 'America/New_York';
  const today = dateKey(nowMs, tz);
  const statusRef = db.doc(`briefStatus/${uid}`);
  const status = (await statusRef.get()).data() || {};
  const hour = Number.isInteger(b.hour) ? b.hour : 6;
  const local = zonedParts(nowMs, tz);
  const dueAt = zonedToMs(local.y, local.m, local.d, hour, 0, 0, tz);
  const alerts = b.mode === 'maintenance';
  const weekly = !alerts && b.frequency === 'weekly';
  const rightDay = !weekly || local.dow === (Number.isInteger(b.weekday) ? b.weekday : 0);
  const due = b.enabled === true && rightDay && status.lastSentDate !== today && nowMs >= dueAt && nowMs < dueAt + LATE_HOURS * 3600000;
  // A test is only labelled [Test] when it isn't also the member's scheduled
  // brief: if a test request is waiting when the real one is due, the one
  // email that goes out is the real brief.
  const test = b.sendNow === true && !due;
  if (!due && !test) { tally.notDue++; continue; }

  try {
    // Only ever to the account's own verified address.
    const account = await auth.getUser(uid);
    if (!account.email || !account.emailVerified || account.email.toLowerCase() !== String(b.email || '').toLowerCase()) {
      throw new Error('address does not match the account');
    }

    if (alerts) {
      const [records, upkeep] = await Promise.all([
        db.collection(`logbook/${uid}/records`).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))),
        readUpkeep(uid),
      ]);
      const alert = buildAlert({ records, upkeep, nowMs, tz });
      const key = alertKey(alert);
      const weekOld = !status.lastAlertDate || daysBetween(status.lastAlertDate, today) >= 7;
      const send = test || (key !== '' && (key !== (status.lastAlertKey || '') || weekOld));
      if (send) {
        const mail = renderBrief(alert, { siteUrl: SITE });
        await sendMail({
          apiKey, from: FROM, to: account.email, replyTo: REPLY_TO,
          subject: test ? `[Test] ${mail.subject}` : mail.subject,
          html: mail.html, text: mail.text,
          headers: { 'List-Unsubscribe': `<${SITE}/shop?tab=settings>` },
        });
      }
      await statusRef.set({
        ...(test ? {} : { lastSentDate: today, lastAlertKey: key, ...(send ? { lastAlertDate: today } : {}) }),
        ...(send ? { lastSentAt: FieldValue.serverTimestamp() } : {}),
        lastResult: send ? (test ? 'test sent' : 'alert sent') : 'checked, nothing new due',
      }, { merge: true });
      if (send) tally.sent++; else tally.notDue++;
      console.log(`Member ${tally.checked}: maintenance ${send ? `alert sent (${test ? 'test' : 'scheduled'})` : 'checked, nothing new'}`);
      continue;
    }

    const on = { ...DEFAULT_SECTIONS, ...(b.sections || {}) };
    const [[records, projects], upkeep, pantries] = await Promise.all([
      Promise.all(['records', 'projects'].map(async (name) =>
        (await db.collection(`logbook/${uid}/${name}`).get()).docs.map((d) => ({ id: d.id, ...d.data() })))),
      readUpkeep(uid),
      on.pantryExpiring || on.pantryShopping ? readPantries(uid) : [],
    ]);

    let events = null;
    let calendar = 'none';
    const icsUrl = normalizeCalendarUrl(b.icsUrl);
    if (icsUrl) {
      try {
        const startOfDay = zonedToMs(local.y, local.m, local.d, 0, 0, 0, tz);
        events = eventsInWindow(await fetchCalendar(icsUrl), { fromMs: startOfDay, toMs: startOfDay + (calendarDaysFor(weekly ? 'weekly' : 'daily', b.aheadDays) + 1) * 86400000, tz });
        calendar = 'ok';
      } catch (err) {
        calendar = 'error';
        console.log(`Member ${tally.checked}: calendar not read (${String(err.message).slice(0, 60)})`);
      }
    }

    const brief = buildBrief({ records, projects, upkeep, pantries, events, nowMs, tz, sections: b.sections, calendar, frequency: weekly ? 'weekly' : 'daily', aheadDays: b.aheadDays });
    const mail = renderBrief(brief, { siteUrl: SITE });
    await sendMail({
      apiKey, from: FROM, to: account.email, replyTo: REPLY_TO,
      subject: test ? `[Test] ${mail.subject}` : mail.subject,
      html: mail.html, text: mail.text,
      headers: { 'List-Unsubscribe': `<${SITE}/apps/morning-brief>` },
    });

    await statusRef.set({
      ...(test ? {} : { lastSentDate: today }),
      lastSentAt: FieldValue.serverTimestamp(),
      lastResult: test ? 'test sent' : 'sent',
      lastCalendar: calendar,
    }, { merge: true });
    tally.sent++;
    console.log(`Member ${tally.checked}: sent (${test ? 'test' : 'scheduled'})`);
  } catch (err) {
    tally.failed++;
    console.log(`Member ${tally.checked}: not sent (${String(err.message).slice(0, 80)})`);
    await statusRef.set({ lastResult: `error: ${String(err.message).slice(0, 200)}`, lastErrorAt: FieldValue.serverTimestamp() }, { merge: true });
  } finally {
    if (b.sendNow === true) await snap.ref.update({ sendNow: false });
  }
}

console.log(`Checked ${tally.checked} · sent ${tally.sent} · not due yet ${tally.notDue} · failed ${tally.failed}`);
if (tally.failed && !tally.sent) process.exitCode = 1;
