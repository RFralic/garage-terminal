// send-expense-backups.mjs: the Expense Tracker's backup email (Expense Tracker → Settings →
// Backups, expenseBackups/{uid}). Weekly (on the chosen weekday) or monthly (on the 1st), at the
// chosen hour: a short summary with every expense attached as a CSV, from
// reminder@garageterminal.com to the member's own verified sign-in email. Receipt photos stay in
// the app ("Download my backup"), since email can't carry that much. Status in
// expenseBackupStatus/{uid}. Run every 30 minutes by .github/workflows/morning-brief.yml.
// Logs counts only.
// Needs: GOOGLE_APPLICATION_CREDENTIALS (deploy service account), RESEND_API_KEY.

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { isValidTimeZone } from '../src/brief/time.js';
import { MANAGE_PATH, backupCsv, backupDue, backupFilename, renderBackupEmail } from '../src/apps/expense-backup.js';
import { sendMail } from './lib/resend.mjs';

const SITE = 'https://garageterminal.com';
const FROM = 'Garage Terminal <reminder@garageterminal.com>';
const REPLY_TO = 'support@garageterminal.com';
const apiKey = (process.env.RESEND_API_KEY || '').trim();
if (!apiKey) { console.error('Add the RESEND_API_KEY secret first.'); process.exit(1); }

initializeApp({ credential: applicationDefault(), projectId: 'garage-terminal-15499' });
const db = getFirestore();
const auth = getAuth();
const nowMs = Date.now();
const tally = { checked: 0, sent: 0, notDue: 0, failed: 0 };
const all = (path) => db.collection(path).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })));

for (const snap of (await db.collection('expenseBackups').get()).docs) {
  const uid = snap.id;
  const b = snap.data();
  tally.checked++;
  const statusRef = db.doc(`expenseBackupStatus/${uid}`);
  try {
    const st = (await statusRef.get()).data() || {};
    const tz = isValidTimeZone(b.tz) ? b.tz : 'America/New_York';
    const { due, test, today } = backupDue({ ...b, tz }, st, nowMs);
    if (!due && !test) { tally.notDue++; continue; }
    const account = await auth.getUser(uid);
    if (!account.email || !account.emailVerified) throw new Error('no verified email');

    const [cats, subs, entries, settings] = await Promise.all([
      all(`expenses/${uid}/cats`), all(`expenses/${uid}/subs`), all(`expenses/${uid}/entries`),
      db.doc(`expenses/${uid}/settings/app`).get().then((d) => d.data() || {}),
    ]);
    const kind = b.kind === 'monthly' ? 'monthly' : 'weekly';
    const mail = renderBackupEmail({ cats, entries, nowMs, tz, kind, test, siteUrl: SITE });
    const attachments = entries.length
      ? [{ filename: backupFilename(nowMs, tz), content: '﻿' + backupCsv({ cats, subs, entries, rate: settings.rate }) }]
      : [];
    await sendMail({
      apiKey, from: FROM, to: account.email, replyTo: REPLY_TO,
      subject: mail.subject, html: mail.html, text: mail.text, attachments,
      headers: { 'List-Unsubscribe': `<${SITE}${MANAGE_PATH}>` },
    });
    await statusRef.set({
      ...(test ? {} : { lastSentDate: today }),
      lastSentAt: FieldValue.serverTimestamp(),
      lastResult: test ? 'test sent' : 'sent',
    }, { merge: true });
    tally.sent++;
    console.log(`Expense backup ${tally.checked}: sent (${test ? 'test' : kind}, ${entries.length} expenses)`);
  } catch (err) {
    tally.failed++;
    console.log(`Expense backup ${tally.checked}: not sent (${String(err.message).slice(0, 80)})`);
    await statusRef.set({ lastResult: `error: ${String(err.message).slice(0, 200)}`, lastErrorAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
  } finally {
    if (b.sendNow === true) await snap.ref.update({ sendNow: false }).catch(() => {});
  }
}

console.log(`Expense backups: checked ${tally.checked} · sent ${tally.sent} · not due ${tally.notDue} · failed ${tally.failed}`);
if (tally.failed && !tally.sent) process.exitCode = 1;
