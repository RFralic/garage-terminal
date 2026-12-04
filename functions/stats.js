// stats.js: /mod → Stats (sysop only). Totals only: never anyone's email, jobs or machines.
//
//   accounts   every Garage Terminal account (Firebase Authentication): total, new in the last
//              7 / 30 days, and sign-ups per day for the last 14 days
//   active     opened the shop app in the last 7 / 30 days: the app's daily note (seen/{uid}.day)
//              or the account's last sign-in / token refresh, whichever is later
//   installed  added Garage Terminal to their home screen (seen/{uid}.installed)
//   using it as  home garage / repair shop / not answered yet (trackerSettings/shop.appMode),
//              shops with Employees on and how many people have joined them
//   emails     daily shop emails, maintenance emails and Morning Briefs switched on
//   landing    /shop landing page views (pageViews/{day}, one per browser per day), per day, with where
//              visitors came from, phone or computer, the hour (Eastern), Sign in taps and new accounts

import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';

import { DAY, accountRows, key, summarize } from './stats-summary.js';

export async function statsHandler(request) {
  const uid = request.auth && request.auth.uid;
  const db = getFirestore();
  if (!uid || !(await db.doc(`admins/${uid}`).get()).exists) throw new HttpsError('permission-denied', 'Sysop only');
  const nowMs = Date.now();
  // sysop accounts (admins/) are left out of every count
  const admins = new Set((await db.collection('admins').get()).docs.map((d) => d.id));

  const users = [];
  let page;
  do {
    page = await getAuth().listUsers(1000, page && page.pageToken);
    for (const u of page.users) {
      if (admins.has(u.uid)) continue;
      const m = u.metadata || {};
      users.push({
        uid: u.uid,
        created: Date.parse(m.creationTime || '') || 0,
        lastActive: Math.max(Date.parse(m.lastSignInTime || '') || 0, Date.parse(m.lastRefreshTime || '') || 0),
      });
    }
  } while (page.pageToken);

  const [seenSnap, settingsSnap, shopsSnap, membersSnap, shopMail, maintMail, briefs, viewsSnap, interestSnap] = await Promise.all([
    db.collection('seen').get(),
    db.collectionGroup('trackerSettings').get(),
    db.collection('shops').where('on', '==', true).get(),
    db.collectionGroup('members').get(),
    db.collection('shopEmails').where('enabled', '==', true).count().get(),
    db.collection('maintEmails').where('enabled', '==', true).count().get(),
    db.collection('briefs').where('enabled', '==', true).count().get(),
    db.collection('pageViews').where('__name__', '>=', db.doc(`pageViews/${key(nowMs - 30 * DAY)}`)).get(),
    db.collection('upgradeInterest').get(),
  ]);
  const seen = Object.fromEntries(seenSnap.docs.filter((d) => !admins.has(d.id)).map((d) => [d.id, d.data()]));
  const modes = {};
  for (const d of settingsSnap.docs) {
    if (d.id !== 'shop' || d.ref.parent.parent?.parent?.id !== 'logbook') continue;
    const m = d.get('appMode');
    if ((m === 'home' || m === 'shop') && !admins.has(d.ref.parent.parent.id)) modes[d.ref.parent.parent.id] = m;
  }
  const onShops = new Set(shopsSnap.docs.map((d) => d.id));
  const members = membersSnap.docs.filter((d) => d.ref.parent.parent?.parent?.id === 'shops' && onShops.has(d.ref.parent.parent.id)).length;
  const views = Object.fromEntries(viewsSnap.docs.map((d) => [d.id, d.data()]));

  return summarize({
    users, seen, modes, shops: [...onShops], members, views, nowMs,
    interest: interestSnap.docs.filter((d) => !admins.has(d.id)).map((d) => d.get('plan')),
    emails: { shop: shopMail.data().count, maintenance: maintMail.data().count, morningBrief: briefs.data().count },
  });
}

// ---------- /mod → Accounts (sysop only) ------------------------------------------------
// Every Garage Terminal account with its account details only: name, email, signed up, last
// active, home garage / shop, installed, membership (free plan / Founding shop / Tester from
// access/{email}, or employee at a shop) and any "I'm interested" plan. Never anyone's jobs,
// machines or customers. Shaped by accountRows() in stats-summary.js.
export async function accountsHandler(request) {
  const uid = request.auth && request.auth.uid;
  const db = getFirestore();
  if (!uid || !(await db.doc(`admins/${uid}`).get()).exists) throw new HttpsError('permission-denied', 'Sysop only');

  const users = [];
  let page;
  do {
    page = await getAuth().listUsers(1000, page && page.pageToken);
    for (const u of page.users) {
      const m = u.metadata || {};
      users.push({
        uid: u.uid, name: u.displayName || '', email: u.email || '', verified: !!u.emailVerified, disabled: !!u.disabled,
        created: Date.parse(m.creationTime || '') || 0,
        lastActive: Math.max(Date.parse(m.lastSignInTime || '') || 0, Date.parse(m.lastRefreshTime || '') || 0),
      });
    }
  } while (page.pageToken);

  const [seenSnap, settingsSnap, accessSnap, shopsSnap, membersSnap, interestSnap] = await Promise.all([
    db.collection('seen').get(),
    db.collectionGroup('trackerSettings').get(),
    db.collection('access').get(),
    db.collection('shops').get(),
    db.collectionGroup('members').get(),
    db.collection('upgradeInterest').get(),
  ]);
  const seen = Object.fromEntries(seenSnap.docs.map((d) => [d.id, d.data()]));
  const modes = {};
  for (const d of settingsSnap.docs) {
    if (d.id !== 'shop' || d.ref.parent.parent?.parent?.id !== 'logbook') continue;
    const m = d.get('appMode');
    if (m === 'home' || m === 'shop') modes[d.ref.parent.parent.id] = m;
  }
  const access = Object.fromEntries(accessSnap.docs.map((d) => [d.id, d.data()]));
  const shopNames = Object.fromEntries(shopsSnap.docs.map((d) => [d.id, { name: d.get('name') || '', on: d.get('on') === true }]));
  const memberOf = {};
  for (const d of membersSnap.docs) {
    const owner = d.ref.parent.parent;
    if (owner?.parent?.id !== 'shops') continue;
    memberOf[d.id] = { owner: owner.id, shop: (shopNames[owner.id] || {}).name || '', role: d.get('role') || 'tech' };
  }
  const interest = Object.fromEntries(interestSnap.docs.map((d) => [d.id, d.get('plan')]));
  return { accounts: accountRows({ users, seen, modes, access, memberOf, interest, shops: shopNames }) };
}
