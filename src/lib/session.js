// session.js: who is reading the site right now.
//
// watchSession(callback) calls back whenever sign-in state or the member's
// profile changes, with one of:
//   { state: 'loading' }
//   { state: 'guest' }                         not signed in
//   { state: 'needs-handle', user }            signed in (Google or an email link), no handle yet
//   { state: 'member', user, profile, isSysop } signed in with a handle
//
// `profile` is the public users/{uid} doc: { handle, status, postCount, createdAt }.
// Pages should show `profile.handle`, never `user.email`.

import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { auth, db, isPreviewSite } from './firebase.js';
import { finishEmailLink, friendlySignInError, openSignIn, useGoogle } from './signin.js';

// ---------- handle rules (the same rules are enforced in firestore.rules) ----

export const HANDLE_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
export const RESERVED_HANDLES = ['sysop', 'admin', 'moderator', 'garage', 'terminal'];

/** Returns an error message for a bad handle, or '' if it's well-formed. */
export function handleProblem(handle) {
  if (handle.length < 3) return 'At least 3 characters.';
  if (handle.length > 20) return 'At most 20 characters.';
  if (!HANDLE_PATTERN.test(handle)) return 'Letters, numbers and underscores only.';
  if (RESERVED_HANDLES.includes(handle.toLowerCase())) return 'That handle is reserved.';
  return '';
}

/** True if nobody has claimed this handle yet (ignores capitals). */
export async function isHandleFree(handle) {
  const snap = await getDoc(doc(db, 'handles', handle.toLowerCase()));
  return !snap.exists();
}

/**
 * Claims a handle for the signed-in member. Writes three docs together:
 *   users/{uid}      public profile
 *   handles/{lower}  reservation, so nobody else can take it
 *   private/{uid}    email, readable only by the sysop
 * Throws Error('taken') if someone got there first.
 */
export async function claimHandle(handle) {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in');

  const handleRef = doc(db, 'handles', handle.toLowerCase());
  await runTransaction(db, async (tx) => {
    if ((await tx.get(handleRef)).exists()) throw new Error('taken');
    tx.set(handleRef, { uid: user.uid });
    tx.set(doc(db, 'users', user.uid), {
      handle,
      createdAt: serverTimestamp(),
      status: 'active',
      postCount: 0,
    });
    tx.set(doc(db, 'private', user.uid), { email: user.email });
  });
}

// ---------- sign in / out ----------------------------------------------------
// signIn() opens the sign-in window (signin.js): Continue with Google, or an email link.

// Google sign-in uses a pop-up everywhere: on a phone, Google opens in a new tab (or over the
// installed app) that closes itself when done. Phones used to go by a full-page redirect (away to
// Google and back), but that needs the page's sessionStorage to survive the trip, and phones that
// split the two (the installed app coming back in a browser tab, storage-partitioned browsers)
// stopped on Firebase's "Unable to process request due to missing initial state" (Dec 1). The
// redirect is now only the fallback when a pop-up can't open at all (not on Android, where sign-in
// goes through {project}.firebaseapp.com and only the pop-up works: firebase.js).
export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    const c = err && err.code;
    if (!isPreviewSite && !/Android/i.test(navigator.userAgent || '') && (c === 'auth/popup-blocked' || c === 'auth/operation-not-supported-in-this-environment')) {
      await signInWithRedirect(auth, provider);
      return;
    }
    throw err;
  }
}

/**
 * Sign in: opens the sign-in window (Continue with Google, or an email link to any address, so
 * nobody needs a Google account). Every sign-in button on the site uses this. note = an
 * optional line under the heading.
 */
export function signIn(note = '') {
  openSignIn({ note });
  return Promise.resolve();
}
useGoogle(signInWithGoogle);
// Any page that can sign in imports this file, so an email sign-in link finishes on whatever page it opens.
finishEmailLink().catch(() => {});

/** Call once on page load to finish a phone redirect sign-in (and surface errors). */
export function finishRedirectSignIn() {
  return getRedirectResult(auth).catch((err) => {
    // e.g. this email already signs in with an email link: say so in the sign-in window
    if (err && err.code === 'auth/account-exists-with-different-credential') { openSignIn({ message: friendlySignInError(err) }); return null; }
    throw err;
  });
}

export function logOff() {
  return signOut(auth);
}

// ---------- watching the session ---------------------------------------------
// One shared listener for the whole page; any number of parts of the page can
// subscribe with watchSession() and get the latest state straight away.

const listeners = new Set();
let current = { state: 'loading' };
let started = false;

function publish(next) {
  current = next;
  for (const cb of listeners) cb(current);
}

function start() {
  started = true;
  let stopProfile = () => {};

  onAuthStateChanged(auth, async (user) => {
    stopProfile();
    if (!user) {
      publish({ state: 'guest' });
      return;
    }

    // Sysop check: allowed to read only our own admins/{uid} doc.
    let isSysop = false;
    try {
      isSysop = (await getDoc(doc(db, 'admins', user.uid))).exists();
      // the sysop's own devices are left out of /mod → Stats view counts from now on (src/lib/pageview.js,
      // the shop landing counts); it stays set after signing out, so this browser never counts
      if (isSysop) { try { localStorage.setItem('gt-nocount', '1'); } catch { /* not kept */ } }
    } catch {
      isSysop = false;
    }

    // Live-follow the profile so claiming a handle (or a new post count)
    // updates every part of the page.
    stopProfile = onSnapshot(
      doc(db, 'users', user.uid),
      (snap) => {
        if (snap.exists()) {
          publish({ state: 'member', user, profile: snap.data(), isSysop });
        } else {
          publish({ state: 'needs-handle', user });
        }
      },
      () => publish({ state: 'needs-handle', user }),
    );
  });
}

/** Subscribe to session changes. Returns an unsubscribe function. */
export function watchSession(callback) {
  listeners.add(callback);
  callback(current);
  if (!started) start();
  return () => listeners.delete(callback);
}

/** The latest session state, without subscribing. */
export function currentSession() {
  return current;
}

/** True if this session may post (signed in, has a handle, status active). */
export function canPost(s = current) {
  return s.state === 'member' && s.profile.status === 'active';
}

/**
 * Where to send someone after they join. Only same-site paths are allowed,
 * so a crafted link can't bounce people to another website.
 */
export function safeNextPath(raw) {
  if (typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) {
    return raw;
  }
  return '/';
}
