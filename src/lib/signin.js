// signin.js: the one sign-in window for the whole site.
//
// openSignIn() shows "Sign in to Garage Terminal" with two ways in, so nobody needs a Google
// account:
//   Continue with Google        session.js signInWithGoogle() (pop-up; a redirect only if pop-ups can't open)
//   Sign in with your email     Firebase email-link sign-in: we email a one-tap link (no password),
//                               sent by the signInLink function from noreply@garageterminal.com.
//                               The address is kept in localStorage gt-signin-email so the link
//                               can finish on this device without asking again.
//   Sign in with password       optional: any signed-in account with an email can set a password
//                               (openSetPassword: the Password button at the top right of every page,
//                               and Settings → Account in the shop app), so signing back in doesn't
//                               need a new email or Google. Same account, same data. A Google-only
//                               account gets the password linked to it (linkWithCredential). If
//                               Firebase wants a recent sign-in first, we ask to sign out and back
//                               in (no Google pop-up: on Android it can come back in the installed
//                               app and stop on "missing initial state", Dec 12).
//                               Forgot it? The email link still works, then set a new one.
// finishEmailLink() (run by session.js on every page load) completes a link: it signs in, asks
// for the address if the link was opened on another device, and tidies the address bar.
//
// Needs, in the Firebase console: Authentication → Sign-in method → Email/Password → on, with
// "Email link (passwordless sign-in)" on. The link comes back to the page it was sent from,
// which must be on an authorized domain (garageterminal.com is).
//
// The window brings its own styles (it opens on every kind of page on the site).

import { EmailAuthProvider, isSignInWithEmailLink, linkWithCredential, reauthenticateWithCredential, sendSignInLinkToEmail, signInWithEmailAndPassword, signInWithEmailLink, signOut, updatePassword } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { auth, functions } from './firebase.js';

const KEY = 'gt-signin-email';
const MIN_PW = 8;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
let googleSignIn = null; // set by session.js (avoids a circular import)
export function useGoogle(fn) { googleSignIn = fn; }

const CSS = `
.gts-back{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.62);display:flex;align-items:flex-end;justify-content:center;padding:16px;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif}
@media(min-width:640px){.gts-back{align-items:center}}
.gts-box{width:100%;max-width:420px;box-sizing:border-box;background:#161b18;color:#eef1ec;border:1px solid #2c3530;border-radius:16px;padding:22px 20px 20px;display:flex;flex-direction:column;gap:12px;box-shadow:0 24px 70px rgba(0,0,0,.55)}
.gts-box h2{margin:0;font:700 22px/1.2 'Archivo Narrow','IBM Plex Sans',Arial,sans-serif}
.gts-box p{margin:0;font-size:15px;line-height:1.5;color:#a9b3ac}
.gts-box b{color:#eef1ec}
.gts-btn{display:flex;align-items:center;justify-content:center;gap:10px;min-height:50px;width:100%;box-sizing:border-box;border-radius:12px;border:1px solid #3a453f;background:#1f2622;color:#eef1ec;font-weight:600;font-size:16px;font-family:inherit;cursor:pointer;padding:0 16px}
.gts-btn.primary{background:#e07a3c;border-color:#e07a3c;color:#1a0f06}
.gts-btn:disabled{opacity:.6;cursor:default}
.gts-btn:focus-visible,.gts-in:focus-visible,.gts-link:focus-visible{outline:2px solid #e07a3c;outline-offset:2px}
.gts-or{display:flex;align-items:center;gap:10px;color:#7f8a83;font-size:13px}
.gts-or::before,.gts-or::after{content:"";flex:1;height:1px;background:#2c3530}
.gts-in{min-height:50px;width:100%;box-sizing:border-box;border-radius:12px;border:1px solid #3a453f;background:#0f1311;color:#eef1ec;font-size:16px;font-family:inherit;padding:0 14px}
.gts-label{font-size:13px;color:#a9b3ac;margin-bottom:-6px}
.gts-msg{font-size:14px;color:#f0a35e;min-height:0}
.gts-msg:empty{display:none}
.gts-row{display:flex;flex-wrap:wrap;gap:8px 16px;justify-content:space-between;align-items:center}
.gts-link{border:0;background:none;padding:6px 0;color:#e07a3c;font:inherit;font-size:14px;text-decoration:underline;cursor:pointer;min-height:36px}
.gts-small{font-size:13px!important;color:#7f8a83!important}
`;
let back = null;
let lastFocus = null;
function ensure() {
  if (back) return back;
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
  back = document.createElement('div');
  back.className = 'gts-back'; back.hidden = true;
  back.innerHTML = '<div class="gts-box" role="dialog" aria-modal="true" aria-labelledby="gtsH"></div>';
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && back && !back.hidden) close(); });
  document.body.append(back);
  return back;
}
function close() { if (!back) return; back.hidden = true; if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch { /* gone */ } }
const box = () => ensure().querySelector('.gts-box');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const saved = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
function open(html) {
  if (back && back.hidden) lastFocus = document.activeElement;
  if (!back) lastFocus = document.activeElement;
  box().innerHTML = html;
  back.hidden = false;
  const f = box().querySelector('[autofocus]') || box().querySelector('button, input');
  if (f) f.focus();
}

