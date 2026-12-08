// alexa.js: the Garage Terminal Alexa skill's three Cloud Functions, wired to Firestore.
//
//   alexa          https://us-east1-garage-terminal-15499.cloudfunctions.net/alexa
//                  the skill's endpoint: checks Amazon's signature (alexa-verify.js),
//                  then answers (alexa-skill.js)
//   alexaToken     https://us-east1-garage-terminal-15499.cloudfunctions.net/alexaToken
//                  account linking's token endpoint (alexa-link.js)
//   alexaLinkCode  callable, used by the /alexa-link page (alexa-link.js)
//
// Collections only these functions touch (the app can't read them):
//   alexaConfig/main     { clientId, secretHash, skillId } (set by the sysop on /alexa-setup)
//   alexaCodes/{hash}    one-time link codes, 5 minutes
//   alexaTokens/{hash}   access tokens (1 hour) and refresh tokens
// and one the member can read and delete (to unlink):
//   alexaLinks/{uid}     { pantryId, pantryName, linkId, linkedAt, lastUsedAt }
// Logs never include names, items or tokens.

import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { verifyAlexaRequest } from './alexa-verify.js';
import { handleAlexa } from './alexa-skill.js';
import { LinkError, findLink, linkCodeHandler, tokenHandler } from './alexa-link.js';

const toDate = (v) => (v && typeof v.toDate === 'function' ? v.toDate() : v || null);
const withDates = (d) => (d ? { ...d, expiresAt: toDate(d.expiresAt) } : null);

let cfgCache = { at: 0, cfg: null };

/** Firestore storage for alexa-link.js. */
export function firestoreStore(db = getFirestore()) {
  return {
    async getConfig() {
      if (Date.now() - cfgCache.at < 60000) return cfgCache.cfg;
      const s = await db.doc('alexaConfig/main').get();
      cfgCache = { at: Date.now(), cfg: s.exists ? s.data() : null };
      return cfgCache.cfg;
    },
    async getPantry(pid) {
      const s = await db.doc(`pantries/${pid}`).get();
      return s.exists ? { id: s.id, ...s.data() } : null;
    },
    setLink: (uid, d) => db.doc(`alexaLinks/${uid}`).set(d),
    async getLink(uid) {
      const s = await db.doc(`alexaLinks/${uid}`).get();
      return s.exists ? s.data() : null;
    },
    saveCode: (hash, d) => db.doc(`alexaCodes/${hash}`).set({ ...d, expiresAt: Timestamp.fromDate(d.expiresAt) }),
    takeCode: (hash) => db.runTransaction(async (tx) => {
      const ref = db.doc(`alexaCodes/${hash}`);
      const s = await tx.get(ref);
      if (!s.exists) return null;
      tx.delete(ref);
      return withDates(s.data());
    }),
    saveToken: (hash, d) => db.doc(`alexaTokens/${hash}`).set({ ...d, expiresAt: d.expiresAt ? Timestamp.fromDate(d.expiresAt) : null }),
    async getToken(hash) {
      const s = await db.doc(`alexaTokens/${hash}`).get();
      return s.exists ? withDates(s.data()) : null;
    },
    async dropOldAccess(linkId, keepHash) {
      const old = await db.collection('alexaTokens').where('linkId', '==', linkId).where('kind', '==', 'access').get();
      await Promise.all(old.docs.filter((d) => d.id !== keepHash).map((d) => d.ref.delete()));
    },
  };
}

