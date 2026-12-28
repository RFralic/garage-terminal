// store.js: the Pantry's reads and writes in Firestore. Who may do what is
// decided by the PANTRY section of firestore.rules; this file only asks.
//
//   pantries/{pid}                 the pantry: name, people and their roles
//   pantries/{pid}/items/{id}      food and supplies (counts in lots, see logic.js)
//   pantries/{pid}/activity/{id}   "Ann − 1 Whole milk"
//   pantries/{pid}/shopping/{id}   things added to the shopping list by hand
//   pantries/{pid}/recipes/{id}    saved recipes (see recipes.js)
//   pantryInvites/{code}           points an invite code at a pantry
//
// `me` is always { uid, name }: name is what the household sees in Activity.

import {
  Timestamp, addDoc, arrayRemove, arrayUnion, collection, deleteDoc, deleteField, doc, getDoc, getDocs,
  limit, onSnapshot, orderBy, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch,
} from 'firebase/firestore';
import { db } from '../lib/firebase.js';
import { addToLots, batchCode, makeInviteCode, totalQty, useFromLots } from './logic.js';

const pantryRef = (pid) => doc(db, 'pantries', pid);
const itemsCol = (pid) => collection(db, 'pantries', pid, 'items');
const withId = (snap) => ({ id: snap.id, ...snap.data() });

// ---------- offline -------------------------------------------------------------------
// The Pantry page keeps a copy of its data on the phone (window.__gtOfflineCache), so it
// works with no signal. Firestore applies a write to that copy right away and sends it
// when the connection is back, but the write's promise only settles once the server has
// it. With no signal we don't wait for that: the change is already on screen and queued.
export const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
function queued(write) {
  if (!isOffline()) return write;
  write.catch(() => {}); // a later rejection (e.g. rules) still shows up when the page re-syncs
  return Promise.resolve();
}

/** Days an invite code works. */
export const INVITE_DAYS = 7;

const ITEM_KEYS = ['name', 'brand', 'size', 'location', 'keepAtLeast', 'barcodes', 'lots', 'photo', 'notes', 'homemade', 'groupId', 'buyAt', 'createdAt'];
function itemData(item, me) {
  const out = {};
  for (const k of ITEM_KEYS) if (item[k] !== undefined) out[k] = item[k];
  out.name = String(out.name || '').trim().slice(0, 120) || 'Unnamed item';
  out.barcodes = (out.barcodes || []).slice(0, 20);
  out.lots = (out.lots || []).slice(0, 50);
  if ('buyAt' in out) out.buyAt = String(out.buyAt || '').trim().slice(0, 40); // where it's bought
  out.updatedBy = me.uid;
  out.updatedAt = serverTimestamp();
  return out;
}

// ---------- pantries -----------------------------------------------------------

