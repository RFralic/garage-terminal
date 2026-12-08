// The Garage Terminal Alexa skill (functions/alexa-*.js): Amazon's request checks,
// what the skill says, and account linking. Pure logic with test-only
// certificates (tests/fixtures/alexa), no emulator needed; runs with:  npm test

import { describe, test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createSign, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  certChainUrlOk, parseChain, chainOk, verifyAlexaRequest, _clearChainCache,
} from '../functions/alexa-verify.js';
import { handleAlexa, splitItems, spokenList, spokenWhen, norm } from '../functions/alexa-skill.js';
import { REDIRECT, sha256, linkCodeHandler, tokenHandler, findLink } from '../functions/alexa-link.js';

const fx = (f) => readFileSync(new URL(`./fixtures/alexa/${f}`, import.meta.url), 'utf8');
const ROOTS = [new X509Certificate(fx('root.pem'))];
const NOW = Date.parse('2027-01-15T12:00:00Z'); // after the test certificates were made
const URL_OK = 'https://s3.amazonaws.com/echo.api/echo-api-cert-99.pem';

test('the Alexa function uses an exact copy of the Pantry rules', () => {
  assert.equal(fx('../../../functions/pantry-logic.js'), fx('../../../src/pantry/logic.js'),
    'Run: cp src/pantry/logic.js functions/pantry-logic.js');
});

// ---------- Amazon's request checks ---------------------------------------------------

describe('Alexa requests: only from Amazon, signed, and fresh', () => {
  const body = (extra = {}) => JSON.stringify({ version: '1.0', request: { type: 'LaunchRequest', timestamp: new Date(NOW - 5000).toISOString(), ...extra } });
  const sign = (raw) => { const s = createSign('RSA-SHA256'); s.update(raw); return s.sign(fx('leaf.key'), 'base64'); };
  const run = (raw, headers = {}, chain = fx('chain.pem'), nowMs = NOW) => verifyAlexaRequest({
    headers: { signaturecertchainurl: URL_OK, 'signature-256': sign(raw), ...headers }, rawBody: Buffer.from(raw), nowMs, roots: ROOTS, fetchText: async () => chain,
  });
  beforeEach(() => _clearChainCache());

  test('the certificate address must be Amazon\'s', () => {
    assert.ok(certChainUrlOk('https://s3.amazonaws.com/echo.api/echo-api-cert.pem'));
    assert.ok(certChainUrlOk('https://s3.amazonaws.com:443/echo.api/echo-api-cert.pem'));
    assert.ok(certChainUrlOk('https://s3.amazonaws.com/echo.api/../echo.api/echo-api-cert.pem'));
    assert.ok(certChainUrlOk('HTTPS://S3.AMAZONAWS.COM/echo.api/x.pem'));
    for (const bad of ['http://s3.amazonaws.com/echo.api/x.pem', 'https://notamazon.com/echo.api/x.pem', 'https://s3.amazonaws.com/EcHo.aPi/x.pem',
      'https://s3.amazonaws.com/invalid.path/x.pem', 'https://s3.amazonaws.com:563/echo.api/x.pem', 'https://s3.amazonaws.com/echo.api/../invalid/x.pem', '']) {
      assert.equal(certChainUrlOk(bad), '', bad);
    }
  });

  test('a good request passes', async () => {
    const r = await run(body());
    assert.equal(r.ok, true, r.why);
    assert.equal(r.body.request.type, 'LaunchRequest');
  });

  test('changed body, missing signature, wrong certificate host, unknown root, old request: refused', async () => {
    const raw = body();
    const forged = raw.replace('LaunchRequest', 'IntentRequest');
    assert.equal((await verifyAlexaRequest({ headers: { signaturecertchainurl: URL_OK, 'signature-256': sign(raw) }, rawBody: Buffer.from(forged), nowMs: NOW, roots: ROOTS, fetchText: async () => fx('chain.pem') })).why, 'signature');
    _clearChainCache();
    assert.equal((await run(raw, { 'signature-256': '' })).why, 'signature');
    _clearChainCache();
    assert.equal((await run(raw, {}, fx('chain-wrong-host.pem'))).why, 'cert chain');
    _clearChainCache();
    assert.equal((await verifyAlexaRequest({ headers: { signaturecertchainurl: URL_OK, 'signature-256': sign(raw) }, rawBody: Buffer.from(raw), nowMs: NOW, fetchText: async () => fx('chain.pem') })).why, 'cert chain'); // real roots: our test root isn't one
    _clearChainCache();
    assert.equal((await run(raw, { signaturecertchainurl: 'https://evil.example/echo.api/x.pem' })).why, 'cert url');
    _clearChainCache();
    assert.equal((await run(body({ timestamp: new Date(NOW - 151000).toISOString() }))).why, 'timestamp');
  });

  test('chain checks: dates and order', () => {
    const certs = parseChain(fx('chain.pem'));
    assert.equal(certs.length, 2);
    assert.equal(chainOk(certs, NOW, ROOTS), true);
    assert.equal(chainOk([certs[1], certs[0]], NOW, ROOTS), false);
    assert.equal(chainOk(certs, Date.parse('2200-01-01'), ROOTS), false); // expired
    assert.equal(chainOk([], NOW, ROOTS), false);
  });
});

