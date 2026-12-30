// pantry.js: the /apps/pantry page. A household's food and supplies, shared by
// everyone in the pantry, logged in and out with the Logbook's barcode scanner
// (public/apps/scanner.js: phone camera or a Bluetooth scanner).
//
//   Pantry tab     search, Scan, expiring / running low, items by location; Bulk scan in
//                  (scan a load into one place, check the list, save it all) and Move (an
//                  item, or some of it, to another place: logic.js planMove / planBulk)
//   Recipes tab    saved recipes checked against the pantry: what we can make now, what's
//                  missing (to the shopping list), "We cooked it" (recipes.js)
//   Shopping tab   running low (automatic) + things added by hand, Scan groceries in
//   Household tab  people and roles, invite codes, use-by defaults, activity
//
// Homemade batches get their own barcode (batch 42 → 20000042, see logic.js) and
// a label image sized for a thermal label printer (label.js).
//
// Data and who may change it: src/pantry/store.js and the PANTRY section of
// firestore.rules. Everything is built with textContent (el()), never innerHTML.

import { canSetPassword, hasEmailSignIn, openSetPassword } from '../lib/signin.js';
import { logOff, watchSession } from '../lib/session.js';
import { el, timeAgo } from '../lib/ui.js';
import * as L from '../pantry/logic.js';
import * as St from '../pantry/store.js';
import * as R from '../pantry/recipes.js';
import { lookupProduct } from '../pantry/off.js';
import { SITE_APP_WARNING, installNote } from '../lib/install-note.js';
import { UPDATES, markUpdatesSeen, unseenUpdate, updateDate } from '../pantry/updates.js';
import { renderRecipeLabel, recipeLabelFileName } from '../pantry/label.js';
import { TITLE_SIZES, renderTitle } from '../pantry/label.js';
import { DIRECTION_SIZES, LABEL_SIZES, canShareImages, renderDirections, fontsReady, labelBlob, labelFileName, renderLabel, renderQuickLabel, quickLabelFileName, saveToPhone, shareImage } from '../pantry/label.js';


const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* not saved; fine */ } },
};

const S = {
  me: null, pantries: [], pid: '', pantry: null, items: [], shopping: [], activity: [], recipes: [],
  tab: 'pantry', filter: 'All', shopFilter: 'All', search: '', recipeFilter: 'All', recipeSearch: '', unsubs: [],
};

const role = () => (S.pantry && S.me && S.pantry.members ? S.pantry.members[S.me.uid] : '');
const canEdit = () => ['owner', 'member'].includes(role());
const isOwner = () => role() === 'owner';
const errText = (e) => (e && e.code === 'permission-denied' ? "you don't have permission for that" : (e && (e.message || e.code)) || 'unknown error');

// ---------- small UI pieces ---------------------------------------------------------

// No signal: say so, so nobody wonders why a change hasn't reached the rest of the household yet.
const showOffline = () => { const b = $('pt-offline'); if (b) b.hidden = !St.isOffline(); };
window.addEventListener('online', () => { showOffline(); toast('Back online. Your changes are syncing.'); });
window.addEventListener('offline', showOffline);
showOffline();

let toastTimer;
function toast(msg) {
  const t = $('pt-toast');
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.textContent = ''; }, 4000);
}

const ICON_SCAN = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('width', '20'); s.setAttribute('height', '20'); s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M3 7V4h3M21 7V4h-3M3 17v3h3M21 17v3h-3M7 8v8M10 8v8M13 8v8M17 8v8');
  s.append(p);
  return s;
};

function btn(label, onclick, cls = '', extra = {}) {
  return el('button', { type: 'button', class: 'pt-b ' + cls, onclick, ...extra }, label);
}

function avatar(uid, name) {
  const i = Math.max(0, (S.pantry?.memberIds || []).indexOf(uid)) % 5;
  return el('span', { class: `pt-av pt-c${i}`, 'aria-hidden': 'true' }, (name || '?').trim().charAt(0).toUpperCase() || '?');
}

function field(label, input) {
  return el('label', { class: 'f' }, el('span', { class: 'field-label' }, label), input);
}

function input(attrs = {}) {
  const i = el('input', { class: 'field', ...attrs });
  if (attrs.value !== undefined) i.value = attrs.value;
  return i;
}

function select(options, value) {
  const s = el('select', { class: 'field' });
  for (const o of options) {
    const [v, t] = Array.isArray(o) ? o : [o, o];
    s.append(new Option(t, v));
  }
  s.value = value;
  return s;
}

/**
 * "Size or count": a number and a unit (8 oz, 1.5 lb, 12 pieces…), or "Other…" to type
 * anything. Returns { node, get() } where get() gives the text that's saved ("12 pieces").
 */
function sizeField(value, { disabled = false, label = 'Size or count' } = {}) {
  const p = L.parseSize(value);
  const num = input({ type: 'text', inputmode: 'decimal', value: p.num || '', placeholder: '12', 'aria-label': `${label}: amount`, maxlength: '8', disabled, style: 'width:90px;flex:none' });
  const unit = el('select', { class: 'field', 'aria-label': `${label}: unit`, disabled, style: 'flex:1;min-width:0' });
  for (const [group, units] of L.SIZE_UNITS) {
    const g = el('optgroup', { label: group });
    for (const u of units) g.append(new Option(u, u));
    unit.append(g);
  }
  unit.append(new Option('Other…', '__other'));
  const other = input({ value: p.other || '', placeholder: 'e.g. 8 oz (half-pint), family size', maxlength: '40', 'aria-label': label, disabled });
  unit.value = p.other ? '__other' : p.unit || store.get('ptSizeUnit', 'count');
  const sync = () => { const o = unit.value === '__other'; other.hidden = !o; num.hidden = o; };
  unit.addEventListener('change', () => {
    if (unit.value === '__other') { if (!other.value && num.value) other.value = num.value; sync(); other.focus(); return; }
    store.set('ptSizeUnit', unit.value);
    sync();
  });
  sync();
  const node = el('div', { class: 'f' }, el('span', { class: 'field-label' }, label),
    el('div', { style: 'display:flex;gap:8px' }, num, unit), other);
  return {
    node,
    get: () => (unit.value === '__other' ? other.value.trim() : L.formatSize(num.value.replace(',', '.').trim(), unit.value)),
  };
}

// ---------- pop-up sheets ------------------------------------------------------------

let sheet = null;
function openSheet(title, sub, body, opts = {}) {
  closeSheet();
  const close = el('button', { type: 'button', class: 'pt-x', 'aria-label': 'Close', onclick: closeSheet }, '✕');
  const head = el('div', { class: 'pt-sheethead' }, el('div', {}, sub ? el('small', {}, sub) : null, el('h2', { id: 'pt-sheet-title' }, title)), close);
  const box = el('div', { class: 'pt-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'pt-sheet-title' }, head, ...body);
  const wrap = el('div', { class: 'pt-sheetwrap' }, box);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeSheet(); });
  const back = document.activeElement;
  document.body.append(wrap);
  document.body.classList.add('pt-sheet-open');
  sheet = { wrap, back, onClose: opts.onClose };
  const first = box.querySelector(opts.focus || 'input,select,textarea') || close;
  try { first.focus({ preventScroll: true }); } catch { /* fine */ }
  return box;
}
function closeSheet() {
  if (!sheet) return;
  const s = sheet; sheet = null;
  s.wrap.remove();
  document.body.classList.remove('pt-sheet-open');
  if (s.onClose) s.onClose();
  if (s.back && s.back.isConnected) { try { s.back.focus({ preventScroll: true }); } catch { /* fine */ } }
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheet && !(window.GTScan && GTScan.isOpen)) closeSheet();
});

// ---------- screens ----------------------------------------------------------------

function show(which) {
  for (const k of ['loading', 'guest', 'start', 'join', 'app']) $('pt-' + k).hidden = k !== which;
  $('pt-tabs').hidden = which !== 'app';
  navCheck();
}

function showTab(tab) {
  S.tab = tab;
  for (const t of ['pantry', 'recipes', 'shopping', 'household']) $('tab-' + t).hidden = t !== tab;
  for (const b of document.querySelectorAll('#pt-tabs button')) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  renderTab();
  window.scrollTo({ top: 0 });
  navCheck();
}
for (const b of document.querySelectorAll('#pt-tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));
$('pt-people').addEventListener('click', () => showTab('household'));

// ---------- phone back button -------------------------------------------------------
// While a pop-up, the scanner, or the Shopping or Household tab is showing, one extra
// history entry sits on top. The phone's back button removes it, and we close what is
// open (or go back to the Pantry tab) instead of leaving the app. Closing things with
// their own buttons takes the entry away again, so the next back press isn't wasted.
let navSkip = false, navTimer = 0;
function navNeeded() {
  if (window.GTScan && GTScan.isOpen) return true;
  if (sheet) return true;
  return !$('pt-app').hidden && !!S.tab && S.tab !== 'pantry';
}
function navCheck() {
  clearTimeout(navTimer);
  navTimer = setTimeout(() => {
    const top = !!(history.state && history.state.ptBack);
    try {
      if (navNeeded() && !top) history.pushState({ ptBack: 1 }, '');
      else if (!navNeeded() && top) { navSkip = true; history.back(); }
    } catch { /* fine */ }
  }, 0);
}
window.addEventListener('popstate', () => {
  if (navSkip) { navSkip = false; navCheck(); return; }
  if (window.GTScan && GTScan.isOpen) GTScan.close();
  else if (sheet) closeSheet();
  else if (!$('pt-app').hidden && S.tab && S.tab !== 'pantry') showTab('pantry');
  navCheck();
});
// The pop-ups and the scanner both mark <body> while open, so watch that.
new MutationObserver(navCheck).observe(document.body, { attributes: true, attributeFilter: ['class'] });

// ---------- session and start-up ---------------------------------------------------

let bootedFor = '';
watchSession((s) => {
  if (s.state === 'loading') { show('loading'); return; }
  S.user = s.user || null;
  $('pt-synced').textContent = s.state === 'guest' ? '' : `Synced to ${(s.profile && s.profile.handle) || (s.user.displayName || '').trim().split(/\s+/)[0] || 'your account'}`;
  if (s.state === 'guest') {
    bootedFor = '';
    stopWatching();
    $('pt-signin').href = '/join?next=' + encodeURIComponent(location.pathname + location.search);
    show('guest');
    return;
  }
  const first = (s.user.displayName || '').trim().split(/\s+/)[0];
  S.me = { uid: s.user.uid, name: (s.profile && s.profile.handle) || first || 'Member' };
  if (bootedFor === s.user.uid) return;
  bootedFor = s.user.uid;
  boot();
});

async function boot() {
  show('loading');
  const code = L.normalizeInvite(new URLSearchParams(location.search).get('join'));
  const rid = R.recipeIdFrom(location.href);
  if (rid) {
    // opened from a recipe card's QR: drop ?r= from the address, then open that recipe
    const u = new URL(location.href); u.searchParams.delete('r'); history.replaceState(null, '', u.pathname + u.search + u.hash);
  }
  try {
    S.pantries = await St.myPantries(S.me.uid);
  } catch (e) {
    S.pantries = [];
    showStart(`Couldn't load your pantries: ${errText(e)}`);
    return;
  }
  if (code) { offerJoin(code); return; }
  if (rid) { openRecipeById(rid); return; }
  openFromList();
}

/**
 * Opens a recipe from its QR code: in this pantry if it's here, otherwise in whichever of
 * your pantries has it (switching to that pantry).
 */
async function openRecipeById(rid) {
  if (S.pid && S.recipes.some((x) => x.id === rid)) { showTab('recipes'); openRecipe(rid); return; }
  const pid = await St.findRecipePantry(S.pantries.map((p) => p.id), rid).catch(() => '');
  if (!pid) {
    if (!S.pid) openFromList();
    toast('That recipe card isn’t in any of your pantries (it may have been deleted).');
    return;
  }
  S.openRecipe = rid;
  S.tab = 'recipes';
  if (pid !== S.pid) openPantry(pid); else { showTab('recipes'); openPendingRecipe(); }
}
function openPendingRecipe() {
  const rid = S.openRecipe;
  if (!rid || !S.pantry || !S.recipes.some((x) => x.id === rid)) return;
  S.openRecipe = '';
  if (S.tab !== 'recipes') showTab('recipes');
  openRecipe(rid);
}

function openFromList() {
  if (!S.pantries.length) { showStart(); return; }
  const saved = store.get('ptPantry', '');
  openPantry(S.pantries.some((p) => p.id === saved) ? saved : S.pantries[0].id);
}

function showStart(msg = '') {
  stopWatching();
  $('pt-start-title').textContent = S.pantries.length ? 'Start or join another pantry' : 'Set up your pantry';
  $('pt-new-name').value = S.pantries.length ? '' : 'Household';
  $('pt-start-msg').textContent = msg;
  $('pt-start-msg').dataset.kind = msg ? 'bad' : '';
  $('pt-start-back').hidden = !S.pantries.length;
  show('start');
}
$('pt-start-back').addEventListener('click', openFromList);

$('pt-new').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = e.submitter || $('pt-new').querySelector('button');
  b.disabled = true;
  try {
    const id = await St.createPantry(S.me, $('pt-new-name').value);
    St.log(id, S.me, 'started the pantry');
    S.pantries = await St.myPantries(S.me.uid);
    openPantry(id);
  } catch (err) {
    $('pt-start-msg').textContent = `Couldn't start it: ${errText(err)}`;
    $('pt-start-msg').dataset.kind = 'bad';
  } finally { b.disabled = false; }
});

$('pt-code').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = L.normalizeInvite($('pt-code-in').value);
  if (!code) {
    $('pt-start-msg').textContent = 'Invite codes are 8 letters and numbers, like K7Q2-MXAB.';
    $('pt-start-msg').dataset.kind = 'bad';
    return;
  }
  offerJoin(code);
});