/** The sign-in window. note = an optional line under the heading (e.g. why to sign in). */
export function openSignIn({ note = '', message = '', password = false } = {}) {
  open(`<h2 id="gtsH">Sign in to Garage Terminal</h2>
    ${note ? `<p>${esc(note)}</p>` : ''}
    <button type="button" class="gts-btn" data-g>Continue with Google</button>
    <div class="gts-or">or</div>
    <label class="gts-label" for="gtsEmail">Your email (any address, like your shop email)</label>
    <input class="gts-in" id="gtsEmail" type="email" inputmode="email" autocomplete="${password ? 'username' : 'email'}" placeholder="you@yourshop.com" value="${esc(saved())}" maxlength="254">
    ${password ? `<label class="gts-label" for="gtsPw">Password</label>
    <input class="gts-in" id="gtsPw" type="password" autocomplete="current-password" maxlength="128">
    <button type="button" class="gts-btn primary" data-pwin>Sign in</button>` : '<button type="button" class="gts-btn primary" data-send>Email me a sign-in link</button>'}
    <p class="gts-msg" role="status">${esc(message)}</p>
    ${password ? '<p class="gts-small">Forgot your password, or never set one? Get a sign-in link instead, then set a new password in Settings → Account.</p>'
      : '<p class="gts-small">No Google account needed. We email you a link; tap it and you\'re in.</p>'}
    <div class="gts-row">${password ? '<button type="button" class="gts-link" data-mode="link">Email me a link instead</button>'
      : '<button type="button" class="gts-link" data-mode="pw">Sign in with a password</button>'}<button type="button" class="gts-link" data-x>Cancel</button></div>`);
  const b = box();
  const msg = b.querySelector('.gts-msg');
  b.querySelector('[data-x]').onclick = close;
  const input = b.querySelector('#gtsEmail');
  b.querySelector('[data-mode]').onclick = () => {
    const v = input.value.trim();
    if (v) try { localStorage.setItem(KEY, v); } catch { /* fine */ }
    openSignIn({ note, password: !password });
    if (!password && v) { const pw = box().querySelector('#gtsPw'); if (pw) pw.focus(); }
  };
  b.querySelector('[data-g]').onclick = async () => {
    msg.textContent = '';
    try { await googleSignIn(); close(); } catch (err) { msg.textContent = friendly(err); }
  };
  if (password) {
    const pw = b.querySelector('#gtsPw');
    const go = async () => {
      const email = input.value.trim();
      if (!EMAIL.test(email)) { msg.textContent = 'Type your whole email address, like you@yourshop.com.'; input.focus(); return; }
      if (!pw.value) { msg.textContent = 'Type your password.'; pw.focus(); return; }
      const btn = b.querySelector('[data-pwin]'); btn.disabled = true; msg.textContent = '';
      try {
        await signInWithEmailAndPassword(auth, email, pw.value);
        try { localStorage.setItem(KEY, email); } catch { /* fine */ }
        close();
      } catch (err) { btn.disabled = false; msg.textContent = friendly(err); pw.select(); }
    };
    b.querySelector('[data-pwin]').onclick = go;
    for (const f of [input, pw]) f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (f === input) pw.focus(); else go(); } });
    return;
  }
  const send = async () => {
    const email = input.value.trim();
    if (!EMAIL.test(email)) { msg.textContent = 'Type your whole email address, like you@yourshop.com.'; input.focus(); return; }
    const btn = b.querySelector('[data-send]'); btn.disabled = true; msg.textContent = '';
    try {
      await sendLink(email);
      try { localStorage.setItem(KEY, email); } catch { /* fine */ }
      sent(email);
    } catch (err) { btn.disabled = false; msg.textContent = friendly(err); }
  };
  b.querySelector('[data-send]').onclick = send;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
}

/** True when the signed-in account has an email address, so a password can be set (or added to Google). */
export function canSetPassword(user = auth.currentUser) {
  return !!(user && user.email);
}
/** True when the account already signs in by email (link or password). */
export const hasEmailSignIn = (user = auth.currentUser) => !!(user && (user.providerData || []).some((p) => p.providerId === 'password'));

/**
 * "Set a password" window: after it, the account can sign in with email + password as well as the
 * email link. Firebase asks for a recent sign-in before changing a password; if it's been a while,
 * the current password (when there is one) proves it, otherwise a fresh link sign-in does.
 */
