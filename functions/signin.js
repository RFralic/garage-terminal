// signin.js: signInLink, the callable that emails a Garage Terminal sign-in link.
//
// The site's sign-in window (src/lib/signin.js) calls it with { email, url } instead of letting
// Firebase send its own plain email. Here: check the address and the return page
// (signin-check.js), limit how often (5 an hour per address, 20 an hour per network address;
// counters in signinLimits/{hash}, which the app can't read), make the link with Firebase
// (generateSignInWithEmailLink, the same kind of link Firebase would have sent) and send it
// through Resend from Garage Terminal <noreply@garageterminal.com> (replies to support@).
// The email itself: signin-email.js. Logs never include the address.

import { createHash } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { EMAIL, LIMITS, bump, returnUrl } from './signin-check.js';
import { renderSignInEmail } from './signin-email.js';
import { sendMail } from './resend.js';

const FROM = 'Garage Terminal <noreply@garageterminal.com>';
const REPLY_TO = 'support@garageterminal.com';
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 40);

async function allow(db, kind, key, nowMs) {
  const ref = db.doc(`signinLimits/${kind}_${hash(key)}`);
  return db.runTransaction(async (tx) => {
    const r = bump((await tx.get(ref)).data(), nowMs, LIMITS[kind]);
    tx.set(ref, { ...r.next, expiresAt: new Date(r.next.start + LIMITS[kind].windowMs) });
    return r.ok;
  });
}

export async function signInLinkHandler(request, apiKey) {
  const email = String((request.data && request.data.email) || '').trim().toLowerCase();
  const url = returnUrl(request.data && request.data.url);
  if (!EMAIL.test(email) || email.length > 254) throw new HttpsError('invalid-argument', 'Type your whole email address.');
  if (!url) throw new HttpsError('invalid-argument', 'Sign in from garageterminal.com.');
  if (!apiKey) throw new HttpsError('unavailable', 'Email sign-in is not set up.');

  const db = getFirestore();
  const now = Date.now();
  const ip = String((request.rawRequest && (request.rawRequest.ip || request.rawRequest.headers['x-forwarded-for'])) || 'unknown').split(',')[0].trim();
  if (!(await allow(db, 'ip', ip, now)) || !(await allow(db, 'email', email, now))) {
    throw new HttpsError('resource-exhausted', 'Too many sign-in emails. Try again in a little while.');
  }

  const link = await getAuth().generateSignInWithEmailLink(email, { url, handleCodeInApp: true });
  const mail = renderSignInEmail({ link, email });
  try {
    await sendMail({ apiKey, from: FROM, to: email, replyTo: REPLY_TO, subject: mail.subject, html: mail.html, text: mail.text });
  } catch (err) {
    logger.error('Sign-in email not sent', { why: String(err.message).slice(0, 120) });
    throw new HttpsError('unavailable', "Couldn't send the email. Try again.");
  }
  logger.info('Sign-in email sent');
  return { sent: true };
}
