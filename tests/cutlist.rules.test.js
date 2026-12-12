// Cut List rules tests: each member's scrap pile is private and well formed.
// Run with:  npm test

import { after, before, beforeEach, describe, test } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { startEnv, guestOf, asOf, seed as seedRaw, seedMember } from './helpers.js';

let env;
before(async () => { env = await startEnv(); });
after(() => env.cleanup());

const guest = () => guestOf(env)();
const as = (...a) => asOf(env)(...a);
const stick = { mat: '2x4', len: 73.375, qty: 1, at: '2026-12-12' };
const sheet = { mat: 'ply34', w: 24, h: 48, qty: 2, at: '2026-12-12' };

beforeEach(async () => {
  await env.clearFirestore();
  await seedMember(env, 'bob', 'Bob');
  await seedMember(env, 'boss', 'Boss');
  await seedRaw(env, async (db) => {
    await setDoc(doc(db, 'admins', 'boss'), { addedAt: new Date() });
    await setDoc(doc(db, 'cutlist', 'bob', 'drops', 'd1'), stick);
  });
});

describe('Cut List: scrap pile', () => {
  test('a member can add, read, list, change and delete their own pieces', async () => {
    const db = as('bob');
    await assertSucceeds(setDoc(doc(db, 'cutlist', 'bob', 'drops', 'd2'), sheet));
    await assertSucceeds(getDoc(doc(db, 'cutlist', 'bob', 'drops', 'd1')));
    await assertSucceeds(getDocs(collection(db, 'cutlist', 'bob', 'drops')));
    await assertSucceeds(updateDoc(doc(db, 'cutlist', 'bob', 'drops', 'd1'), { qty: 3 }));
    await assertSucceeds(deleteDoc(doc(db, 'cutlist', 'bob', 'drops', 'd1')));
  });

  test('nobody else can read or change them: guests, other members, the sysop', async () => {
    for (const db of [guest(), as('mallory'), as('boss')]) {
      await assertFails(getDoc(doc(db, 'cutlist', 'bob', 'drops', 'd1')));
      await assertFails(getDocs(collection(db, 'cutlist', 'bob', 'drops')));
      await assertFails(setDoc(doc(db, 'cutlist', 'bob', 'drops', 'd9'), stick));
      await assertFails(deleteDoc(doc(db, 'cutlist', 'bob', 'drops', 'd1')));
    }
  });

  test('pieces have to look like pieces', async () => {
    const db = as('bob');
    const bad = [
      { ...stick, qty: 0 }, { ...stick, qty: 1.5 }, { ...stick, len: -1 }, { mat: '2x4', qty: 1 },
      { mat: 'ply34', w: 24, qty: 1 }, { ...stick, extra: 'x' }, { ...stick, mat: '' }, { ...stick, len: '73' },
    ];
    for (const d of bad) await assertFails(setDoc(doc(db, 'cutlist', 'bob', 'drops', 'bad'), d));
    await assertFails(setDoc(doc(db, 'cutlist', 'bob', 'drops', 'a b'), stick));
  });
});