/** Every pantry this person is in. */
export async function myPantries(uid) {
  const snap = await getDocs(query(collection(db, 'pantries'), where('memberIds', 'array-contains', uid)));
  return snap.docs.map(withId).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

export async function createPantry(me, name) {
  const ref = doc(collection(db, 'pantries'));
  await setDoc(ref, {
    name: name.trim().slice(0, 60) || 'Household',
    owner: me.uid,
    members: { [me.uid]: 'owner' },
    memberIds: [me.uid],
    memberNames: { [me.uid]: me.name },
    nextBatch: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return ref.id;
}

export function watchPantry(pid, cb, onErr) {
  return onSnapshot(pantryRef(pid), (s) => cb(s.exists() ? withId(s) : null), onErr);
}
export function watchItems(pid, cb, onErr) {
  return onSnapshot(itemsCol(pid), (s) => cb(s.docs.map(withId)), onErr);
}
export function watchShopping(pid, cb, onErr) {
  return onSnapshot(collection(db, 'pantries', pid, 'shopping'), (s) => cb(s.docs.map(withId)), onErr);
}
export function watchActivity(pid, cb, onErr) {
  return onSnapshot(query(collection(db, 'pantries', pid, 'activity'), orderBy('at', 'desc'), limit(40)), (s) => cb(s.docs.map(withId)), onErr);
}

/** Adds a line to Activity. Never blocks the change it describes. */
export function log(pid, me, what) {
  return queued(addDoc(collection(db, 'pantries', pid, 'activity'), {
    by: me.uid, who: String(me.name || '').slice(0, 40), what: String(what).slice(0, 200), at: serverTimestamp(),
  })).catch(() => {});
}

// ---------- items ----------------------------------------------------------------

/** Creates or replaces an item. Returns its id. */
export async function saveItem(pid, me, item) {
  const ref = item.id ? doc(itemsCol(pid), item.id) : doc(itemsCol(pid));
  const data = itemData(item, me);
  delete data.createdAt;
  if (item.id) {
    // merge keeps createdAt; every field the form edits is written in full
    await queued(setDoc(ref, data, { merge: true }));
  } else {
    data.createdAt = serverTimestamp();
    await queued(setDoc(ref, data));
  }
  return ref.id;
}

export function deleteItem(pid, itemId) {
  return queued(deleteDoc(doc(itemsCol(pid), itemId)));
}

/**
 * Changes an item's count by `delta` (−1 = used one, +1 = got one), safely even
 * when two phones scan at once. Adding with `expires` joins that date's lot.
 * Returns { name, total, changed }.
 */
export async function changeQty(pid, me, itemId, delta, expires) {
  const ref = doc(itemsCol(pid), itemId);
  const apply = (it) => {
    let lots, changed;
    if (delta < 0) {
      const r = useFromLots(it.lots, -delta);
      lots = r.lots; changed = -r.taken;
    } else {
      lots = addToLots(it.lots, delta, expires); changed = delta;
    }
    return { lots, changed, out: { name: it.name, total: totalQty({ lots }), changed } };
  };
  if (isOffline()) {
    // Transactions need the server. Offline, work from the phone's copy and queue the change.
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('That item was deleted.');
    const { lots, changed, out } = apply(snap.data());
    if (changed) await queued(updateDoc(ref, { lots, updatedBy: me.uid, updatedAt: serverTimestamp() }));
    return out;
  }
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('That item was deleted.');
    const { lots, changed, out } = apply(snap.data());
    if (changed) tx.update(ref, { lots, updatedBy: me.uid, updatedAt: serverTimestamp() });
    return out;
  });
}

/**
 * Apply a move from logic.js planMove(): updates, a new entry and/or a removal, all in one
 * write so a move never half-happens.
 */
export async function applyMove(pid, me, plan) {
  const b = writeBatch(db);
  for (const u of plan.update) {
    b.update(doc(itemsCol(pid), u.id), { lots: u.lots, ...(u.location ? { location: u.location } : {}), updatedBy: me.uid, updatedAt: serverTimestamp() });
  }
  for (const c of plan.create) b.set(doc(itemsCol(pid)), { ...itemData(c, me), createdAt: serverTimestamp() });
  for (const id of plan.remove) b.delete(doc(itemsCol(pid), id));
  await queued(b.commit());
}

/**
 * Apply a bulk scan from logic.js planBulk(): +n on items already there (each one safely,
 * like a scan), then the new entries in one write. Returns how many things were added.
 */
export async function applyBulk(pid, me, plan) {
  let n = 0;
  for (const a of plan.add) {
    const r = await changeQty(pid, me, a.id, a.n, a.expires);
    n += r.changed;
  }
  if (plan.create.length) {
    const b = writeBatch(db);
    for (const c of plan.create) { b.set(doc(itemsCol(pid)), { ...itemData(c, me), createdAt: serverTimestamp() }); n += totalQty(c); }
    await queued(b.commit());
  }
  return n;
}

/**
 * Apply logic.js planGroup()/planUngroup(): [{ id, groupId }, …], one write.
 * Grouping never touches an item's barcodes, lots or "keep at least".
 */
export async function applyGroupUpdates(pid, me, updates) {
  const b = writeBatch(db);
  for (const u of updates) b.update(doc(itemsCol(pid), u.id), { groupId: u.groupId, updatedBy: me.uid, updatedAt: serverTimestamp() });
  await queued(b.commit());
}

export async function addBarcode(pid, me, itemId, code) {
  await queued(updateDoc(doc(itemsCol(pid), itemId), { barcodes: arrayUnion(code), updatedBy: me.uid, updatedAt: serverTimestamp() }));
}

/**
 * A homemade batch: takes the pantry's next batch number and adds the item with
 * that batch's barcode, in one step, so two people can't get the same number.
 * Returns { id, batch, code }.
 */
export async function addBatch(pid, me, b) {
  if (isOffline()) throw new Error("Making a batch needs a signal, so two people can't get the same batch number. Try again when you're back online.");
  const pRef = pantryRef(pid);
  const ref = doc(itemsCol(pid));
  return runTransaction(db, async (tx) => {
    const p = await tx.get(pRef);
    const n = (p.data().nextBatch || 0) + 1;
    const code = batchCode(n);
    tx.update(pRef, { nextBatch: n });
    tx.set(ref, {
      ...itemData({
        name: b.name, brand: '', size: b.size || '', location: b.location || 'Pantry',
        keepAtLeast: null, barcodes: [code], lots: [{ qty: b.qty, expires: b.useBy || '' }],
        photo: '', notes: b.notes || '',
        homemade: { batch: n, method: b.method, made: b.made, useBy: b.useBy || '', ...(b.recipeUrl ? { recipeUrl: b.recipeUrl } : {}), ...(b.directions ? { directions: b.directions } : {}) },
      }, me),
      createdAt: serverTimestamp(),
    });
    return { id: ref.id, batch: n, code };
  });
}

// ---------- shopping list (added by hand) -------------------------------------------

export function addShopping(pid, me, name, buyAt = '') {
  const row = { name: name.trim().slice(0, 120), done: false, by: me.uid, who: String(me.name || '').slice(0, 40), at: serverTimestamp() };
  const s = String(buyAt || '').trim().slice(0, 40);
  if (s) row.buyAt = s; // where to buy it (optional)
  return queued(addDoc(collection(db, 'pantries', pid, 'shopping'), row));
}
export function setShoppingDone(pid, id, done) {
  return queued(updateDoc(doc(db, 'pantries', pid, 'shopping', id), { done }));
}
export function deleteShopping(pid, id) {
  return queued(deleteDoc(doc(db, 'pantries', pid, 'shopping', id)));
}

// ---------- recipes ----------------------------------------------------------------

export function watchRecipes(pid, cb, onErr) {
  return onSnapshot(collection(db, 'pantries', pid, 'recipes'), (s) => cb(s.docs.map(withId)), onErr);
}

/** Creates or replaces a recipe. Returns its id. */
export async function saveRecipe(pid, me, r) {
  const ref = r.id ? doc(db, 'pantries', pid, 'recipes', r.id) : doc(collection(db, 'pantries', pid, 'recipes'));
  const clean = (m) => (m && ['item', 'group'].includes(m.kind) && m.id ? { kind: m.kind, id: String(m.id) } : { kind: m && m.kind === 'staple' ? 'staple' : 'none' });
  const data = {
    name: String(r.name || '').trim().slice(0, 120) || 'Untitled recipe',
    url: String(r.url || '').slice(0, 500),
    serves: Math.max(0, Math.min(100, Math.floor(Number(r.serves) || 0))),
    time: String(r.time || '').slice(0, 40),
    source: ['link', 'photo'].includes(r.source) ? r.source : 'text',
    ingredients: (r.ingredients || []).slice(0, 80).map((i) => ({
      line: String(i.line || '').slice(0, 200), qty: i.qty == null ? null : Number(i.qty), unit: String(i.unit || '').slice(0, 20),
      name: String(i.name || '').slice(0, 120), match: clean(i.match),
    })),
    steps: (r.steps || []).slice(0, 60).map((s) => String(s).slice(0, 1000)),
    updatedBy: me.uid,
    updatedAt: serverTimestamp(),
  };
  if (!r.id) { data.createdBy = me.uid; data.createdAt = serverTimestamp(); }
  await queued(r.id ? setDoc(ref, data, { merge: true }) : setDoc(ref, data));
  return ref.id;
}

/** Which of these pantries has recipe `rid` ('' if none). */
export async function findRecipePantry(pids, rid) {
  for (const pid of pids) {
    try { if ((await getDoc(doc(db, 'pantries', pid, 'recipes', rid))).exists()) return pid; } catch { /* not readable: skip */ }
  }
  return '';
}

export function deleteRecipe(pid, id) {
  return queued(deleteDoc(doc(db, 'pantries', pid, 'recipes', id)));
}

/** Reads a recipe page through the recipeLink function (sites block reading them from a page). */
export async function readRecipeLink(url) {
  const { httpsCallable } = await import('firebase/functions');
  const { functions } = await import('../lib/firebase.js');
  const call = httpsCallable(functions, 'recipeLink', { timeout: 20000 });
  return (await call({ url })).data;
}

/**
 * A photo, shrunk on the phone to at most 2000 px on its long side (JPEG), as base64.
 * Keeps uploads small and quick; text recognition doesn't need more.
 */
export async function shrinkPhoto(file, max = 2000) {
  let img;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { img = null; }
  if (!img) {
    img = await new Promise((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error('That file isn’t a photo this phone can open.'));
      i.src = URL.createObjectURL(file);
    });
  }
  const w = img.width, h = img.height;
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.85);
  return url.slice(url.indexOf(',') + 1);
}