export function openSetPassword({ done } = {}) {
  const user = auth.currentUser;
  if (!user || !user.email) return;
  let needOld = false;
  const linked = hasEmailSignIn(user); // false: a Google-only account, the password gets added to it
  const google = (user.providerData || []).some((p) => p.providerId === 'google.com');
  const draw = (message = '') => {
    open(`<h2 id="gtsH">${linked ? 'Set a password' : 'Create a password'}</h2>
      <p>Then you can sign in as <b>${esc(user.email)}</b> with this password${linked ? ', without waiting for an email. The email link still works too.' : ' (tap <b>Sign in with a password</b>). Continue with Google still works too.'}</p>
      <input type="email" autocomplete="username" value="${esc(user.email)}" hidden>
      ${needOld ? `<label class="gts-label" for="gtsOld">Current password</label>
      <input class="gts-in" id="gtsOld" type="password" autocomplete="current-password" maxlength="128">` : ''}
      <label class="gts-label" for="gtsNew">New password (at least ${MIN_PW} characters)</label>
      <input class="gts-in" id="gtsNew" type="password" autocomplete="new-password" maxlength="128" ${needOld ? '' : 'autofocus'}>
      <label class="gts-label" for="gtsNew2">Type it again</label>
      <input class="gts-in" id="gtsNew2" type="password" autocomplete="new-password" maxlength="128">
      <button type="button" class="gts-btn primary" data-save>Save password</button>
      <p class="gts-msg" role="status">${esc(message)}</p>
      <div class="gts-row"><span></span><button type="button" class="gts-link" data-x>Cancel</button></div>`);
    const b = box();
    const msg = b.querySelector('.gts-msg');
    b.querySelector('[data-x]').onclick = close;
    const nw = b.querySelector('#gtsNew'), nw2 = b.querySelector('#gtsNew2'), old = b.querySelector('#gtsOld');
    if (old) old.focus();
    const save = async () => {
      if (nw.value.length < MIN_PW) { msg.textContent = `Use at least ${MIN_PW} characters.`; nw.focus(); return; }
      if (nw.value !== nw2.value) { msg.textContent = "The two passwords don't match."; nw2.focus(); return; }
      if (old && !old.value) { msg.textContent = 'Type your current password.'; old.focus(); return; }
      const btn = b.querySelector('[data-save]'); btn.disabled = true; msg.textContent = '';
      try {
        if (old) await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, old.value));
        if (linked) await updatePassword(user, nw.value);
        else {
          // Google-only: add email + password to the same account
          await linkWithCredential(user, EmailAuthProvider.credential(user.email, nw.value));
        }
        open(`<h2 id="gtsH">Password saved</h2>
          <p>Next time, tap <b>Sign in with a password</b> and use <b>${esc(user.email)}</b> with your new password.</p>
          <div class="gts-row"><span></span><button type="button" class="gts-btn" data-ok autofocus style="width:auto">OK</button></div>`);
        box().querySelector('[data-ok]').onclick = close;
        if (done) done();
      } catch (err) {
        btn.disabled = false;
        const c = (err && err.code) || '';
        if (c === 'auth/provider-already-linked') { msg.textContent = 'This account already has a password. Sign out and back in, then try again to change it.'; return; }
        if (c === 'auth/email-already-in-use' || c === 'auth/credential-already-in-use') { msg.textContent = 'That email already has its own Garage Terminal sign-in. Sign in with it by email link instead.'; return; }
        if (c === 'auth/requires-recent-login' && !linked) {
          // Firebase wants a fresh sign-in before adding a password. Sign out and back in, then
          // the Password button again (a fresh sign-in counts for a few minutes).
          open(`<h2 id="gtsH">Sign in again first</h2>
            <p>For safety, Google wants a fresh sign-in before a password is added. Sign out, sign back in${google ? ' with Google' : ''}, then tap <b>Password</b> again right away.</p>
            <button type="button" class="gts-btn primary" data-re>Sign out and back in</button>
            <div class="gts-row"><span></span><button type="button" class="gts-link" data-x>Cancel</button></div>`);
          box().querySelector('[data-x]').onclick = close;
          box().querySelector('[data-re]').onclick = async () => { try { await signOut(auth); } catch { /* already out */ } openSignIn({ note: 'Then tap Password at the top right to create your password.' }); };
          return;
        }
        if (c === 'auth/requires-recent-login' && !needOld && linked) {
          needOld = true;
          draw('For safety, confirm it’s you first. Type your current password. No password yet? Sign out, sign back in with your email link, and set it straight away.');
          return;
        }
        if (c === 'auth/weak-password' || c === 'auth/password-does-not-meet-requirements') { msg.textContent = `Pick a longer or harder password (at least ${MIN_PW} characters).`; return; }
        msg.textContent = friendly(err);
      }
    };
    b.querySelector('[data-save]').onclick = save;
    for (const f of [old, nw, nw2].filter(Boolean)) f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
  };
  draw();
}