function clearJoinParam() {
  const u = new URL(location.href);
  if (u.searchParams.has('join')) { u.searchParams.delete('join'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
}

async function offerJoin(code) {
  clearJoinParam();
  let inv;
  try { inv = await St.lookupInvite(code); } catch (e) { showStart(`Couldn't check that code: ${errText(e)}`); return; }
  if (!inv) { showStart(`No pantry has the code ${L.spacedInvite(code)}. Check it with whoever sent it.`); return; }
  if (S.pantries.some((p) => p.id === inv.pantryId)) { openPantry(inv.pantryId); toast(`You're already in ${inv.pantryName}.`); return; }
  if (inv.expiresAt && inv.expiresAt.toMillis() < Date.now()) { showStart('That invite code has expired. Ask for a new one.'); return; }
  stopWatching();
  $('pt-join-name').textContent = inv.pantryName || 'this pantry';
  $('pt-join-msg').textContent = '';
  show('join');
  $('pt-join-yes').onclick = async () => {
    $('pt-join-yes').disabled = true;
    try {
      await St.joinPantry(inv.pantryId, code, S.me);
      St.log(inv.pantryId, S.me, 'joined the pantry');
      S.pantries = await St.myPantries(S.me.uid);
      openPantry(inv.pantryId);
      toast(`Welcome to ${inv.pantryName}.`);
    } catch (e) {
      $('pt-join-msg').textContent = e && e.code === 'permission-denied'
        ? "Couldn't join: the code may have just been replaced or expired. Ask for a new one."
        : `Couldn't join: ${errText(e)}`;
      $('pt-join-msg').dataset.kind = 'bad';
    } finally { $('pt-join-yes').disabled = false; }
  };
  $('pt-join-no').onclick = openFromList;
}

// ---------- one pantry, live -------------------------------------------------------

function stopWatching() {
  for (const u of S.unsubs) u();
  S.unsubs = [];
}

function openPantry(pid) {
  stopWatching();
  closeSheet();
  Object.assign(S, { pid, pantry: null, items: [], shopping: [], activity: [], recipes: [], filter: 'All', search: '' });
  store.set('ptPantry', pid);
  show('loading');
  const fail = (e) => toast(`Lost the connection to the pantry: ${errText(e)}`);
  S.unsubs.push(St.watchPantry(pid, async (p) => {
    if (!p || !(p.memberIds || []).includes(S.me.uid)) {
      // Deleted, or someone took us out.
      S.pantries = await St.myPantries(S.me.uid).catch(() => []);
      if (S.pid === pid) { toast("You're no longer in that pantry."); openFromList(); }
      return;
    }
    const firstLoad = !S.pantry;
    S.pantry = p;
    S.pantries = S.pantries.map((x) => (x.id === p.id ? p : x));
    if (firstLoad) { show('app'); buildTabs(); showTab(S.tab); openPendingRecipe(); setTimeout(showWhatsNew, 2500); }
    renderTop();
    renderTab();
  }, async (e) => {
    // Usually: we were just taken out of this pantry.
    S.pantries = await St.myPantries(S.me.uid).catch(() => []);
    if (S.pantries.some((x) => x.id === pid)) showStart(`Couldn't open the pantry: ${errText(e)}`);
    else { toast("You're no longer in that pantry."); openFromList(); }
  }));
  S.unsubs.push(St.watchItems(pid, (items) => { S.items = items; renderTop(); renderTab(); }, fail));
  S.unsubs.push(St.watchShopping(pid, (list) => { S.shopping = list; renderTop(); if (S.tab === 'shopping') renderShopping(); }, fail));
  S.unsubs.push(St.watchRecipes(pid, (list) => { S.recipes = list; if (S.tab === 'recipes') renderRecipes(); openPendingRecipe(); }, () => {}));
  S.unsubs.push(St.watchActivity(pid, (list) => { S.activity = list; if (S.tab === 'household') renderActivity(); }, () => {}));
}

function renderTop() {
  const p = S.pantry;
  if (!p) return;
  $('pt-name').textContent = p.name;
  const sw = $('pt-switch');
  $('pt-switch-wrap').hidden = S.pantries.length < 2;
  if (S.pantries.length > 1) {
    sw.replaceChildren(...S.pantries.map((x) => new Option(x.name, x.id)));
    sw.value = p.id;
  }
  const ppl = $('pt-people');
  ppl.replaceChildren(...(p.memberIds || []).slice(0, 4).map((uid) => avatar(uid, (p.memberNames || {})[uid])));
  ppl.setAttribute('aria-label', `${(p.memberIds || []).length} ${(p.memberIds || []).length === 1 ? 'person' : 'people'} in this pantry`);
  const n = L.lowItems(S.items).length + S.shopping.filter((x) => !x.done).length;
  const c = $('pt-shop-count');
  c.textContent = n ? String(n) : '≡';
  c.classList.toggle('has', n > 0);
}
$('pt-switch').addEventListener('change', (e) => openPantry(e.target.value));

function renderTab() {
  if (!S.pantry) return;
  if (S.tab === 'pantry') renderPantry();
  else if (S.tab === 'recipes') renderRecipes();
  else if (S.tab === 'shopping') renderShopping();
  else renderHousehold();
}

// Parts of each tab that must survive re-renders (what someone is typing) are built once.
const T = {};
function buildTabs() {
  // Pantry tab
  const search = input({ type: 'search', placeholder: 'Search the pantry', 'aria-label': 'Search the pantry', autocomplete: 'off' });
  search.addEventListener('input', () => { S.search = search.value; renderPantry(); });
  const scan = window.GTScan ? btn('Scan', () => startScan('look'), 'primary') : null;
  if (scan) scan.prepend(ICON_SCAN());
  const quickLabel = btn('🏷️ Quick label', openQuickLabel);
  const searchWrap = el('div', { class: 'pt-search' }, search);
  searchWrap.prepend(svgSearch());
  T.tiles = el('div', { class: 'pt-tiles' });
  T.chips = el('div', { class: 'pt-chips', role: 'group', 'aria-label': 'Show' });
  T.list = el('div', { class: 'pt-list' });
  T.adds = el('div', { class: 'pt-adds' });
  $('tab-pantry').replaceChildren(el('div', { class: 'pt-bar' }, searchWrap, scan, quickLabel), T.adds, T.tiles, T.chips, T.list);

  // Recipes tab
  const rsearch = input({ type: 'search', placeholder: 'Search recipes', 'aria-label': 'Search recipes', autocomplete: 'off' });
  rsearch.addEventListener('input', () => { S.recipeSearch = rsearch.value; renderRecipes(); });
  const rsWrap = el('div', { class: 'pt-search' }, rsearch);
  rsWrap.prepend(svgSearch());
  T.importBtn = btn('+ Import', openImport, 'primary');
  T.recipeChips = el('div', { class: 'pt-chips', role: 'group', 'aria-label': 'Show recipes' });
  T.recipeList = el('div', { class: 'pt-list' });
  $('tab-recipes').replaceChildren(
    el('div', { class: 'pt-top' }, el('div', { class: 'pt-title' }, el('h1', {}, 'What can we make?'))),
    el('div', { class: 'pt-bar' }, rsWrap, T.importBtn), T.recipeChips, T.recipeList,
  );

  // Shopping tab
  T.low = el('div', {});
  T.extra = el('div', {});
  T.homemade = el('div', {});
  const add = input({ placeholder: 'Add something to buy', 'aria-label': 'Add something to buy', maxlength: '120', autocomplete: 'off' });
  T.addAt = input({ placeholder: 'Store (optional)', 'aria-label': 'Where to buy it (optional)', maxlength: '40', autocomplete: 'off', list: storeDatalist(), class: 'field pt-addat' });
  const addForm = el('form', { class: 'pt-addrow pt-addshop' }, add, T.addAt, el('button', { type: 'submit', class: 'pt-b primary' }, 'Add'));
  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = add.value.trim();
    if (!name) return;
    const at = T.addAt.value.trim();
    add.value = '';
    try { await St.addShopping(S.pid, S.me, name, at); } catch (err) { toast(`Couldn't add it: ${errText(err)}`); add.value = name; }
  });
  T.shopBtns = el('div', { class: 'pt-adds' });
  T.shopNote = el('div', {});
  $('tab-shopping').replaceChildren(
    el('div', { class: 'pt-top' }, el('div', { class: 'pt-title' }, el('h1', {}, 'Shopping list'))),
    T.shopChips = el('div', { class: 'pt-chips', role: 'group', 'aria-label': 'Show stores' }),
    T.low, T.extra, addForm, T.shopBtns, T.shopNote, T.homemade,
  );

  // Household tab
  T.house = el('div', {});
  T.act = el('div', {});
  $('tab-household').replaceChildren(T.house, el('h2', { class: 'pt-h2' }, 'Activity'), T.act);
}

function svgSearch() {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'aria-hidden': 'true' })) s.setAttribute(k, v);
  const c = document.createElementNS(NS, 'circle');
  c.setAttribute('cx', '11'); c.setAttribute('cy', '11'); c.setAttribute('r', '7');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', 'M20 20l-3.5-3.5');
  s.append(c, p);
  return s;
}

// ---------- Pantry tab ----------------------------------------------------------------

function itemNote(it, today) {
  const exp = L.nextExpiry(it);
  const st = L.expiryStatus(exp, today);
  const total = L.totalQty(it);
  if (total > 0 && st === 'expired') return ['st-expired', `expired ${L.fmtShort(exp, today)}`];
  if (total > 0 && st === 'soon') {
    const d = L.daysBetween(today, exp);
    return ['st-soon', d === 0 ? 'expires today' : d === 1 ? 'expires tomorrow' : `expires ${L.fmtShort(exp, today)}`];
  }
  if (L.shortBy(it) > 0) return ['st-low', total ? `low · keep ${it.keepAtLeast}` : `out · keep ${it.keepAtLeast}`];
  if (it.homemade) return ['st-home', `batch ${it.homemade.batch}${it.homemade.made ? ' · made ' + L.fmtMDY(it.homemade.made) : ''}`];
  if (!total) return ['', 'none left'];
  if (exp) return ['', `exp ${L.fmtShort(exp, today)}`];
  return ['', it.brand || ''];
}

function groupNote(g, today) {
  const st = L.expiryStatus(g.nextExpiry, today);
  const brands = `${g.members.length} brands`;
  if (g.qty > 0 && st === 'expired') return ['st-group', `${brands} · expired ${L.fmtShort(g.nextExpiry, today)}`];
  if (g.qty > 0 && st === 'soon') {
    const d = L.daysBetween(today, g.nextExpiry);
    return ['st-group', `${brands} · ${d === 0 ? 'expires today' : d === 1 ? 'expires tomorrow' : 'expires ' + L.fmtShort(g.nextExpiry, today)}`];
  }
  return ['st-group', brands];
}

function locationsInUse() {
  const extra = [...new Set(S.items.map((i) => i.location).filter((l) => l && !L.LOCATIONS.includes(l)))].sort();
  return [...L.LOCATIONS, ...extra];
}

function renderPantry() {
  if (!T.list) return;
  const today = L.todayKey();
  const expiring = L.expiringItems(S.items, today);
  const low = L.lowItems(S.items);
  T.tiles.replaceChildren(
    el('button', { type: 'button', class: 'pt-tile' + (expiring.length ? ' warn' : ''), onclick: () => { S.filter = 'Expiring'; renderPantry(); } },
      el('b', {}, String(expiring.length)), el('span', {}, 'Expiring this week')),
    el('button', { type: 'button', class: 'pt-tile', onclick: () => showTab('shopping') },
      el('b', {}, String(low.length)), el('span', {}, 'Running low → list')),
  );

  const filters = ['All', 'Expiring', ...locationsInUse(), ...(S.items.some((i) => i.homemade) ? ['Homemade'] : [])];
  if (!filters.includes(S.filter)) S.filter = 'All';
  T.chips.replaceChildren(...filters.map((f) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(S.filter === f), onclick: () => { S.filter = f; renderPantry(); },
  }, f)));

  const q = S.search.trim().toLowerCase();
  let list = S.filter === 'Expiring' ? expiring
    : S.items.filter((i) => S.filter === 'All' || (S.filter === 'Homemade' ? !!i.homemade : i.location === S.filter));
  if (q) list = list.filter((i) => [i.name, i.brand, i.size, i.location, i.notes, ...(i.barcodes || [])].join(' ').toLowerCase().includes(q));
  // Things you have first (A–Z), then the ones that ran out.
  if (S.filter !== 'Expiring') list = [...list].sort((a, b) => ((L.totalQty(b) > 0) - (L.totalQty(a) > 0)) || (a.name || '').localeCompare(b.name || ''));

  // Items with the same name but different brands (grouped from Add an item or the
  // group's own "Add a brand") show as one combined row; opening it breaks the count
  // down by brand. See logic.js "grouping by name".
  const rows = L.groupedRows(list);
  T.list.replaceChildren(...(rows.length ? rows.map((row) => {
    if (row.kind === 'item') {
      const it = row.item;
      const [cls, note] = itemNote(it, today);
      const total = L.totalQty(it);
      return el('button', { type: 'button', class: 'pt-row' + (total ? '' : ' zero'), onclick: () => openItem(it) },
        el('span', { class: 'pt-row-main' },
          el('span', { class: 'pt-row-name' }, it.name),
          el('span', { class: 'pt-row-sub' }, it.location || '', note ? ' · ' : '', note ? el('span', { class: cls }, note) : null)),
        el('span', { class: 'pt-row-qty' }, el('b', {}, String(total)), el('small', {}, it.size || '')));
    }
    const [cls, note] = groupNote(row, today);
    const sizes = new Set(row.members.map((m) => m.size || ''));
    return el('button', { type: 'button', class: 'pt-row' + (row.qty ? '' : ' zero'), onclick: () => openGroup(row.groupId) },
      el('span', { class: 'pt-row-main' },
        el('span', { class: 'pt-row-name' }, row.name),
        el('span', { class: 'pt-row-sub' }, row.location || '', note ? ' · ' : '', note ? el('span', { class: cls }, note) : null)),
      el('span', { class: 'pt-row-qty' }, el('b', {}, String(row.qty)), el('small', {}, sizes.size === 1 ? [...sizes][0] : '')));
  }) : [el('p', { class: 'pt-empty' }, S.items.length ? 'Nothing matches.' : canEdit()
    ? 'Nothing here yet. Scan something you have, or add it by hand.' : 'Nothing here yet.')]));

  T.adds.replaceChildren(...(canEdit() ? [
    window.GTScan ? btn('Bulk scan in', openBulkStart, 'primary') : null,
    btn('+ Add an item', () => openItem(null)),
    btn('+ Homemade batch', openBatch),
    window.GTScan ? btn('Scan to use up (−1 each)', () => startScan('use')) : null,
  ] : [el('p', { class: 'mutedt small' }, 'You can look but not change things here (viewer). The shopping list is open to you.')]));
}

// ---------- scanning ---------------------------------------------------------------

const VIA = { camera: 'Camera', bluetooth: 'Bluetooth scanner', typed: 'Typed in' };
let pending = [];
let pendingTimer = 0;

/** mode: "look" (show what it is), "use" (−1 each), "add" (+1 each, groceries in). */
function startScan(mode) {
  if (!window.GTScan) return;
  if (mode !== 'look' && !canEdit()) { toast('Viewers can\'t change counts.'); return; }
  const title = { look: 'Scan an item', use: 'Scan to use up', add: 'Scan groceries in' }[mode];
  GTScan.open({
    title,
    allowKeep: true,
    onCode: (r, { keep }) => {
      const rid = R.recipeIdFrom(r.text);
      if (rid) {
        // a recipe card's QR
        const rec = S.recipes.find((x) => x.id === rid);
        if (keep) return rec ? `Recipe: ${rec.name}` : 'A recipe card from another pantry';
        openRecipeById(rid);
        return '';
      }
      const hits = L.findByCode(S.items, r.text);
      if (mode === 'look') {
        if (keep) return hits.length ? hits.map((h) => `${h.name}: ${L.totalQty(h)} on hand`).join(' · ') : `Not in the pantry: ${r.text}`;
        if (hits.length) openFound(r, hits); else openNewCode(r);
        return '';
      }
      if (!hits.length) {
        if (keep) { if (!pending.includes(r.text)) pending.push(r.text); watchPending(); return `Not in the pantry yet: ${r.text}. Add it after.`; }
        openNewCode(r);
        return '';
      }
      const it = hits[0];
      const delta = mode === 'use' ? -1 : 1;
      if (delta < 0 && L.totalQty(it) <= 0) return `Not in the pantry: none of ${it.name} left`;
      applyDelta(it, delta, keep ? null : r);
      return `${it.name}: ${delta < 0 ? '−1' : '+1'} → ${Math.max(0, L.totalQty(it) + delta)} on hand`;
    },
  });
}

async function applyDelta(it, delta, showAfter) {
  try {
    const res = await St.changeQty(S.pid, S.me, it.id, delta);
    if (res.changed) St.log(S.pid, S.me, `${res.changed > 0 ? '+' : '−'} ${Math.abs(res.changed)} ${res.name}`);
    if (showAfter) openFound(showAfter, [S.items.find((x) => x.id === it.id) || it], `${delta < 0 ? 'Used 1' : 'Added 1'}: ${res.total} on hand now.`);
    return res;
  } catch (e) {
    toast(`Couldn't change ${it.name}: ${errText(e)}`);
    return null;
  }
}

// After "Keep scanning", codes that weren't in the pantry are offered once the scanner closes.
function watchPending() {
  if (pendingTimer) return;
  pendingTimer = setInterval(() => {
    if (window.GTScan && GTScan.isOpen) return;
    clearInterval(pendingTimer); pendingTimer = 0;
    if (pending.length) openPending();
  }, 400);
}

function openPending() {
  const codes = pending.slice();
  const box = openSheet('Not in the pantry yet', `${codes.length} scanned`, [
    el('p', { class: 'mutedt small' }, 'These codes aren\'t on anything in the pantry. Add each one (it\'s looked up for you), or skip it.'),
    el('div', { class: 'pt-pick' }, ...codes.map((code) => el('button', {
      type: 'button', onclick: () => { pending = pending.filter((c) => c !== code); openNewCode({ text: code, via: 'bluetooth' }); },
    }, el('b', { class: 'mono' }, code), ' · Add…'))),
    el('div', { class: 'pt-btns' }, btn('Skip these', () => { pending = []; closeSheet(); })),
  ]);
  return box;
}

function lotsBox(it) {
  const lots = L.sortLots(it.lots);
  if (!lots.length) return null;
  const today = L.todayKey();
  return el('div', { class: 'pt-lots' }, ...lots.map((l, i) => {
    const st = L.expiryStatus(l.expires, today);
    return el('div', {},
      el('span', {}, `${l.qty} · ${l.expires ? 'exp ' + L.fmtShort(l.expires, today) : 'no date'}`),
      el('span', { class: st === 'expired' ? 'st-expired' : st === 'soon' ? 'st-soon' : '' },
        i === 0 && lots.length > 1 ? 'used first' : st === 'expired' ? 'expired' : ''));
  }));
}