/** Reads the writing on up to 3 recipe photos (recipeOcr function, Cloud Vision). Returns the text. */
export async function readRecipePhotos(pid, files) {
  const photos = [];
  for (const f of files.slice(0, 3)) photos.push(await shrinkPhoto(f));
  const { httpsCallable } = await import('firebase/functions');
  const { functions } = await import('../lib/firebase.js');
  const call = httpsCallable(functions, 'recipeOcr', { timeout: 60000 });
  return (await call({ pantryId: pid, photos })).data.text;
}

// ---------- people, invites, settings ---------------------------------------------

/** Owner: a fresh invite code (the old one stops working). Returns the code. */
export async function makeInvite(pantry, me) {
  const code = makeInviteCode();
  const expiresAt = Timestamp.fromMillis(Date.now() + INVITE_DAYS * 86400000);
  const batch = writeBatch(db);
  batch.set(doc(db, 'pantryInvites', code), { pantryId: pantry.id, pantryName: pantry.name, createdBy: me.uid, expiresAt });
  batch.update(pantryRef(pantry.id), { inviteCode: code, inviteExpires: expiresAt, updatedAt: serverTimestamp() });
  await batch.commit();
  if (pantry.inviteCode) deleteDoc(doc(db, 'pantryInvites', pantry.inviteCode)).catch(() => {});
  return code;
}

