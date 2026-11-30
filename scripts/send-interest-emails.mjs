// send-interest-emails.mjs: tells support@garageterminal.com when someone taps "I'm interested
// in upgrading" (the shop app's paid-feature window or Plans screen → upgradeInterest/{uid}).
// Run every 30 minutes by .github/workflows/morning-brief.yml. One email per new or changed
// interest (marked emailedAt here; the app replaces the doc when they tap again). Replying to
// the email goes straight to the person. Logs counts only.
// Needs: GOOGLE_APPLICATION_CREDENTIALS (deploy service account), RESEND_API_KEY.

import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { sendMail } from './lib/resend.mjs';

const TO = 'support@garageterminal.com';
const FROM = 'Garage Terminal <brief@garageterminal.com>';
const NAMES = { homePlus: 'Home Garage Plus', pro: 'Pro Shop', proEmployees: 'Pro + Employees' };
const apiKey = (process.env.RESEND_API_KEY || '').trim();
if (!apiKey) { console.error('Add the RESEND_API_KEY secret first.'); process.exit(1); }

initializeApp({ credential: applicationDefault(), projectId: 'garage-terminal-15499' });
const db = getFirestore();
const auth = getAuth();
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let sent = 0; let failed = 0;

for (const d of (await db.collection('upgradeInterest').get()).docs) {
  const x = d.data();
  if (x.emailedAt) continue;
  try {
    const u = await auth.getUser(d.id).catch(() => null);
    const [mode, seen, access] = await Promise.all([
      db.doc(`logbook/${d.id}/trackerSettings/shop`).get().then((s) => s.get('appMode') || ''),
      db.doc(`seen/${d.id}`).get().then((s) => s.data() || {}),
      u && u.email ? db.doc(`access/${u.email.toLowerCase()}`).get().then((s) => (s.exists ? s.get('plan') : '')) : '',
    ]);
    const plan = NAMES[x.plan] || x.plan;
    const name = (u && u.displayName) || 'Someone';
    const rows = [
      ['Interested in', plan],
      ['Name', name],
      ['Email', (u && u.email) || '(unknown)'],
      ['Uses it as', mode === 'shop' ? 'a repair shop' : mode === 'home' ? 'a home garage' : 'not answered yet'],
      ['Signed up', u && u.metadata.creationTime ? new Date(u.metadata.creationTime).toDateString() : '?'],
      ['Last opened the app', seen.day || '?'],
      ...(access ? [['Already has', `${access} (from /mod → Access)`]] : []),
    ];
    const subject = `Upgrade interest: ${plan} · ${name}`;
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#15191c"><p>${esc(name)} tapped <b>I'm interested in upgrading</b> in Garage Terminal.</p>
<table cellpadding="6" style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#5a6360">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table>
<p style="color:#5a6360;font-size:13px">Reply to this email to write to them. Everyone who's interested is counted in /mod → Stats.</p></div>`;
    const text = `${name} tapped "I'm interested in upgrading" in Garage Terminal.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nReply to this email to write to them.`;
    await sendMail({ apiKey, from: FROM, to: TO, replyTo: u && u.email ? u.email : undefined, subject, html, text });
    await d.ref.update({ emailedAt: FieldValue.serverTimestamp() });
    sent++;
  } catch (err) {
    failed++;
    console.log(`Interest email not sent (${String(err.message).slice(0, 80)})`);
  }
}
console.log(`Upgrade interest emails: sent ${sent} · failed ${failed}`);
if (failed && !sent) process.exitCode = 1;