function openFound(r, hits, message = '') {
  const it = hits[0];
  const count = el('b', {}, String(L.totalQty(it)));
  const msg = el('p', { class: 'pt-msg', role: 'status' }, message);
  const lotsSlot = el('div', {}, lotsBox(it));
  const refresh = (res) => {
    const fresh = S.items.find((x) => x.id === it.id) || it;
    count.textContent = String(res ? res.total : L.totalQty(fresh));
  };
  const act = (delta) => async (e) => {
    e.currentTarget.disabled = true;
    const target = e.currentTarget;
    const res = await applyDelta(it, delta);
    target.disabled = false;
    if (res) {
      refresh(res);
      msg.textContent = res.changed ? `${delta < 0 ? 'Used 1' : 'Added 1'}: ${res.total} on hand now.` : 'None left to use.';
      it.lots = delta < 0 ? L.useFromLots(it.lots, 1).lots : L.addToLots(it.lots, 1);
      lotsSlot.replaceChildren(lotsBox(it) || '');
    }
  };
  const actions = canEdit()
    ? el('div', { class: 'pt-two' }, btn('− Used 1', act(-1), 'amber big'), btn('+ Got 1', act(1), 'primary big'))
    : el('p', { class: 'mutedt small' }, 'Viewers can look but not change counts.');
  // If this brand is grouped with others under the same name, say so: a barcode scan
  // only ever changes the brand it belongs to, never the group's combined total.
  const groupAll = L.groupMates(S.items, it);
  const mates = groupAll.filter((m) => m.id !== it.id);
  const groupMsg = mates.length ? el('p', { class: 'small', style: 'color:var(--blue)' },
    `Grouped with ${mates.map((m) => m.brand || m.name).join(', ')} · group total ${groupAll.reduce((s, m) => s + L.totalQty(m), 0)}. This scan only changes ${it.brand || it.name}'s count.`) : null;
  openSheet(hits.length > 1 ? `Found ${hits.length} items` : 'Found', `Scanned ${r.text}${r.via ? ' · ' + (VIA[r.via] || r.via) : ''}`, [
    el('div', { class: 'pt-count' },
      el('div', {}, el('h3', { style: 'margin:0;font-size:20px' }, it.name), el('p', { class: 'mutedt small', style: 'margin:0' },
        [it.brand, it.size, it.location].filter(Boolean).join(' · '))),
      el('div', { style: 'text-align:right' }, count, el('div', { class: 'mutedt small' }, 'on hand'))),
    groupMsg,
    lotsSlot,
    actions,
    msg,
    hits.length > 1 ? el('p', { class: 'mutedt small' }, `Also on: ${hits.slice(1).map((h) => h.name).join(', ')}`) : null,
    el('div', { class: 'pt-btns' },
      btn('Open item', () => openItem(S.items.find((x) => x.id === it.id) || it)),
      it.groupId ? btn('Open group', () => openGroup(it.groupId)) : null,
      window.GTScan ? btn('Scan another', () => { closeSheet(); startScan('look'); }) : null,
      btn('Done', closeSheet, 'ghost')),
  ], { focus: '.pt-b' });
}

function openNewCode(r) {
  const code = L.cleanCode(r.text);
  const retail = L.isRetail(code);
  const batch = L.batchFromCode(code);
  const status = el('p', { class: 'mutedt small' }, retail ? 'Looking it up in Open Food Facts…' : '');
  const found = el('div', {});
  let product = null;
  const addBtn = btn('+ Add to the pantry', () => openItem(null, {
    name: product ? product.name : '', brand: product ? product.brand : '', size: product ? product.size : '',
    photo: product ? product.photo : '', barcodes: [code],
  }), 'primary');
  const body = [
    batch ? el('p', { class: 'small' }, `This looks like a homemade batch label (batch ${batch}), but no item in this pantry has it. It may be from a batch that was deleted or from another pantry.`) : null,
    status, found,
    canEdit() ? el('div', { class: 'pt-btns' }, addBtn, btn('Link to an item I have', () => openLink(code))) : el('p', { class: 'mutedt small' }, 'Viewers can\'t add items.'),
    el('div', { class: 'pt-btns' }, window.GTScan ? btn('Scan again', () => { closeSheet(); startScan('look'); }, 'ghost') : null, btn('Done', closeSheet, 'ghost')),
  ];
  openSheet('Not in the pantry', `Scanned ${code}${r.via ? ' · ' + (VIA[r.via] || r.via) : ''}`, body, { focus: '.pt-b' });
  if (retail) {
    lookupProduct(code).then((p) => {
      product = p;
      if (!status.isConnected) return;
      if (!p) { status.textContent = 'Not found online. Add it and type the name in once; next time it\'s found right away.'; return; }
      status.textContent = '';
      found.replaceChildren(el('div', { class: 'pt-found' },
        p.photo ? el('img', { class: 'pt-photo', src: p.photo, alt: '', referrerpolicy: 'no-referrer' }) : null,
        el('div', {}, el('small', {}, '✓ Found online'), el('div', { style: 'font-weight:700' }, p.name),
          el('div', { class: 'mutedt small' }, [p.brand, p.size].filter(Boolean).join(' · ')))));
    });
  }
}

function openLink(code) {
  const q = input({ type: 'search', placeholder: 'Find the item', 'aria-label': 'Find the item', autocomplete: 'off' });
  const list = el('div', { class: 'pt-pick' });
  const draw = () => {
    const s = q.value.trim().toLowerCase();
    const items = S.items.filter((i) => !s || [i.name, i.brand, i.size].join(' ').toLowerCase().includes(s))
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    list.replaceChildren(...(items.length ? items.map((it) => el('button', {
      type: 'button',
      onclick: async () => {
        try {
          await St.addBarcode(S.pid, S.me, it.id, code);
          toast(`Linked: scanning ${code} now finds ${it.name}.`);
          openFound({ text: code }, [{ ...it, barcodes: [...(it.barcodes || []), code] }]);
        } catch (e) { toast(`Couldn't link it: ${errText(e)}`); }
      },
    }, el('b', {}, it.name), el('span', { class: 'mutedt small' }, ` · ${[it.size, it.location].filter(Boolean).join(' · ')}`))) : [el('p', { class: 'mutedt' }, 'No items match.')]));
  };
  q.addEventListener('input', draw);
  draw();
  openSheet('Link this barcode', `Code ${code}`, [
    el('p', { class: 'small mutedt' }, 'Pick the item this barcode is on. Next time it\'s scanned, that item comes up.'),
    q, list,
    el('div', { class: 'pt-btns' }, btn('Back', () => openNewCode({ text: code }), 'ghost')),
  ]);
}

// ---------- an item: view and edit --------------------------------------------------

function openItem(item, prefill = {}) {
  const isNew = !item;
  const d = isNew
    ? { name: '', brand: '', size: '', location: S.filter && L.LOCATIONS.includes(S.filter) ? S.filter : 'Pantry', keepAtLeast: null,
      barcodes: [], lots: [{ qty: 1, expires: '' }], photo: '', notes: '', homemade: null, ...prefill }
    : JSON.parse(JSON.stringify({ ...item, createdAt: undefined, updatedAt: undefined }));
  if (!isNew) d.id = item.id;
  const ro = !canEdit();
  const msg = el('p', { class: 'pt-msg', role: 'status' });

  const name = input({ value: d.name, maxlength: '120', required: true, disabled: ro });
  const brand = input({ value: d.brand || '', maxlength: '60', disabled: ro });
  const size = sizeField(d.size || '', { disabled: ro });
  const locs = locationsInUse();
  if (d.location && !locs.includes(d.location)) locs.push(d.location);
  const where = select([...locs, ['__other', 'Somewhere else…']], d.location || 'Pantry');
  where.disabled = ro;
  const whereOther = input({ placeholder: 'e.g. Basement shelf', maxlength: '40', hidden: true });
  where.addEventListener('change', () => { whereOther.hidden = where.value !== '__other'; if (!whereOther.hidden) whereOther.focus(); refreshGroup(); });
  const keep = input({ type: 'number', min: '0', max: '999', inputmode: 'numeric', value: d.keepAtLeast ?? '', placeholder: 'none', disabled: ro });
  // Where it's bought: the shopping list groups and filters by it
  const buyAt = input({ value: d.buyAt || '', maxlength: '40', placeholder: 'e.g. Aldi, Costco', list: storeDatalist(), autocomplete: 'off', disabled: ro });

  // Grouping: a new item whose name matches something already in this pantry (a
  // different brand, say) is offered a group, so the list shows one combined line.
  // See logic.js "grouping by name".
  let groupChoice = true;
  let groupAnchor = null;
  const groupSlot = el('div', {});
  const curLoc = () => (where.value === '__other' ? whereOther.value.trim() : where.value) || 'Pantry';
  function refreshGroup() {
    if (!isNew || ro) return;
    const match = L.groupCandidates(S.items, { id: d.id, name: name.value.trim(), brand: brand.value.trim(), size: size.get(), location: curLoc(), barcodes: d.barcodes })[0] || null;
    groupAnchor = match;
    if (!match) { groupSlot.replaceChildren(); return; }
    groupSlot.replaceChildren(el('div', { class: 'pt-group-card' },
      el('small', {}, 'Similar item already in this pantry'),
      el('b', {}, `${match.name}${match.brand ? ' · ' + match.brand : ''} · ${L.totalQty(match)} ${match.size || ''} · ${match.location}`),
      el('div', { class: 'pt-two' },
        el('button', { type: 'button', class: 'chip', 'aria-pressed': String(groupChoice), onclick: () => { groupChoice = true; refreshGroup(); } }, 'Group together'),
        el('button', { type: 'button', class: 'chip', 'aria-pressed': String(!groupChoice), onclick: () => { groupChoice = false; refreshGroup(); } }, 'Keep separate')),
      el('p', { class: 'mutedt small' }, "Grouped items show as one line in the pantry list, with each brand's count broken out when you open it.")));
  }
  name.addEventListener('input', refreshGroup);
  brand.addEventListener('input', refreshGroup);
  refreshGroup();
  const notes = el('textarea', { class: 'field', rows: '2', maxlength: '500', disabled: ro });
  notes.value = d.notes || '';

  // count + lots
  const lotRows = el('div', { style: 'display:flex;flex-direction:column;gap:8px' });
  const drawLots = () => {
    lotRows.replaceChildren(...d.lots.map((l, i) => {
      const q = input({ type: 'number', min: '0', max: '9999', inputmode: 'numeric', value: l.qty, 'aria-label': 'How many', disabled: ro });
      const x = input({ type: 'date', value: l.expires || '', 'aria-label': 'Expires', disabled: ro });
      q.addEventListener('input', () => { l.qty = Math.max(0, parseInt(q.value, 10) || 0); });
      x.addEventListener('change', () => { l.expires = x.value; });
      return el('div', { class: 'pt-lot' }, q, x,
        ro ? el('span') : el('button', { type: 'button', class: 'pt-x', 'aria-label': 'Remove this line', onclick: () => { d.lots.splice(i, 1); drawLots(); } }, '✕'));
    }));
  };
  drawLots();

  // barcodes
  const codes = el('div', { class: 'pt-codes' });
  const drawCodes = () => codes.replaceChildren(...(d.barcodes.length ? d.barcodes.map((c, i) => el('span', { class: 'pt-code' }, c,
    ro ? null : el('button', { type: 'button', class: 'pt-x', 'aria-label': `Remove barcode ${c}`, onclick: () => { d.barcodes.splice(i, 1); drawCodes(); } }, '✕')))
    : [el('span', { class: 'mutedt small' }, 'No barcode yet.')]));
  drawCodes();
  const addCode = (c) => {
    c = L.cleanCode(c);
    if (!c) return;
    if (!d.barcodes.some((b) => L.codeKey(b) === L.codeKey(c))) d.barcodes.push(c);
    drawCodes();
    const other = L.findByCode(S.items, c).find((x) => x.id !== d.id);
    msg.textContent = other ? `Heads up: ${c} is also on ${other.name}.` : '';
  };
  const typed = input({ placeholder: 'Type a code', 'aria-label': 'Type a barcode', autocomplete: 'off', spellcheck: 'false' });
  typed.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCode(typed.value); typed.value = ''; } });

  const quick = (delta) => async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    const res = await applyDelta(item, delta);
    b.disabled = false;
    if (res && res.changed) {
      d.lots = delta < 0 ? L.useFromLots(d.lots, 1).lots : L.addToLots(d.lots, 1);
      drawLots();
      countB.textContent = String(res.total);
      msg.textContent = `${delta < 0 ? 'Used 1' : 'Added 1'}: ${res.total} on hand now.`;
    }
  };
  const countB = el('b', {}, String(L.totalQty(d)));

  const hm = d.homemade;
  const recipe = hm ? recipeFields(hm, ro) : null;
  const curHm = () => (hm ? { ...hm, ...recipe.get() } : hm);
  const body = [
    d.photo ? el('img', { class: 'pt-photo', src: d.photo, alt: '', referrerpolicy: 'no-referrer' }) : null,
    !isNew ? el('div', { class: 'pt-count' }, el('span', { class: 'mutedt' }, 'On hand'), countB) : null,
    !isNew && !ro ? el('div', { class: 'pt-two' }, btn('− Used 1', quick(-1), 'amber'), btn('+ Got 1', quick(1), 'primary')) : null,
    !isNew && !ro && L.totalQty(d) > 0 ? btn(`Move to another place…`, () => openMove(item), 'pt-move') : null,
    hm ? el('div', { class: 'pt-lots' },
      el('div', {}, el('b', {}, `Homemade · batch ${hm.batch}`), el('span', { class: 'mono' }, L.spacedCode(L.batchCode(hm.batch)))),
      el('div', {}, el('span', {}, hm.method || ''), el('span', {}, [hm.made && 'made ' + L.fmtMDY(hm.made), hm.useBy && 'use by ' + L.fmtMY(hm.useBy)].filter(Boolean).join(' · '))),
      hm.recipeUrl ? el('div', {}, el('a', { href: hm.recipeUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open the recipe ↗')) : null,
      el('div', {}, btn('Print labels', () => openLabels({ ...item, ...d, notes: notes.value.trim(), homemade: curHm() }), 'primary'))) : null,
    isNew ? groupSlot : null,
    field('Name', name),
    field('Brand', brand),
    size.node,
    el('div', { class: 'pt-two' }, field('Where', el('div', { style: 'display:flex;flex-direction:column;gap:6px' }, where, whereOther)), field('Keep at least', keep)),
    field('Where to buy', buyAt),
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'How many, by expiration date'), lotRows,
      ro ? null : btn('+ Another date', () => { d.lots.push({ qty: 1, expires: '' }); drawLots(); }, 'ghost')),
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'Barcodes'), codes,
      ro ? null : el('div', { class: 'pt-addrow' }, typed,
        window.GTScan ? btn('Scan', () => GTScan.open({ title: 'Scan this item\'s barcode', onCode: (r) => addCode(r.text) })) : null)),
    field(hm ? 'Notes (on the medium and large labels)' : 'Notes', notes),
    ...(recipe ? (ro ? [hm.directions ? el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'Directions'), el('p', { class: 'pt-dirs' }, hm.directions)) : null] : recipe.nodes) : []),
    msg,
    ro ? el('div', { class: 'pt-btns' }, btn('Close', closeSheet)) : el('div', { class: 'pt-btns' },
      btn(isNew ? 'Add to the pantry' : 'Save', save, 'primary'),
      btn('Cancel', closeSheet, 'ghost'),
      !isNew ? btn('Delete', del, 'danger') : null),
  ];

  async function save(e) {
    const b = e.currentTarget;
    d.name = name.value.trim();
    if (!d.name) { msg.textContent = 'Give it a name.'; msg.classList.add('bad'); name.focus(); return; }
    d.brand = brand.value.trim(); d.size = size.get(); d.notes = notes.value.trim();
    d.buyAt = buyAt.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (hm && !ro) {
      const r = recipe.get();
      d.homemade = { ...hm };
      delete d.homemade.recipeUrl; delete d.homemade.directions;
      if (r.recipeUrl) d.homemade.recipeUrl = r.recipeUrl;
      if (r.directions) d.homemade.directions = r.directions;
    }
    d.location = where.value === '__other' ? (whereOther.value.trim() || 'Pantry') : where.value;
    const k = parseInt(keep.value, 10);
    d.keepAtLeast = Number.isFinite(k) && k > 0 ? Math.min(k, 999) : null;
    d.lots = L.sortLots(d.lots);
    if (typed.value.trim()) { addCode(typed.value); typed.value = ''; }
    b.disabled = true;
    try {
      const newId = await St.saveItem(S.pid, S.me, d);
      if (isNew && groupChoice && groupAnchor) {
        try {
          await St.applyGroupUpdates(S.pid, S.me, L.planGroup(groupAnchor, newId));
          St.log(S.pid, S.me, `grouped ${d.name} with ${groupAnchor.name}${groupAnchor.brand ? ' (' + groupAnchor.brand + ')' : ''}`);
        } catch (e) { toast(`Added, but couldn't group it: ${errText(e)}`); }
      }
      St.log(S.pid, S.me, isNew ? `added ${d.name} (${L.totalQty(d)})` : `edited ${d.name}`);
      closeSheet();
      toast(isNew ? `Added ${d.name}.` : `Saved ${d.name}.`);
    } catch (err) {
      b.disabled = false;
      msg.textContent = `Couldn't save: ${errText(err)}`; msg.classList.add('bad');
    }
  }
  let confirmDel = false;
  async function del(e) {
    if (!confirmDel) { confirmDel = true; e.currentTarget.textContent = 'Tap again to delete'; return; }
    try {
      await St.deleteItem(S.pid, d.id);
      St.log(S.pid, S.me, `deleted ${d.name}`);
      closeSheet();
      toast(`Deleted ${d.name}.`);
    } catch (err) { msg.textContent = `Couldn't delete: ${errText(err)}`; msg.classList.add('bad'); }
  }

  openSheet(isNew ? 'Add an item' : d.name, isNew ? (d.barcodes[0] ? `Code ${d.barcodes[0]}` : 'Pantry') : d.location || '', body,
    { focus: isNew ? 'input' : '.pt-b' });
}

