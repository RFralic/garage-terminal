// alexa-link.js: account linking for the Garage Terminal Alexa skill (OAuth 2.0,
// "authorization code" grant, which is what the Alexa app uses).
//
//   1. In the Alexa app, "Link account" opens garageterminal.com/alexa-link with
//      Amazon's client_id, redirect_uri and state. The member signs in and picks a
//      pantry; the page calls alexaLinkCode (linkCodeHandler below), which records
//      the link (alexaLinks/{uid}) and returns Amazon's redirect_uri with a one-time
//      code (good for 5 minutes).
//   2. Amazon trades the code at alexaToken (tokenHandler) for an access token
//      (1 hour) and a refresh token, using the client secret the sysop set on
//      /alexa-setup (only its SHA-256 is stored, in alexaConfig/main).
//   3. Every Alexa request carries the access token; findLink() turns it back into
//      { uid, pantryId }.
//
// Only hashes of codes and tokens are stored (alexaCodes/{hash}, alexaTokens/{hash}),
// none of these collections can be read by the app, and every token belongs to one
// link (linkId): unlinking in the Pantry (deleting alexaLinks/{uid}) or linking
// again turns all of that link's old tokens off at once.
//
// Storage comes in through `store`, so the tests can run this without Firebase.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const CODE_MS = 5 * 60 * 1000;
export const ACCESS_MS = 60 * 60 * 1000;

/** Where Amazon's Alexa app may send the member back to (US, EU and Japan). */
export const REDIRECT = /^https:\/\/(?:pitangui\.amazon\.com|layla\.amazon\.com|alexa\.amazon\.co\.jp)\/api\/skill\/link\/[A-Za-z0-9]+$/;

export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
export const newSecret = () => randomBytes(32).toString('base64url');

/** Thrown for the callable; index.js turns it into an HttpsError. */
export class LinkError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/**
 * The /alexa-link page, signed in: { clientId, redirectUri, state, pantryId }.
 * Returns { redirect } (Amazon's address with ?state=…&code=…).
 */
export async function linkCodeHandler({ uid, data, nowMs = Date.now() }, store) {
  if (!uid) throw new LinkError('unauthenticated', 'Sign in first.');
  const cfg = await store.getConfig();
  if (!cfg || !cfg.clientId || !cfg.secretHash) throw new LinkError('failed-precondition', 'Alexa isn\'t set up on Garage Terminal yet.');
  const clientId = String((data && data.clientId) || '');
  const redirectUri = String((data && data.redirectUri) || '');
  const state = String((data && data.state) || '').slice(0, 2000);
  const pantryId = String((data && data.pantryId) || '');
  if (clientId !== cfg.clientId) throw new LinkError('invalid-argument', 'This link didn\'t come from the Garage Terminal skill.');
  if (!REDIRECT.test(redirectUri)) throw new LinkError('invalid-argument', 'This link didn\'t come from the Alexa app.');
  const pantry = /^[A-Za-z0-9_-]{1,64}$/.test(pantryId) ? await store.getPantry(pantryId) : null;
  if (!pantry || !pantry.members || !pantry.members[uid]) throw new LinkError('permission-denied', 'Pick a pantry you\'re in.');

  const linkId = newSecret();
  const code = newSecret();
  await store.setLink(uid, { pantryId, pantryName: String(pantry.name || 'Pantry').slice(0, 60), linkId, linkedAt: new Date(nowMs) });
  await store.saveCode(sha256(code), { uid, pantryId, linkId, clientId, redirectUri, expiresAt: new Date(nowMs + CODE_MS) });
  const u = new URL(redirectUri);
  u.searchParams.set('state', state);
  u.searchParams.set('code', code);
  return { redirect: u.href };
}

function clientCredentials(headers, form) {
  const auth = String((headers && (headers.authorization || headers.Authorization)) || '');
  if (/^basic /i.test(auth)) {
    const raw = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
    const i = raw.indexOf(':');
    if (i > 0) return { id: decodeURIComponent(raw.slice(0, i)), secret: decodeURIComponent(raw.slice(i + 1)) };
  }
  return { id: String(form.client_id || ''), secret: String(form.client_secret || '') };
}

const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

const oauthError = (status, error, description) => ({ status, json: { error, error_description: description } });

async function issue(store, rec, nowMs, refreshToken) {
  const access = newSecret();
  await store.saveToken(sha256(access), { kind: 'access', uid: rec.uid, pantryId: rec.pantryId, linkId: rec.linkId, expiresAt: new Date(nowMs + ACCESS_MS) });
  let refresh = refreshToken;
  if (!refresh) {
    refresh = newSecret();
    await store.saveToken(sha256(refresh), { kind: 'refresh', uid: rec.uid, pantryId: rec.pantryId, linkId: rec.linkId, expiresAt: null });
  }
  await store.dropOldAccess(rec.linkId, sha256(access));
  return { status: 200, json: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh } };
}

/** The token endpoint Amazon calls (form-encoded POST). Returns { status, json }. */
export async function tokenHandler({ method, headers, form = {}, nowMs = Date.now() }, store) {
  if (method !== 'POST') return oauthError(405, 'invalid_request', 'POST only');
  const cfg = await store.getConfig();
  const client = clientCredentials(headers, form);
  if (!cfg || !cfg.clientId || !cfg.secretHash || client.id !== cfg.clientId || !same(sha256(client.secret), cfg.secretHash)) {
    return oauthError(401, 'invalid_client', 'Unknown client');
  }

  if (form.grant_type === 'authorization_code') {
    const rec = await store.takeCode(sha256(form.code || ''));
    if (!rec || rec.expiresAt.getTime() < nowMs || rec.clientId !== client.id) return oauthError(400, 'invalid_grant', 'Code expired or already used');
    if (form.redirect_uri && form.redirect_uri !== rec.redirectUri) return oauthError(400, 'invalid_grant', 'redirect_uri mismatch');
    const link = await store.getLink(rec.uid);
    if (!link || link.linkId !== rec.linkId) return oauthError(400, 'invalid_grant', 'Link replaced');
    return issue(store, rec, nowMs);
  }

  if (form.grant_type === 'refresh_token') {
    const rec = await store.getToken(sha256(form.refresh_token || ''));
    if (!rec || rec.kind !== 'refresh') return oauthError(400, 'invalid_grant', 'Unknown refresh token');
    const link = await store.getLink(rec.uid);
    if (!link || link.linkId !== rec.linkId) return oauthError(400, 'invalid_grant', 'Unlinked');
    return issue(store, rec, nowMs, form.refresh_token);
  }

  return oauthError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
}

/** An Alexa request's access token → { uid, pantryId }, or null if it's expired or unlinked. */
export async function findLink(accessToken, store, nowMs = Date.now()) {
  if (!accessToken) return null;
  const rec = await store.getToken(sha256(accessToken));
  if (!rec || rec.kind !== 'access' || !rec.expiresAt || rec.expiresAt.getTime() < nowMs) return null;
  const link = await store.getLink(rec.uid);
  if (!link || link.linkId !== rec.linkId) return null;
  return { uid: rec.uid, pantryId: link.pantryId };
}
