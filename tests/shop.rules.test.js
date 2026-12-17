// Shared shop (employees) rules tests: who can join an owner's shop, and what each
// role can do with the owner's Logbook + Job_Board data (logbook/{owner}/...).
// Run with:  npm test

import { after, before, beforeEach, describe, test } from 'node:test';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, query, where, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { startEnv, guestOf, asOf, seed } from './helpers.js';

let env;
before(async () => { env = await startEnv(); });
after(() => env.cleanup());

const guest = () => guestOf(env)();
const as = (...a) => asOf(env)(...a);

const TECH = { prices: false, phones: false, inventory: false, settings: false, deleteJobs: false, approveTime: false };
const ALL = { prices: true, phones: true, inventory: true, settings: true, deleteJobs: true, approveTime: true };
const invite = (memberId, role, perms) => ({ owner: 'ryan', ownerName: 'Ryan', shopName: "Ryan's Small Engine", memberId, name: memberId === 'm1' ? 'Jake' : 'Mia', role, perms });
const joinDoc = (email, memberId, role, perms) => ({ email, name: 'Me', role, perms, memberId, joinedAt: serverTimestamp() });

const engine = { kind: 'engine', name: 'Back yard mower', log: [] };
const part = { kind: 'part', name: 'Oil filter', number: 'FL-500S', qty: '2' };
const job = { title: 'Brake job', kind: 'customer', status: 'In progress', tasks: [] };

beforeEach(async () => {
  await env.clearFirestore();
  await seed(env, async (db) => {
    await setDoc(doc(db, 'logbook', 'ryan', 'records', 'e1'), engine);
    await setDoc(doc(db, 'logbook', 'ryan', 'records', 'p1'), part);
    await setDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1'), job);
    await setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'shop'), { name: "Ryan's Small Engine", rate: 65 });
    await setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'team'), { on: true, members: [] });
    await setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'customers'), { list: [] });
    await setDoc(doc(db, 'shops', 'ryan'), { on: true, name: "Ryan's Small Engine" });
    await setDoc(doc(db, 'shopInvites', 'jake@example.com'), invite('m1', 'tech', TECH));
    await setDoc(doc(db, 'shopInvites', 'mia@example.com'), invite('m2', 'manager', ALL));
  });
});

const join = (uid, email, memberId, role, perms) => setDoc(doc(as(uid, email), 'shops', 'ryan', 'members', uid), joinDoc(email, memberId, role, perms));
async function joined(uid, email, memberId, role, perms) {
  await seed(env, (db) => setDoc(doc(db, 'shops', 'ryan', 'members', uid), { email, name: 'Me', role, perms, memberId, joinedAt: new Date() }));
}

describe('shop invites', () => {
  test('only the owner and the invited email can read an invite', async () => {
    await assertSucceeds(getDoc(doc(as('ryan'), 'shopInvites', 'jake@example.com')));
    await assertSucceeds(getDoc(doc(as('jake', 'jake@example.com'), 'shopInvites', 'jake@example.com')));
    await assertSucceeds(getDoc(doc(as('jake', 'Jake@Example.com'), 'shopInvites', 'jake@example.com')));
    await assertFails(getDoc(doc(as('mallory'), 'shopInvites', 'jake@example.com')));
    await assertFails(getDoc(doc(guest(), 'shopInvites', 'jake@example.com')));
  });

  test("an owner can invite; nobody can take over someone else's invite", async () => {
    await assertSucceeds(setDoc(doc(as('ryan'), 'shopInvites', 'new@example.com'), invite('m3', 'counter', { ...TECH, prices: true, phones: true })));
    await assertFails(setDoc(doc(as('mallory'), 'shopInvites', 'jake@example.com'), { ...invite('m1', 'manager', ALL), owner: 'mallory' }));
    await assertFails(setDoc(doc(as('mallory'), 'shopInvites', 'x@example.com'), invite('m1', 'tech', TECH))); // owner must be yourself
    await assertFails(setDoc(doc(as('ryan'), 'shopInvites', 'Upper@Example.com'), invite('m4', 'tech', TECH))); // lower case only
    await assertFails(setDoc(doc(as('ryan'), 'shopInvites', 'z@example.com'), invite('m5', 'boss', TECH))); // no such role
    await assertFails(deleteDoc(doc(as('mallory'), 'shopInvites', 'jake@example.com')));
    await assertSucceeds(deleteDoc(doc(as('ryan'), 'shopInvites', 'jake@example.com')));
  });
});

