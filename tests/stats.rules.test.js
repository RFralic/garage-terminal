// Usage counts for /mod → Stats: the landing page view counter and the daily "seen" note.
// Run with:  npm test

import { after, before, beforeEach, describe, test } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, increment, serverTimestamp } from 'firebase/firestore';
import { startEnv, guestOf, asOf, seed } from './helpers.js';

let env;
before(async () => { env = await startEnv(); });
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(env, (db) => setDoc(doc(db, 'admins', 'boss'), { addedAt: new Date() }));
});
const guest = () => guestOf(env)();
const as = (...a) => asOf(env)(...a);

describe('pageViews', () => {
  test('anyone adds one view; only the sysop reads', async () => {
    await assertSucceeds(setDoc(doc(guest(), 'pageViews', '2026-11-29'), { landing: increment(1) }, { merge: true }));
    await assertSucceeds(setDoc(doc(guest(), 'pageViews', '2026-11-29'), { landing: increment(1) }, { merge: true }));
    await assertFails(setDoc(doc(guest(), 'pageViews', '2026-11-29'), { landing: increment(5) }, { merge: true }));
    await assertFails(setDoc(doc(guest(), 'pageViews', '2026-11-29'), { landing: 0 }));
    await assertFails(setDoc(doc(guest(), 'pageViews', 'not-a-day'), { landing: 1 }));
    await assertFails(getDoc(doc(guest(), 'pageViews', '2026-11-29')));
    await assertFails(getDoc(doc(as('mia'), 'pageViews', '2026-11-29')));
    await assertSucceeds(getDoc(doc(as('boss'), 'pageViews', '2026-11-29')));
  });
  test('where visitors came from: one each, a few at a time, only known counters', async () => {
    const pv = (data) => setDoc(doc(guest(), 'pageViews', '2026-12-01'), data, { merge: true });
    await assertSucceeds(pv({ landing: increment(1), from_facebook: increment(1), dev_phone: increment(1), h14: increment(1) }));
    await assertSucceeds(pv({ landing: increment(1), from_facebook: increment(1), dev_computer: increment(1), h09: increment(1) }));
    await assertSucceeds(pv({ cta: increment(1), cta_facebook: increment(1) }));
    await assertSucceeds(pv({ su_facebook: increment(1) }));
    await assertFails(pv({ from_facebook: increment(2) }));
    await assertFails(pv({ from_myspace: increment(1) }));
    await assertFails(pv({ landing: increment(1), from_direct: increment(1), dev_phone: increment(1), h10: increment(1), cta: increment(1) })); // five at once
    await assertFails(pv({ h24: increment(1) }));
    await assertFails(setDoc(doc(guest(), 'pageViews', '2026-12-02'), { landing: 1, from_reddit: 3 }));
  });

  test('whole-site views: +1 each', async () => {
    const pv = (data) => setDoc(doc(guest(), 'pageViews', '2026-12-04'), data, { merge: true });
    await assertSucceeds(pv({ site: increment(1), site_v: increment(1) }));
    await assertSucceeds(pv({ site: increment(1) }));
    await assertFails(pv({ site: increment(3) }));
    await assertFails(pv({ site_v: increment(2) }));
    await assertFails(pv({ site_x: increment(1) }));
  });
});

describe('seen', () => {
  const s = (o = {}) => ({ day: '2026-11-29', at: serverTimestamp(), mode: 'shop', ...o });
  test('your own only; the sysop reads', async () => {
    await assertSucceeds(setDoc(doc(as('mia'), 'seen', 'mia'), s(), { merge: true }));
    await assertSucceeds(setDoc(doc(as('mia'), 'seen', 'mia'), s({ installed: true, mode: 'home' }), { merge: true }));
    await assertFails(setDoc(doc(as('mia'), 'seen', 'mia'), s({ installed: false })));
    await assertFails(setDoc(doc(as('mia'), 'seen', 'mia'), s({ mode: 'admin' })));
    await assertFails(setDoc(doc(as('mia'), 'seen', 'mia'), s({ email: 'x' })));
    await assertFails(setDoc(doc(as('pete'), 'seen', 'mia'), s()));
    await assertFails(getDoc(doc(as('pete'), 'seen', 'mia')));
    await assertSucceeds(getDoc(doc(as('boss'), 'seen', 'mia')));
  });
});

describe('upgradeInterest ("Notify me" on the Plans screen)', () => {
  test('your own; the sysop reads; only real plans', async () => {
    await assertSucceeds(setDoc(doc(as('mia'), 'upgradeInterest', 'mia'), { plan: 'pro', at: serverTimestamp() }));
    await assertSucceeds(getDoc(doc(as('boss'), 'upgradeInterest', 'mia')));
    await assertFails(setDoc(doc(as('mia'), 'upgradeInterest', 'mia'), { plan: 'founding', at: serverTimestamp() }));
    await assertFails(setDoc(doc(as('pete'), 'upgradeInterest', 'mia'), { plan: 'pro', at: serverTimestamp() }));
    await assertFails(getDoc(doc(as('pete'), 'upgradeInterest', 'mia')));
  });
});
