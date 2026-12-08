// Garage Terminal on Alexa: who can see and change the account-linking records.
// Run with:  npm test

import { after, before, beforeEach, describe, test } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { startEnv, guestOf, asOf, seed as seedRaw, seedMember } from './helpers.js';

let env;
before(async () => { env = await startEnv(); });
after(() => env.cleanup());
const guest = () => guestOf(env)();
const as = (...a) => asOf(env)(...a);
const HASH = 'a'.repeat(64);
const cfg = (extra = {}) => ({ clientId: 'garage-terminal-alexa', secretHash: HASH, skillId: 'amzn1.ask.skill.x', updatedAt: serverTimestamp(), ...extra });

beforeEach(async () => {
  await env.clearFirestore();
  for (const [uid, h] of [['bob', 'Bob'], ['boss', 'Boss']]) await seedMember(env, uid, h);
  await seedRaw(env, async (db) => {
    await setDoc(doc(db, 'admins', 'boss'), { addedAt: new Date() });
    await setDoc(doc(db, 'alexaConfig', 'main'), { ...cfg(), updatedAt: new Date() });
    await setDoc(doc(db, 'alexaLinks', 'bob'), { pantryId: 'p1', pantryName: 'Home', linkId: 'L', linkedAt: new Date() });
    await setDoc(doc(db, 'alexaCodes', HASH), { uid: 'bob' });
    await setDoc(doc(db, 'alexaTokens', HASH), { uid: 'bob', kind: 'access' });
  });
});

describe('Alexa: setup, links, codes and tokens', () => {
  test('only the sysop reads and sets the skill setup, and only well-formed', async () => {
    await assertSucceeds(getDoc(doc(as('boss'), 'alexaConfig', 'main')));
    await assertSucceeds(setDoc(doc(as('boss'), 'alexaConfig', 'main'), cfg()));
    await assertFails(setDoc(doc(as('boss'), 'alexaConfig', 'main'), cfg({ secretHash: 'plain-secret' })));
    await assertFails(setDoc(doc(as('boss'), 'alexaConfig', 'main'), cfg({ clientSecret: 'x' })));
    await assertFails(setDoc(doc(as('boss'), 'alexaConfig', 'other'), cfg()));
    for (const db of [as('bob'), guest()]) {
      await assertFails(getDoc(doc(db, 'alexaConfig', 'main')));
      await assertFails(setDoc(doc(db, 'alexaConfig', 'main'), cfg()));
    }
  });

  test('a member sees and removes (unlinks) only their own link, and can\'t make one', async () => {
    await assertSucceeds(getDoc(doc(as('bob'), 'alexaLinks', 'bob')));
    await assertFails(setDoc(doc(as('bob'), 'alexaLinks', 'bob'), { pantryId: 'p9', linkId: 'mine' }));
    await assertFails(getDoc(doc(as('boss'), 'alexaLinks', 'bob')));
    await assertFails(deleteDoc(doc(as('boss'), 'alexaLinks', 'bob')));
    await assertFails(getDoc(doc(guest(), 'alexaLinks', 'bob')));
    await assertSucceeds(deleteDoc(doc(as('bob'), 'alexaLinks', 'bob')));
  });

  test('codes and tokens: nobody but the functions, not even the sysop', async () => {
    for (const db of [as('bob'), as('boss'), guest()]) {
      for (const c of ['alexaCodes', 'alexaTokens']) {
        await assertFails(getDoc(doc(db, c, HASH)));
        await assertFails(setDoc(doc(db, c, 'x'), { uid: 'bob' }));
        await assertFails(deleteDoc(doc(db, c, HASH)));
      }
    }
  });
});