// ---------- a group: items with the same name, different brands --------------------------
// Grouped items show as one row in the list (logic.js groupedRows); opening it breaks the
// combined count down by brand. Each brand stays its own item doc with its own barcodes,
// lots and "keep at least" — grouping never merges them, and scanning a barcode always
// changes only the one brand it belongs to.

function openGroup(groupId) {
  let confirmUngroup = false;
  const render = () => {
    const members = S.items.filter((it) => it.groupId === groupId).sort((a, b) => (a.brand || '').localeCompare(b.brand || ''));
    if (members.length < 2) { closeSheet(); return; } // ungrouped elsewhere while this was open
    const total = members.reduce((s, m) => s + L.totalQty(m), 0);
    const today = L.todayKey();
    const rows = members.map((m) => {
      const exp = L.nextExpiry(m);
      return el('div', { class: 'pt-group-row' },
        el('button', { type: 'button', class: 'pt-row-main', onclick: () => openItem(m) },
          el('span', { class: 'pt-row-name' }, [m.brand, m.size].filter(Boolean).join(' · ') || m.name),
          el('span', { class: 'pt-row-sub' }, exp ? `exp ${L.fmtShort(exp, today)}` : (m.barcodes[0] ? `code ${m.barcodes[0]}` : m.location || '')),
        ),
        el('span', { class: 'pt-row-qty' }, el('b', {}, String(L.totalQty(m))), el('small', {}, 'on hand')));
    });
    async function ungroup() {
      if (!confirmUngroup) { confirmUngroup = true; render(); return; }
      try {
        await St.applyGroupUpdates(S.pid, S.me, L.planUngroup(S.items, groupId));
        St.log(S.pid, S.me, `ungrouped ${members[0].name}`);
        closeSheet();
        toast('Ungrouped. Each brand is its own line again.');
      } catch (e) { toast(`Couldn't ungroup: ${errText(e)}`); }
    }
    openSheet(members[0].name, `${members.length} brands · ${members[0].location || ''}`, [
      el('div', { class: 'pt-count' }, el('span', { class: 'mutedt' }, 'Total on hand'), el('b', {}, String(total))),
      el('p', { class: 'mutedt small' }, "Counted separately by brand. Scanning a barcode only changes that brand's count."),
      el('div', {}, ...rows),
      canEdit() ? el('div', { class: 'pt-btns' },
        btn('Add a brand to this group', () => openItem(null, { name: members[0].name, location: members[0].location })),
        btn(confirmUngroup ? 'Tap again to ungroup' : 'Ungroup brands', ungroup, 'ghost')) : null,
    ]);
  };
  render();
}

// ---------- moving things ---------------------------------------------------------------
// "Move…" on an item: how many (the soonest-expiring go first, keeping their dates) and
// where to. If the same thing is already kept there, they join up (logic.js planMove).

function placeChips(places, value, onPick) {
  const wrap = el('div', { class: 'pt-placechips', role: 'group', 'aria-label': 'Where' });
  const draw = () => wrap.replaceChildren(...places.map((p) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(p === value),
    onclick: () => { value = p; draw(); onPick(p); },
  }, p)));
  draw();
  return wrap;
}

function stepper(value, max, onChange, label) {
  const box = input({ type: 'number', min: '1', max: String(max), inputmode: 'numeric', value, 'aria-label': label, style: 'width:80px;text-align:center' });
  const set = (v) => { const n = Math.min(max, Math.max(1, Math.floor(Number(v) || 1))); box.value = String(n); onChange(n); };
  box.addEventListener('change', () => set(box.value));
  return el('div', { class: 'pt-stepper' },
    el('button', { type: 'button', class: 'pt-b', 'aria-label': 'One less', onclick: () => set(Number(box.value) - 1) }, '−'), box,
    el('button', { type: 'button', class: 'pt-b', 'aria-label': 'One more', onclick: () => set(Number(box.value) + 1) }, '+'));
}

function openMove(item) {
  const it = S.items.find((x) => x.id === item.id) || item;
  const total = L.totalQty(it);
  const places = locationsInUse().filter((p) => p !== it.location);
  let qty = total, to = places[0] || '';
  const other = input({ placeholder: 'Somewhere else, e.g. Garage shelf', maxlength: '40', 'aria-label': 'Somewhere else' });
  const plan = el('p', { class: 'pt-msg', role: 'status' });
  const draw = () => {
    const dest = other.value.trim() || to;
    if (!dest) { plan.textContent = 'Pick where it’s going.'; return; }
    const p = L.planMove(S.items, it, qty, dest);
    const moved = L.takeLots(it.lots, qty).taken;
    const dates = moved.filter((l) => l.expires).map((l) => `${l.qty} exp ${L.fmtShort(l.expires)}`).join(', ');
    plan.textContent = `${qty} of ${total} move${qty === 1 ? 's' : ''} to ${dest}`
      + (p.into ? `, joining the ${p.into} already there.` : p.create.length ? ' as a new entry there.' : '.')
      + (dates ? ` (${dates}.)` : '');
  };
  other.addEventListener('input', draw);
  const go = btn('Move', async (e) => {
    const dest = other.value.trim() || to;
    if (!dest) { plan.textContent = 'Pick where it’s going.'; return; }
    e.currentTarget.disabled = true;
    try {
      await St.applyMove(S.pid, S.me, L.planMove(S.items, it, qty, dest));
      St.log(S.pid, S.me, `moved ${qty} ${it.name}: ${it.location} → ${dest}`);
      closeSheet();
      toast(`Moved ${qty} ${it.name} to ${dest}.`);
    } catch (err) { e.currentTarget.disabled = false; plan.textContent = `Couldn't move it: ${errText(err)}`; }
  }, 'primary');
  openSheet(`Move ${it.name}`, `${total} in ${it.location || 'no place'}`, [
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'How many'),
      el('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
        stepper(qty, total, (n) => { qty = n; draw(); }, 'How many to move'),
        total > 1 ? el('span', { class: 'mutedt small' }, `of ${total}. The soonest-expiring go first.`) : null)),
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'To'),
      placeChips(places, to, (p) => { to = p; other.value = ''; draw(); }), other),
    plan,
    el('div', { class: 'pt-btns' }, go, btn('Cancel', () => openItem(it), 'ghost')),
  ], { focus: '.chip[aria-pressed="true"]' });
  draw();
}

// ---------- bulk scan in ------------------------------------------------------------------
// Pick a place (Pantry, Fridge, Basement…), scan everything going there one after another
// (the scanner stays open), then check the list and save it all at once (logic.js planBulk).
// Codes the pantry doesn't know are looked up in Open Food Facts and become new items.

let bulk = null; // { location, rows: [{ key, code, itemId, n, expires, name, brand, size, photo, looking }] }

function openBulkStart() {
  if (!canEdit()) { toast('Viewers can\'t change counts.'); return; }
  if (bulk && bulk.rows.length) { openBulkReview(); return; }
  let place = L.LOCATIONS.includes(S.filter) ? S.filter : (store.get('ptBulkPlace', 'Pantry'));
  const places = locationsInUse();
  if (!places.includes(place)) place = 'Pantry';
  openSheet('Bulk scan in', 'Scan a load of groceries or supplies in one go', [
    el('p', { class: 'small' }, 'Pick where it’s all going, then scan each thing (the scanner stays open). You’ll check the list before anything is saved.'),
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'Going into'), placeChips(places, place, (p) => { place = p; })),
    el('div', { class: 'pt-btns' },
      btn('Start scanning', () => { store.set('ptBulkPlace', place); bulk = { location: place, rows: [] }; closeSheet(); startBulk(); }, 'primary'),
      btn('Cancel', closeSheet, 'ghost')),
  ], { focus: '.pt-b.primary' });
}

function lookUpRow(row) {
  if (!L.isRetail(row.code) || row.looking) return;
  row.looking = true;
  lookupProduct(row.code).then((p) => {
    row.looking = false;
    row.looked = true;
    if (p && !row.name) Object.assign(row, { name: p.name || '', brand: p.brand || '', size: p.size || '', photo: p.photo || '' });
    // On the review list already: fill in just that name box (if it's still empty), so nobody's typing is interrupted.
    const box = bulkSheetOpen && document.querySelector(`[data-bulkkey="${CSS.escape(row.key)}"]`);
    if (box) { if (!box.value && row.name) box.value = row.name; box.placeholder = 'What is it?'; }
  });
}

function startBulk() {
  if (!window.GTScan || !bulk) return;
  GTScan.open({
    title: `Bulk scan into ${bulk.location}`,
    allowKeep: true,
    keep: true,
    onCode: (r) => {
      const hits = L.findByCode(S.items, r.text);
      const hit = hits.find((h) => h.location === bulk.location) || hits[0];
      const key = hit ? `i:${hit.id}` : `c:${L.codeKey(r.text)}`;
      let row = bulk.rows.find((x) => x.key === key);
      if (!row) {
        row = { key, code: L.cleanCode(r.text), itemId: hit ? hit.id : '', n: 0, expires: '', name: '', brand: '', size: '', photo: '' };
        bulk.rows.push(row);
        if (!hit) lookUpRow(row);
      }
      row.n += 1;
      return hit ? `${hit.name}: ${row.n} so far` : `New: ${row.code} (${row.n}). You’ll name it next.`;
    },
    // a scan with "Keep scanning" unticked arrives just after the screen closes
    onClose: () => setTimeout(openBulkReview, 0),
  });
}

let bulkSheetOpen = false;
function openBulkReview() {
  if (!bulk) return;
  bulk.rows = bulk.rows.filter((r) => r.n > 0);
  if (!bulk.rows.length) { bulk = null; return; }
  const total = bulk.rows.reduce((t, r) => t + r.n, 0);
  const msg = el('p', { class: 'pt-msg', role: 'status' });
  const where = select(locationsInUse(), bulk.location);
  where.setAttribute('aria-label', 'Going into');
  where.addEventListener('change', () => { bulk.location = where.value; openBulkReview(); });
  const lines = bulk.rows.map((r, i) => {
    const it = r.itemId && S.items.find((x) => x.id === r.itemId);
    const n = input({ type: 'number', min: '0', max: '999', inputmode: 'numeric', value: r.n, 'aria-label': 'How many', style: 'width:70px;text-align:center' });
    n.addEventListener('change', () => { r.n = Math.max(0, Math.min(999, Math.floor(Number(n.value) || 0))); });
    const date = input({ type: 'date', value: r.expires, 'aria-label': 'Expires (optional)' });
    date.addEventListener('change', () => { r.expires = date.value; });
    const x = el('button', { type: 'button', class: 'pt-x', 'aria-label': 'Remove this line', onclick: () => { bulk.rows.splice(i, 1); openBulkReview(); } }, '✕');
    let head;
    if (it) {
      const here = it.location === bulk.location ? it : S.items.find((y) => y.location === bulk.location && L.sameThing(y, it));
      head = el('div', {}, el('b', {}, it.name),
        el('div', { class: 'mutedt small' }, here ? `${L.totalQty(here)} in ${bulk.location} now` : `Kept in ${it.location}; starts a new entry in ${bulk.location}`));
    } else {
      const name = input({ value: r.name, placeholder: r.looking ? 'Looking it up…' : 'What is it?', maxlength: '120', 'aria-label': `Name for ${r.code}`, 'data-bulkname': String(i), 'data-bulkkey': r.key });
      name.addEventListener('input', () => { r.name = name.value; });
      head = el('div', {}, name, el('div', { class: 'mutedt small mono' }, `New · ${r.code}${r.brand || r.size ? ' · ' + [r.brand, r.size].filter(Boolean).join(' · ') : ''}`));
    }
    return el('div', { class: 'pt-bulkrow' + (it ? '' : ' new') }, head, el('div', { class: 'pt-bulkctl' }, n, date, x));
  });
  let sure = false;
  const save = btn(`Save all (${total})`, async (e) => {
    const missing = bulk.rows.findIndex((r) => !r.itemId && r.n > 0 && !r.name.trim());
    if (missing >= 0) {
      msg.textContent = 'Give each new thing a name (or remove that line).';
      const f = document.querySelector(`[data-bulkname="${missing}"]`); if (f) f.focus();
      return;
    }
    e.currentTarget.disabled = true;
    msg.textContent = 'Saving…';
    try {
      const into = bulk.location;
      const n = await St.applyBulk(S.pid, S.me, L.planBulk(S.items, bulk.rows, into));
      St.log(S.pid, S.me, `bulk scanned ${n} into ${into}`);
      bulk = null;
      bulkSheetOpen = false;
      closeSheet();
      toast(`Added ${n} to the ${into}.`);
    } catch (err) {
      e.currentTarget.disabled = false;
      msg.textContent = `Couldn't save it all: ${errText(err)}. Try Save all again.`;
    }
  }, 'primary');
  bulkSheetOpen = true;
  openSheet('Check the list', `${total} scanned · nothing is saved until Save all`, [
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'Going into'), where),
    el('div', { class: 'pt-bulk' }, ...lines),
    el('p', { class: 'mutedt small' }, 'Dates are optional: things with the same date are counted together.'),
    msg,
    el('div', { class: 'pt-btns' }, save,
      btn('Scan more', () => { bulkSheetOpen = false; closeSheet(); startBulk(); }),
      btn('Discard', (e) => {
        if (!sure) { sure = true; e.currentTarget.textContent = 'Tap again to discard'; return; }
        bulk = null; bulkSheetOpen = false; closeSheet(); toast('Bulk scan discarded.');
      }, 'ghost')),
  ], { focus: '.pt-b.primary', onClose: () => { bulkSheetOpen = false; } });
}

// ---------- homemade batches and labels -----------------------------------------------

/* Recipe link and typed directions for homemade batches (kept in item.homemade). */
const DIR_MAX = 4000;
function cleanUrl(v) {
  let u = String(v || '').trim();
  if (!u) return '';
  if (!/^[a-z]+:\/\//i.test(u)) u = 'https://' + u;
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href.slice(0, 500) : ''; } catch { return ''; }
}
function recipeFields(init = {}, ro = false) {
  const url = input({ type: 'url', inputmode: 'url', maxlength: '500', placeholder: 'Website or video, e.g. ballmasonjars.com/…', value: init.recipeUrl || '', disabled: ro });
  const dirs = el('textarea', { class: 'field', rows: '6', maxlength: String(DIR_MAX), disabled: ro,
    placeholder: '1. Wash and hull the berries.\n2. Crush, add pectin, boil hard 1 minute.\n3. Fill jars, 1/4 in headspace. Water bath 10 min.' });
  dirs.value = init.directions || '';
  return {
    url, dirs,
    nodes: [field('Recipe link (optional)', url), field('Directions (optional; on the large label, or print them on their own)', dirs)],
    get: () => ({ recipeUrl: cleanUrl(url.value), directions: dirs.value.replace(/\s+$/, '').slice(0, DIR_MAX) }),
  };
}