// ---------- what the skill says -------------------------------------------------------

const SKILL = 'amzn1.ask.skill.test';
function fakeDeps(over = {}) {
  const calls = { added: [], done: [], log: [] };
  const pantry = {
    id: 'p1', name: 'Fralic household',
    members: { bob: 'owner', val: 'viewer' }, memberNames: { bob: 'Ryan', val: 'Val' },
    items: [
      { id: 'i1', name: 'Whole milk', lots: [{ qty: 1, expires: '2026-12-08' }], keepAtLeast: 2 },
      { id: 'i2', name: 'Greek yogurt', lots: [{ qty: 2, expires: '2026-12-05' }] },
      { id: 'i3', name: 'Paper towels', lots: [{ qty: 2, expires: '' }], keepAtLeast: 6 },
      { id: 'i4', name: 'Rice', lots: [{ qty: 3, expires: '2027-06-01' }] },
      { id: 'i5', name: 'Black beans', lots: [{ qty: 2, expires: '2026-12-11' }] },
    ],
    shopping: [{ id: 's1', name: 'Bananas', who: 'Jess', done: false }],
  };
  const deps = {
    skillId: SKILL,
    findLink: async (t) => (t === 'good' ? { uid: 'bob', pantryId: 'p1' } : t === 'gone' ? { uid: 'zed', pantryId: 'p1' } : null),
    loadPantry: async () => pantry,
    addShopping: async (pid, me, names) => calls.added.push({ me, names }),
    markDone: async (pid, ids) => calls.done.push(...ids),
    logActivity: async (pid, me, what) => calls.log.push(what),
    todayKey: async () => '2026-12-07',
    ...over,
  };
  return { deps, calls };
}
const req = (type, intent, slots = {}, token = 'good', app = SKILL) => ({
  version: '1.0',
  context: { System: { application: { applicationId: app }, user: { userId: 'u', ...(token ? { accessToken: token } : {}) } } },
  request: { type, timestamp: new Date().toISOString(), ...(intent ? { intent: { name: intent, slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, { name: k, value: v }])) } } : {}) },
});
const speech = (out) => out.json.response.outputSpeech.text;

