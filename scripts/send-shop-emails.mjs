// send-shop-emails.mjs: the daily shop email (shop app → Settings → Daily shop email).
//
// Run every 30 minutes by .github/workflows/morning-brief.yml, after the Morning Brief.
// For each shopEmails/{uid} (the owner's own, or a Manager's own copy of their shop's):
//   - due on the chosen days, on the first run after the chosen time, once a day and no more
//     than 4 hours late (scripts/lib/shop-email-due.mjs); "Send a test now" goes at once
//   - a Manager's only goes out while they're still a Manager in that shop with Employees on
//   - reads the shop owner's Job_Board jobs, Logbook inventory and shop info, and builds the
//     email with src/shop/daily.js (customer jobs only; no prices or phone numbers)
//   - goes to the person's own verified Google address, or to another address once it's
//     confirmed: the first time (and at most once a day after) this mails that address a
//     confirm link (/shop?confirmemail=<code>); opening it while signed in saves the code
//     in shopEmails/{uid}.confirm, and the next run marks the address confirmed. Codes live
//     in shopEmailCodes/{uid}, which the app can't read.
//   - sends from brief@garageterminal.com through Resend; replies go to support@
//   - records what happened in shopEmailStatus/{uid} (readable by that person)
//
// Logs show counts only, never addresses or content (workflow logs are public).
// Needs: GOOGLE_APPLICATION_CREDENTIALS (deploy service account), RESEND_API_KEY.

import { randomBytes } from 'node:crypto';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { buildShopDay, renderShopDay, renderConfirm } from '../src/shop/daily.js';
import { isValidTimeZone, dateKey } from '../src/brief/time.js';
import { shouldSend } from './lib/shop-email-due.mjs';
import { sendMail } from './lib/resend.mjs';

const SITE = 'https://garageterminal.com';
const FROM = 'Garage Terminal Shop <brief@garageterminal.com>';
const REPLY_TO = 'support@garageterminal.com';
const apiKey = (process.env.RESEND_API_KEY || '').trim();
if (!apiKey) {
  console.error('Add the RESEND_API_KEY secret first (see README, Morning Brief).');
  process.exit(1);
}

initializeApp({ credential: applicationDefault(), projectId: 'garage-terminal-15499' });
const db = getFirestore();
const auth = getAuth();
const lower = (v) => String(v || '').trim().toLowerCase();
const nowMs = Date.now();
const tally = { checked: 0, sent: 0, notDue: 0, confirms: 0, failed: 0 };

for (const snap of (await db.collection('shopEmails').get()).docs) {
  const uid = snap.id;
  const s = snap.data();
  tally.checked++;
  const statusRef = db.doc(`shopEmailStatus/${uid}`);
  const codeRef = db.doc(`shopEmailCodes/${uid}`);
  try {
    const st = (await statusRef.get()).data() || {};
    const tz = isValidTimeZone(s.tz) ? s.tz : 'America/New_York';
    const today = dateKey(nowMs, tz);
    const account = await auth.getUser(uid).catch(() => null);
    if (!account || !account.email || !account.emailVerified) { tally.notDue++; continue; }
    const owner = String(s.shop || '');
    if (!owner) { tally.notDue++; continue; }
    const shopInfo = (await db.doc(`logbook/${owner}/trackerSettings/shop`).get()).data() || {};

    // a different address: confirmed yet?
    const to = lower(s.to);
    const other = to && to !== lower(account.email);
    let confirmed = other && lower(st.confirmedTo) === to;
    if (other && !confirmed) {
      const code = (await codeRef.get()).data() || {};
      if (code.to === to && code.code && s.confirm === code.code) {
        confirmed = true;
        await statusRef.set({ confirmedTo: to, confirmedAt: FieldValue.serverTimestamp() }, { merge: true });
        await codeRef.delete();
      } else if (code.to !== to || code.sentDate !== today) {
        const fresh = randomBytes(18).toString('hex');
        const mail = renderConfirm({ shopName: shopInfo.name, token: fresh, siteUrl: SITE });
        await sendMail({ apiKey, from: FROM, to, replyTo: REPLY_TO, subject: mail.subject, html: mail.html, text: mail.text });
        await codeRef.set({ to, code: fresh, sentDate: today });
        await statusRef.set({ confirmSentTo: to, confirmSentAt: FieldValue.serverTimestamp() }, { merge: true });
        tally.confirms++;
      }
    }

    const { due, test } = shouldSend(s, st, nowMs);
    if (!due && !test) { tally.notDue++; continue; }

    // a Manager's copy: only while they're still a Manager there, with Employees on
    if (owner !== uid) {
      const [shop, member] = await Promise.all([db.doc(`shops/${owner}`).get(), db.doc(`shops/${owner}/members/${uid}`).get()]);
      if (!shop.exists || shop.get('on') !== true || !member.exists || member.get('role') !== 'manager') {
        await statusRef.set({ lastResult: "not sent: you're no longer a Manager in that shop", lastErrorAt: FieldValue.serverTimestamp() }, { merge: true });
        if (s.sendNow === true) await snap.ref.update({ sendNow: false });
        tally.notDue++;
        continue;
      }
    }

    const [projects, records] = await Promise.all(['projects', 'records'].map(async (name) =>
      (await db.collection(`logbook/${owner}/${name}`).get()).docs.map((d) => ({ id: d.id, ...d.data() }))));
    const day = buildShopDay({ projects, records, shop: shopInfo, nowMs, tz });
    const mail = renderShopDay(day, { siteUrl: SITE, test });
    const dest = confirmed ? to : account.email;
    await sendMail({
      apiKey, from: FROM, to: dest, replyTo: REPLY_TO, subject: mail.subject, html: mail.html, text: mail.text,
      headers: { 'List-Unsubscribe': `<${SITE}/shop?tab=settings>` },
    });
    await statusRef.set({
      ...(test ? {} : { lastSentDate: today }),
      lastSentAt: FieldValue.serverTimestamp(),
      lastResult: `${test ? 'test sent' : 'sent'}${other && !confirmed ? ' to your sign-in email (the other address isn\'t confirmed yet)' : ''}`,
    }, { merge: true });
    if (s.sendNow === true) await snap.ref.update({ sendNow: false });
    tally.sent++;
    console.log(`Shop email ${tally.checked}: sent (${test ? 'test' : 'scheduled'})`);
  } catch (err) {
    tally.failed++;
    console.log(`Shop email ${tally.checked}: not sent (${String(err.message).slice(0, 80)})`);
    await statusRef.set({ lastResult: `error: ${String(err.message).slice(0, 200)}`, lastErrorAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
    if (s.sendNow === true) await snap.ref.update({ sendNow: false }).catch(() => {});
  }
}

console.log(`Shop emails: checked ${tally.checked} · sent ${tally.sent} · confirm links ${tally.confirms} · not due ${tally.notDue} · failed ${tally.failed}`);
if (tally.failed && !tally.sent) process.exitCode = 1;