function openBatch(fromItem) {
  // from = an earlier batch to make again (Shopping → Homemade · make again); a click event otherwise
  const from = fromItem && fromItem.homemade ? fromItem : null;
  const today = L.todayKey();
  const methods = L.METHODS.map((m) => m.name);
  const lastMethod = from && methods.includes(from.homemade.method) ? from.homemade.method : store.get('ptMethod', 'Water bath');
  const name = input({ maxlength: '120', placeholder: 'Strawberry jam', value: from ? from.name : '' });
  const method = select(methods, methods.includes(lastMethod) ? lastMethod : 'Water bath');
  const qty = input({ type: 'number', min: '1', max: '999', inputmode: 'numeric', value: 12 });
  const size = sizeField(from && from.size ? from.size : '');
  const made = input({ type: 'date', value: today });
  const useBy = input({ type: 'date', value: L.useByFor(method.value, today, S.pantry.useBy) });
  let useByTouched = false;
  useBy.addEventListener('change', () => { useByTouched = true; });
  const suggest = () => { if (!useByTouched) useBy.value = L.useByFor(method.value, made.value || today, S.pantry.useBy); };
  method.addEventListener('change', suggest);
  made.addEventListener('change', suggest);
  const where = select(locationsInUse(), method.value === 'Frozen' ? 'Freezer' : 'Pantry');
  method.addEventListener('change', () => { if (method.value === 'Frozen') where.value = 'Freezer'; else if (method.value === 'Fermented') where.value = 'Fridge'; });
  const notes = el('textarea', { class: 'field', rows: '2', maxlength: '500', placeholder: 'Low sugar. Refrigerate after opening.' });
  const recipe = recipeFields();
  // Making the same thing again: bring over the recipe link and directions from the last batch of it.
  const filledFrom = el('p', { class: 'mutedt small', style: 'margin:-6px 0 0', hidden: true });
  name.addEventListener('change', () => {
    const n = name.value.trim().toLowerCase();
    if (!n || recipe.url.value.trim() || recipe.dirs.value.trim()) return;
    const prev = S.items.filter((i) => i.homemade && (i.name || '').trim().toLowerCase() === n && (i.homemade.recipeUrl || i.homemade.directions))
      .sort((a, b) => (b.homemade.batch || 0) - (a.homemade.batch || 0))[0];
    if (!prev) return;
    recipe.url.value = prev.homemade.recipeUrl || '';
    recipe.dirs.value = prev.homemade.directions || '';
    filledFrom.textContent = `Recipe and directions filled in from batch ${prev.homemade.batch}. Change them if this batch is different.`;
    filledFrom.hidden = false;
  });
  if (from) {
    // making it again: same place, and the recipe and directions from the last batch
    if (from.location && [...where.options].some((o) => o.value === from.location)) where.value = from.location;
    name.dispatchEvent(new Event('change'));
  }
  const msg = el('p', { class: 'pt-msg', role: 'status' });
  const next = (S.pantry.nextBatch || 0) + 1;

  const go = async (e) => {
    const b = e.currentTarget;
    const data = {
      name: name.value.trim(), method: method.value, qty: Math.max(1, Math.min(999, parseInt(qty.value, 10) || 1)),
      size: size.get(), made: made.value || today, useBy: useBy.value, location: where.value, notes: notes.value.trim(), ...recipe.get(),
    };
    if (!data.name) { msg.textContent = 'What is it?'; msg.classList.add('bad'); name.focus(); return; }
    b.disabled = true;
    try {
      store.set('ptMethod', data.method);
      const r = await St.addBatch(S.pid, S.me, data);
      St.log(S.pid, S.me, `made batch ${r.batch}: ${data.name} (${data.qty})`);
      openLabels({
        id: r.id, name: data.name, size: data.size, notes: data.notes, lots: [{ qty: data.qty, expires: data.useBy }],
        homemade: { batch: r.batch, method: data.method, made: data.made, useBy: data.useBy, recipeUrl: data.recipeUrl, directions: data.directions },
      }, `Saved batch ${r.batch}. Now the labels:`);
    } catch (err) {
      b.disabled = false;
      msg.textContent = `Couldn't save: ${errText(err)}`; msg.classList.add('bad');
    }
  };

  openSheet('New homemade batch', `Batch ${next} · code ${L.spacedCode(L.batchCode(next))}`, [
    field('What is it', name),
    field('How it was put up', method),
    field('Jars / bags / packs', qty),
    el('div', {}, size.node, el('p', { class: 'mutedt small', style: 'margin:4px 0 0' }, 'What\'s in each one: a weight or volume (8 oz), or a count for bags of things (12 pieces).')),
    el('div', { class: 'pt-two' }, field('Made', made), field('Use by', useBy)),
    el('p', { class: 'mutedt small', style: 'margin:-6px 0 0' }, 'Use by is suggested from how it was put up; change it if you like. Defaults are under Household.'),
    field('Where', where),
    field('Notes (on the medium and large labels)', notes),
    ...recipe.nodes,
    filledFrom,
    msg,
    el('div', { class: 'pt-btns' }, btn('Save + make labels', go, 'primary'), btn('Cancel', closeSheet, 'ghost')),
  ]);
}

function labelData(it) {
  const hm = it.homemade || {};
  return {
    name: it.name, method: hm.method || '', size: it.size || '', made: hm.made || '', useBy: hm.useBy || '',
    notes: it.notes || '', directions: hm.directions || '', household: S.pantry ? S.pantry.name : '', code: L.batchCode(hm.batch), batch: hm.batch,
  };
}

/**
 * A label with no pantry item behind it: just a header, optional section heading
 * (Directions or Ingredients), free body text and an optional footer note. No
 * barcode, no batch, nothing to save first — for a tool, a bin, or anything that
 * isn't a saved pantry item.
 */
function openQuickLabel() {
  let size = store.get('ptQuickSize', '40x30');
  if (!LABEL_SIZES[size]) size = '40x30';
  let headerStyle = store.get('ptQuickHeaderStyle', 'rule');
  let listStyle = store.get('ptQuickListStyle', 'plain');

  const header = input({ maxlength: '40', placeholder: 'e.g. Taco Seasoning' });
  const section = input({ maxlength: '30', placeholder: 'e.g. Directions or Ingredients' });
  const body = el('textarea', { class: 'field', rows: '6', maxlength: '800', placeholder: 'e.g.\n4 Tbsp Chili Powder\n2 Tbsp Cumin\n1 Tbsp Smoked Paprika\n1 tsp Salt\n1 tsp Oregano' });
  const footer = input({ maxlength: '60', placeholder: 'e.g. Batch 5 · made 11/20/26' });
  const sizes = el('div', { class: 'pt-sizes', role: 'group', 'aria-label': 'Label size' });
  const headerSeg = el('div', { class: 'pt-seg', role: 'group', 'aria-label': 'Header style' });
  const listSeg = el('div', { class: 'pt-seg', role: 'group', 'aria-label': 'List style' });
  const preview = el('div', { class: 'pt-preview' });
  const msg = el('p', { class: 'pt-msg', role: 'status' });
  const data = () => ({ header: header.value.trim(), section: section.value.trim(), body: body.value, listStyle, headerStyle, footer: footer.value.trim() });
  let canvas = null;

  const shareBtn = canShareImages() ? btn('Share…', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await shareImage(await labelBlob(canvas), quickLabelFileName(data())); } catch (err) { msg.textContent = `Couldn't share it: ${errText(err)}`; }
    b.disabled = false;
  }) : null;

  const draw = () => {
    canvas = renderQuickLabel(data(), size);
    canvas.style.width = Math.min(canvas.width * 2, 480) + 'px';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Label preview: ${header.value.trim() || 'Label'}`);
    preview.replaceChildren(canvas);
    sizes.replaceChildren(...Object.entries(LABEL_SIZES).map(([k, s]) => el('button', {
      type: 'button', 'aria-pressed': String(k === size), onclick: () => { size = k; store.set('ptQuickSize', k); draw(); },
    }, el('b', {}, s.name))));
    headerSeg.replaceChildren(...[['rule', 'Rule'], ['band', 'Band'], ['plain', 'Plain']].map(([k, lab]) => el('button', {
      type: 'button', 'aria-pressed': String(k === headerStyle), onclick: () => { headerStyle = k; store.set('ptQuickHeaderStyle', k); draw(); },
    }, lab)));
    listSeg.replaceChildren(...[['plain', 'Plain'], ['bullet', 'Bullets'], ['number', 'Numbered']].map(([k, lab]) => el('button', {
      type: 'button', 'aria-pressed': String(k === listStyle), onclick: () => { listStyle = k; store.set('ptQuickListStyle', k); draw(); },
    }, lab)));
  };
  [header, section, body, footer].forEach((f) => f.addEventListener('input', draw));

  openSheet('Quick label', 'No item needed — just type and print', [
    field('Header (big title)', header),
    field('Section label (optional)', section),
    field('Body text (one item per line)', body),
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'List style'), listSeg),
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'Header style'), headerSeg),
    field('Footer note (optional)', footer),
    el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'Label size'), sizes),
    preview,
    el('div', { class: 'pt-btns' },
      btn('Save to phone', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try {
          const name = quickLabelFileName(data());
          saveToPhone(await labelBlob(canvas), name);
          msg.textContent = `Saved ${name} to Downloads. In Katasymbol, start a new label at ${LABEL_SIZES[size].name}, add the saved image (its Image tool), and stretch it to fill.`;
        } catch (err) { msg.textContent = `Couldn't save the image: ${errText(err)}`; }
        b.disabled = false;
      }, 'primary'),
      shareBtn,
      btn('Done', closeSheet, 'ghost')),
    msg,
  ], { focus: 'input' });
  draw();
  fontsReady().then(() => { if (preview.isConnected) draw(); });
}

async function openLabels(it, intro = '') {
  const data = labelData(it);
  // Pick a size, then (where it applies) a checkbox: Title only on the two small sizes,
  // Directions only on 40 × 30 and 50 × 80 when the batch has directions. `size` is the
  // label actually drawn ('40x30', 'title40', 'directions40', …), worked out from the two.
  const OLD = { title30: ['30x20', 'title'], title40: ['40x30', 'title'], directions40: ['40x30', 'directions'], directions: ['50x80', 'directions'] };
  const saved = store.get('ptLabelSize', '40x30');
  let base = OLD[saved] ? OLD[saved][0] : LABEL_SIZES[saved] ? saved : '40x30';
  let kind = OLD[saved] ? OLD[saved][1] : store.get('ptLabelKind', 'full');
  const kindsFor = (b) => [
    ...(b === '30x20' || b === '40x30' ? [['title', 'Title only', 'just the name, for a jar to give away']] : []),
    ...(data.directions && (b === '40x30' || b === '50x80') ? [['directions', 'Directions only', 'just the directions']] : []),
  ];
  const keyFor = (b, k) => (k === 'title' ? (b === '30x20' ? 'title30' : 'title40') : k === 'directions' ? (b === '40x30' ? 'directions40' : 'directions') : b);
  let size = '40x30';
  const kinds = el('div', { class: 'pt-show', role: 'group', 'aria-label': 'Label type' });
  const isDir = () => !!DIRECTION_SIZES[size];
  const isTitle = () => !!TITLE_SIZES[size];
  const sizeName = () => { const z = DIRECTION_SIZES[size] || TITLE_SIZES[size]; return z ? `${z.w} × ${z.h} mm` : LABEL_SIZES[size].name; };
  const preview = el('div', { class: 'pt-preview' });
  const sizes = el('div', { class: 'pt-sizes', role: 'group', 'aria-label': 'Label size' });
  const msg = el('p', { class: 'pt-msg', role: 'status' });
  // Directions label only: show the batch number / made date in its footer (remembered on this phone).
  const show = { batch: true, made: true, ...store.get('ptDirShow', {}) };
  // …and how the directions are laid out: as written, bullets, or numbered (also remembered)
  let dirList = store.get('ptDirList', 'plain');
  const shown = () => ({ ...data, batch: show.batch ? data.batch : '', made: show.made ? data.made : '', listStyle: dirList });
  const dirListSeg = el('div', { class: 'pt-seg', role: 'group', 'aria-label': 'List style' });
  const dirListBox = el('div', { class: 'f' }, el('span', { class: 'field-label' }, 'Directions as'), dirListSeg,
    el('p', { class: 'mutedt small', style: 'margin:0' }, 'Bullets and Numbered make each line of the directions its own step.'));
  const toggles = el('div', { class: 'pt-show', role: 'group', 'aria-label': 'Show on label' },
    el('span', { class: 'mutedt small' }, 'Show on label'),
    ...[['batch', 'Batch number', data.batch], ['made', 'Made date', data.made]].filter((t) => t[2]).map(([k, lab]) => {
      const box = el('input', { type: 'checkbox', checked: show[k], onchange: () => { show[k] = box.checked; store.set('ptDirShow', { ...show }); draw(); } });
      return el('label', {}, box, lab);
    }));
  const copies = L.totalQty(it);
  const step2 = el('li', {});
  const step5 = el('li', {});
  let canvases = [];
  const shareBtn = canShareImages() ? btn('Share…', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await shareImage(await labelBlob(canvases[0]), labelFileName(data, size)); } catch (err) { msg.textContent = `Couldn't share it: ${errText(err)}`; }
    b.disabled = false;
  }) : null;
  const draw = () => {
    if (!kindsFor(base).some(([k]) => k === kind)) kind = 'full';
    size = keyFor(base, kind);
    kinds.hidden = !kindsFor(base).length;
    kinds.replaceChildren(...kindsFor(base).map(([k, lab, hint]) => {
      const box = el('input', { type: 'checkbox', checked: kind === k, onchange: () => {
        kind = box.checked ? k : 'full'; store.set('ptLabelKind', kind); draw();
      } });
      return el('label', {}, box, el('span', {}, el('b', {}, lab), el('span', { class: 'mutedt small' }, ` · ${hint}`)));
    }));
    step2.textContent = `In Katasymbol, start a new label and set it to ${sizeName()} (the size of the roll that's loaded).`;
    step5.textContent = isDir() ? 'Print as many as you need (one for the shelf or recipe binder, or one per jar).' : `Print ${copies > 0 ? copies : 'one per jar'}${copies > 0 ? (copies === 1 ? ' copy' : ' copies') : ''}.`;
    toggles.hidden = !isDir();
    dirListBox.hidden = !isDir();
    dirListSeg.replaceChildren(...[['plain', 'As written'], ['bullet', 'Bullets'], ['number', 'Numbered']].map(([k, lab]) => el('button', {
      type: 'button', 'aria-pressed': String(k === dirList), onclick: () => { dirList = k; store.set('ptDirList', k); draw(); },
    }, lab)));
    canvases = isDir() ? renderDirections(shown(), size) : isTitle() ? [renderTitle(data, size)] : [renderLabel(data, size)];
    canvases.forEach((c, i) => {
      c.style.width = Math.min(c.width * 2, 480) + 'px';
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', isDir()
        ? `Directions label${canvases.length > 1 ? ` ${i + 1} of ${canvases.length}` : ''}: ${data.name}`
        : isTitle() ? `Title label preview, ${sizeName()}: ${data.name}`
        : `Label preview, ${sizeName()}: ${data.name}, barcode ${L.spacedCode(data.code)}`);
    });
    preview.replaceChildren(canvases.length > 1
      ? el('div', { class: 'pt-pages' }, el('p', { class: 'mutedt small', style: 'margin:0' }, `The directions take ${canvases.length} labels. Save to phone saves all ${canvases.length}; print one of each.`), ...canvases)
      : canvases[0]);
    if (shareBtn) shareBtn.hidden = canvases.length > 1;
    sizes.replaceChildren(...Object.entries(LABEL_SIZES).map(([k, z]) => el('button', {
      type: 'button', 'aria-pressed': String(k === base), onclick: () => { base = k; store.set('ptLabelSize', k); draw(); },
    }, el('b', {}, z.name), el('span', {}, k === base && kind !== 'full' ? (kind === 'title' ? 'Title only' : 'Directions only') : z.hint))));
  };
  openSheet(`Labels: ${data.name}`, `Batch ${data.batch} · ${L.spacedCode(data.code)}`, [
    intro ? el('p', { class: 'pt-msg' }, intro) : null,
    sizes, kinds, dirListBox, toggles, preview,
    el('div', { class: 'pt-btns' },
      btn('Save to phone', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try {
          const names = [];
          for (let i = 0; i < canvases.length; i++) {
            const name = labelFileName(data, size, i, canvases.length);
            saveToPhone(await labelBlob(canvases[i]), name);
            names.push(name);
            if (i < canvases.length - 1) await new Promise((r) => setTimeout(r, 600)); // one download at a time
          }
          msg.textContent = names.length > 1
            ? `Saved ${names.length} images to Downloads (${names.join(', ')}). If the phone asks, allow more than one download. Add each to a ${sizeName()} label in Katasymbol (steps below).`
            : `Saved ${names[0]} to Downloads. Now add it to a ${sizeName()} label in Katasymbol (steps below).`;
        } catch (err) { msg.textContent = `Couldn't save the image: ${errText(err)}`; }
        b.disabled = false;
      }, 'primary'),
      shareBtn,
      btn('Done', closeSheet, 'ghost')),
    msg,
    el('ol', { class: 'pt-steps' },
      el('li', {}, 'Tap Save to phone. The image goes to Downloads (in the Gallery too, under Download).'),
      step2,
      el('li', {}, 'Add a picture to the label (its Image tool) and pick the saved label from Downloads.'),
      el('li', {}, 'Stretch it to fill the whole label; turn off any photo or dither effect.'),
      step5),
    el('p', { class: 'mutedt small', style: 'margin:0' }, 'Sharing the image straight to Katasymbol opens it as a full-page picture print instead of a label, so add it to a label as above. Tip: save the finished label as a template in Katasymbol, then just swap the image next time.'),
  ], { focus: '.pt-b' });
  draw();
  await fontsReady();
  if (preview.isConnected) draw();
}

