// alexa-setup.js: the /alexa-setup page (sysop only). Shows what to paste into
// the Alexa developer console for the Garage Terminal skill, makes the account-
// linking client secret, and saves the skill ID. Only the secret's SHA-256 is
// stored (alexaConfig/main); the secret itself is shown here once, in the
// sysop's browser, and never saved anywhere.

import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../lib/firebase.js';
import { mountHeader } from '../lib/header.js';
import { watchSession } from '../lib/session.js';

mountHeader();

const $ = (id) => document.getElementById(id);
const REGION = 'us-east1';
const PROJECT = 'garage-terminal-15499';
const fn = (name) => `https://${REGION}-${PROJECT}.cloudfunctions.net/${name}`;
const CLIENT_ID = 'garage-terminal-alexa';
const ref = doc(db, 'alexaConfig', 'main');
let cfg = null;

const msg = (t) => { $('as-msg').textContent = t; };

function rows(el, list) {
  el.replaceChildren(...list.flatMap(([label, value, copy = true]) => {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    const code = document.createElement('code');
    code.textContent = value;
    dd.append(code);
    if (copy) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ghost'; b.textContent = 'Copy';
      b.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(value); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); } catch { b.textContent = 'Select it'; }
      });
      dd.append(b);
    }
    return [dt, dd];
  }));
}

function draw() {
  rows($('as-endpoint'), [
    ['Default region', fn('alexa')],
    ['SSL certificate', 'My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority', false],
  ]);
  rows($('as-linking'), [
    ['Authorization grant type', 'Auth Code Grant', false],
    ['Your Web Authorization URI', `${location.origin}/alexa-link`],
    ['Access Token URI', fn('alexaToken')],
    ['Your Client ID', CLIENT_ID],
    ['Your Secret', 'the client secret below', false],
    ['Your Authentication Scheme', 'HTTP Basic (Recommended)', false],
    ['Scope', 'pantry'],
    ['Domain List', '(leave empty)', false],
    ['Default Access Token Expiration Time', '3600'],
  ]);
  $('as-secret-state').textContent = cfg && cfg.secretHash
    ? 'A client secret is set. It was only shown when it was made; if you don\'t have it, make a new one and paste that into Account Linking.'
    : 'No client secret yet. Make one, then paste it into Account Linking → Your Secret.';
  $('as-skill-id').value = (cfg && cfg.skillId) || '';
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function save(fields) {
  const next = { clientId: CLIENT_ID, secretHash: (cfg && cfg.secretHash) || '', skillId: (cfg && cfg.skillId) || '', ...fields, updatedAt: serverTimestamp() };
  if (!/^[0-9a-f]{64}$/.test(next.secretHash)) throw new Error('Make a client secret first.');
  await setDoc(ref, next);
  cfg = next;
}

$('as-new-secret').addEventListener('click', async () => {
  if (cfg && cfg.secretHash && !confirm('Make a new secret? Alexa stops linking until you paste the new one into Account Linking.')) return;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  try {
    await save({ secretHash: await sha256Hex(secret) });
    $('as-secret').hidden = false;
    $('as-secret').textContent = secret;
    $('as-secret-state').textContent = 'Your new client secret (shown only now). Copy it into Account Linking → Your Secret, then Save.';
    $('as-copy-secret').hidden = false;
    $('as-copy-secret').onclick = async () => { try { await navigator.clipboard.writeText(secret); msg('Copied the secret.'); } catch { msg('Select the secret and copy it.'); } };
  } catch (err) {
    msg(`Couldn't save: ${err.message}`);
  }
});

$('as-skill').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('as-skill-id').value.trim();
  if (!/^amzn1\.ask\.skill\.[0-9a-f-]{20,80}$/.test(id)) { msg('That doesn\'t look like a skill ID (amzn1.ask.skill.…).'); return; }
  try { await save({ skillId: id }); msg('Saved the skill ID. The skill answers within a minute.'); } catch (err) { msg(`Couldn't save: ${err.message}`); }
});

watchSession(async (s) => {
  if (s.state === 'loading') return;
  $('as-loading').hidden = true;
  if (s.state !== 'member' || !s.isSysop) { $('as-no').hidden = false; $('as-main').hidden = true; return; }
  try {
    const snap = await getDoc(ref);
    cfg = snap.exists() ? snap.data() : null;
  } catch (err) { msg(`Couldn't read the setup: ${err.message}`); }
  $('as-no').hidden = true;
  $('as-main').hidden = false;
  draw();
});