describe('joining a shop', () => {
  test('the invited account joins by copying its invite exactly', async () => {
    await assertFails(join('jake', 'jake@example.com', 'm1', 'manager', TECH)); // role must match
    await assertFails(join('jake', 'jake@example.com', 'm1', 'tech', ALL)); // permissions must match
    await assertFails(join('jake', 'jake@example.com', 'm2', 'tech', TECH)); // memberId must match
    await assertSucceeds(join('jake', 'jake@example.com', 'm1', 'tech', TECH));
  });

  test('nobody else can join', async () => {
    await assertFails(join('mallory', 'mallory@example.com', 'm1', 'tech', TECH));
    await assertFails(setDoc(doc(as('mallory', 'jake@example.com'), 'shops', 'ryan', 'members', 'jake'), joinDoc('jake@example.com', 'm1', 'tech', TECH))); // someone else's uid
    const unverified = env.authenticatedContext('jake', { email: 'jake@example.com', email_verified: false }).firestore();
    await assertFails(setDoc(doc(unverified, 'shops', 'ryan', 'members', 'jake'), joinDoc('jake@example.com', 'm1', 'tech', TECH)));
    await assertFails(setDoc(doc(as('ryan'), 'shops', 'ryan', 'members', 'ryan'), joinDoc('ryan@example.com', 'm1', 'tech', TECH)));
  });

  test("a member can't change their own role; the owner can", async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    await assertFails(updateDoc(doc(as('jake', 'jake@example.com'), 'shops', 'ryan', 'members', 'jake'), { role: 'manager', perms: ALL }));
    await assertSucceeds(updateDoc(doc(as('ryan'), 'shops', 'ryan', 'members', 'jake'), { role: 'manager', perms: ALL }));
  });

  test('a member can leave; the owner can remove them', async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    await joined('mia', 'mia@example.com', 'm2', 'manager', ALL);
    await assertFails(deleteDoc(doc(as('mallory'), 'shops', 'ryan', 'members', 'jake')));
    await assertSucceeds(deleteDoc(doc(as('jake', 'jake@example.com'), 'shops', 'ryan', 'members', 'jake')));
    await assertSucceeds(deleteDoc(doc(as('ryan'), 'shops', 'ryan', 'members', 'mia')));
  });

  test('members can read the team list on the shop; only the owner writes it', async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    const people = [{ id: 'owner', name: 'Ryan', role: 'owner' }, { id: 'm1', name: 'Jake', role: 'tech' }];
    await assertSucceeds(setDoc(doc(as('ryan'), 'shops', 'ryan'), { on: true, name: "Ryan's", people, options: { assign: true, doneBy: true } }));
    await assertSucceeds(getDoc(doc(as('jake', 'jake@example.com'), 'shops', 'ryan')));
    await assertFails(setDoc(doc(as('jake', 'jake@example.com'), 'shops', 'ryan'), { on: true, name: "Ryan's", people: [], options: {} }));
    await assertFails(setDoc(doc(as('ryan'), 'shops', 'ryan'), { on: true, name: "Ryan's", people: 'everyone' }));
  });

  test('only the owner can switch Employees on or off', async () => {
    await joined('mia', 'mia@example.com', 'm2', 'manager', ALL);
    await assertFails(setDoc(doc(as('mia', 'mia@example.com'), 'shops', 'ryan'), { on: false, name: 'x' }));
    await assertSucceeds(setDoc(doc(as('ryan'), 'shops', 'ryan'), { on: false, name: "Ryan's Small Engine" }));
  });
});