// ---------- Recipes tab ---------------------------------------------------------------
// Saved recipes, checked against what's in the pantry right now (recipes.js): ready to
// make first, then the ones missing a thing or two. Import from a link (the recipeLink
// function reads the site's recipe card) or by pasting the text. Each ingredient is
// matched to a pantry item; a match fixed once is remembered for later recipes.

const RECIPE_FILTERS = ['All', 'Ready', 'Uses expiring', 'Homemade'];

function renderRecipes() {
  if (!S.pantry || !T.recipeList) return;
  T.importBtn.hidden = !canEdit();
  const today = L.todayKey();
  const q = S.recipeSearch.trim().toLowerCase();
  let ranked = R.rankRecipes(S.recipes, S.items, today)
    .filter((x) => !q || String(x.recipe.name || '').toLowerCase().includes(q)
      || (x.recipe.ingredients || []).some((i) => String(i.name || '').toLowerCase().includes(q)));
  const f = S.recipeFilter;
  ranked = ranked.filter((x) => f === 'All' || (f === 'Ready' && x.check.ready) || (f === 'Uses expiring' && x.check.usesExpiring) || (f === 'Homemade' && x.check.usesHomemade));
  T.recipeChips.replaceChildren(...RECIPE_FILTERS.map((c) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(f === c), onclick: () => { S.recipeFilter = c; renderRecipes(); },
  }, c)));
  if (!S.recipes.length) {
    T.recipeList.replaceChildren(el('div', { class: 'pt-note' },
      el('b', {}, 'No recipes yet'),
      el('span', {}, 'Import a recipe from a link, a photo of a recipe card, or paste one in. The pantry checks every recipe against what you have and lists the ones you can make right now.'),
      canEdit() ? btn('+ Import a recipe', openImport, 'primary') : null));
    return;
  }
  const row = ({ recipe, check }) => {
    const miss = check.missing.length;
    let note, cls = '';
    if (!miss) {
      const exp = check.rows.find((r) => r.items.some((it) => ['soon', 'expired'].includes(L.expiryStatus(L.nextExpiry(it), today))));
      note = exp ? `uses ${exp.items[0].name}, expiring` : check.usesHomemade ? 'uses something homemade' : 'everything is in the pantry';
      cls = exp ? 'warn' : 'ok';
    } else {
      note = 'missing ' + check.missing.slice(0, 2).map((r) => (r.status === 'short' ? `${r.shortText || r.short} ${r.items[0]?.name || r.ing.name}` : r.ing.name)).join(', ') + (miss > 2 ? ` +${miss - 2}` : '');
      cls = 'miss';
    }
    return el('button', { type: 'button', class: 'pt-row', onclick: () => openRecipe(recipe.id) },
      el('span', { class: 'pt-row-main' }, el('span', { class: 'pt-row-name' }, recipe.name),
        el('span', { class: 'pt-row-sub pt-rnote ' + cls }, note)),
      el('span', { class: 'pt-row-qty' + (miss ? ' pt-rpart' : ' pt-rfull') }, el('b', {}, `${check.have}/${check.total}`), el('small', {}, 'have')));
  };
  const ready = ranked.filter((x) => x.check.ready);
  const close = ranked.filter((x) => !x.check.ready && x.check.missing.length <= 2);
  const more = ranked.filter((x) => x.check.missing.length > 2);
  const out = [];
  if (ready.length) out.push(el('h2', { class: 'pt-h2 ok' }, `Ready to make · ${ready.length}`), ...ready.map(row));
  if (close.length) out.push(el('h2', { class: 'pt-h2 low' }, `Missing 1–2 things · ${close.length}`), ...close.map(row));
  if (more.length) out.push(el('h2', { class: 'pt-h2' }, `Missing more · ${more.length}`), ...more.map(row));
  if (!out.length) out.push(el('p', { class: 'pt-empty' }, q ? 'No recipes match that search.' : 'No recipes match that filter.'));
  T.recipeList.replaceChildren(...out);
}

/** Step 1: where the recipe comes from: a link, a photo of the card, pasted text, or typed in line by line. */
function openImport(start = 'link') {
  let mode = start;
  let fromPhoto = false;
  const photos = [];
  const url = input({ type: 'url', inputmode: 'url', placeholder: 'https://…', 'aria-label': 'Recipe page link', autocomplete: 'off' });
  const text = el('textarea', { class: 'field', rows: '10', maxlength: '20000', 'aria-label': 'Recipe text',
    placeholder: 'Paste the recipe: its name, the ingredients (one per line), then the steps.' });
  const msg = el('p', { class: 'mutedt small', role: 'status' });
  const go = btn('Read the recipe', read, 'primary');
  const tabs = el('div', { class: 'pt-seg', role: 'group', 'aria-label': 'Import from' });
  const linkBox = el('div', { class: 'f' }, field('Recipe page link', url),
    el('p', { class: 'mutedt small' }, 'Most recipe sites work. If one doesn’t, copy the recipe and use Paste text.'));
  const textBox = field('Recipe text', text);
  const typeBox = el('p', { class: 'mutedt small' }, 'Type the name, then each ingredient on its own line: press Enter or + Add an ingredient for the next one. Steps go at the bottom.');

  // Photo: take one or pick from the phone's photos; up to 3 (front and back of a card)
  const pick = (capture) => {
    const f = el('input', { type: 'file', accept: 'image/*', capture: capture ? 'environment' : false, multiple: capture ? false : true, hidden: true });
    f.addEventListener('change', () => {
      for (const file of f.files) if (photos.length < 3) photos.push({ file, url: URL.createObjectURL(file) });
      if (f.files.length && photos.length >= 3) msg.textContent = 'That’s 3 photos, the most at once.';
      f.remove(); draw();
    });
    document.body.append(f);
    f.click();
  };
  const thumbs = el('div', { class: 'pt-rthumbs' });
  const takeBtn = btn('Take a photo', () => pick(true));
  const chooseBtn = btn('Choose from photos', () => pick(false));
  const photoBox = el('div', { class: 'f' },
    el('p', { class: 'mutedt small' }, 'A recipe card or cookbook page, flat, in good light, filling the photo. Handwriting works too. Add the back of a card as a second photo.'),
    el('div', { class: 'pt-btns' }, takeBtn, chooseBtn), thumbs);

  const draw = () => {
    tabs.replaceChildren(...[['link', 'Link'], ['photo', 'Photo'], ['text', 'Paste'], ['type', 'Type it']].map(([k, t]) => el('button', {
      type: 'button', 'aria-pressed': String(mode === k), onclick: () => { mode = k; msg.textContent = ''; draw(); },
    }, t)));
    linkBox.hidden = mode !== 'link';
    photoBox.hidden = mode !== 'photo';
    textBox.hidden = mode !== 'text';
    typeBox.hidden = mode !== 'type';
    thumbs.replaceChildren(...photos.map((p, i) => el('div', { class: 'pt-rthumb' },
      el('img', { src: p.url, alt: `Recipe photo ${i + 1}` }),
      el('button', { type: 'button', class: 'pt-x', 'aria-label': `Remove photo ${i + 1}`, onclick: () => { URL.revokeObjectURL(p.url); photos.splice(i, 1); draw(); } }, '✕'))));
    takeBtn.disabled = chooseBtn.disabled = photos.length >= 3;
    go.disabled = false;
    go.textContent = mode === 'type' ? 'Start typing' : mode === 'link' ? 'Read the recipe' : mode === 'photo' ? (photos.length > 1 ? `Read ${photos.length} photos` : 'Read the photo') : 'Split it up';
  };
  async function read() {
    msg.textContent = '';
    if (mode === 'type') { openReview({ name: '', serves: 0, time: '', url: '', source: 'text', typed: true, lines: [''], steps: [] }); return; }
    if (mode === 'text') {
      const p = R.splitPasted(text.value);
      if (!p.ingredients.length) { msg.textContent = 'Couldn’t find ingredients. Put each on its own line, starting with the amount, or add a line that says Ingredients.'; return; }
      openReview({ name: p.name, serves: 0, time: '', url: '', source: fromPhoto ? 'photo' : 'text', lines: p.ingredients, steps: p.steps });
      return;
    }
    if (mode === 'photo' && !photos.length) { msg.textContent = 'Take or choose a photo first.'; return; }
    if (mode === 'link' && !url.value.trim()) { msg.textContent = 'Paste a link first.'; return; }
    if (St.isOffline()) { msg.textContent = 'This needs a connection. Try again when you have signal, or type the recipe in.'; return; }
    go.disabled = true; go.textContent = 'Reading…';
    try {
      if (mode === 'photo') {
        text.value = await St.readRecipePhotos(S.pid, photos.map((p) => p.file));
        fromPhoto = true;
        mode = 'text';
        draw();
        msg.textContent = 'Here’s what it read. Fix anything it got wrong (amounts especially), then tap Split it up.';
        text.focus();
        return;
      }
      const r = await St.readRecipeLink(url.value.trim());
      openReview({ name: r.name, serves: r.serves, time: r.time, url: r.url, source: 'link', lines: r.ingredients, steps: r.steps });
    } catch (e) {
      msg.textContent = (e && e.message) || 'Couldn’t read that.';
      draw();
    }
  }
  draw();
  openSheet('Import a recipe', 'Recipes', [tabs, linkBox, photoBox, textBox, typeBox, msg, el('div', { class: 'pt-btns' }, go)],
    { focus: mode === 'photo' ? '.pt-seg button' : 'input' });
}

/** The things an ingredient can be matched to: not in pantry, always on hand, or an item/group. */
function matchOptions() {
  const opts = [['none', 'Not in the pantry'], ['staple', 'Always on hand (salt, water…)']];
  const rows = L.groupedRows([...S.items].sort((a, b) => (a.name || '').localeCompare(b.name || '')));
  for (const r of rows) {
    if (r.kind === 'group') opts.push([`group:${r.groupId}`, `${r.name} (${r.members.length} brands)`]);
    else opts.push([`item:${r.item.id}`, [r.item.name, r.item.brand].filter(Boolean).join(' · ')]);
  }
  return opts;
}
const matchValue = (m) => (!m || m.kind === 'none' ? 'none' : m.kind === 'staple' ? 'staple' : `${m.kind}:${m.id}`);
const matchFrom = (v) => (v === 'none' || v === 'staple' ? { kind: v } : { kind: v.split(':')[0], id: v.slice(v.indexOf(':') + 1) });

/**
 * Step 2 (and Edit recipe): check the name, servings, each ingredient line and what it
 * matched, and the steps; then save. Editing a line rereads its amount and, unless a
 * match was picked by hand here, matches it again.
 */
function openReview(draft, existing = null) {
  const remembered = R.rememberedMatches(S.recipes);
  const fresh = (line) => { const p = R.parseIngredient(line); return { ...p, match: R.matchIngredient(p.name, S.items, remembered) }; };
  const ings = existing ? existing.ingredients.map((i) => ({ ...i })) : draft.lines.map(fresh);
  const src = existing || draft;
  const name = input({ value: src.name || '', maxlength: '120', 'aria-label': 'Recipe name', placeholder: 'Recipe name' });
  const serves = input({ type: 'number', inputmode: 'numeric', min: '0', max: '100', value: src.serves ? String(src.serves) : '', 'aria-label': 'Serves', placeholder: '4' });
  const time = input({ value: src.time || '', maxlength: '40', 'aria-label': 'Time', placeholder: '45 min' });
  const steps = el('textarea', { class: 'field', rows: '6', maxlength: '30000', 'aria-label': 'Steps, one per line', placeholder: 'One step per line' });
  steps.value = (src.steps || []).join('\n');
  const opts = matchOptions();
  const count = el('span', { class: 'pt-rcount' });
  const list = el('div', {});
  const tally = () => { const n = ings.filter((i) => i.match.kind !== 'none').length; count.textContent = `${n} of ${ings.length} matched`; };

  const rowFor = (ing) => {
    const line = input({ value: ing.line, maxlength: '200', 'aria-label': 'Ingredient', placeholder: 'e.g. 1 1/2 tsp salt', class: 'field pt-rline', enterkeyhint: 'next', autocomplete: 'off' });
    const s = select(opts, matchValue(ing.match));
    s.setAttribute('aria-label', `Pantry match for ${ing.line || 'this ingredient'}`);
    if (s.value !== matchValue(ing.match)) ing.match = matchFrom(s.value); // its item was deleted
    const dot = el('span', { class: 'pt-rdot', 'aria-hidden': 'true' });
    const paint = () => { dot.className = 'pt-rdot ' + (ing.match.kind === 'none' ? 'no' : 'ok'); };
    s.addEventListener('change', () => { ing.match = matchFrom(s.value); ing.picked = true; paint(); tally(); });
    line.addEventListener('change', () => {
      const p = R.parseIngredient(line.value);
      const renamed = R.matchKey(p.name) !== R.matchKey(ing.name);
      Object.assign(ing, { line: p.line, qty: p.qty, unit: p.unit, name: p.name });
      line.value = p.line;
      if (renamed && !ing.picked) { ing.match = R.matchIngredient(p.name, S.items, remembered); s.value = matchValue(ing.match); }
      s.setAttribute('aria-label', `Pantry match for ${p.line}`);
      paint(); tally();
    });
    line.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      line.dispatchEvent(new Event('change'));
      const i = ings.indexOf(ing);
      if (i === ings.length - 1) { if (line.value.trim()) addLine(); }
      else { const next = list.querySelectorAll('.pt-rline')[i + 1]; if (next) next.focus(); }
    });
    const del = el('button', { type: 'button', class: 'pt-x', 'aria-label': `Remove ${ing.line || 'this ingredient'}`, onclick: () => {
      ings.splice(ings.indexOf(ing), 1); draw();
    } }, '✕');
    paint();
    return el('div', { class: 'pt-ring' }, el('div', { class: 'pt-ring-top' }, dot, line, del), s);
  };
  const draw = () => { list.replaceChildren(...ings.map(rowFor)); tally(); };
  const addLine = () => {
    ings.push({ line: '', qty: null, unit: '', name: '', match: { kind: 'none' } });
    draw();
    const all = list.querySelectorAll('.pt-rline');
    if (all.length) all[all.length - 1].focus();
  };
  const addBtn = btn('+ Add an ingredient', addLine);
  draw();

  const save = btn(existing ? 'Save changes' : 'Save recipe', async () => {
    const keep = ings.filter((i) => i.line.trim());
    if (!keep.length) { toast('Add at least one ingredient.'); return; }
    save.disabled = true;
    const stepList = steps.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const data = { name: name.value, ingredients: keep, serves: Number(serves.value) || 0, steps: stepList, url: src.url, time: time.value.trim() };
    try {
      const id = await St.saveRecipe(S.pid, S.me, { ...data, id: existing && existing.id, serves: serves.value, source: src.source });
      if (!existing) St.log(S.pid, S.me, `added the recipe ${name.value.trim().slice(0, 80) || 'Untitled recipe'}`);
      openRecipe(id, null, data);
    } catch (e) { save.disabled = false; toast(`Couldn't save: ${errText(e)}`); }
  }, 'primary');
  const title = existing ? 'Edit recipe' : src.typed ? 'Type a recipe' : 'Check the recipe';
  const sub = src.url ? new URL(src.url).hostname.replace(/^www\./, '') : src.source === 'photo' ? 'From a photo' : src.typed ? 'Recipes' : 'Pasted recipe';
  openSheet(title, sub, [
    field('Name', name),
    el('div', { class: 'pt-two' }, field('Serves', serves), field('Time', time)),
    el('div', { class: 'pt-rhead' }, el('h2', { class: 'pt-h2', style: 'margin:0' }, 'Ingredients'), count),
    el('p', { class: 'mutedt small' }, 'Fix any line that was read wrong, and any pantry match that’s off. Matches are remembered for the next recipe.'),
    list,
    el('div', { class: 'pt-btns' }, addBtn),
    el('h2', { class: 'pt-h2' }, 'Steps'),
    steps,
    el('div', { class: 'pt-btns', style: 'margin-top:14px' }, save),
  ], { focus: 'input' });
}

