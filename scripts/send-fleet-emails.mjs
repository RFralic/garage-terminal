// send-fleet-emails.mjs: Fleet mode's emails (shop app → Settings → Fleet). Run every 30 minutes by
// .github/workflows/morning-brief.yml.
//   Reminders  on a reading day, at the reading time: each person who runs a unit whose reading isn't
//              in gets "Readings due today" with their units (src/fleet/remind.js). Units nobody runs
//              go to the owner. People = the owner (their verified sign-in email) and team members who
//              have joined (their membership's email, verified when they joined).
//   Late alert every day at the reading time, to the owner, when readings are late or missing or a
//              unit has a "Don't run it" issue: when that list changes, and once a week while it stays.
//   Test       Settings → Fleet → Send a test now (sendNow): both emails to the owner right away.
// While Fleet is a private beta, only fleets owned by a sysop (admins/{uid}) or by an account given Fleet in
// /mod → Access (access/{email}.fleet, not ended) get emails.
// Status: fleetEmailStatus/{owner} (the owner reads it). Logs counts only.
// Needs: GOOGLE_APPLICATION_CREDENTIALS (deploy service account), RESEND_API_KEY.

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { daysBetween } from '../src/brief/time.js';
import { cfgOf, isUnit } from '../src/fleet/fleet.js';
import { hasLate, lateFor, lateKey, remindersFor, renderLate, renderReminder } from '../src/fleet/remind.js';
import { shouldSend } from './lib/shop-email-due.mjs';
import { sendMail } from './lib/resend.mjs';

const SITE = 'https://garageterminal.com';
const FROM = 'Garage Terminal <noreply@garageterminal.com>';
const REPLY_TO = 'support@garageterminal.com';
const apiKey = (process.env.RESEND_API_KEY || '').trim();
if (!apiKey) { console.error('Add the RESEND_API_KEY secret first.'); process.exit(1); }

initializeApp({ credential: applicationDefault(), projectId: 'garage-terminal-15499' });
const db = getFirestore();
const auth = getAuth();
const nowMs = Date.now();
const tally = { fleets: 0, reminders: 0, late: 0, tests: 0, failed: 0 };
const ALL = [0, 1, 2, 3, 4, 5, 6];
const send = (to, mail, test) => sendMail({ apiKey, from: FROM, to, replyTo: REPLY_TO, subject: test ? `[Test] ${mail.subject}` : mail.subject, html: mail.html, text: mail.text, headers: { 'List-Unsubscribe': `<${SITE}/shop?tab=settings>` } });

// access/{email}.fleet for the account's email, still in force
const todayUtc = new Date().toISOString().slice(0, 10);
async function fleetGrantOf(uid) {
  try {
    const u = await auth.getUser(uid);
    if (!u.email) return false;
    const g = (await db.doc(`access/${u.email.toLowerCase()}`).get()).data();
    return !!g && g.fleet === true && (!g.until || g.until >= todayUtc);
  } catch { return false; }
}