/** Owner: stop the current code from working. */
export async function cancelInvite(pantry) {
  await updateDoc(pantryRef(pantry.id), { inviteCode: '', updatedAt: serverTimestamp() });
  if (pantry.inviteCode) deleteDoc(doc(db, 'pantryInvites', pantry.inviteCode)).catch(() => {});
}

/** The invite for a code, or null. { pantryId, pantryName, expiresAt } */
export async function lookupInvite(code) {
  const s = await getDoc(doc(db, 'pantryInvites', code));
  return s.exists() ? s.data() : null;
}

/** Joins with a code (the rules check it). */
export function joinPantry(pantryId, code, me) {
  return updateDoc(pantryRef(pantryId), {
    [`members.${me.uid}`]: 'member',
    memberIds: arrayUnion(me.uid),
    [`memberNames.${me.uid}`]: String(me.name || '').slice(0, 40),
    joinCode: code,
  });
}

const without = (uid) => ({ [`members.${uid}`]: deleteField(), memberIds: arrayRemove(uid), [`memberNames.${uid}`]: deleteField() });

/** Leave a pantry (anyone but the owner). */
// ---------- Alexa (the Garage Terminal skill, functions/alexa*.js) ---------------------

/** Which pantry this person's Alexa is linked to: { pantryId, pantryName, linkedAt, lastUsedAt } or null. */
export async function getAlexaLink(uid) {
  const s = await getDoc(doc(db, 'alexaLinks', uid));
  return s.exists() ? s.data() : null;
}

/** Unlink Alexa: its keys stop working at once. */
export function unlinkAlexa(uid) {
  return deleteDoc(doc(db, 'alexaLinks', uid));
}

export function leavePantry(pid, uid) {
  return updateDoc(pantryRef(pid), without(uid));
}

/** Owner: take someone out. */
export function removeMember(pid, uid) {
  return updateDoc(pantryRef(pid), { ...without(uid), updatedAt: serverTimestamp() });
}

/** Owner: "member" or "viewer". */
export function setRole(pid, uid, role) {
  return updateDoc(pantryRef(pid), { [`members.${uid}`]: role, updatedAt: serverTimestamp() });
}

/** Owner: name and use-by defaults ({ "Water bath": 12, … } in months). */
export function updatePantry(pid, fields) {
  const out = { updatedAt: serverTimestamp() };
  if (fields.name !== undefined) out.name = fields.name.trim().slice(0, 60) || 'Household';
  if (fields.useBy !== undefined) out.useBy = fields.useBy;
  return updateDoc(pantryRef(pid), out);
}
