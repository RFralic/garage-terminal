// expenses-backend.js: gives the Expense Tracker (apps/expenses) its storage on this site.
//
// The app was built on claude.ai, where it asks for storage through
// window.claude.use("db" | "assets" | "downloads" | "sample"). The page defines a
// small window.claude stand-in that waits for this module; here those come from
// the site's own sign-in (Google or email link), Firestore and Storage:
//
//   use("db")        -> the member's expenses in Firestore, private to them:
//                         expenses/{uid}/cats/{id}      categories   { name, created }
//                         expenses/{uid}/subs/{id}      subcategories { catId, name, created }
//                         expenses/{uid}/entries/{id}   expenses (amount, date, title, receiptId, ...)
//                         expenses/{uid}/settings/app   { mileage, rate }
//                       (null for guests: the page asks them to sign in)
//   use("assets")    -> receipt photos and PDFs in Storage: expenses/{uid}/receipts/{id}
//   use("downloads") -> saves the CSV export as a file
//   use("sample")    -> null: "Read receipt" (Claude) is not available on this site
//
// Only the member can read or write their own expenses and receipts (see the
// EXPENSE TRACKER sections of firestore.rules and storage.rules).

import { collection, deleteDoc, doc, getDoc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { deleteObject, getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { db, storage } from '../lib/firebase.js';
import { watchSession } from '../lib/session.js';

const COLS = new Set(['cats', 'subs', 'entries', 'settings']);
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_RECEIPT = 15 * 1024 * 1024;
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => ABC[b % ABC.length]).join('');
// Firestore refuses undefined values; the app's bodies are plain JSON.
const clean = (data) => JSON.parse(JSON.stringify(data));

// ---------- status line at the top of the page --------------------------------

function status(text, state = 'wait', link = null) {
  const el = document.getElementById('gtSync');
  if (!el) return;
  el.dataset.state = state;
  el.replaceChildren(text);
  if (link) {
    const a = document.createElement('a');
    a.href = link.href;
    a.textContent = link.label;
    el.append(' ', a);
  }
}

// ---------- receipts ----------------------------------------------------------------
// The page shows receipts with <img data-gtreceipt="{id}"> (and the viewer's
// "Open full size" <a data-gtreceipt>). Their addresses are looked up once (the
// Storage rules are checked then) and filled in.

const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const urls = new Map(); // id -> url | Promise
let receiptUid = null;

const receiptRef = (uid, id) => ref(storage, `expenses/${uid}/receipts/${id}`);

function fill(id, url) {
  document.querySelectorAll(`[data-gtreceipt="${CSS.escape(id)}"]`).forEach((el) => {
    if (el.tagName === 'A') el.href = url;
    else el.src = url;
  });
}

function lookup(id) {
  if (!receiptUid || !ID.test(id) || urls.has(id)) return;
  urls.set(id, getDownloadURL(receiptRef(receiptUid, id)).then((url) => {
    urls.set(id, url);
    fill(id, url);
    return url;
  }).catch(() => { urls.delete(id); }));
}

/** Used by the page when drawing a receipt: its address if known, else a blank (filled in later). */
window.__gtReceipt = (id) => {
  const key = String(id);
  const known = urls.get(key);
  if (typeof known === 'string') return known;
  lookup(key);
  return BLANK;
};
/** For the CSV export: the address only if it's already known. */
window.__gtReceiptKnown = (id) => {
  const known = urls.get(String(id));
  return typeof known === 'string' ? known : '';
};

function assetsFor(uid) {
  return {
    async upload(blob) {
      const type = blob?.type || '';
      if (!/^image\//.test(type) && type !== 'application/pdf') {
        throw Object.assign(new Error('Receipts must be a photo or a PDF.'), { code: 'unsupported_type' });
      }
      if (blob.size > MAX_RECEIPT) throw Object.assign(new Error('Receipts can be up to 15 MB.'), { code: 'too_large' });
      const id = newId();
      await uploadBytes(receiptRef(uid, id), blob, { contentType: type });
      return { id, contentType: type, sizeBytes: blob.size };
    },
    async delete(id) {
      const key = String(id);
      if (!ID.test(key)) return;
      urls.delete(key);
      try { await deleteObject(receiptRef(uid, key)); } catch (err) {
        if (err.code !== 'storage/object-not-found') throw err;
      }
    },
  };
}

// ---------- expenses ----------------------------------------------------------------
// The same shape the app uses on claude.ai: db.collection(name).doc(id?).set/update/
// delete/get/onSnapshot, collection.add and onSnapshot, and db.doc("settings/app").

const meta = (m) => ({ fromCache: m.fromCache, hasPendingWrites: m.hasPendingWrites });
const docSnap = (d) => ({ id: d.id, exists: d.exists(), data: () => d.data(), metadata: meta(d.metadata) });

function dbFor(uid) {
  const colRef = (name) => {
    if (!COLS.has(name)) throw new TypeError(`Unknown collection: ${name}`);
    return collection(db, 'expenses', uid, name);
  };
  const docApi = (name, id) => {
    if (!ID.test(id)) throw new TypeError(`Bad document id: ${id}`);
    const r = doc(colRef(name), id);
    return {
      id,
      path: `${name}/${id}`,
      set: (data) => setDoc(r, clean(data)),
      update: (data) => updateDoc(r, clean(data)),
      delete: () => deleteDoc(r),
      get: async () => docSnap(await getDoc(r)),
      onSnapshot: (next, error) => onSnapshot(r, { includeMetadataChanges: true }, (s) => next(docSnap(s)), error),
    };
  };
  const colApi = (name) => ({
    path: name,
    doc: (id) => docApi(name, id == null ? newId() : String(id)),
    async add(data) {
      const d = docApi(name, newId());
      await d.set(data);
      return d;
    },
    onSnapshot: (next, error) => onSnapshot(colRef(name), { includeMetadataChanges: true }, (s) => {
      if (name === 'entries') for (const d of s.docs) { const rid = d.data().receiptId; if (rid) lookup(String(rid)); }
      next({ docs: s.docs.map(docSnap), size: s.size, empty: s.empty, metadata: meta(s.metadata) });
    }, error),
  });
  return {
    collection: (path) => colApi(path),
    doc(path) {
      const [name, id, ...rest] = String(path).split('/');
      if (rest.length || !id) throw new TypeError(`Bad document path: ${path}`);
      return docApi(name, id);
    },
  };
}

// ---------- CSV download ------------------------------------------------------------

const downloads = {
  async save({ filename, data }) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'expenses.csv';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },
};

// ---------- hand the app its storage once we know who's here --------------------------

let handled = false;
watchSession((s) => {
  if (s.state === 'loading' || handled) return;
  handled = true;

  if (s.state === 'guest') {
    status('Not signed in.', 'wait', { href: '/join?next=%2Fapps%2Fexpenses', label: 'Sign in to save' });
    window.__gtReady({ use: async (name) => (name === 'downloads' ? downloads : null) });
    return;
  }

  const uid = s.user.uid;
  receiptUid = uid;
  const store = dbFor(uid);
  const files = assetsFor(uid);
  window.__gtReady({
    use: async (name) => {
      if (name === 'db') return store;
      if (name === 'assets') return files;
      if (name === 'downloads') return downloads;
      if (name === 'user') return { id: async () => uid };
      return null;
    },
  });
  const who = s.state === 'member' ? s.profile.handle : 'your account';
  status(`Synced to ${who}`, 'ok');
});
