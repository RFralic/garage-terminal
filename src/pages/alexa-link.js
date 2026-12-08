// alexa-link.js: the /alexa-link page. The Alexa app opens it when someone taps
// "Link account" on the Garage Terminal skill, with Amazon's client_id,
// redirect_uri and state. The member signs in, picks a pantry, and the
// alexaLinkCode function (functions/alexa-link.js) checks everything and hands
// back Amazon's address with a one-time code; this page goes there.

import { collection, getDocs, query, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../lib/firebase.js';
import { mountHeader } from '../lib/header.js';
import { watchSession } from '../lib/session.js';

mountHeader();

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const amazon = {
  clientId: params.get('client_id') || '',
  redirectUri: params.get('redirect_uri') || '',
  state: params.get('state') || '',
};
const fromAlexa = !!(amazon.clientId && amazon.redirectUri && params.get('response_type') === 'code');

function show(which) {
  for (const k of ['loading', 'bad', 'guest', 'form', 'none']) $('al-' + k).hidden = k !== which;
}
const msg = (text) => { $('al-msg').textContent = text; };

let loadedFor = '';
watchSession(async (s) => {
  if (!fromAlexa) { show('bad'); return; }
  if (s.state === 'loading') { show('loading'); return; }
  if (s.state === 'guest') {
    loadedFor = '';
    $('al-signin').href = '/join?next=' + encodeURIComponent(location.pathname + location.search);
    show('guest');
    return;
  }
  if (loadedFor === s.user.uid) return;
  loadedFor = s.user.uid;
  show('loading');
  try {
    const snap = await getDocs(query(collection(db, 'pantries'), where('memberIds', 'array-contains', s.user.uid)));
    const pantries = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    if (!pantries.length) { show('none'); return; }
    const list = $('al-pantries');
    list.replaceChildren(...pantries.map((p, i) => {
      const role = (p.members || {})[s.user.uid];
      const label = document.createElement('label');
      label.className = 'pick';
      const input = document.createElement('input');
      input.type = 'radio'; input.name = 'pantry'; input.value = p.id; input.checked = i === 0;
      const text = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = p.name || 'Pantry';
      const small = document.createElement('small');
      small.textContent = `${(p.memberIds || []).length} ${(p.memberIds || []).length === 1 ? 'person' : 'people'} · you're ${role === 'owner' ? 'the owner' : `a ${role}`}`;
      text.append(b, small);
      label.append(input, text);
      return label;
    }));
    const name = (s.profile && s.profile.handle) || (s.user.displayName || '').split(/\s+/)[0] || 'you';
    $('al-who').textContent = `Things Alexa adds show up as added by "${name} (Alexa)".`;
    show('form');
  } catch (err) {
    console.error(err);
    msg("Couldn't load your pantries. Reload the page to try again.");
    show('none');
  }
});

const linkCode = httpsCallable(functions, 'alexaLinkCode');
$('al-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const picked = document.querySelector('input[name="pantry"]:checked');
  if (!picked) { msg('Pick a pantry.'); return; }
  $('al-go').disabled = true;
  msg('Linking…');
  try {
    const { data } = await linkCode({ ...amazon, pantryId: picked.value });
    msg('Linked. Back to the Alexa app…');
    location.replace(data.redirect);
  } catch (err) {
    $('al-go').disabled = false;
    msg(`Couldn't link: ${(err && err.message) || 'unknown error'}`);
  }
});