const fleetDocs = (await db.collectionGroup('trackerSettings').get()).docs.filter((d) => d.id === 'fleet' && d.ref.parent.parent && d.ref.parent.parent.parent.id === 'logbook');
for (const snap of fleetDocs) {
  const uid = snap.ref.parent.parent.id;
  const raw = snap.data() || {};
  const statusRef = db.doc(`fleetEmailStatus/${uid}`);
  try {
    const [shop, admin] = await Promise.all([db.doc(`logbook/${uid}/trackerSettings/shop`).get(), db.doc(`admins/${uid}`).get()]);
    // Fleet is on with the fleet switch (shop.fleet), or the older appMode 'fleet'
    if (!shop.exists || !(shop.get('fleet') === true || shop.get('appMode') === 'fleet')) continue;
    if (!admin.exists && !(await fleetGrantOf(uid))) continue; // not in the private beta
    tally.fleets++;
    const cfg = cfgOf(raw);
    const st = (await statusRef.get()).data() || {};
    const test = raw.sendNow === true;
    const r = shouldSend({ enabled: true, tz: cfg.tz, hour: cfg.hour, minute: 0, days: cfg.days }, { lastSentDate: st.lastRemindDate }, nowMs);
    const l = shouldSend({ enabled: true, tz: cfg.tz, hour: cfg.hour, minute: 0, days: ALL }, { lastSentDate: st.lastLateCheck }, nowMs);
    const remindDue = { due: cfg.remind && cfg.days.length > 0 && r.due };
    const lateDue = { due: cfg.lateEmail && l.due };
    const today = r.today;
    if (!test && !remindDue.due && !lateDue.due) continue;

    const owner = await auth.getUser(uid);
    const ownerEmail = owner.email && owner.emailVerified ? owner.email : '';
    const [records, team, members] = await Promise.all([
      db.collection(`logbook/${uid}/records`).get().then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() })).filter(isUnit)),
      db.doc(`logbook/${uid}/trackerSettings/team`).get().then((d) => (d.exists ? d.data() : {})),
      db.collection(`shops/${uid}/members`).get().then((s) => s.docs.map((d) => d.data())),
    ]);
    const fleetName = String(shop.get('name') || '').trim() || `${(owner.displayName || 'Your').split(' ')[0]}'s fleet`;
    // who can be emailed: the owner, and members who joined (only while the team is on)
    const contacts = { owner: { email: ownerEmail, name: (owner.displayName || '').split(' ')[0] } };
    if (team.on) for (const m of members) if (m && m.memberId && m.email) contacts[m.memberId] = { email: m.email, name: String(m.name || '').split(' ')[0] };
    const names = Object.fromEntries((Array.isArray(team.members) ? team.members : []).map((m) => [m.id, m.name]));
    names.owner = owner.displayName || 'You';

    const patch = {};
    if (remindDue.due || test) {
      const list = remindersFor({ records, cfg, today, people: Object.keys(contacts).filter((id) => contacts[id].email) });
      for (const { id, units } of list) {
        if (test && id !== 'owner') continue; // a test goes to the owner only
        const c = contacts[id];
        await send(c.email, renderReminder({ fleetName, units, firstName: c.name, siteUrl: SITE }), test);
        tally.reminders++;
      }
      if (test && !list.some((x) => x.id === 'owner') && ownerEmail) {
        // nothing due for the owner: show them what a reminder looks like with every unit
        await send(ownerEmail, renderReminder({ fleetName, units: records.slice(0, 6), firstName: contacts.owner.name, siteUrl: SITE }), true);
      }
      if (!test) { patch.lastRemindDate = today; patch.lastRemindCount = list.length; }
    }
    if ((lateDue.due || test) && ownerEmail) {
      const x = lateFor({ records, cfg, today, names });
      const key = lateKey(x);
      const weekOld = !st.lastLateDate || daysBetween(st.lastLateDate, today) >= 7;
      const go = hasLate(x) && (test || key !== (st.lastLateKey || '') || weekOld);
      if (go) { await send(ownerEmail, renderLate({ fleetName, ...x, siteUrl: SITE }), test); tally.late++; }
      if (!test) { patch.lastLateCheck = today; patch.lastLateKey = key; if (go) patch.lastLateDate = today; }
    }
    if (test) tally.tests++;
    await statusRef.set({ ...patch, lastResult: test ? 'test sent' : 'sent', lastRunAt: FieldValue.serverTimestamp() }, { merge: true });
  } catch (err) {
    tally.failed++;
    console.log(`Fleet ${tally.fleets}: not sent (${String(err.message).slice(0, 80)})`);
    await statusRef.set({ lastResult: `error: ${String(err.message).slice(0, 200)}`, lastErrorAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => {});
  } finally {
    if (raw.sendNow === true) await snap.ref.update({ sendNow: false }).catch(() => {});
  }
}

console.log(`Fleet emails: fleets ${tally.fleets} · reminders ${tally.reminders} · late alerts ${tally.late} · tests ${tally.tests} · failed ${tally.failed}`);
if (tally.failed && !(tally.reminders + tally.late)) process.exitCode = 1;
