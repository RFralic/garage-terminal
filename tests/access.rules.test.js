// /mod → Access: free plans the sysop gives out (access/{email}). Run with:  npm test

import { after, before, beforeEach, describe, test } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { startEnv, guestOf, asOf, seed } from './helpers.js';

let env;
before(async () => { env = await startEnv(); });
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(env, (db) => setDoc(doc(db, 'admins', 'boss'), { addedAt: new Date() }));
});
const as = (...a) => asOf(env)(...a);
const grant = (o = {}) => ({ plan: 'pro', until: '', note: 'Founding shop', by: 'boss', at: serverTimestamp(), ...o });

describe('access (free plans)', () => {
  test('the sysop gives, changes and removes a free plan', async () => {
    const db = as('boss');
    await assertSucceeds(setDoc(doc(db, 'access', 'shop@example.com'), grant()));
    await assertSucceeds(setDoc(doc(db, 'access', 'shop@example.com'), grant({ plan: 'homePlus', until: '2027-12-31' })));
    await assertSucceeds(getDoc(doc(db, 'access', 'shop@example.com')));
    await assertSucceeds(setDoc(doc(db, 'access', 'founder@example.com'), grant({ plan: 'founding' })));
    await assertSucceeds(setDoc(doc(db, 'access', 'tester@example.com'), grant({ plan: 'tester', until: '2027-06-30' })));
    await assertSucceeds(deleteDoc(doc(db, 'access', 'shop@example.com')));
  });
  test('Fleet (private beta): with a plan, or Fleet only', async () => {
    const db = as('boss');
    await assertSucceeds(setDoc(doc(db, 'access', 'farm@example.com'), grant({ plan: 'none', fleet: true })));
    await assertSucceeds(setDoc(doc(db, 'access', 'farm2@example.com'), grant({ plan: 'founding', fleet: true })));
    await assertSucceeds(setDoc(doc(db, 'access', 'farm3@example.com'), grant({ plan: 'pro', fleet: false })));
    await assertFails(setDoc(doc(db, 'access', 'farm4@example.com'), grant({ plan: 'none' })));
    await assertFails(setDoc(doc(db, 'access', 'farm4@example.com'), grant({ plan: 'none', fleet: false })));
    await assertFails(setDoc(doc(db, 'access', 'farm4@example.com'), grant({ plan: 'pro', fleet: 'yes' })));
  });
  test('bad values are refused', async () => {
    const db = as('boss');
    await assertFails(setDoc(doc(db, 'access', 'Shop@Example.com'), grant()));
    await assertFails(setDoc(doc(db, 'access', 'shop@example.com'), grant({ plan: 'gold' })));
    await assertFails(setDoc(doc(db, 'access', 'shop@example.com'), grant({ until: 'soon' })));
    await assertFails(setDoc(doc(db, 'access', 'shop@example.com'), grant({ by: 'someone' })));
  });
  test('the person reads their own; nobody else reads or writes', async () => {
    await seed(env, (db) => setDoc(doc(db, 'access', 'mia@example.com'), { plan: 'pro', until: '', note: '', by: 'boss', at: new Date() }));
    await assertSucceeds(getDoc(doc(as('mia'), 'access', 'mia@example.com')));
    await assertFails(getDoc(doc(as('pete'), 'access', 'mia@example.com')));
    await assertFails(setDoc(doc(as('mia'), 'access', 'mia@example.com'), grant({ by: 'mia', plan: 'proEmployees' })));
    await assertFails(getDoc(doc(guestOf(env)(), 'access', 'mia@example.com')));
  });
});