/** A recipe: servings, what we have and what's missing, and the steps. */
function openRecipe(id, servesNow = null, fallback = null) {
  const recipe = S.recipes.find((r) => r.id === id) || (fallback && { id, ...fallback });
  if (!recipe) { closeSheet(); return; }
  let serves = servesNow || Number(recipe.serves) || 0;
  let confirmDelete = false;
  const render = () => {
    const r = S.recipes.find((x) => x.id === id) || recipe;
    const check = R.checkRecipe(r, S.items, serves);
    const rows = check.rows.map((row) => {
      const mark = row.status === 'have' || row.status === 'staple' ? '✓' : '!';
      const sub = row.status === 'staple' ? 'always on hand'
        : row.status === 'missing' ? (row.items.length ? `${R.matchLabel(row.match, S.items)} · none left` : 'not in pantry')
        : row.size && row.status === 'short' ? `${R.matchLabel(row.match, S.items)} · have ${row.haveText}, short ${row.shortText}`
        : row.size ? `${R.matchLabel(row.match, S.items)} · ${row.haveText} on hand, needs ${row.wantText}`
        : row.status === 'short' ? `${R.matchLabel(row.match, S.items)} · have ${row.onHand}, short ${row.short}`
        : `${R.matchLabel(row.match, S.items)} · ${row.onHand} on hand`;
      return el('div', { class: 'pt-rrow' },
        el('span', { class: 'pt-rmark ' + (mark === '✓' ? 'ok' : 'no'), 'aria-hidden': 'true' }, mark),
        el('span', { class: 'pt-row-main' }, el('span', {}, R.scaledLine(row.ing, check.factor)),
          el('span', { class: 'pt-row-sub' + (mark === '✓' ? '' : ' pt-rnote miss') }, sub)));
    });
    const missing = R.missingNames(check, [...S.shopping.filter((x) => !x.done).map((x) => x.name), ...L.lowItems(S.items).map((x) => x.name)]);
    const steps = (r.steps || []).length ? el('details', { class: 'pt-rsteps' }, el('summary', {}, `Steps (${r.steps.length})`),
      el('ol', {}, ...r.steps.map((s) => el('li', {}, s)))) : null;
    const status = check.ready ? 'Ready to make' : `Missing ${check.missing.length} · have ${check.have} of ${check.total}`;
    async function del() {
      if (!confirmDelete) { confirmDelete = true; render(); return; }
      try { await St.deleteRecipe(S.pid, id); St.log(S.pid, S.me, `deleted the recipe ${r.name}`); closeSheet(); toast('Recipe deleted.'); }
      catch (e) { toast(`Couldn't delete: ${errText(e)}`); }
    }
    openSheet(r.name, status, [
      el('div', { class: 'pt-count' }, el('span', { class: 'mutedt' }, 'Servings' + (r.time ? ` · ${r.time}` : '')),
        stepper(serves || 1, 100, (n) => { serves = n; render(); }, 'Servings')),
      ...(r.serves ? [] : [el('p', { class: 'mutedt small' }, 'This recipe doesn’t say how many it serves, so amounts don’t scale. Edit it to add that.')]),
      el('div', {}, ...rows),
      steps,
      r.url ? el('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer', class: 'small' }, 'Open the full recipe page') : null,
      el('div', { class: 'pt-btns' },
        missing.length ? btn(`Add ${missing.length} missing to shopping list`, async () => {
          try { for (const n of missing) await St.addShopping(S.pid, S.me, n); toast(`Added ${missing.length} to the shopping list.`); render(); }
          catch (e) { toast(`Couldn't add: ${errText(e)}`); }
        }, 'pt-amber-line') : null,
        canEdit() ? btn('We cooked it · use from pantry', () => openCooked(id, serves), 'primary') : null,
        btn('QR label for the recipe card', () => openRecipeQr(r)),
        canEdit() ? btn('Edit recipe', () => openReview(null, r)) : null,
        canEdit() ? btn(confirmDelete ? 'Tap again to delete' : 'Delete recipe', del, 'ghost') : null),
    ], { focus: '.pt-x' });
  };
  render();
}

/** A 30 × 20 mm label with the recipe's QR, to stick on the paper recipe card. */
function openRecipeQr(r) {
  const link = R.recipeLink(r.id);
  const msg = el('p', { class: 'pt-msg', role: 'status' });
  const preview = el('div', { class: 'pt-preview' });
  let canvas = null;
  const draw = () => {
    canvas = renderRecipeLabel({ name: r.name, link });
    canvas.style.width = Math.min(canvas.width * 2, 480) + 'px';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Label preview: QR code for ${r.name}`);
    preview.replaceChildren(canvas);
  };
  const file = recipeLabelFileName(r.name);
  openSheet('Recipe card label', `${r.name} · 30 × 20 mm`, [
    el('p', { class: 'mutedt small' }, 'Stick this on the paper recipe card. Scanning it (with Pantry’s Scan button or the phone’s camera) opens this recipe and shows what you have and what’s missing.'),
    preview,
    el('div', { class: 'pt-btns' },
      btn('Save to phone', async (e) => {
        const b = e.currentTarget; b.disabled = true;
        try {
          saveToPhone(await labelBlob(canvas), file);
          msg.textContent = `Saved ${file} to Downloads. In Katasymbol, start a new 30 × 20 mm label, add the saved image (its Image tool), and stretch it to fill.`;
        } catch (err) { msg.textContent = `Couldn't save the image: ${errText(err)}`; }
        b.disabled = false;
      }, 'primary'),
      canShareImages() ? btn('Share…', async (e) => {
        const b = e.currentTarget; b.disabled = true;
        try { await shareImage(await labelBlob(canvas), file); } catch (err) { msg.textContent = `Couldn't share it: ${errText(err)}`; }
        b.disabled = false;
      }) : null,
      btn('Back to the recipe', () => openRecipe(r.id), 'ghost')),
    msg,
  ], { focus: '.pt-x' });
  draw();
  fontsReady().then(() => { if (preview.isConnected) draw(); });
}

/** "We cooked it": tick what to take out, then take it (sooner-expiring first), with Undo. */
function openCooked(id, serves) {
  const r = S.recipes.find((x) => x.id === id);
  if (!r) return;
  const check = R.checkRecipe(r, S.items, serves);
  const off = new Set();
  const usedUp = [];
  const measured = check.rows.map((row, i) => ({ row, i }))
    .filter(({ row }) => row.items.length && row.onHand > 0 && (row.ing.qty == null || R.isMeasured(row.ing.unit)));
  const render = () => {
    const plan = R.planCooked(check, usedUp).filter((p) => !off.has(p.itemId));
    const allPlan = R.planCooked(check, usedUp);
    const rows = allPlan.map((p) => {
      const it = S.items.find((x) => x.id === p.itemId);
      const box = el('input', { type: 'checkbox', checked: !off.has(p.itemId) });
      box.addEventListener('change', () => { if (box.checked) off.delete(p.itemId); else off.add(p.itemId); render(); });
      const left = (it ? L.totalQty(it) : 0) - p.n;
      return el('label', { class: 'pt-check' }, box,
        el('span', { class: 'pt-row-main' }, el('span', { class: 'pt-row-name' }, [p.name, it && it.brand].filter(Boolean).join(' · ')),
          el('span', { class: 'pt-row-sub' }, `${it ? L.totalQty(it) : 0} → ${Math.max(0, left)}${left <= 0 ? ' · used up' : ''}`)),
        el('span', { class: 'pt-buy' }, `−${p.n}`));
    });
    const lasts = measured.map(({ row, i }) => {
      const box = el('input', { type: 'checkbox', checked: usedUp.includes(i) });
      box.addEventListener('change', () => { const k = usedUp.indexOf(i); if (box.checked && k < 0) usedUp.push(i); if (!box.checked && k >= 0) usedUp.splice(k, 1); render(); });
      return el('label', { class: 'pt-check small' }, box, el('span', { class: 'pt-row-main' },
        el('span', {}, `Used the last of the ${row.items[0].name.toLowerCase()}`)));
    });
    const go = btn(plan.length ? `Use ${plan.length} from pantry` : 'Nothing to take out', async () => {
      go.disabled = true;
      const done = [];
      try {
        for (const p of plan) { await St.changeQty(S.pid, S.me, p.itemId, -p.n); done.push(p); }
        St.log(S.pid, S.me, `cooked ${r.name}: ` + done.map((p) => `−${p.n} ${p.name}`).join(', '));
        openCookedDone(r, done);
      } catch (e) {
        toast(`Stopped partway: ${errText(e)}`);
        if (done.length) openCookedDone(r, done);
      }
    }, 'primary', { disabled: !plan.length });
    openSheet('We cooked it', `${r.name}${serves ? ` · serves ${serves}` : ''}`, [
      el('p', { class: 'mutedt small' }, 'Take these out of the pantry? Counted things (eggs, cans, tubs) come out, the ones that expire first. When the recipe gives an amount (29 oz, 2 cups) and the cans have a size, enough cans to cover it come out (8 oz = 1 cup).'),
      ...(rows.length ? rows : [el('p', { class: 'pt-empty' }, 'Nothing counted to take out.')]),
      ...(lasts.length ? [el('h2', { class: 'pt-h2' }, 'Measured things'),
        el('p', { class: 'mutedt small' }, 'Flour, sugar and the like stay as they are, unless they ran out.'), ...lasts] : []),
      el('div', { class: 'pt-btns' }, go, btn('Cancel', () => openRecipe(id, serves), 'ghost')),
    ], { focus: '.pt-x' });
  };
  render();
}

function openCookedDone(r, done) {
  const undo = btn('Undo', async () => {
    undo.disabled = true;
    try {
      for (const p of done) for (const lot of p.lots) await St.changeQty(S.pid, S.me, p.itemId, lot.qty, lot.expires);
      St.log(S.pid, S.me, `undid cooking ${r.name}`);
      closeSheet();
      toast('Put back.');
    } catch (e) { undo.disabled = false; toast(`Couldn't undo: ${errText(e)}`); }
  }, 'ghost');
  openSheet('Done', r.name, [
    el('p', {}, done.length ? 'Took out ' + done.map((p) => `${p.n} ${p.name}`).join(', ') + '.' : 'Nothing was taken out.'),
    el('div', { class: 'pt-btns' }, btn('Close', closeSheet, 'primary'), done.length ? undo : null),
  ], { focus: '.pt-x' });
}

// ---------- Shopping tab ------------------------------------------------------------

// One <datalist> of the stores already used in this pantry, for the "Where to buy" boxes.
function storeDatalist() {
  let dl = document.getElementById('pt-stores');
  if (!dl) { dl = el('datalist', { id: 'pt-stores' }); document.body.append(dl); }
  dl.replaceChildren(...L.storesIn(S.items, S.shopping).map((s) => el('option', { value: s })));
  return 'pt-stores';
}

/** Shopping tab: homemade things used up (or below keep at least), to make again. Not in Copy list. */
function renderHomemadeToMake() {
  const list = L.homemadeToMake(S.items);
  T.homemade.hidden = !list.length;
  if (!list.length) { T.homemade.replaceChildren(); return; }
  T.homemade.replaceChildren(
    el('h2', { class: 'pt-h2 pt-hm' }, `Homemade · make again (${list.length})`),
    el('p', { class: 'mutedt small', style: 'margin:0 0 4px' }, 'Homemade batches that ran out. They aren’t in Copy list.'),
    ...list.map((e) => {
      const hm = e.item.homemade || {};
      const sub = e.have <= 0
        ? `all used up · last batch ${hm.batch || '?'}${hm.made ? ', made ' + L.fmtMDY(hm.made) : ''}`
        : `have ${e.have} · keep ${e.keep}`;
      return el('div', { class: 'pt-check' },
        el('span', { class: 'pt-row-main' }, el('span', { class: 'pt-row-name' }, e.name), el('span', { class: 'pt-row-sub' }, sub)),
        canEdit() ? btn('Make a batch', () => openBatch(e.item), 'ghost') : null);
    }),
  );
}

function renderShopping() {
  if (!S.pantry || !T.low) return;
  // homemade things are made, not bought: they get their own section below (not copied)
  const low = L.lowItems(S.items).filter((it) => !it.homemade);
  renderHomemadeToMake();
  const cartKey = 'ptCart:' + S.pid;
  const cart = new Set(store.get(cartKey, []));
  // Restocked items drop off by themselves; forget their ticks.
  for (const id of [...cart]) if (!low.some((i) => i.id === id)) cart.delete(id);
  store.set(cartKey, [...cart]);
  storeDatalist();

  const extraAll = [...S.shopping].sort((a, b) => (a.done - b.done) || ((a.at?.toMillis?.() || 0) - (b.at?.toMillis?.() || 0)));
  // Filter by where it's bought: All, each store, "No store set" (chips show only once a store is named)
  const stores = L.storesIn(low, extraAll);
  const hasNone = [...low, ...extraAll].some((x) => !L.buyAtOf(x));
  const chips = stores.length ? ['All', ...stores, ...(hasNone ? [L.NO_STORE] : [])] : [];
  if (!chips.some((c) => c.toLowerCase() === S.shopFilter.toLowerCase())) S.shopFilter = 'All';
  const count = (c) => [...low, ...extraAll.filter((x) => !x.done)].filter((x) => L.inStore(x, c)).length;
  T.shopChips.hidden = !chips.length;
  T.shopChips.replaceChildren(...chips.map((c) => el('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(S.shopFilter.toLowerCase() === c.toLowerCase()),
    onclick: () => { S.shopFilter = c; renderShopping(); },
  }, `${c} (${count(c)})`)));
  // adding by hand while a store is picked: that store goes in the box
  if (T.addAt && !T.addAt.value && S.shopFilter !== 'All' && S.shopFilter !== L.NO_STORE) T.addAt.value = S.shopFilter;

  const shown = low.filter((x) => L.inStore(x, S.shopFilter));
  const extra = extraAll.filter((x) => L.inStore(x, S.shopFilter));
  const lowRow = (it) => {
    const box = el('input', { type: 'checkbox', checked: cart.has(it.id) });
    const row = el('label', { class: 'pt-check' + (cart.has(it.id) ? ' done' : '') }, box,
      el('span', { class: 'pt-row-main' }, el('span', { class: 'pt-row-name' }, it.name),
        el('span', { class: 'pt-row-sub' }, `running low · have ${L.totalQty(it)} · keep ${it.keepAtLeast}${it.size ? ' · ' + it.size : ''}`)),
      el('span', { class: 'pt-buy' }, `buy ${L.shortBy(it)}`));
    box.addEventListener('change', () => {
      if (box.checked) cart.add(it.id); else cart.delete(it.id);
      store.set(cartKey, [...cart]);
      row.classList.toggle('done', box.checked);
    });
    return row;
  };
  const extraRow = (x) => {
    const box = el('input', { type: 'checkbox', checked: !!x.done });
    box.addEventListener('change', () => St.setShoppingDone(S.pid, x.id, box.checked).catch((e) => toast(`Couldn't update: ${errText(e)}`)));
    return el('div', { class: 'pt-check' + (x.done ? ' done' : '') },
      el('label', { style: 'display:flex;align-items:center;gap:12px;flex:1;min-height:56px;cursor:pointer' }, box,
        el('span', { class: 'pt-row-main' }, el('span', { class: 'pt-row-name' }, x.name),
          el('span', { class: 'pt-row-sub' }, `added by ${x.who || 'someone'}${x.at ? ' · ' + timeAgo(x.at) : ''}`))),
      el('button', { type: 'button', class: 'pt-x', 'aria-label': `Remove ${x.name}`, onclick: () => St.deleteShopping(S.pid, x.id).catch((e) => toast(`Couldn't remove: ${errText(e)}`)) }, '✕'));
  };

  if (!stores.length) {
    // nobody has named a store yet: the list as it always was
    T.low.replaceChildren(
      el('h2', { class: 'pt-h2 low' }, `Running low · automatic (${low.length})`),
      ...(low.length ? low.map(lowRow) : [el('p', { class: 'pt-empty' }, 'Nothing is below its "keep at least" number. Set one on an item to have it show up here.')]),
    );
    T.extra.replaceChildren(
      el('h2', { class: 'pt-h2' }, 'Added by hand'),
      ...(extra.length ? extra.map(extraRow) : [el('p', { class: 'pt-empty' }, 'Nothing added by hand.')]),
      el('p', { class: 'mutedt small', style: 'margin:10px 0 0' }, 'Tip: give items a "Where to buy" (Aldi, Costco…) and this list splits up by store.'),
    );
  } else {
    // grouped by store: each store's running-low items, then the things added by hand for it
    const groups = L.groupByStore(shown, extra);
    T.low.replaceChildren(...(groups.length ? groups.map((g) => el('section', { class: 'pt-storegrp' },
      el('h2', { class: 'pt-h2' + (g.store ? '' : ' mutedt') }, `${g.store || L.NO_STORE} (${g.low.length + g.extra.filter((x) => !x.done).length})`),
      ...g.low.map(lowRow), ...g.extra.map(extraRow)))
      : [el('p', { class: 'pt-empty' }, S.shopFilter === 'All' ? 'Nothing on the list.' : `Nothing to get at ${S.shopFilter}.`)]));
    T.extra.replaceChildren();
  }

  T.shopBtns.replaceChildren(
    btn(S.shopFilter === 'All' ? 'Copy list' : `Copy ${S.shopFilter} list`, async () => {
      const notInCart = shown.filter((i) => !cart.has(i.id));
      try { await navigator.clipboard.writeText(L.shoppingText(notInCart, extra)); toast('Copied the list.'); } catch { toast('Couldn\'t copy on this device.'); }
    }),
    btn('Clear checked', async () => {
      store.set(cartKey, []);
      await Promise.all(S.shopping.filter((x) => x.done).map((x) => St.deleteShopping(S.pid, x.id))).catch((e) => toast(`Couldn't clear: ${errText(e)}`));
      renderShopping();
    }, 'ghost'),
  );
  T.shopNote.replaceChildren(canEdit() && window.GTScan ? el('div', { class: 'pt-note' },
    el('span', {}, 'Home from the store? Scan things as you put them away: each scan adds 1. Tick "Keep scanning" to do several in a row; anything new is offered after.'),
    btn('Scan groceries in', () => startScan('add'), 'primary')) : '');
}