describe("a member using the owner's data", () => {
  test('before joining: nothing', async () => {
    const db = as('jake', 'jake@example.com');
    await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
    await assertFails(getDocs(collection(db, 'logbook', 'ryan', 'records')));
  });

  test('a Tech reads the shop and works jobs, but not settings or inventory', async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    const db = as('jake', 'jake@example.com');
    await assertSucceeds(getDocs(collection(db, 'logbook', 'ryan', 'records')));
    await assertSucceeds(getDocs(collection(db, 'logbook', 'ryan', 'projects')));
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'shop')));
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'customers')));
    await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'team')));
    // jobs
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1'), { ...job, status: 'Done' }));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'projects', 'j2'), job));
    await assertFails(deleteDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'counter'), { lastJobNo: 5 }));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'customers'), { list: [] }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'shop'), { name: 'Hacked', rate: 1 }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'team'), { on: false }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'suppliers'), { list: [{ id: 's1', name: 'NAPA' }] })); // no inventory permission
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'bins'), { next: 5, runs: [] })); // bin labels: no inventory permission
    // machines yes, inventory only the count
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'records', 'e2'), engine));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'records', 'e1'), { ...engine, log: [{ date: '2026-11-25' }] }));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'records', 'p1'), { qty: '1', updatedAt: 'now' }, { merge: true }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'records', 'p1'), { name: 'Renamed' }, { merge: true }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'records', 'p2'), part));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'records', 'e1'), { ...engine, kind: 'part' })); // can't turn a machine into a part
    await assertFails(deleteDoc(doc(db, 'logbook', 'ryan', 'records', 'p1')));
  });

  test('Fleet: an Operator joins, reads the units and saves readings and issues, but not inventory or settings', async () => {
    await seed(env, (db) => setDoc(doc(db, 'shopInvites', 'ole@example.com'), invite('m3', 'operator', TECH)));
    await assertFails(join('ole', 'ole@example.com', 'm3', 'driver', TECH)); // not a role
    await assertSucceeds(join('ole', 'ole@example.com', 'm3', 'operator', TECH));
    const db = as('ole', 'ole@example.com');
    await assertSucceeds(getDocs(collection(db, 'logbook', 'ryan', 'records')));
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'fleet')));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'records', 'e1'), { hours: '120', readings: [{ at: '2026-11-30T12:00:00Z', v: 120, by: 'ole', name: 'Ole' }], issues: [{ id: 'i1', text: 'Seat torn', sev: 'note', at: '2026-11-30T12:00:00Z' }] }, { merge: true }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'records', 'p1'), { name: 'Renamed' }, { merge: true }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'fleet'), { days: [0] }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'shop'), { name: 'Hacked' }, { merge: true }));
  });

  test('Fleet permissions (see every unit, set unit numbers) can be on an invite; other keys still refused', async () => {
    const OP2 = { ...TECH, allUnits: true, assignUnits: false };
    await seed(env, (db) => setDoc(doc(db, 'shopInvites', 'ole@example.com'), invite('m3', 'operator', OP2)));
    await assertSucceeds(join('ole', 'ole@example.com', 'm3', 'operator', OP2));
    await assertFails(setDoc(doc(as('ryan', 'ryan@example.com'), 'shopInvites', 'x@example.com'), invite('m9', 'operator', { ...TECH, allUnits: 'yes' })));
    await assertFails(setDoc(doc(as('ryan', 'ryan@example.com'), 'shopInvites', 'x@example.com'), invite('m9', 'operator', { ...TECH, everything: true })));
  });

  test('Fleet: a Mechanic and a Fleet manager are roles the owner can give', async () => {
    const MECH = { ...TECH, inventory: true };
    await seed(env, async (db) => {
      await setDoc(doc(db, 'shopInvites', 'max@example.com'), invite('m4', 'mechanic', MECH));
      await setDoc(doc(db, 'shopInvites', 'fay@example.com'), invite('m5', 'fleetmgr', ALL));
    });
    await assertSucceeds(join('max', 'max@example.com', 'm4', 'mechanic', MECH));
    await assertSucceeds(join('fay', 'fay@example.com', 'm5', 'fleetmgr', ALL));
    await assertSucceeds(setDoc(doc(as('max', 'max@example.com'), 'logbook', 'ryan', 'records', 'p1'), { name: 'Oil filter 51515' }, { merge: true }));
    await assertSucceeds(setDoc(doc(as('ryan', 'ryan@example.com'), 'shopInvites', 'ole@example.com'), invite('m3', 'operator', TECH)));
  });

  test('deleting jobs follows the deleteJobs permission, whatever the role', async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', { ...TECH, deleteJobs: true });
    await joined('mia', 'mia@example.com', 'm2', 'manager', { ...ALL, deleteJobs: false });
    await assertFails(deleteDoc(doc(as('mia', 'mia@example.com'), 'logbook', 'ryan', 'projects', 'j1')));
    await assertSucceeds(deleteDoc(doc(as('jake', 'jake@example.com'), 'logbook', 'ryan', 'projects', 'j1')));
  });

  test("an invite can't carry unknown permissions", async () => {
    await assertFails(setDoc(doc(as('ryan'), 'shopInvites', 'q@example.com'), invite('m6', 'tech', { ...TECH, everything: true })));
    await assertSucceeds(setDoc(doc(as('ryan'), 'shopInvites', 'q@example.com'), invite('m6', 'tech', { prices: false, phones: false, inventory: false, settings: false })));
  });

  test('a Manager can delete jobs, edit inventory and change shop info', async () => {
    await joined('mia', 'mia@example.com', 'm2', 'manager', ALL);
    const db = as('mia', 'mia@example.com');
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'records', 'p2'), part));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'records', 'p1'), { name: 'Renamed' }, { merge: true }));
    await assertSucceeds(deleteDoc(doc(db, 'logbook', 'ryan', 'records', 'p2')));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'shop'), { name: "Ryan's Small Engine", rate: 70 }));
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'suppliers'), { list: [{ id: 's1', name: 'NAPA' }] })); // has inventory permission
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'bins'), { next: 5, runs: [] })); // bin labels too
    await assertSucceeds(deleteDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
    await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'trackerSettings', 'team')));
  });

  test('Employees switched off or the member removed: access stops', async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    const db = as('jake', 'jake@example.com');
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
    await seed(env, (s) => setDoc(doc(s, 'shops', 'ryan'), { on: false, name: 'x' }));
    await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
    await seed(env, (s) => setDoc(doc(s, 'shops', 'ryan'), { on: true, name: 'x' }));
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
    await seed(env, (s) => deleteDoc(doc(s, 'shops', 'ryan', 'members', 'jake')));
    await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
  });

  test('Hide My equipment: employees only see and change customer jobs', async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', { ...TECH, deleteJobs: true });
    await seed(env, async (s) => {
      await setDoc(doc(s, 'logbook', 'ryan', 'projects', 'mine1'), { title: 'My truck', kind: 'mine', tasks: [] });
      await setDoc(doc(s, 'shops', 'ryan'), { on: true, name: 'x', options: { hideMine: true } });
    });
    const db = as('jake', 'jake@example.com');
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
    await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'mine1')));
    await assertFails(getDocs(collection(db, 'logbook', 'ryan', 'projects'))); // must ask for customer jobs only
    await assertSucceeds(getDocs(query(collection(db, 'logbook', 'ryan', 'projects'), where('kind', '==', 'customer'))));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'projects', 'mine1'), { title: 'x', kind: 'mine' }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'projects', 'new1'), { title: 'x', kind: 'mine' }));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1'), { ...job, kind: 'mine' })); // can't turn a job into My equipment
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'projects', 'new2'), job));
    await assertFails(deleteDoc(doc(db, 'logbook', 'ryan', 'projects', 'mine1')));
    // switched back off: everything again
    await seed(env, (s) => setDoc(doc(s, 'shops', 'ryan'), { on: true, name: 'x', options: { hideMine: false } }));
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'mine1')));
    await assertSucceeds(getDocs(collection(db, 'logbook', 'ryan', 'projects')));
  });

  test("strangers and other shops' members still see nothing", async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    for (const db of [guest(), as('mallory')]) {
      await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'projects', 'j1')));
      await assertFails(getDoc(doc(db, 'shops', 'ryan')));
      await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'projects', 'j9'), job));
    }
    // jake belongs to ryan's shop only, not to mallory's data
    await seed(env, (s) => setDoc(doc(s, 'logbook', 'mallory', 'projects', 'x'), job));
    await assertFails(getDoc(doc(as('jake', 'jake@example.com'), 'logbook', 'mallory', 'projects', 'x')));
  });
});