/** What the skill needs from Firestore (alexa-skill.js `deps`). */
function skillDeps(db, store, cfg) {
  return {
    skillId: cfg && cfg.skillId,
    async findLink(token) {
      const link = await findLink(token, store);
      if (link) db.doc(`alexaLinks/${link.uid}`).update({ lastUsedAt: FieldValue.serverTimestamp() }).catch(() => {});
      return link;
    },
    async loadPantry(pid) {
      const p = await store.getPantry(pid);
      if (!p) return null;
      const [items, shopping] = await Promise.all([
        db.collection(`pantries/${pid}/items`).get(),
        db.collection(`pantries/${pid}/shopping`).where('done', '==', false).get(),
      ]);
      return { ...p, items: items.docs.map((d) => ({ id: d.id, ...d.data() })), shopping: shopping.docs.map((d) => ({ id: d.id, ...d.data() })) };
    },
    async addShopping(pid, me, names) {
      const batch = db.batch();
      for (const name of names) {
        batch.set(db.collection(`pantries/${pid}/shopping`).doc(), { name, done: false, by: me.uid, who: me.who.slice(0, 40), at: FieldValue.serverTimestamp() });
      }
      await batch.commit();
    },
    async markDone(pid, ids) {
      const batch = db.batch();
      for (const id of ids) batch.update(db.doc(`pantries/${pid}/shopping/${id}`), { done: true });
      await batch.commit();
    },
    logActivity: (pid, me, what) => db.collection(`pantries/${pid}/activity`)
      .add({ by: me.uid, who: me.who.slice(0, 40), what: String(what).slice(0, 200), at: FieldValue.serverTimestamp() }).catch(() => {}),
    todayKey: (body) => todayKeyFor(body),
  };
}

/** Today in the Echo's time zone (Alexa's settings API), else New York. */
export async function todayKeyFor(body, nowMs = Date.now()) {
  let tz = 'America/New_York';
  try {
    const sys = body.context.System;
    const res = await fetch(`${sys.apiEndpoint}/v2/devices/${encodeURIComponent(sys.device.deviceId)}/settings/System.timeZone`, {
      headers: { Authorization: `Bearer ${sys.apiAccessToken}` }, signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const z = JSON.parse(await res.text());
      if (typeof z === 'string' && Intl.supportedValuesOf('timeZone').includes(z)) tz = z;
    }
  } catch { /* use the default */ }
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(nowMs)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`cert ${res.status}`);
  return res.text();
}

/** onRequest: the skill's endpoint. */
export async function alexaHttp(req, res) {
  if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
  const check = await verifyAlexaRequest({ headers: req.headers, rawBody: req.rawBody, fetchText });
  if (!check.ok) {
    logger.warn('Alexa request refused', { why: check.why });
    res.status(400).json({ error: 'request not verified' });
    return;
  }
  const db = getFirestore();
  const store = firestoreStore(db);
  try {
    const out = await handleAlexa(check.body, skillDeps(db, store, await store.getConfig()));
    if (out.status !== 200) logger.warn('Alexa request for another skill');
    else logger.info('Alexa request answered', { type: check.body.request.type, intent: (check.body.request.intent || {}).name || '' });
    res.status(out.status).json(out.json);
  } catch (err) {
    logger.error('Alexa request failed', { why: String(err.message).slice(0, 120) });
    res.status(200).json({ version: '1.0', response: { outputSpeech: { type: 'PlainText', text: 'Sorry, the pantry didn\'t answer just now. Try again in a minute.' }, shouldEndSession: true } });
  }
}

/** onRequest: account linking's token endpoint. */
export async function alexaTokenHttp(req, res) {
  const form = req.body && typeof req.body === 'object' ? req.body : Object.fromEntries(new URLSearchParams(String(req.rawBody || '')));
  const out = await tokenHandler({ method: req.method, headers: req.headers, form }, firestoreStore());
  res.set('Cache-Control', 'no-store');
  if (out.status !== 200) logger.warn('Alexa token refused', { error: out.json.error, grant: String(form.grant_type || '').slice(0, 30) });
  res.status(out.status).json(out.json);
}

/** onCall: the /alexa-link page asks for a one-time code. */
export async function alexaLinkCodeCall(request) {
  try {
    const out = await linkCodeHandler({ uid: request.auth && request.auth.uid, data: request.data }, firestoreStore());
    logger.info('Alexa link code made');
    return out;
  } catch (err) {
    if (err instanceof LinkError) throw new HttpsError(err.code, err.message);
    throw err;
  }
}