// ---------- Household tab ------------------------------------------------------------

// "What's new" pop-up: the newest note in src/pantry/updates.js, once per phone, the first time
// Pantry opens after it's added. Waits if another pop-up (install note, an open window) is showing.
function showWhatsNew() {
  const u = unseenUpdate();
  if (!u || sheet || document.getElementById('gtInstallNote')) return;
  markUpdatesSeen();
  const act = u.action && u.action.tab ? btn(u.action.label, () => { closeSheet(); showTab(u.action.tab); }, 'primary') : null;
  openSheet(u.title, `What's new in Pantry · ${updateDate(u.date)}`, [
    u.intro ? el('p', { class: 'pt-newsintro' }, u.intro) : null,
    el('ul', { class: 'pt-newslist' }, ...u.points.map((p) => el('li', {}, p))),
    el('p', { class: 'mutedt small', style: 'margin:0 0 12px' }, "See every update any time under Household → What's new."),
    el('div', { class: 'pt-btns' }, act, btn('Got it', closeSheet, act ? 'ghost' : 'primary'),
      act ? null : btn("See what's new", () => { closeSheet(); showTab('household'); }, 'ghost')),
  ], { focus: act ? '.pt-btns .primary' : undefined });
}

// Household → putting Pantry on the phone's home screen as its own app (public/pantry.webmanifest;
// it installs from the browser, no app store).
function installHelp() {
  let installed = false;
  try { installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch { /* not known */ }
  const li = (...k) => el('li', {}, ...k);
  return el('details', { class: 'pt-install' },
    el('summary', {}, 'Install Pantry on your phone'),
    installed ? el('p', {}, el('b', {}, "You're using the installed app now."), ' Nothing more to do on this phone.') : null,
    el('p', {}, 'Pantry installs straight from the browser as its own app: no app store, nothing to pay. You get a Pantry icon on your home screen that opens it full screen.'),
    el('p', {}, el('b', {}, 'Android (Chrome)')),
    el('ul', {},
      li('Open ', el('b', {}, 'garageterminal.com/apps/pantry'), ' in Chrome.'),
      li('Tap the ', el('b', {}, '⋮'), ' menu at the top right, then ', el('b', {}, 'Add to home screen'), ' (or ', el('b', {}, 'Install app'), '), then ', el('b', {}, 'Install'), '.'),
      li('Samsung Internet: menu, then ', el('b', {}, 'Add page to'), ', then ', el('b', {}, 'Home screen'), '.')),
    el('p', {}, el('b', {}, 'iPhone or iPad (Safari)')),
    el('ul', {},
      li('Open ', el('b', {}, 'garageterminal.com/apps/pantry'), ' in Safari.'),
      li('Tap ', el('b', {}, 'Share'), ' (the square with an arrow; on newer iPhones it\'s in the ', el('b', {}, '•••'), ' menu), then ', el('b', {}, 'Add to Home Screen'), ', then ', el('b', {}, 'Add'), '.')),
    el('p', {}, el('b', {}, 'Computer (Chrome or Edge).'), ' Click the install icon at the right end of the address bar.'),
    el('p', { class: 'pt-warn', role: 'note' }, el('b', {}, '⚠ Says "already installed"? '), SITE_APP_WARNING.replace(/^If Chrome says "This app is already installed", /, 'Then ')),
    el('p', { class: 'mutedt small' }, 'Everyone in the household can install it on their own phone; they sign in once and see the same pantry.'));
}

function renderHousehold() {
  const p = S.pantry;
  if (!p || !T.house) return;
  const me = S.me.uid;
  const owner = isOwner();
  const parts = [];

  parts.push(el('h2', { class: 'pt-h2' }, 'People'));
  for (const uid of p.memberIds || []) {
    const name = (p.memberNames || {})[uid] || 'Someone';
    const r = p.members[uid];
    let control;
    if (owner && uid !== me) {
      const s = select([['member', 'Member'], ['viewer', 'Viewer']], r);
      s.setAttribute('aria-label', `Role for ${name}`);
      s.addEventListener('change', () => St.setRole(p.id, uid, s.value)
        .then(() => St.log(p.id, S.me, `made ${name} a ${s.value}`)).catch((e) => toast(`Couldn't change it: ${errText(e)}`)));
      let sure = false;
      const rm = el('button', { type: 'button', class: 'pt-x', 'aria-label': `Remove ${name}` }, '✕');
      rm.addEventListener('click', async () => {
        if (!sure) { sure = true; rm.textContent = 'Remove?'; rm.style.fontSize = '13px'; return; }
        try { await St.removeMember(p.id, uid); St.log(p.id, S.me, `removed ${name}`); } catch (e) { toast(`Couldn't remove: ${errText(e)}`); }
      });
      control = el('span', { style: 'display:flex;align-items:center;gap:4px' }, s, rm);
    } else {
      control = el('span', { class: 'pt-role' }, r === 'owner' ? 'Owner' : r === 'viewer' ? 'Viewer' : 'Member');
    }
    parts.push(el('div', { class: 'pt-person' }, avatar(uid, name),
      el('span', { class: 'pt-row-main' }, el('span', { class: 'pt-row-name' }, name), el('span', { class: 'pt-row-sub' }, uid === me ? 'you' : '')),
      control));
  }
  parts.push(el('p', { class: 'mutedt small' }, 'Members scan, add and edit. Viewers can look and use the shopping list. Only the owner invites people and changes roles.'));

  if (owner) {
    parts.push(el('h2', { class: 'pt-h2' }, 'Invite someone'));
    const live = p.inviteCode && p.inviteExpires && p.inviteExpires.toMillis() > Date.now();
    if (live) {
      const link = `${location.origin}/apps/pantry?join=${p.inviteCode}`;
      parts.push(el('div', { class: 'pt-note' },
        el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap' },
          el('span', { class: 'pt-invite' }, L.spacedInvite(p.inviteCode)),
          el('span', { class: 'mutedt small' }, `works until ${p.inviteExpires.toDate().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`)),
        el('div', { class: 'pt-btns' },
          btn('Share link', async () => {
            const text = `Join our pantry "${p.name}" on Garage Terminal: ${link}`;
            if (navigator.share) { try { await navigator.share({ title: 'Pantry invite', text, url: link }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
            try { await navigator.clipboard.writeText(link); toast('Copied the invite link.'); } catch { toast(link); }
          }, 'primary'),
          btn('New code', newCode),
          btn('Stop this code', () => St.cancelInvite(p).then(() => toast('That code no longer works.')).catch((e) => toast(errText(e))), 'ghost')),
        el('span', { class: 'small' }, 'They open the link and sign in (with Google or their email; or type the code on the Pantry page), then join as a Member. The code works for 7 days and for as many people as you share it with.')));
    } else {
      parts.push(el('div', { class: 'pt-btns' }, btn('Make an invite code', newCode, 'primary')));
    }
  }

  if (owner) {
    parts.push(el('h2', { class: 'pt-h2' }, 'Settings'));
    const nm = input({ value: p.name, maxlength: '60', 'aria-label': 'Pantry name' });
    const months = {};
    const grid = el('div', { class: 'pt-grid2' }, ...L.METHODS.map((m) => {
      const v = p.useBy && Number.isInteger(p.useBy[m.name]) ? p.useBy[m.name] : m.months;
      months[m.name] = input({ type: 'number', min: '1', max: '120', inputmode: 'numeric', value: v });
      return el('label', {}, el('span', { class: 'field-label' }, `${m.name} (months)`), months[m.name]);
    }));
    const save = btn('Save settings', async (e) => {
      const b = e.currentTarget;
      const useBy = {};
      for (const m of L.METHODS) {
        const n = parseInt(months[m.name].value, 10);
        if (Number.isInteger(n) && n >= 1 && n <= 120) useBy[m.name] = n;
      }
      b.disabled = true;
      try { await St.updatePantry(p.id, { name: nm.value, useBy }); toast('Saved.'); } catch (err) { toast(`Couldn't save: ${errText(err)}`); }
      b.disabled = false;
    }, 'primary');
    parts.push(field('Pantry name', nm), el('span', { class: 'field-label' }, 'Homemade "use by" defaults'), grid, el('div', { class: 'pt-btns', style: 'margin-top:10px' }, save));
  }

  parts.push(el('h2', { class: 'pt-h2' }, 'Alexa'));
  const alexaBox = el('div', { class: 'pt-note', id: 'pt-alexa' }, el('span', { class: 'mutedt' }, 'Checking…'));
  parts.push(alexaBox);
  drawAlexa(alexaBox, p);

  parts.push(installHelp());

  // What's new: every update note, newest first (the pop-up shows the newest once per phone)
  parts.push(el('h2', { class: 'pt-h2' }, "What's new"));
  parts.push(el('div', { class: 'pt-news' }, ...UPDATES.map((u, i) => el('details', { class: 'pt-install', open: i === 0 },
    el('summary', {}, el('span', {}, u.title), el('small', { class: 'mutedt', style: 'margin-left:auto;padding-left:12px;font-weight:400' }, updateDate(u.date))),
    el('ul', {}, ...u.points.map((p) => el('li', {}, p)))))));

  // Account (the site menu isn't shown in Pantry, so sign out and password live here)
  parts.push(el('h2', { class: 'pt-h2' }, 'Account'));
  parts.push(el('p', { class: 'mutedt', style: 'margin:0 0 8px' }, `Signed in as ${S.me.name}.`));
  const acct = [];
  if (S.user && canSetPassword(S.user)) acct.push(btn(hasEmailSignIn(S.user) ? 'Set or change password' : 'Create a password', () => openSetPassword({ done: () => renderHousehold() })));
  acct.push(btn('Sign out', async () => { try { await logOff(); } catch (e) { toast(`Couldn't sign out: ${errText(e)}`); } }, 'ghost'));
  parts.push(el('div', { class: 'pt-btns' }, ...acct));
  parts.push(el('p', { class: 'mutedt small', style: 'margin:8px 0 0' }, 'Help: ', el('a', { href: 'mailto:support@garageterminal.com' }, 'support@garageterminal.com')));

  parts.push(el('h2', { class: 'pt-h2' }, 'More'));
  const more = [btn('Start or join another pantry', () => showStart())];
  if (!owner) {
    let sure = false;
    const leave = btn('Leave this pantry', async () => {
      if (!sure) { sure = true; leave.textContent = 'Tap again to leave'; return; }
      try {
        St.log(p.id, S.me, 'left the pantry');
        await St.leavePantry(p.id, me);
        S.pantries = S.pantries.filter((x) => x.id !== p.id);
        openFromList();
      } catch (e) { toast(`Couldn't leave: ${errText(e)}`); }
    }, 'danger');
    more.push(leave);
  }
  parts.push(el('div', { class: 'pt-btns' }, ...more));

  T.house.replaceChildren(...parts);
  renderActivity();
}

/** Household → Alexa: is this person's Garage Terminal skill linked, and to which pantry. */
async function drawAlexa(box, p) {
  const say = el('span', {}, 'Say "Alexa, tell Garage Terminal to add eggs," "Alexa, ask Garage Terminal what\'s on the list," or "…what\'s expiring."');
  let link = null;
  try { link = await St.getAlexaLink(S.me.uid); } catch { /* shown as not linked */ }
  if (!box.isConnected) return;
  if (!link) {
    box.replaceChildren(
      el('span', {}, 'Use this pantry from an Echo with the Garage Terminal Alexa skill. In the Alexa app, open Garage Terminal and tap Link account.'),
      say);
    return;
  }
  const here = link.pantryId === p.id;
  const when = link.linkedAt && link.linkedAt.toDate ? link.linkedAt.toDate().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const used = link.lastUsedAt ? ` · last used ${timeAgo(link.lastUsedAt)}` : '';
  let sure = false;
  const unlink = btn('Unlink Alexa', async () => {
    if (!sure) { sure = true; unlink.textContent = 'Tap again to unlink'; return; }
    try { await St.unlinkAlexa(S.me.uid); toast('Alexa is unlinked.'); drawAlexa(box, p); } catch (e) { toast(`Couldn't unlink: ${errText(e)}`); }
  }, 'danger');
  box.replaceChildren(
    el('span', {}, here
      ? `✓ Your Alexa is linked to this pantry${when ? ` (since ${when})` : ''}${used}.`
      : `Your Alexa is linked to another pantry: ${link.pantryName || 'one you\'re in'}. To use this one, link again in the Alexa app and pick it.`),
    here ? say : null,
    el('div', { class: 'pt-btns' }, unlink));
}

async function newCode() {
  try {
    const code = await St.makeInvite(S.pantry, S.me);
    toast(`New invite code: ${L.spacedInvite(code)}`);
  } catch (e) { toast(`Couldn't make a code: ${errText(e)}`); }
}

function renderActivity() {
  if (!T.act) return;
  T.act.replaceChildren(...(S.activity.length ? S.activity.map((a) => el('div', { class: 'pt-act' },
    el('b', {}, a.who || 'Someone'), el('span', {}, a.what), el('time', {}, a.at ? timeAgo(a.at) : 'just now')))
    : [el('p', { class: 'pt-empty' }, 'Nothing yet.')]));
}

// One-time pop-up: Pantry installs as its own app now (src/lib/install-note.js).
installNote({ key: 'pantry', app: 'Pantry', url: 'garageterminal.com/apps/pantry', icon: '/img/pantry-192.png' });