describe('shop clock', () => {
  const day = (person, d, extra = {}) => ({ person, name: 'x', day: d, in: '2026-11-26T12:58:00.000Z', out: '', breaks: [], ...extra });
  test('a Tech clocks their own days only, and cannot approve them', async () => {
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    await seed(env, (s) => setDoc(doc(s, 'logbook', 'ryan', 'clock', 'm2_2026-11-26'), day('m2', '2026-11-26')));
    const db = as('jake', 'jake@example.com');
    await assertSucceeds(setDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-26'), day('m1', '2026-11-26')));
    await assertSucceeds(updateDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-26'), { out: '2026-11-26T21:35:00.000Z', breaks: [{ s: 'a', e: 'b' }] }));
    await assertSucceeds(getDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-26')));
    await assertSucceeds(getDocs(query(collection(db, 'logbook', 'ryan', 'clock'), where('person', '==', 'm1'))));
    await assertFails(getDocs(collection(db, 'logbook', 'ryan', 'clock'))); // not everyone's
    await assertFails(getDoc(doc(db, 'logbook', 'ryan', 'clock', 'm2_2026-11-26')));
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'clock', 'm2_2026-11-27'), day('m2', '2026-11-27'))); // someone else
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-27'), day('m1', '2026-11-27', { ok: true }))); // approve own
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-28'), day('m1', '2026-11-27'))); // id must match
    await assertFails(setDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-29'), { ...day('m1', '2026-11-29'), boss: true }));
    await assertFails(deleteDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-26')));
  });
  test('a Manager with approveTime sees and approves everyone; the owner does everything', async () => {
    await joined('mia', 'mia@example.com', 'm2', 'manager', ALL);
    await seed(env, (s) => setDoc(doc(s, 'logbook', 'ryan', 'clock', 'm1_2026-11-26'), day('m1', '2026-11-26')));
    const db = as('mia', 'mia@example.com');
    await assertSucceeds(getDocs(query(collection(db, 'logbook', 'ryan', 'clock'), where('day', '>=', '2026-11-22'))));
    await assertSucceeds(updateDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-26'), { ok: true, okBy: 'm2', okAt: 'now' }));
    await assertFails(deleteDoc(doc(db, 'logbook', 'ryan', 'clock', 'm1_2026-11-26')));
    const own = as('ryan');
    await assertSucceeds(setDoc(doc(own, 'logbook', 'ryan', 'clock', 'owner_2026-11-26'), day('owner', '2026-11-26')));
    await assertSucceeds(getDocs(collection(own, 'logbook', 'ryan', 'clock')));
    await assertSucceeds(deleteDoc(doc(own, 'logbook', 'ryan', 'clock', 'm1_2026-11-26')));
    await assertFails(getDoc(doc(as('mallory'), 'logbook', 'ryan', 'clock', 'owner_2026-11-26')));
  });
});

describe('daily shop email settings (shopEmails)', () => {
  const mail = (shop, o = {}) => ({ enabled: true, shop, hour: 6, minute: 30, days: [1, 2, 3, 4, 5, 6], tz: 'America/New_York', to: '', confirm: '', sendNow: false, updatedAt: serverTimestamp(), ...o });

  test('the owner sets their own; a different address is allowed (the sender confirms it)', async () => {
    await assertSucceeds(setDoc(doc(as('ryan'), 'shopEmails', 'ryan'), mail('ryan')));
    await assertSucceeds(setDoc(doc(as('ryan'), 'shopEmails', 'ryan'), mail('ryan', { to: 'shop@example.com', confirm: 'abc' })));
    await assertSucceeds(getDoc(doc(as('ryan'), 'shopEmails', 'ryan')));
    await assertSucceeds(getDoc(doc(as('ryan'), 'shopEmailStatus', 'ryan')));
  });

  test('bad values are refused', async () => {
    const db = as('ryan');
    await assertFails(setDoc(doc(db, 'shopEmails', 'ryan'), mail('ryan', { minute: 15 })));
    await assertFails(setDoc(doc(db, 'shopEmails', 'ryan'), mail('ryan', { hour: 24 })));
    await assertFails(setDoc(doc(db, 'shopEmails', 'ryan'), mail('ryan', { days: [7] })));
    await assertFails(setDoc(doc(db, 'shopEmails', 'ryan'), mail('ryan', { to: 'not an email' })));
    await assertFails(setDoc(doc(db, 'shopEmails', 'ryan'), mail('ryan', { extra: 1 })));
  });

  test('a Manager gets their own copy of the shop email; a Tech cannot', async () => {
    await joined('mia', 'mia@example.com', 'm2', 'manager', ALL);
    await joined('jake', 'jake@example.com', 'm1', 'tech', TECH);
    await assertSucceeds(setDoc(doc(as('mia', 'mia@example.com'), 'shopEmails', 'mia'), mail('ryan')));
    await assertFails(setDoc(doc(as('jake', 'jake@example.com'), 'shopEmails', 'jake'), mail('ryan')));
    await assertFails(setDoc(doc(as('mallory'), 'shopEmails', 'mallory'), mail('ryan'))); // not in the shop
  });

  test("nobody reads or writes someone else's, the status or the codes", async () => {
    await seed(env, (db) => setDoc(doc(db, 'shopEmails', 'ryan'), { enabled: true }));
    await assertFails(getDoc(doc(as('mallory'), 'shopEmails', 'ryan')));
    await assertFails(setDoc(doc(as('mallory'), 'shopEmails', 'ryan'), mail('ryan')));
    await assertFails(setDoc(doc(as('ryan'), 'shopEmailStatus', 'ryan'), { lastSentDate: '2026-11-30' }));
    await assertFails(getDoc(doc(as('ryan'), 'shopEmailCodes', 'ryan')));
  });
});

describe('maintenance emails (maintEmails), separate from the Morning Brief', () => {
  const m = (o = {}) => ({ enabled: true, kind: 'alerts', hour: 6, weekday: 1, tz: 'America/New_York', sendNow: false, updatedAt: serverTimestamp(), ...o });
  test('your own: set, read; bad values refused', async () => {
    const db = as('ryan');
    await assertSucceeds(setDoc(doc(db, 'maintEmails', 'ryan'), m()));
    await assertSucceeds(setDoc(doc(db, 'maintEmails', 'ryan'), m({ kind: 'weekly', weekday: 6 })));
    await assertSucceeds(getDoc(doc(db, 'maintEmails', 'ryan')));
    await assertSucceeds(getDoc(doc(db, 'maintEmailStatus', 'ryan')));
    await assertFails(setDoc(doc(db, 'maintEmails', 'ryan'), m({ kind: 'hourly' })));
    await assertFails(setDoc(doc(db, 'maintEmails', 'ryan'), m({ to: 'x@example.com' })));
    await assertSucceeds(setDoc(doc(db, 'maintEmails', 'ryan'), m({ oilWarn: 20 })));
    await assertSucceeds(setDoc(doc(db, 'maintEmails', 'ryan'), m({ oilWarn: 0 })));
    await assertFails(setDoc(doc(db, 'maintEmails', 'ryan'), m({ oilWarn: 99 })));
    await assertFails(setDoc(doc(db, 'maintEmails', 'ryan'), m({ oilWarn: '15' })));
    await assertFails(setDoc(doc(db, 'maintEmailStatus', 'ryan'), { lastResult: 'x' }));
  });
  test("nobody else's", async () => {
    await assertFails(setDoc(doc(as('mallory'), 'maintEmails', 'ryan'), m()));
    await assertFails(getDoc(doc(as('mallory'), 'maintEmails', 'ryan')));
  });
});
