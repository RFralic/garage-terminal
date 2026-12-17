// send-maint-emails.mjs: Garage Terminal's maintenance emails for your own garage
// (shop app → Settings → Maintenance emails, maintEmails/{uid}). Separate from the Morning
// Brief: its own settings, its own status (maintEmailStatus/{uid}), its own "change or stop"
// link (the app's Settings). Run every 30 minutes by .github/workflows/morning-brief.yml.
//   kind 'alerts'  checked every day at the chosen hour; emailed only when something new or
//                  worse comes due, or once a week while something stays due
//   kind 'daily' / 'weekly' (weekday)  a summary: maintenance due, parts running low and your
//                  own open projects (never customer jobs)
// Always to the person's own verified sign-in email. Reads their own Logbook records and
// projects and Home Projects upkeep; built with src/brief/brief.js. Logs counts only.
// Needs: GOOGLE_APPLICATION_CREDENTIALS (deploy service account), RESEND_API_KEY.

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { alertKey, buildAlert, buildBrief, renderBrief } from '../src/brief/brief.js';
import { daysBetween, isValidTimeZone } from '../src/brief/time.js';
import { shouldSend } from './lib/shop-email-due.mjs';
import { sendMail } from './lib/resend.mjs';

const SITE = 'https://garageterminal.com';
const MANAGE = '/shop?tab=settings';
const FROM = 'Garage Terminal <brief@garageterminal.com>';
const REPLY_TO = 'support@garageterminal.com';
const apiKey = (process.env.RESEND_API_KEY || '').trim();
if (!apiKey) { console.error('Add the RESEND_API_KEY secret first.'); process.exit(1); }

initializeApp({ credential: applicationDefault(), projectId: 'garage-terminal-15499' });
const db = getFirestore();
const auth = getAuth();
const nowMs = Date.now();
const tally = { checked: 0, sent: 0, notDue: 0, failed: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];

for (const snap of (await db.collection('maintEmails').get()).docs) {
  const uid = snap.id;
  const m = snap.data();
  tally.checked++;
  const statusRef = db.doc(`maintEmailStatus/${uid}`);
  try {
    const st = (await statusRef.get()).data() || {};
    const tz = isValidTimeZone(m.tz) ? m.tz : 'America/New_York';
    const kind = ['alerts', 'daily', 'weekly'].includes(m.kind) ? m.kind : 'alerts';
    const days = kind === 'weekly' ? [Number.isInteger(m.weekday) ? m.weekday : 1] : ALL;
    const { due, test, today } = shouldSend({ ...m, tz, minute: 0, days }, st, nowMs);
    if (!due && !test) { tally.notDue++; continue; }
    const account = await auth.getUser(uid);
    if (!account.email || !account.emailVerified) throw new Error('no verified email');

    const [records, projects, upkeep] = await Promise.all([
      db.collection(`logbook/${uid}/records`).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      kind === 'alerts' ? [] : db.collection(`logbook/${uid}/projects`).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))),
      db.collection(`homeprojects/${uid}/projects`).where('kind', '==', 'upkeep').get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    ]);

    let send = true;
    let key = '';
    let mail;
    if (kind === 'alerts') {
      const alert = buildAlert({ records, upkeep, nowMs, tz, oilWarn: m.oilWarn });
      key = alertKey(alert);
      const weekOld = !st.lastAlertDate || daysBetween(st.lastAlertDate, today) >= 7;
      send = test || (key !== '' && (key !== (st.lastAlertKey || '') || weekOld));
      mail = renderBrief(alert, { siteUrl: SITE, managePath: MANAGE, source: 'From your Garage Terminal machines and Home Projects. You get this when maintenance comes due, and once a week while it stays due.' });
    } else {
      const brief = buildBrief({
        records, projects, upkeep, nowMs, tz, frequency: kind, oilWarn: m.oilWarn,
        sections: { today: false, upcoming: false, lowStock: true, maintenance: true, projects: true, customerJobs: false, pantryExpiring: false, pantryShopping: false },
      });
      brief.title = kind === 'weekly' ? 'Weekly garage summary' : 'Garage summary';
      mail = renderBrief(brief, { siteUrl: SITE, managePath: MANAGE, source: 'From your Garage Terminal machines, parts, projects and Home Projects.' });
    }
    if (send) {
      await sendMail({
        apiKey, from: FROM, to: account.email, replyTo: REPLY_TO,
        subject: test ? `[Test] ${mail.subject}` : mail.subject, html: mail.html, text: mail.text,
        headers: { 'List-Unsubscribe': `<${SITE}${MANAGE}>` },
      });
    }
    await statusRef.set({
      ...(test ? {} : { lastSentDate: today, ...(kind === 'alerts' ? { lastAlertKey: key, ...(send ? { lastAlertDate: today } : {}) } : {}) }),
      ...(send ? { lastSentAt: FieldValue.serverTimestamp() } : {}),
      lastResult: send ? (test ? 'test sent' : 'sent') : 'checked, nothing new due',
    }, { merge: true });
    if (send) tally.sent++; else tally.notDue++;
    console.log(`Maintenance email ${tally.checked}: ${send ? `sent (${test ? 'test' : kind})` : 'checked, nothing new'}`);
  } catch (err) {
    tally.failed++;
    console.log(`Maintenance email ${tally.checked}: not sent (${String(err.message).slice(0, 80)})`);
    await statusRef.set({ lastResult: `error: ${String(err.message).slice(0, 200)}`, lastErrorAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
  } finally {
    if (m.sendNow === true) await snap.ref.update({ sendNow: false }).catch(() => {});
  }
}

console.log(`Maintenance emails: checked ${tally.checked} · sent ${tally.sent} · not due ${tally.notDue} · failed ${tally.failed}`);
if (tally.failed && !tally.sent) process.exitCode = 1;