// Our own email (functions/signin.js: from noreply@garageterminal.com, Garage Terminal's design).
// If that function can't be reached, Firebase's plain email is the fallback so sign-in still works.
async function sendLink(email) {
  const url = location.href.split('#')[0];
  try {
    await httpsCallable(functions, 'signInLink')({ email, url });
  } catch (err) {
    const c = (err && err.code) || '';
    if (['functions/not-found', 'functions/internal', 'functions/unavailable', 'functions/unknown'].includes(c)) {
      await sendSignInLinkToEmail(auth, email, { url, handleCodeInApp: true });
      return;
    }
    throw err;
  }
}

function sent(email) {
  open(`<h2 id="gtsH">Check your email</h2>
    <p>We sent a sign-in link to <b>${esc(email)}</b>. Open it on this phone or computer and you're in.</p>
    <p class="gts-small">It can take a minute. Not there? Check spam or promotions. The email comes from Garage Terminal.</p>
    <div class="gts-row"><button type="button" class="gts-link" data-other>Use a different email</button><button type="button" class="gts-btn" data-ok autofocus style="width:auto">OK</button></div>`);
  box().querySelector('[data-ok]').onclick = close;
  box().querySelector('[data-other]').onclick = () => openSignIn();
}

function friendly(err) {
  const c = (err && err.code) || '';
  if (c === 'auth/popup-closed-by-user' || c === 'auth/cancelled-popup-request') return '';
  if (c === 'auth/popup-blocked') return 'Your browser blocked the Google window. Allow pop-ups for this site, or sign in with your email instead.';
  if (c === 'auth/account-exists-with-different-credential') return 'This email already signs in with an email link. Use "Email me a sign-in link" instead.';
  if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-login-credentials'].includes(c)) return 'That email and password don\'t match.';
  if (c === 'auth/requires-recent-login') return 'For safety, sign out and sign back in, then try again.';
  if (c === 'auth/invalid-email') return 'That email address doesn\'t look right.';
  if (c === 'auth/operation-not-allowed') return 'Email sign-in isn\'t switched on yet. Please use Google for now.';
  if (c === 'auth/quota-exceeded' || c === 'auth/too-many-requests' || c === 'functions/resource-exhausted') return 'Too many sign-in emails right now. Try again in a little while.';
  if (c === 'functions/invalid-argument') return (err && err.message) || 'That email address doesn\'t look right.';
  if (c === 'auth/network-request-failed') return 'No connection. Check your signal and try again.';
  if (c === 'auth/invalid-action-code' || c === 'auth/expired-action-code') return 'That sign-in link has expired or was already used. Send yourself a new one.';
  return (err && err.message) || 'Something went wrong. Try again.';
}
export const friendlySignInError = friendly;

/** Finish an email sign-in link if this page was opened from one. Safe to call on every page. */
let finishing = false;
export async function finishEmailLink() {
  const href = location.href;
  if (finishing || !isSignInWithEmailLink(auth, href)) return;
  finishing = true;
  const tidy = () => {
    const u = new URL(href);
    for (const k of ['apiKey', 'oobCode', 'mode', 'lang', 'continueUrl', 'tenantId']) u.searchParams.delete(k);
    history.replaceState(history.state, '', u.pathname + (u.search || '') + u.hash);
  };
  const go = async (email) => {
    try {
      await signInWithEmailLink(auth, email, href);
      try { localStorage.removeItem(KEY); } catch { /* fine */ }
      tidy();
      close();
    } catch (err) {
      tidy();
      openSignIn({ message: friendly(err) });
    }
  };
  const email = saved();
  if (email) { await go(email); return; }
  // opened on a different device (or browser): ask which address the link was sent to
  const ask = () => new Promise((resolve) => {
    const show = () => {
      if (!document.body) { setTimeout(show, 50); return; }
      open(`<h2 id="gtsH">Finish signing in</h2>
        <p>Type the email address the sign-in link was sent to.</p>
        <input class="gts-in" id="gtsEmail2" type="email" inputmode="email" autocomplete="email" placeholder="you@yourshop.com" maxlength="254" autofocus>
        <button type="button" class="gts-btn primary" data-go>Sign in</button>
        <p class="gts-msg" role="status"></p>`);
      const b = box();
      const input = b.querySelector('#gtsEmail2');
      const done = () => { const v = input.value.trim(); if (!EMAIL.test(v)) { b.querySelector('.gts-msg').textContent = 'Type your whole email address.'; return; } resolve(v); };
      b.querySelector('[data-go]').onclick = done;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(); } });
    };
    show();
  });
  await go(await ask());
}
