// account-delete.js: /mod → Accounts → Delete account (sysop only). Removes an account completely,
// so the next time that email signs in it's a brand-new user (no machines, jobs or settings, and
// the "My own garage / A repair shop" question again). Can't be undone.
//
// What goes (account-plan.js lists every path; tests/account-delete.test.js checks it):
//   - their sign-in (Firebase Authentication)
//   - everything under logbook/{uid} (machines, parts, jobs, customers, settings, clock),
//     homeprojects/{uid}, cutlist/{uid}, repclock/{uid}, expenses/{uid} (Expense Tracker), and their
//     shop shops/{uid} with its members
//   - their own docs: emails and statuses, seen, interest, forum profile + handle, BBS membership,
//     keys and reads
//   - shop invites they sent or that were waiting for them; their membership in anyone's shop
//   - Pantries: one only they use is deleted; in a shared one they're removed (another member
//     becomes the owner if it was theirs)
//   - Storage: their Home Projects photos, Expense Tracker receipts and BBS uploads
//   - optionally their free plan (access/{email})
// Forum and BBS posts they wrote stay where they are. A modlog entry records who deleted whom.

import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { HttpsError } from 'firebase-functions/v2/https';
import { deletionPlan } from './account-plan.js';

export async function deleteAccountHandler(request) {
  const me = request.auth && request.auth.uid;
  const db = getFirestore();
  if (!me || !(await db.doc(`admins/${me}`).get()).exists) throw new HttpsError('permission-denied', 'Sysop only');
  const uid = String((request.data && request.data.uid) || '');
  const removeAccess = !!(request.data && request.data.removeAccess);
  if (!uid || uid.includes('/')) throw new HttpsError('invalid-argument', 'Which account?');
  if (uid === me || (await db.doc(`admins/${uid}`).get()).exists) throw new HttpsError('failed-precondition', "A sysop account can't be deleted here.");

  const auth = getAuth();
  const user = await auth.getUser(uid).catch(() => null);
  const email = user && user.email ? user.email : '';
  if (String((request.data && request.data.confirm) || '').trim().toLowerCase() !== (email || uid).toLowerCase()) {
    throw new HttpsError('invalid-argument', 'Type their email address to confirm.');
  }
  const plan = deletionPlan(uid, email);

  for (const t of plan.trees) await db.recursiveDelete(db.doc(t));
  await Promise.all(plan.docs.map((p) => db.doc(p).delete().catch(() => {})));
  // their forum handle, invites they sent, their membership in other shops
  const [handles, invites, memberships, pantries] = await Promise.all([
    db.collection('handles').where('uid', '==', uid).get(),
    db.collection('shopInvites').where('owner', '==', uid).get(),
    email ? db.collectionGroup('members').where('email', '==', email.toLowerCase()).get() : { docs: [] },
    db.collection('pantries').where('memberIds', 'array-contains', uid).get(),
  ]);
  await Promise.all([
    ...handles.docs.map((d) => d.ref.delete()),
    ...invites.docs.map((d) => d.ref.delete()),
    ...memberships.docs.filter((d) => d.id === uid && d.ref.parent.parent && d.ref.parent.parent.parent.id === 'shops').map((d) => d.ref.delete()),
  ]);
  for (const p of pantries.docs) {
    const others = (p.get('memberIds') || []).filter((x) => x !== uid);
    if (!others.length) { await db.recursiveDelete(p.ref); continue; }
    await p.ref.update({
      memberIds: FieldValue.arrayRemove(uid),
      [`members.${uid}`]: FieldValue.delete(),
      ...(p.get('owner') === uid ? { owner: others[0], [`members.${others[0]}`]: 'owner' } : {}),
    });
  }
  if (removeAccess && plan.access) await db.doc(plan.access).delete().catch(() => {});
  const bucket = getStorage().bucket();
  await Promise.all(plan.storage.map((prefix) => bucket.deleteFiles({ prefix }).catch(() => {})));
  if (user) await auth.deleteUser(uid);

  await db.collection('modlog').add({
    action: 'deleteAccount', targetPath: `users/${uid}`, byUid: me, byHandle: 'sysop', reason: '',
    details: { email, removedFreePlan: removeAccess }, createdAt: FieldValue.serverTimestamp(),
  });
  return { deleted: true };
}
