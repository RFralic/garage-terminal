// Expense Tracker rules tests: each member's expenses and receipts are private.
// Run with:  npm test

import { after, before, beforeEach, describe, test } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, collectionGroup, setDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { startEnv, guestOf, asOf, seed as seedRaw, seedMember } from './helpers.js';

let env;
before(async () => { env = await startEnv(); });
after(() => env.cleanup());

const guest = () => guestOf(env)();
const as = (...a) => asOf(env)(...a);
const entry = { catId: 'c1', subId: 's1', amount: 42.5, date: '2026-12-01', title: 'Diesel', purpose: 'Planting', receiptId: null };
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
const hasStorage = !!process.env.FIREBASE_STORAGE_EMULATOR_HOST;

beforeEach(async () => {
  await env.clearFirestore();
  if (hasStorage) await env.clearStorage();
  await seedMember(env, 'bob', 'Bob');
  await seedMember(env, 'boss', 'Boss');
  await seedRaw(env, async (db) => {
    await setDoc(doc(db, 'admins', 'boss'), { addedAt: new Date() });
    await setDoc(doc(db, 'expenses', 'bob', 'entries', 'e1'), entry);
  });
});

describe('Expense Tracker: expenses', () => {
  test('a member can save, read, list and delete their own categories, expenses and settings', async () => {
    const db = as('bob');
    await assertSucceeds(setDoc(doc(db, 'expenses', 'bob', 'cats', 'c1'), { name: 'Farm', created: 1 }));
    await assertSucceeds(setDoc(doc(db, 'expenses', 'bob', 'subs', 's1'), { catId: 'c1', name: 'Fuel', created: 1 }));
    await assertSucceeds(setDoc(doc(db, 'expenses', 'bob', 'entries', 'e2'), entry));
    await assertSucceeds(setDoc(doc(db, 'expenses', 'bob', 'settings', 'app'), { mileage: true, rate: 0.725 }));
    await assertSucceeds(getDoc(doc(db, 'expenses', 'bob', 'entries', 'e1')));
    await assertSucceeds(getDocs(collection(db, 'expenses', 'bob', 'entries')));
    await assertSucceeds(deleteDoc(doc(db, 'expenses', 'bob', 'entries', 'e1')));
  });

  test('nobody else can read or change them: guests, other members, the sysop', async () => {
    for (const db of [guest(), as('mallory'), as('boss')]) {
      await assertFails(getDoc(doc(db, 'expenses', 'bob', 'entries', 'e1')));
      await assertFails(getDocs(collection(db, 'expenses', 'bob', 'entries')));
      await assertFails(getDocs(collectionGroup(db, 'entries')));
      await assertFails(setDoc(doc(db, 'expenses', 'bob', 'entries', 'e3'), entry));
      await assertFails(deleteDoc(doc(db, 'expenses', 'bob', 'entries', 'e1')));
    }
  });

  test('only the app\'s own collections, with simple IDs', async () => {
    const db = as('bob');
    await assertFails(setDoc(doc(db, 'expenses', 'bob', 'other', 'x1'), { a: 1 }));
    await assertFails(setDoc(doc(db, 'expenses', 'bob', 'entries', 'x'.repeat(65)), entry));
  });
});

describe('Expense Tracker: receipts (Storage)', { skip: !hasStorage && 'Storage emulator not running' }, () => {
  const receipt = (uid, ctx, id = 'r1') => ctx.ref(`expenses/${uid}/receipts/${id}`);
  test('a member can upload, view and delete their own receipts, photos or PDFs', async () => {
    const st = env.authenticatedContext('bob').storage();
    await assertSucceeds(receipt('bob', st).put(JPG, { contentType: 'image/jpeg' }));
    await assertSucceeds(receipt('bob', st, 'r2').put(PDF, { contentType: 'application/pdf' }));
    await assertSucceeds(receipt('bob', st).getDownloadURL());
    await assertSucceeds(receipt('bob', st).delete());
  });

  test('nobody else can view, add or delete them', async () => {
    await env.withSecurityRulesDisabled((ctx) => ctx.storage().ref('expenses/bob/receipts/r1').put(JPG, { contentType: 'image/jpeg' }));
    for (const st of [env.unauthenticatedContext().storage(), env.authenticatedContext('mallory').storage(), env.authenticatedContext('boss').storage()]) {
      await assertFails(receipt('bob', st).getDownloadURL());
      await assertFails(receipt('bob', st, 'r3').put(JPG, { contentType: 'image/jpeg' }));
      await assertFails(receipt('bob', st).delete());
    }
  });

  test('only photos or PDFs, up to 15 MB', async () => {
    const st = env.authenticatedContext('bob').storage();
    await assertFails(receipt('bob', st, 'z1').put(new Uint8Array([1, 2, 3]), { contentType: 'application/zip' }));
    await assertFails(receipt('bob', st, 'big').put(new Uint8Array(15 * 1024 * 1024 + 1), { contentType: 'image/jpeg' }));
  });
});

describe('Expense Tracker: backup email (expenseBackups)', () => {
  const b = (o = {}) => ({ enabled: true, kind: 'weekly', hour: 7, weekday: 1, tz: 'America/New_York', sendNow: false, updatedAt: serverTimestamp(), ...o });
  test('your own: set, read, turn off; bad values refused', async () => {
    const db = as('bob');
    await assertSucceeds(setDoc(doc(db, 'expenseBackups', 'bob'), b()));
    await assertSucceeds(setDoc(doc(db, 'expenseBackups', 'bob'), b({ kind: 'monthly', sendNow: true })));
    await assertSucceeds(setDoc(doc(db, 'expenseBackups', 'bob'), b({ enabled: false })));
    await assertSucceeds(getDoc(doc(db, 'expenseBackups', 'bob')));
    await assertSucceeds(getDoc(doc(db, 'expenseBackupStatus', 'bob')));
    await assertFails(setDoc(doc(db, 'expenseBackups', 'bob'), b({ kind: 'daily' })));
    await assertFails(setDoc(doc(db, 'expenseBackups', 'bob'), b({ hour: 24 })));
    await assertFails(setDoc(doc(db, 'expenseBackups', 'bob'), b({ to: 'someone@example.com' })));
    await assertFails(setDoc(doc(db, 'expenseBackups', 'bob'), b({ updatedAt: new Date(0) })));
    await assertFails(setDoc(doc(db, 'expenseBackupStatus', 'bob'), { lastResult: 'x' }));
    await assertSucceeds(deleteDoc(doc(db, 'expenseBackups', 'bob')));
  });
  test('needs a verified email', async () => {
    const db = env.authenticatedContext('bob', { email: 'bob@example.com', email_verified: false }).firestore();
    await assertFails(setDoc(doc(db, 'expenseBackups', 'bob'), b()));
  });
  test("nobody else's", async () => {
    await seedRaw(env, (db) => setDoc(doc(db, 'expenseBackups', 'bob'), { enabled: true, kind: 'weekly', hour: 7, weekday: 1, tz: 'UTC', sendNow: false }));
    for (const db of [guest(), as('mallory'), as('boss')]) {
      await assertFails(getDoc(doc(db, 'expenseBackups', 'bob')));
      await assertFails(setDoc(doc(db, 'expenseBackups', 'bob'), b()));
      await assertFails(getDoc(doc(db, 'expenseBackupStatus', 'bob')));
    }
  });
});