describe('Garage Terminal: what it says', () => {
  test('requests for another skill, or not from Alexa at all, are refused', async () => {
    const { deps } = fakeDeps();
    assert.equal((await handleAlexa(req('LaunchRequest', null, {}, 'good', 'amzn1.ask.skill.other'), deps)).status, 400);
    assert.equal((await handleAlexa({ hello: 1 }, deps)).status, 400);
    assert.equal((await handleAlexa(req('LaunchRequest'), { ...deps, skillId: '' })).status, 400);
  });

  test('not linked: asks to link, with the Link Account card', async () => {
    const { deps } = fakeDeps();
    const out = await handleAlexa(req('IntentRequest', 'ReadListIntent', {}, null), deps);
    assert.match(speech(out), /link your Garage Terminal account/);
    assert.equal(out.json.response.card.type, 'LinkAccount');
    assert.match(speech(await handleAlexa(req('IntentRequest', 'ReadListIntent', {}, 'gone'), deps)), /no longer in that pantry/);
  });

  test('opening it says what you can do and keeps listening', async () => {
    const { deps } = fakeDeps();
    const out = await handleAlexa(req('LaunchRequest'), deps);
    assert.match(speech(out), /Garage Terminal, for Fralic household/);
    assert.equal(out.json.response.shouldEndSession, false);
  });

  test('add: several at once, skips what\'s already on the list, signs it "(Alexa)"', async () => {
    const { deps, calls } = fakeDeps();
    const out = await handleAlexa(req('IntentRequest', 'AddItemIntent', { item: 'eggs, bread and some bananas and paper towel' }), deps);
    assert.deepEqual(calls.added[0].names, ['Eggs', 'Bread']);
    assert.equal(calls.added[0].me.who, 'Ryan (Alexa)');
    assert.match(calls.log[0], /added Eggs, Bread to the shopping list/);
    assert.equal(speech(out), 'Added eggs and bread to the Fralic household shopping list. bananas and paper towel are already on it.');
  });

  test('add with nothing heard asks again', async () => {
    const { deps, calls } = fakeDeps();
    const out = await handleAlexa(req('IntentRequest', 'AddItemIntent', { item: '' }), deps);
    assert.equal(speech(out), 'What should I add?');
    assert.equal(calls.added.length, 0);
  });

  test('what\'s on the list: running low first, then added by hand; details on the card', async () => {
    const { deps } = fakeDeps();
    const out = await handleAlexa(req('IntentRequest', 'ReadListIntent'), deps);
    assert.equal(speech(out), 'There are 3 things on the list: paper towels, whole milk, and bananas.');
    assert.equal(out.json.response.card.content, 'Paper towels: buy 4\nWhole milk: buy 1\nBananas (added by Jess)');
  });

  test('what\'s expiring: soonest first, said the way you\'d say it', async () => {
    const { deps } = fakeDeps();
    const out = await handleAlexa(req('IntentRequest', 'ExpiringIntent'), deps);
    assert.equal(speech(out), '3 things are expiring soon. greek yogurt expired December 5. whole milk expires tomorrow. black beans expires Friday.');
  });

  test('cross off: hand-added items get ticked; running-low ones explain why they stay', async () => {
    const { deps, calls } = fakeDeps();
    const out = await handleAlexa(req('IntentRequest', 'CrossOffIntent', { item: 'banana and paper towels and caviar' }), deps);
    assert.deepEqual(calls.done, ['s1']);
    assert.equal(speech(out), 'Crossed off banana. paper towels is on the list because the pantry is running low. It comes off when you scan it in. I didn\'t find caviar on the list.');
  });

  test('viewers can use the shopping list too', async () => {
    const { deps, calls } = fakeDeps({ findLink: async () => ({ uid: 'val', pantryId: 'p1' }) });
    await handleAlexa(req('IntentRequest', 'AddItemIntent', { item: 'coffee' }), deps);
    assert.equal(calls.added[0].me.who, 'Val (Alexa)');
  });

  test('stop, help, fallback, session end', async () => {
    const { deps } = fakeDeps();
    assert.equal(speech(await handleAlexa(req('IntentRequest', 'AMAZON.StopIntent', {}, null), deps)), 'Okay.');
    assert.match(speech(await handleAlexa(req('IntentRequest', 'AMAZON.HelpIntent', {}, null), deps)), /You can say: add eggs/);
    assert.match(speech(await handleAlexa(req('IntentRequest', 'AMAZON.FallbackIntent'), deps)), /didn't catch that/);
    assert.deepEqual((await handleAlexa(req('SessionEndedRequest'), deps)).json, { version: '1.0', response: {} });
  });

  test('word helpers', () => {
    assert.deepEqual(splitItems('a dozen eggs & milk plus the butter, eggs'), ['Dozen eggs', 'Milk', 'Butter', 'Eggs']);
    assert.equal(spokenList(['a', 'b', 'c']), 'a, b, and c');
    assert.equal(spokenList(['a', 'b']), 'a and b');
    assert.equal(spokenList(['a', 'b', 'c', 'd'], 2), 'a, b, and 2 more');
    assert.equal(norm('Paper Towels'), norm('paper towel'));
    assert.equal(norm('Tomatoes'), norm('tomato'));
    assert.equal(spokenWhen('2026-12-07', '2026-12-07'), 'expires today');
    assert.equal(spokenWhen('2026-12-06', '2026-12-07'), 'expired yesterday');
    assert.equal(spokenWhen('2026-12-25', '2026-12-07'), 'expires December 25');
  });
});

// ---------- account linking -----------------------------------------------------------

function memStore() {
  const m = { links: {}, codes: {}, tokens: {}, config: { clientId: 'garage-terminal-alexa', secretHash: sha256('s3cret'), skillId: SKILL } };
  const pantries = { p1: { id: 'p1', name: 'Fralic household', members: { bob: 'owner', val: 'viewer' } } };
  return {
    m,
    getConfig: async () => m.config,
    getPantry: async (id) => pantries[id] || null,
    setLink: async (uid, d) => { m.links[uid] = d; },
    getLink: async (uid) => m.links[uid] || null,
    saveCode: async (h, d) => { m.codes[h] = d; },
    takeCode: async (h) => { const c = m.codes[h]; delete m.codes[h]; return c || null; },
    saveToken: async (h, d) => { m.tokens[h] = d; },
    getToken: async (h) => m.tokens[h] || null,
    dropOldAccess: async (linkId, keep) => { for (const [h, t] of Object.entries(m.tokens)) if (t.linkId === linkId && t.kind === 'access' && h !== keep) delete m.tokens[h]; },
  };
}
const AMAZON = 'https://pitangui.amazon.com/api/skill/link/M2ABCDEF';
const basic = (id, secret) => ({ authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64') });

describe('Account linking', () => {
  test('only Amazon\'s own return addresses', () => {
    for (const ok of [AMAZON, 'https://layla.amazon.com/api/skill/link/M2X', 'https://alexa.amazon.co.jp/api/skill/link/M2X']) assert.match(ok, REDIRECT);
    for (const bad of ['https://evil.com/api/skill/link/M2X', 'http://pitangui.amazon.com/api/skill/link/M2X', 'https://pitangui.amazon.com.evil.com/api/skill/link/M2X', 'https://pitangui.amazon.com/other']) assert.doesNotMatch(bad, REDIRECT);
  });

  async function linked(store, uid = 'bob') {
    const { redirect } = await linkCodeHandler({ uid, data: { clientId: 'garage-terminal-alexa', redirectUri: AMAZON, state: 'xyz', pantryId: 'p1' }, nowMs: NOW }, store);
    const u = new URL(redirect);
    assert.equal(u.origin + u.pathname, AMAZON);
    assert.equal(u.searchParams.get('state'), 'xyz');
    const out = await tokenHandler({ method: 'POST', headers: basic('garage-terminal-alexa', 's3cret'), form: { grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: AMAZON }, nowMs: NOW + 1000 }, store);
    assert.equal(out.status, 200, JSON.stringify(out.json));
    return { code: u.searchParams.get('code'), ...out.json };
  }

  test('link → code → tokens → each Alexa request finds the member and pantry', async () => {
    const store = memStore();
    const t = await linked(store);
    assert.equal(t.token_type, 'Bearer');
    assert.equal(t.expires_in, 3600);
    assert.deepEqual(await findLink(t.access_token, store, NOW + 2000), { uid: 'bob', pantryId: 'p1' });
    assert.equal(await findLink(t.access_token, store, NOW + 2 * 3600 * 1000), null); // expired
    assert.ok(!JSON.stringify(store.m).includes(t.access_token), 'only hashes are stored');
  });

  test('a code works once, for 5 minutes, with the right secret', async () => {
    const store = memStore();
    const { redirect } = await linkCodeHandler({ uid: 'bob', data: { clientId: 'garage-terminal-alexa', redirectUri: AMAZON, state: 's', pantryId: 'p1' }, nowMs: NOW }, store);
    const code = new URL(redirect).searchParams.get('code');
    const form = { grant_type: 'authorization_code', code, redirect_uri: AMAZON };
    assert.equal((await tokenHandler({ method: 'POST', headers: basic('garage-terminal-alexa', 'wrong'), form, nowMs: NOW }, store)).status, 401);
    assert.equal((await tokenHandler({ method: 'POST', headers: {}, form: { ...form, client_id: 'garage-terminal-alexa', client_secret: 's3cret' }, nowMs: NOW + 6 * 60000 }, store)).json.error, 'invalid_grant');
    assert.equal((await tokenHandler({ method: 'POST', headers: basic('garage-terminal-alexa', 's3cret'), form, nowMs: NOW }, store)).json.error, 'invalid_grant'); // used up
    assert.equal((await tokenHandler({ method: 'GET', headers: {}, form, nowMs: NOW }, store)).status, 405);
  });

  test('refresh gives a new access token and drops the old one', async () => {
    const store = memStore();
    const t = await linked(store);
    const r = await tokenHandler({ method: 'POST', headers: basic('garage-terminal-alexa', 's3cret'), form: { grant_type: 'refresh_token', refresh_token: t.refresh_token }, nowMs: NOW + 3600 * 1000 }, store);
    assert.equal(r.status, 200);
    assert.notEqual(r.json.access_token, t.access_token);
    assert.equal(await findLink(t.access_token, store, NOW), null);
    assert.ok(await findLink(r.json.access_token, store, NOW + 3600 * 1000));
  });

  test('unlinking, or linking again, turns old tokens off', async () => {
    const store = memStore();
    const t = await linked(store);
    const t2 = await linked(store);
    assert.equal(await findLink(t.access_token, store, NOW + 2000), null);
    assert.ok(await findLink(t2.access_token, store, NOW + 2000));
    delete store.m.links.bob; // what "Unlink" in the Pantry does
    assert.equal(await findLink(t2.access_token, store, NOW + 2000), null);
    const r = await tokenHandler({ method: 'POST', headers: basic('garage-terminal-alexa', 's3cret'), form: { grant_type: 'refresh_token', refresh_token: t2.refresh_token }, nowMs: NOW }, store);
    assert.equal(r.json.error, 'invalid_grant');
  });

  test('the link page refuses other apps, other return addresses and other people\'s pantries', async () => {
    const store = memStore();
    const go = (uid, data) => linkCodeHandler({ uid, data: { clientId: 'garage-terminal-alexa', redirectUri: AMAZON, state: 's', pantryId: 'p1', ...data }, nowMs: NOW }, store);
    await assert.rejects(go('bob', { clientId: 'someone-else' }), /didn't come from the Garage Terminal skill/);
    await assert.rejects(go('bob', { redirectUri: 'https://evil.com/api/skill/link/X' }), /didn't come from the Alexa app/);
    await assert.rejects(go('carol', {}), /Pick a pantry you're in/);
    await assert.rejects(go('', {}), /Sign in first/);
    store.m.config = null;
    await assert.rejects(go('bob', {}), /isn't set up/);
  });
});
