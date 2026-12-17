// /shop: Garage Terminal as one shop app (beta).
//
//  Home      built here, live from the same records the Logbook and Job_Board use
//            (logbook/{uid}/records and logbook/{uid}/projects), with the Morning Brief's
//            rules for low parts and maintenance due (src/brief/brief.js)
//  Jobs      /apps/job-board?shop=1             (Job_Board in shop mode)
//  Machines  /apps/logbook?shop=1&view=machines (Logbook: engines, vehicles, Due)
//  Parts     /apps/logbook?shop=1&view=parts    (Logbook inventory)
//  Tools     Torque Chart, Fuel Mix, Tap Drill Chart open inside
//
// The framed pages are this site's own (firebase.json allows same-site framing only).
// Nothing is copied: a change in the shop app shows in the Logbook and Job_Board and back.
//
// Open to everyone signed in (beta). Set sysopOnly to true to limit it to the sysop again
// (others then see "coming soon"); also put data-sysop back on the home page card.
// Each member only ever sees their own records: firestore.rules allow logbook/{uid} to its owner only.
const sysopOnly = false;

import { onAuthStateChanged } from 'firebase/auth';
import { collection, deleteDoc, doc, getDoc, increment, onSnapshot, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
// (the shop clock below also uses these)
import { auth, db } from '../lib/firebase.js';
import { finishRedirectSignIn, logOff, signIn, watchSession } from '../lib/session.js';
import { canSetPassword, openSetPassword } from '../lib/signin.js';
import { OIL_WARN, OIL_WARN_CHOICES, WEEKDAYS, buildBrief, oilWarnOf } from '../brief/brief.js';
import { DAYS, DEFAULT_DAYS, DEFAULT_TIME } from '../shop/daily.js';
import { ACCESS_NAMES, PLANS, accessOf, fleetGranted, grantActive } from '../lib/plans.js';
import { startTour, tourOpen } from './shop-tour.js';
import { closeTags, openTags, readTag, tagLabels, tagsOpen } from '../shop/tags.js';
import { fleetAttention, fleetBack, fleetEmailsHtml, fleetHomeHtml, fleetHoursHtml, fleetQrHtml, fleetQrLink, initFleet, reconcileJobs, shopSideFleetHtml, setAssignments, unitsForAssign, listenFleet, onFleetSettingsChange, onFleetSettingsClick, renderMaint, renderReadings, renderUnits, resetFleetView } from './shop-fleet.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
const dayKey = (ms = Date.now()) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const addDays = (key, n) => { const d = new Date(key + 'T12:00:00'); d.setDate(d.getDate() + n); return dayKey(d.getTime()); };
// Shop mode = Job_Board's "Customer jobs" switch (same saved setting on this device, so both stay in step)
// Employees always work in shop mode (it's the owner's shop), so there's no switch for them.
const custOn = () => { if (shopOf) return true; try { return localStorage.getItem('jb-customers') !== 'off'; } catch { return true; } };
const setCustOn = (on) => { try { localStorage.setItem('jb-customers', on ? 'on' : 'off'); } catch { /* private window: this visit only */ } };
// ---------- first run: "My own garage" or "A repair shop" -------------------------------------
// The answer is saved on the account (logbook/{uid}/trackerSettings/shop.appMode = 'home' | 'shop') and sets
// Shop mode (jb-customers) on each device that hasn't set it yet. Accounts that already have customer jobs,
// customer machines or employees count as 'shop' without asking. Employees in someone's shop are never asked.
let appMode = '';        // '' = not known yet
let shopDocSeen = false; // the owner's trackerSettings/shop has been read once
let modeAsked = false;   // the question is on screen
let modeWait = 0;
// Fleet mode (shop-fleet.js) is a private beta: only the sysop and accounts given Fleet in /mod → Access see or turn it on.
// Shop mode and Fleet mode are separate switches. Fleet is saved on the account (trackerSettings/shop.fleet;
// the older appMode 'fleet' means Fleet on, Shop off). With both on, a Shop | Fleet switch on Home picks
// the side (per device, gt-side-<uid>). fleetOn() = the Fleet side is showing.
// Team members get the owner's switches through shops/{owner}.options.fleet / .shop (syncShop) and see
// the sides their role belongs to (ROLE_SIDES): Tech and Front counter the Shop, Operators the Fleet,
// Mechanics and Managers both (with the switch). Fleet managers the Fleet.
let sysop = false;
let myPlan = null; // access/{email}: a free plan / membership and Fleet, given in /mod → Access
let fleetFlag = false; // the owner's Fleet mode switch
// Fleet mode is a private beta: the sysop, and accounts given Fleet in /mod → Access (access/{email}.fleet)
const fleetAllowed = () => !shopOf && (sysop || fleetGranted(myPlan, dayKey()));
// the first side is the role's own: it's offered when that side is on (Manager and Mechanic also see the other)
const ROLE_SIDES = { tech: ['shop'], counter: ['shop'], manager: ['shop', 'fleet'], operator: ['fleet'], mechanic: ['fleet', 'shop'], fleetmgr: ['fleet'] };
function memberSides() {
  const want = ROLE_SIDES[shopOf.role] || ['shop'];
  const open = want.filter((x) => (x === 'fleet' ? shopOpts.fleet === true : shopOpts.shop !== false));
  return open.length ? open : [want[0] === 'fleet' && shopOpts.fleet !== true ? 'shop' : want[0]];
}
const fleetEnabled = () => (shopOf ? memberSides().includes('fleet') : fleetFlag && fleetAllowed());
const shopEnabled = () => (shopOf ? memberSides().includes('shop') : custOn());
const bothSides = () => fleetEnabled() && shopEnabled();
const sideKey = () => 'gt-side-' + (user ? user.uid : '');
// Settings → Opens on: the side used last, or always Shop / always Fleet (per device, gt-opens-<uid>).
// Tapping the switch changes the side for this visit either way.
const opensKey = () => 'gt-opens-' + (user ? user.uid : '');
const opensPref = () => { try { const v = localStorage.getItem(opensKey()); return v === 'shop' || v === 'fleet' ? v : 'last'; } catch { return 'last'; } };
let sidePicked = ''; // picked with the switch on this visit
const savedSide = () => {
  if (sidePicked) return sidePicked;
  if (opensPref() !== 'last') return opensPref();
  try { return localStorage.getItem(sideKey()) === 'fleet' ? 'fleet' : 'shop'; } catch { return 'shop'; }
};
const fleetOn = () => fleetEnabled() && (!shopEnabled() || savedSide() === 'fleet');
function setSide(x) {
  sidePicked = x;
  try { localStorage.setItem(sideKey(), x); } catch { /* this visit only */ }
  eyebrow(); fleetTabs(); schedTabShown();
  if (tab !== 'home') show('home'); else renderHome();
}
const deviceModeSet = () => { try { return localStorage.getItem('jb-customers') !== null; } catch { return true; } };
// Shop mode (jb-customers) is one setting per device, shared by the Logbook and Job_Board, so remember
// whose it is (gt-mode-uid): when another account signs in on this device, its own answer applies.
const modeUid = () => { try { return localStorage.getItem('gt-mode-uid') || ''; } catch { return ''; } };
const markModeUid = () => { try { if (user) localStorage.setItem('gt-mode-uid', user.uid); } catch { /* fine */ } };
function saveMode(m) {
  appMode = m;
  markModeUid();
  if (user && !shopOf) setDoc(doc(db, 'logbook', user.uid, 'trackerSettings', 'shop'), { appMode: m }, { merge: true }).catch(() => {});
}
/** Works out the mode once the data is in; true = ask the question now. */
function needMode() {
  if (shopOf || !user || !shopDocSeen || !records || !projects) return false;
  const mine = modeUid() === user.uid; // this device's Shop mode setting was made by this account
  if (appMode) { if (!deviceModeSet() || !mine) { setCustOn(appMode === 'shop'); markModeUid(); } return false; }
  const looksShop = projects.some((p) => p && p.kind === 'customer') || records.some((r) => r && r.owner && (r.owner.id || r.owner.name)) || team.on;
  if (looksShop) { setCustOn(true); saveMode('shop'); return false; }
  // An account from before the question existed (it has machines or projects, and this device's
  // setting is its own) keeps what it was using. A new, empty account is always asked.
  if (deviceModeSet() && mine && !modeAsked && (records.length || projects.length)) { saveMode(custOn() ? 'shop' : 'home'); return false; }
  return true;
}
function setMode(m) {
  modeAsked = false;
  setCustOn(m === 'shop');
  if (m === 'fleet') { fleetFlag = true; saveMode('home'); if (user) setDoc(doc(db, 'logbook', user.uid, 'trackerSettings', 'shop'), { fleet: true }, { merge: true }).catch(() => {}); }
  else saveMode(m);
  for (const k of Object.keys(FRAMES)) { const f = $('p-' + k).querySelector('iframe'); if (f) f.src = FRAMES[k]; } // they read Shop mode when they open
  eyebrow();
  renderHome(); // (the tour starts from Home once the mode is set: maybeTour)
}
function modeHtml() {
  return `<div class="sh-mode"><span class="sh-eyebrow">Welcome${user && user.displayName ? ', ' + esc(String(user.displayName).split(' ')[0]) : ''}</span>
    <h2>How will you use Garage Terminal?</h2>
    <button type="button" class="sh-modecard" data-mode="home"><b>My own garage</b><span>Your engines, vehicles, projects and parts. Maintenance reminders and the shop tools.</span></button>
    <button type="button" class="sh-modecard" data-mode="shop"><b>A repair shop</b><span>Customer jobs, invoices, the schedule, employees and time clocks, plus everything for your own garage.</span></button>
    ${fleetAllowed() ? '<button type="button" class="sh-modecard" data-mode="fleet"><b>A fleet <small class="sh-beta">private beta</small></b><span>A farm\'s tractors, a company\'s trucks: unit numbers, hours and miles on a schedule, maintenance across the fleet.</span></button>' : ''}
    <p class="sh-foot">You can change this any time in Settings → Shop mode.</p></div>`;
}
const eyebrow = () => { const el = $('shEyebrow'); if (el) el.textContent = shopOf ? (shopOf.shopName || 'Shop') + (bothSides() ? (fleetOn() ? ' · Fleet' : ' · Shop') : '') : fleetOn() ? 'Garage Terminal · Fleet' : custOn() ? 'Garage Terminal · Shop' : 'Garage Terminal'; };
// Shop + Fleet: the switch at the top of Home (the Fleet side's badge = what needs a look there)
function sideSwitchHtml() {
  if (!bothSides()) return '';
  const f = fleetOn();
  const n = f ? 0 : fleetAttention();
  return `<div class="sh-side" role="group" aria-label="Show the shop or the fleet">
    <button type="button" data-side="shop" aria-pressed="${!f}">Shop</button>
    <button type="button" data-side="fleet" aria-pressed="${f}">Fleet${n ? ` <span class="sh-sidedot" aria-label="${n} need a look">${n}</span>` : ''}</button></div>`;
}
// Fleet mode's tabs: Home · Units · Maintenance · Readings · Parts · Tools (no Jobs, Schedule or Machines)
function fleetTabs() {
  const f = fleetOn();
  for (const [t, show_] of [['units', f], ['maint', f], ['readings', f], ['jobs', !f], ['machines', !f]]) { const b = document.querySelector(`.sh-tabs [data-tab="${t}"]`); if (b) b.hidden = !show_; }
  if (!f && ['units', 'maint', 'readings'].includes(tab)) show('home');
}

// ---------- tabs ------------------------------------------------------------------------

const TITLES = { home: 'Home', units: 'Units', maint: 'Maintenance', readings: 'Readings', jobs: 'Job_Board', schedule: 'Schedule', timesheet: 'Timesheet', upgrade: 'Plans', machines: 'Machines', parts: 'Parts', tools: 'Tools', settings: 'Settings' };
const FRAMES = {
  jobs: '/apps/job-board?shop=1',
  machines: '/apps/logbook?shop=1&view=machines',
  parts: '/apps/logbook?shop=1&view=parts',
};
let tab = 'home';
let lastTab = 'home';

// ---------- links into the app ----------------------------------------------------------------
// /shop?tab=jobs|schedule|machines|parts|tools|settings|timesheet opens that tab. The old Job_Board and
// Logbook addresses send people here when opened on their own (scripts/import-logbook.mjs, change 7):
//   /shop?from=job-board&job=… | sched=… | book=… | newjob=…  → Jobs, Job_Board opened there
//   /shop?from=logbook&m=… (&view=parts)                       → Machines (or Parts), the Logbook opened there
// Kept in sessionStorage until it's used (after sign-in, once the app knows whose shop), so a
// sign-in that reloads the page doesn't lose it. Used once.
const LINK_KEY = 'gt-shop-link';
let pendingLink = (() => {
  try {
    if (location.search.length > 1) { sessionStorage.setItem(LINK_KEY, JSON.stringify({ q: location.search, at: Date.now() })); return new URLSearchParams(location.search); }
    const v = JSON.parse(sessionStorage.getItem(LINK_KEY) || 'null');
    if (v && Date.now() - v.at < 10 * 60 * 1000) return new URLSearchParams(v.q);
  } catch { /* private window */ }
  return null;
})();
function applyLink() {
  const q = pendingLink;
  if (!q) return;
  pendingLink = null;
  try { sessionStorage.removeItem(LINK_KEY); } catch { /* fine */ }
  const code = q.get('confirmemail');
  if (code) { mailCode = code.slice(0, 64); sendMailCode(); show('settings'); return; }
  // a fleet unit's QR label scanned with the phone's camera (src/pages/shop-fleet.js)
  const qr = q.get('qr');
  if (qr) { if (fleetEnabled()) fleetQrLink(qr); else show('home'); return; }
  // a key tag or machine tag (src/shop/tags.js) scanned with the phone's camera: /shop?job=… or /shop?m=…
  const from = q.get('from') || (q.has('job') ? 'job-board' : q.has('m') ? 'logbook' : '');
  const t = q.get('tab');
  for (const k of ['from', 'tab', 'shop', 'standalone']) q.delete(k);
  if (from === 'job-board') {
    const rest = q.toString();
    if (rest) frameFor('jobs').src = FRAMES.jobs + '&' + rest;
    show('jobs');
    return;
  }
  if (from === 'logbook') {
    const view = q.get('view') === 'parts' ? 'parts' : 'machines';
    q.delete('view');
    const rest = q.toString();
    if (rest) frameFor(view).src = FRAMES[view] + '&' + rest;
    show(view);
    return;
  }
  if (t && TITLES[t]) show(t);
}

function frameFor(name) {
  const box = $('p-' + name);
  let f = box.querySelector('iframe');
  if (!f) {
    f = document.createElement('iframe');
    f.className = 'sh-frame';
    f.title = TITLES[name];
    f.src = FRAMES[name];
    box.append(f);
  }
  return f;
}

// Fleet opens Job_Board (a job) and the Logbook (a unit's maintenance log) in their frames, but their tabs
// aren't on the Fleet side. So they get a "‹ Back to …" bar on top, the Fleet tab they came from stays
// lit, and the bar or any tab returns to Fleet. (frameBack = { name, tab, label })
let frameBack = null;
function openFrame(name, src, label) {
  frameBack = fleetOn() ? { name, tab, label: label || TITLES[tab] || 'Fleet' } : null;
  show(name);
  frameFor(name).src = src;
  frameBar();
  if (frameBack && name === 'machines') $('shTitle').textContent = /[?&]tab=specs/.test(src) ? 'Spec sheet' : 'Maintenance log';
  if (frameBack && name === 'parts') $('shTitle').textContent = 'Parts';
}
function frameBar() {
  for (const n of ['jobs', 'machines', 'parts']) {
    const box = $('p-' + n);
    let bar = box.querySelector('.sh-framebar');
    if (!frameBack || frameBack.name !== n) { if (bar) bar.remove(); continue; }
    if (!bar) { bar = document.createElement('div'); bar.className = 'sh-framebar'; box.prepend(bar); }
    bar.innerHTML = `<button type="button" data-frameback>‹ Back to ${esc(frameBack.label)}</button>`;
  }
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-frameback]') && frameBack) { const t = frameBack.tab; frameBack = null; frameBar(); show(t); } });
// ---------- the phone's back button ----------------------------------------------------------
// While anything is open past Home (another tab, Settings, a fleet unit, a job opened from Fleet),
// one extra history entry sits on top; pressing back pops it and we step back inside the app instead
// of leaving it: close the scanner / tour / pop-up, then a unit back to its list (or the screen it was
// opened from), then the tab before. Only on Home with nothing open does back leave the app.
// (Job_Board and the Logbook inside their frames keep their own back steps.)
const navStack = [];       // tabs visited, most recent last (not counting the one showing)
let navArmed = false, navBacking = false;
const atRoot = () => tab === 'home' && !navStack.length && !frameBack && !fleetOpenUnitNow();
function fleetOpenUnitNow() { try { return tab === 'units' && !!fleetBack('peek'); } catch { return false; } }
function armBack() {
  if (navArmed || atRoot()) return;
  try { history.pushState({ gtBack: 1 }, '', location.href); navArmed = true; } catch { /* fine */ }
}
function goBack() {
  if (window.GTScan && GTScan.isOpen) { GTScan.close(); return true; }
  if (tourOpen()) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; }
  if (!$('shPaid').hidden) { closePaid(); return true; }
  if (tagsOpen()) { closeTags(); return true; }
  if (frameBack) { const t = frameBack.tab; frameBack = null; frameBar(); showBack(t); return true; }
  if (tab === 'units') {
    const r = fleetBack('close'); // 'list': unit closed, the list shows; 'away': it was opened from another screen
    if (r === 'list') return true;
    if (r === 'away' && navStack.length) { showBack(navStack.pop()); return true; }
  }
  if (navStack.length) { showBack(navStack.pop()); return true; }
  if (tab !== 'home') { showBack('home'); return true; }
  return false;
}
function showBack(t) { navBacking = true; try { show(t); } finally { navBacking = false; } }
addEventListener('popstate', () => {
  navArmed = false;
  goBack();
  armBack();
});

function show(name, { again = false } = {}) {
  if (frameBack && name !== frameBack.name) { frameBack = null; frameBar(); }
  if (!TITLES[name] || access !== 'ok') name = 'home';
  if (!navBacking && name !== tab && tab) {
    if (name === 'home') navStack.length = 0; // Home is the root: back from it leaves
    else { const i = navStack.lastIndexOf(name); if (i >= 0) navStack.length = i; navStack.push(tab); if (navStack.length > 20) navStack.shift(); }
  }
  if (again && name === tab) {
    // Tapping the tab you're on goes back to its start
    if (FRAMES[name]) frameFor(name).src = FRAMES[name];
    if (name === 'tools') renderTools();
    if (name === 'home') $('p-home').scrollTo({ top: 0 });
    if (name === 'units') { resetFleetView(); renderUnits(); }
    return;
  }
  if (name !== 'settings') lastTab = name;
  tab = name;
  $('shGear').setAttribute('aria-pressed', String(name === 'settings'));
  $('shTitle').textContent = TITLES[name];
  for (const t of Object.keys(TITLES)) $('p-' + t).hidden = t !== name;
  for (const b of document.querySelectorAll('.sh-tabs [data-tab]')) {
    if (b.dataset.tab === (frameBack && frameBack.name === name ? frameBack.tab : name)) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (FRAMES[name]) frameFor(name);
  if (name === 'home') renderHome();
  if (name === 'tools' && !$('p-tools').childElementCount) renderTools();
  if (name === 'settings') renderSettings();
  if (name === 'schedule') renderSchedule();
  if (name === 'timesheet') renderTimesheet();
  if (name === 'upgrade') renderUpgrade();
  if (name === 'units') renderUnits();
  if (name === 'readings') renderReadings();
  if (name === 'maint') renderMaint();
  try { history.replaceState(history.state, '', name === 'home' ? location.pathname : '#' + name); } catch { /* fine */ }
  armBack();
}

document.querySelector('.sh-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (b) show(b.dataset.tab, { again: true });
});

// ---------- data ------------------------------------------------------------------------

let user = null;
let authKnown = false; // Firebase has said whether someone is signed in on this device
let access = 'loading'; // loading | guest | waiting (signed in, not allowed yet) | ok
let records = null;
let projects = null;
let loadErr = '';
let unsubs = [];
let dayLimit = 0; // Job_Board shop info: warn when a day has this many drop-offs (0 = no limit)
// Receipt printer paper width (trackerSettings/shop.receiptWidth, the same field as Job_Board's Shop info,
// which sizes its Invoice receipt / Work report receipt to it: RCPT in tracker.html). Default 80 mm.
const RCPT_WIDTHS = [['58', '58 mm (2 1/4 in)', 'small and handheld printers'], ['76', '76 mm (3 in)', 'kitchen and impact printers'], ['80', '80 mm (3 1/8 in)', 'most common'], ['112', '112 mm (4 3/8 in)', 'wide printers']];
let receiptWidth = '80', rcptMsg = '';
// Shop info (trackerSettings/shop: name, phone, email, address, rate, footer): the top of invoices and
// work reports. Edited in Settings → Shop (was Job_Board's own Shop info, which the app now hides).
let shopInfo = { name: '', phone: '', email: '', address: '', rate: '', footer: '' }, shopInfoMsg = '';
// Job_Board shop info: Pickup and delivery + Delivery fees (the same fields as tracker.html's Settings)
let del = { delivery: false, delivFees: false, delRate: '', delMin: '', delFree: '', delRound: true };
const delOn = () => del.delivery === true;
let delMsg = ''; // last save result, kept across redraws

// ---------- Employees (step 1 of 4: the switch and the team list) ----------
// Saved at logbook/{owner uid}/trackerSettings/team:
//   { on, members: [{ id, name, email, role, perms, status, addedAt }], roles: {tech, counter, manager: perms},
//   (perms = {prices, phones, inventory, settings, deleteJobs, approveTime}; each person gets their role's perms)
//     options: { assign, doneBy, ownTime, approveTime } }
// The owner is the account the shop's data lives under (whoever runs this shop app); never in members.
// Off (the default) = a one-person shop: nothing about employees shows anywhere.
// Step 2 (invites + sign-ins): while Employees is on, each person gets an invite at shopInvites/{email}
// (role + permissions) and shops/{owner} = {on, name}. The invited account (that email) opens /shop, sees
// "Join <shop>?", and joining makes shops/{owner}/members/{their uid}. From then on the shop app (and the
// Job_Board / Logbook inside it, via localStorage gt-shop-of) opens the owner's data; firestore.rules
// decide what each role may do. Removing someone, or switching Employees off, cuts access at once.
// Coming next: 3 Assigned to / Done by, 4 time per person + approval (approveTime: a Tech's time needs the Owner's or a Manager's OK before it goes on an invoice).
const ROLES = {
  tech: { label: 'Tech', perms: { prices: false, phones: false, inventory: false, settings: false, deleteJobs: false, approveTime: false, allUnits: false, assignUnits: false }, does: 'Works jobs, clocks in and out, takes parts off the shelf' },
  counter: { label: 'Front counter', perms: { prices: true, phones: true, inventory: false, settings: false, deleteJobs: false, approveTime: false, allUnits: false, assignUnits: false }, does: 'Books drop-offs and pickups, customers, invoices' },
  manager: { label: 'Manager', perms: { prices: true, phones: true, inventory: true, settings: true, deleteJobs: true, approveTime: true, allUnits: true, assignUnits: true }, does: 'Runs the shop with you' },
  // Fleet mode's team (shop-fleet.js): who sees which units is decided in the app (operators: the units
  // assigned to them); the permissions below are what firestore.rules check.
  operator: { fleet: true, label: 'Operator / Driver', perms: { prices: false, phones: false, inventory: false, settings: false, deleteJobs: false, approveTime: false, allUnits: false, assignUnits: false }, does: 'Logs readings and issues on the units assigned to them' },
  mechanic: { fleet: true, label: 'Mechanic', perms: { prices: false, phones: false, inventory: true, settings: false, deleteJobs: false, approveTime: false, allUnits: true, assignUnits: false }, does: 'Every unit: logs services, issues and parts' },
  fleetmgr: { fleet: true, label: 'Fleet manager', perms: { prices: true, phones: true, inventory: true, settings: true, deleteJobs: true, approveTime: true, allUnits: true, assignUnits: true }, does: 'Runs the fleet with you: every unit, unit numbers and who runs what' },
};
// the roles the owner can give: those whose side is switched on
const roleKeys = () => Object.keys(ROLES).filter((k) => ((ROLE_SIDES[k] || ['shop'])[0] === 'fleet' ? fleetEnabled() : shopEnabled()));
const defaultRole = () => (shopEnabled() ? 'tech' : 'operator');
const PERMS = [['prices', 'See prices, invoices and totals'], ['phones', "See customers' phone, email and address"], ['inventory', 'Add and edit inventory parts'], ['settings', 'Change shop info'], ['deleteJobs', 'Delete jobs'], ['approveTime', "Approve employees' time"], ['allUnits', 'See every unit (off: only the units they run)'], ['assignUnits', 'Set unit numbers and who runs each unit']];
// which side each permission is about (a role's editor shows its sides' permissions)
const PERM_SIDE = { prices: 'shop', phones: 'shop', inventory: 'both', settings: 'both', deleteJobs: 'shop', approveTime: 'shop', allUnits: 'fleet', assignUnits: 'fleet' };
const permsFor = (role) => PERMS.filter(([p]) => PERM_SIDE[p] === 'both' || (ROLE_SIDES[role] || ['shop']).includes(PERM_SIDE[p]) && (PERM_SIDE[p] === 'fleet' ? fleetEnabled() : shopEnabled()));
// role names: the owner can rename a role (team.labels; members get them in shops/{owner}.options.labels)
const roleLabel = (k) => String(((shopOf ? (shopOpts.labels || {}) : (team.labels || {}))[k]) || (ROLES[k] || ROLES.tech).label);
let rolesEdit = false; // Settings → Team → Edit roles open
const roleDefaults = () => Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, { ...r.perms }]));
const permsOf = (role) => ({ ...ROLES.tech.perms, ...(ROLES[role] || ROLES.tech).perms, ...((team.roles || {})[role] || {}) });
const OPTS = [['hideMine', 'Hide My equipment from employees (they see customer jobs only)'], ['assign', 'Assign jobs to people'], ['doneBy', 'Mark who did each task (Done by)'], ['ownTime', 'Each person clocks their own time'], ['approveTime', "Time needs a manager's OK before it goes on an invoice"]];
let team = { on: false, members: [], roles: roleDefaults(), options: { assign: true, doneBy: true, ownTime: true, approveTime: true } };
let roleOpen = ''; // the role whose permissions are open in Settings
let teamEdit = null; // null, 'new' or a member id
let shopName = ''; // Job_Board shop info name
let joinedBy = {}; // owner: memberId -> joined uid (from shops/{me}/members)
let inviteErr = {}; // owner: memberId -> why their invite couldn't be saved
let shopOf = null; // signed in as a member of someone else's shop: {owner, ownerName, shopName, memberId, role, perms}
// An employee can step out to their own garage on this device (still signed in, still on
// the team) and come back: localStorage gt-shop-away = {uid, owner}.
let awayFrom = null; // { owner, shopName, role } while on your own garage
const isAway = (uid, owner) => { try { const v = JSON.parse(localStorage.getItem('gt-shop-away') || 'null'); return !!v && v.uid === uid && v.owner === owner; } catch { return false; } };
const setAway = (owner) => { try { if (owner) localStorage.setItem('gt-shop-away', JSON.stringify({ uid: user.uid, owner })); else localStorage.removeItem('gt-shop-away'); } catch { /* private window */ } };
let pendingInvite = null; // invited but not joined yet: the invite, plus its email
let memberUnsubs = [];
const lower = (e) => String(e || '').trim().toLowerCase();
const myShopName = () => shopName || ((user && user.displayName ? user.displayName.split(' ')[0] + "'s" : 'My') + ' shop');
const saveTeam = async () => {
  for (const m of team.members) m.perms = permsOf(m.role); // everyone follows their role
  await setDoc(doc(db, 'logbook', user.uid, 'trackerSettings', 'team'), JSON.parse(JSON.stringify(team)));
  await syncShop();
};
/* Owner: keep shops/{me} and everyone's invites in step with the team list */
let lastInvites = null;
let syncWaiting = false; // syncShop was asked for before the owner's settings (name, modes) were in
async function syncShop() {
  if (!user || shopOf) return;
  // the shop's name and modes come from trackerSettings/shop: wait for it, or the team's apps
  // would briefly get the wrong name or mode
  if (!shopDocSeen) { syncWaiting = true; return; }
  const me = user.uid;
  // the team members can see: names and roles (for Assigned to / Done by), and the options
  const people = [{ id: 'owner', name: String(user.displayName || 'Owner').slice(0, 60), role: 'owner' }, ...team.members.map((m) => ({ id: m.id, name: String(m.name || '').slice(0, 60), role: m.role }))].slice(0, 50);
  try { await setDoc(doc(db, 'shops', me), { on: !!team.on, name: myShopName().slice(0, 80), people, options: { ...team.options, fleet: fleetEnabled(), shop: custOn(), labels: { ...(team.labels || {}) } }, updatedAt: new Date().toISOString() }); } catch { /* shown via inviteErr below if it matters */ }
  if (!team.on && !team.members.length) return;
  const want = new Map(team.members.map((m) => [lower(m.email), m]));
  const had = lastInvites || new Set();
  for (const email of had) if (!want.has(email)) { try { await deleteDoc(doc(db, 'shopInvites', email)); } catch { /* gone already */ } }
  for (const [email, m] of want) {
    try {
      await setDoc(doc(db, 'shopInvites', email), { owner: me, ownerName: String((user.displayName || 'Your boss')).slice(0, 80), shopName: myShopName().slice(0, 80), memberId: m.id, name: String(m.name || '').slice(0, 60), role: m.role, perms: m.perms, updatedAt: new Date().toISOString() });
      delete inviteErr[m.id];
      const uid = joinedBy[m.id];
      if (uid) await setDoc(doc(db, 'shops', me, 'members', uid), { role: m.role, perms: m.perms, name: String(m.name || '').slice(0, 60) }, { merge: true });
    } catch { inviteErr[m.id] = 'That email is already on another shop\'s team.'; }
  }
  lastInvites = new Set(want.keys());
  if (tab === 'settings' && !teamEdit) renderSettings();
}
/* Owner: remove a person (their invite and, if they joined, their membership) */
async function dropMember(m) {
  try { await deleteDoc(doc(db, 'shopInvites', lower(m.email))); } catch { /* not there */ }
  const uid = joinedBy[m.id];
  if (uid) { try { await deleteDoc(doc(db, 'shops', user.uid, 'members', uid)); } catch { /* not there */ } }
}
/* Signed in: am I a member of someone else's shop (or invited to one)? */
async function findShop(u) {
  memberUnsubs.forEach((x) => x()); memberUnsubs = [];
  shopOf = null; pendingInvite = null; awayFrom = null;
  const email = lower(u.email);
  if (!email) return;
  let inv = null;
  try { const s = await getDoc(doc(db, 'shopInvites', email)); inv = s.exists() ? s.data() : null; } catch { inv = null; }
  if (!inv || inv.owner === u.uid) return;
  let mem = null;
  try { const s = await getDoc(doc(db, 'shops', inv.owner, 'members', u.uid)); mem = s.exists() ? s.data() : null; } catch { mem = null; }
  if (!mem) { pendingInvite = { ...inv, email }; return; }
  let on = false;
  try { const s = await getDoc(doc(db, 'shops', inv.owner)); on = s.exists() && s.data().on === true; shopOpts = (s.exists() && s.data().options) || {}; peopleOf = (s.exists() && s.data().people) || []; } catch { on = false; }
  if (!on) return; // Employees switched off: back to your own data
  if (isAway(u.uid, inv.owner)) { awayFrom = { owner: inv.owner, shopName: inv.shopName, role: mem.role }; return; }
  shopOf = { owner: inv.owner, ownerName: inv.ownerName, shopName: inv.shopName, memberId: mem.memberId, role: mem.role, perms: mem.perms || {} };
  // removed, or Employees switched off: drop back to your own data right away
  memberUnsubs.push(onSnapshot(doc(db, 'shops', inv.owner, 'members', u.uid), (d) => { if (!d.exists()) leftShop('You were removed from ' + (inv.shopName || 'the shop') + '.'); else if (shopOf) { const was = JSON.stringify([shopOf.role, shopOf.perms]); shopOf.role = d.data().role; shopOf.perms = d.data().perms || {}; if (was !== JSON.stringify([shopOf.role, shopOf.perms])) { rememberShop(); for (const k of Object.keys(FRAMES)) { const f = $('p-' + k).querySelector('iframe'); if (f) f.src = FRAMES[k]; } renderHome(); } } }, () => leftShop('')));
  memberUnsubs.push(onSnapshot(doc(db, 'shops', inv.owner), (d) => { const sidesWas = JSON.stringify([shopOpts.fleet === true, shopOpts.shop !== false]); setTimeout(() => { if (shopOf && sidesWas !== JSON.stringify([shopOpts.fleet === true, shopOpts.shop !== false])) { listenFleet(fleetEnabled() ? shopOf.owner : ''); eyebrow(); fleetTabs(); schedTabShown(); renderHome(); } }, 0); const hidWas = !!shopOpts.hideMine; shopOpts = (d.exists() && d.data().options) || {}; if (shopOf && hidWas !== !!shopOpts.hideMine) { rememberShop(); listen(shopOf.owner); for (const k of Object.keys(FRAMES)) { const f = $('p-' + k).querySelector('iframe'); if (f) f.src = FRAMES[k]; } } peopleOf = (d.exists() && d.data().people) || []; if (!d.exists() || d.data().on !== true) leftShop((inv.shopName || 'The shop') + ' switched Employees off.'); }, () => leftShop('')));
}
let leftMsg = '';
// ---------- Scan a tag (Home, Shop mode): a key tag opens its job, a machine tag the machine -----------
let tagMsg = '';
function scanTag() {
  if (!window.GTScan) { tagMsg = "The scanner didn't load. Check the signal and try again."; renderHome(); return; }
  GTScan.open({ title: 'Scan a key tag or machine tag', onCode: ({ text }) => { setTimeout(() => tagFound(text), 0); } });
}
function tagFound(text) {
  const t = readTag(text);
  if (!t) { tagMsg = "That isn't a Garage Terminal key tag or machine tag."; renderHome(); return; }
  tagMsg = '';
  if (t.kind === 'job') { frameFor('jobs').src = FRAMES.jobs + '&job=' + encodeURIComponent(t.id); show('jobs'); return; }
  frameFor('machines').src = FRAMES.machines + '&m=' + encodeURIComponent(t.id); show('machines');
}
function leftShop(msg) { if (!shopOf) return; leftMsg = msg; startData(); }
function rememberShop() {
  try { if (shopOf && user) localStorage.setItem('gt-shop-of', JSON.stringify({ member: user.uid, owner: shopOf.owner, memberId: shopOf.memberId, role: shopOf.role, perms: shopOf.perms || {}, hideMine: !!shopOpts.hideMine })); else localStorage.removeItem('gt-shop-of'); } catch { /* private window */ }
}
/* Work out whose data to open, then open it (and reload any open Job_Board / Logbook tabs) */
let starting = 0;
async function startData() {
  if (!user || access !== 'ok') return;
  const n = ++starting;
  if (shopOf && leftMsg) { shopOf = null; memberUnsubs.forEach((x) => x()); memberUnsubs = []; }
  else await findShop(user);
  if (n !== starting) return;
  rememberShop();
  eyebrow();
  listen(shopOf ? shopOf.owner : user.uid);
  for (const k of Object.keys(FRAMES)) { const f = $('p-' + k).querySelector('iframe'); if (f) f.src = FRAMES[k]; }
  if (tab === 'settings') renderSettings();
}

function listen(uid) {
  unsubs.forEach((u) => u());
  records = null; projects = null; loadErr = '';
  const fail = (what) => (err) => { console.warn('shop: ' + what, err); loadErr = (what ? what + ': ' : '') + (err.message || err.code || 'unknown error'); renderHome(); };
  const gotJobs = (q) => { projects = q.docs.map((d) => ({ id: d.id, ...d.data() })); if (loadErr.startsWith('jobs')) loadErr = ''; renderHome(); };
  const member = shopOf && uid === shopOf.owner;
  const custOnly = () => query(collection(db, 'logbook', uid, 'projects'), where('kind', '==', 'customer'));
  // An employee whose shop hides My equipment may only ask for customer jobs. If the
  // shop's setting changed before this device heard about it, the full list is refused:
  // fall back to customer jobs instead of showing an error.
  const jobsFail = (err) => {
    if (member && err && err.code === 'permission-denied') {
      const i = unsubs.indexOf(stopJobs);
      stopJobs = onSnapshot(custOnly(), gotJobs, fail('jobs'));
      if (i >= 0) unsubs[i] = stopJobs; else unsubs.push(stopJobs);
      return;
    }
    fail('jobs')(err);
  };
  let stopJobs = onSnapshot(member && shopOpts.hideMine ? custOnly() : collection(db, 'logbook', uid, 'projects'), gotJobs, member && !shopOpts.hideMine ? jobsFail : fail('jobs'));
  unsubs = [
    onSnapshot(collection(db, 'logbook', uid, 'records'), (q) => { records = q.docs.map((d) => ({ id: d.id, ...d.data() })); renderHome(); }, fail('machines and parts')),
    stopJobs,
    // Job_Board's shop info (only the daily drop-off limit is used here)
    ...(user && uid === user.uid ? [onSnapshot(doc(db, 'logbook', uid, 'trackerSettings', 'team'), (d) => {
      const v = d.exists() ? d.data() || {} : {};
      team = { labels: v.labels && typeof v.labels === 'object' ? v.labels : {}, on: !!v.on, members: Array.isArray(v.members) ? v.members.filter((m) => m && m.id) : [], roles: { ...roleDefaults(), ...Object.fromEntries(Object.entries(v.roles || {}).filter(([k]) => ROLES[k]).map(([k, p]) => [k, { ...ROLES[k].perms, ...p }])) }, options: { assign: true, doneBy: true, ownTime: true, approveTime: true, ...(v.options || {}) } };
      if (lastInvites === null && (team.on || team.members.length)) syncShop(); // first load: make sure the invites match the list
      if (tab === 'settings' && !teamEdit) renderSettings();
    }, () => {})] : []),
    onSnapshot(doc(db, 'logbook', uid, 'trackerSettings', 'shop'), (d) => { const v = d.exists() ? d.data() || {} : {}; dayLimit = +v.dayLimit > 0 ? Math.round(+v.dayLimit) : 0; receiptWidth = RCPT_WIDTHS.some(([k]) => k === String(v.receiptWidth)) ? String(v.receiptWidth) : '80'; shopInfo = { name: v.name || '', phone: v.phone || '', email: v.email || '', address: v.address || '', rate: +v.rate > 0 ? +v.rate : '', footer: v.footer || '' }; del = { delivery: v.delivery === true, delivFees: v.delivFees === true, delRate: +v.delRate > 0 ? +v.delRate : '', delMin: +v.delMin > 0 ? +v.delMin : '', delFree: +v.delFree > 0 ? +v.delFree : '', delRound: v.delRound !== false }; shopName = String(v.name || ''); if (!shopOf) { appMode = ['home', 'shop', 'fleet'].includes(v.appMode) ? v.appMode : ''; fleetFlag = v.fleet === true || v.appMode === 'fleet'; shopDocSeen = true; if (syncWaiting) { syncWaiting = false; syncShop(); } } if (tab === 'settings') renderSettings(); renderHome(); }, () => {}),
  ];
  listenFleet(fleetEnabled() || (user && uid === user.uid && fleetAllowed()) ? uid : '');
  if (user && uid === user.uid) {
    unsubs.push(onSnapshot(collection(db, 'shops', uid, 'members'), (q) => {
      joinedBy = {}; q.docs.forEach((d) => { const v = d.data() || {}; if (v.memberId) joinedBy[v.memberId] = d.id; });
      if (tab === 'settings' && !teamEdit) renderSettings();
    }, () => {}));
  }
}

initFleet({
  // whose Fleet it is: the owner's account (a team member works on the owner's data)
  uid: () => (shopOf ? shopOf.owner : user && user.uid),
  user: () => user,
  records: () => records,
  show: (t) => show(t),
  // the unit in the Logbook (specs, service log, parts); '' = the machine list, to add one
  // a machine's page in the Logbook: tab 'log' (the maintenance log, the default) or 'specs' (the spec sheet)
  openMachine: (id, label, which) => openFrame('machines', FRAMES.machines + (id ? '&m=' + encodeURIComponent(id) + (which === 'specs' ? '&tab=specs' : '') : ''), label),
  // the inventory showing only the parts for one machine (the Logbook's "Show parts for")
  openParts: (id, label) => openFrame('parts', FRAMES.parts + (id ? '&for=' + encodeURIComponent(id) : ''), label),
  changed: () => { renderHome(); if (tab === 'settings' && !teamEdit) renderSettings(); },
  // who's using the app ('owner', or their member id + role) and the people units can be assigned to
  me: () => (shopOf ? { id: shopOf.memberId, role: shopOf.role, perms: { ...(ROLES[shopOf.role] || ROLES.tech).perms, ...(shopOf.perms || {}) } } : { id: 'owner', role: 'owner', perms: {} }),
  roleLabel: (k) => (k === 'owner' ? 'Owner' : roleLabel(k)),
  projects: () => projects,
  setSide: (x) => setSide(x),
  // opening a unit from the Shop side: show the Fleet side's tabs (without going back to Home)
  toFleetSide: () => { if (bothSides() && !fleetOn()) { sidePicked = 'fleet'; try { localStorage.setItem(sideKey(), 'fleet'); } catch { /* fine */ } eyebrow(); fleetTabs(); schedTabShown(); } },
  // fleet repairs as shop jobs: needs Shop mode, and a role that works in the shop's own jobs
  canStartJobs: () => shopEnabled() && (!shopOf || ['manager', 'mechanic', 'fleetmgr'].includes(shopOf.role)) && !(shopOf && shopOpts.hideMine),
  openJob: (id, label) => openFrame('jobs', FRAMES.jobs + '&job=' + encodeURIComponent(id), label),
  people: () => (shopOf ? peopleOf : [{ id: 'owner', name: (user && user.displayName) || 'You', role: 'owner' }, ...(team.on ? team.members : []).map((m) => ({ id: m.id, name: m.name, role: m.role }))]),
});

watchSession((s) => {
  const before = access;
  access = s.state === 'loading' ? 'loading' : s.state === 'guest' ? 'guest' : (!sysopOnly || (s.state === 'member' && s.isSysop)) ? 'ok' : 'waiting';
  const wasSysop = sysop;
  sysop = s.state === 'member' && !!s.isSysop;
  if (sysop !== wasSysop && user && access === 'ok') fleetAccessChanged();
  document.querySelector('.sh-tabs').hidden = access !== 'ok';
  $('shGear').hidden = access !== 'ok';
  if (access === 'ok' && before !== 'ok' && user) startData();
  if (access !== 'ok') { unsubs.forEach((x) => x()); unsubs = []; records = projects = null; show('home'); }
  renderHome();
});

onAuthStateChanged(auth, (u) => {
  const was = user && user.uid;
  user = u;
  authKnown = true;
  listenMail();
  if (u && access === 'ok') startData();
  else { unsubs.forEach((x) => x()); unsubs = []; records = projects = null; memberUnsubs.forEach((x) => x()); memberUnsubs = []; shopOf = null; pendingInvite = null; rememberShop(); listenFleet(''); }
  // pages already open in a tab sign in or out with the app (startData reloads them once it knows whose shop)
  if (!u && was) for (const n of Object.keys(FRAMES)) { const f = $('p-' + n).querySelector('iframe'); if (f) f.src = FRAMES[n]; }
  renderHome();
});
finishRedirectSignIn().catch(() => { /* shown as signed out */ });

// ---------- home ------------------------------------------------------------------------

// job parts (p.parts) plus parts on each task (t.parts), like Job_Board's allParts
const allParts = (p) => [
  ...(Array.isArray(p.parts) ? p.parts : []),
  ...(Array.isArray(p.tasks) ? p.tasks : []).flatMap((t) => (t && Array.isArray(t.parts) ? t.parts : [])),
];
// your own clock: entries say who (e.by = person id; missing = the owner) once Employees' own-time is on
const myPid = () => (shopOf ? shopOf.memberId : 'owner');
const tlog = (p) => (p && p.time && Array.isArray(p.time.log) ? p.time.log : []);
const running = (p) => tlog(p).find((e) => e && !e.manual && !e.end && e.start && (e.by || 'owner') === myPid());
// time waiting for approval (Employees step 4): who may approve, and the shop's options
let shopOpts = {};
let peopleOf = []; // member: the shop's people (names for the approval list)
const canApproveTime = () => (shopOf ? !!(shopOf.perms && shopOf.perms.approveTime) && shopOpts.approveTime !== false : team.on && team.options.approveTime !== false);
const tMsOf = (e) => (e.manual ? (Number(e.minutes) || 0) * 60000 : Math.max(0, (e.end || Date.now()) - e.start));
const jobNo = (p) => (p.kind === 'customer' && p.jobNo ? 'J-' + String(p.jobNo).padStart(3, '0') : '');
const dur = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
const shortDay = (key) => new Date(key + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });

function whenLabel(key, today) {
  if (key < today) return { text: 'Overdue · ' + shortDay(key), cls: 'late' };
  if (key === today) return { text: 'Today', cls: 'hot' };
  if (key === addDays(today, 1)) return { text: 'Tomorrow', cls: 'hot' };
  return { text: shortDay(key), cls: '' };
}

const card = (go, main, sub, right) =>
  `<button type="button" class="sh-card" data-go="${go}"><span><b>${main}</b>${sub ? `<span class="sh-sub">${sub}</span>` : ''}</span>${right || ''}</button>`;

// ---------- schedule ---------------------------------------------------------------------
// Customer jobs' drop-offs, pickups and promised dates (the same fields as Job_Board's Schedule):
// 4 weeks (this week + the next 3) or a whole month; pick a day to see it and book a drop-off on it.
// Only with Shop mode on (the tab is hidden otherwise).
let schedView = (() => { try { return localStorage.getItem('gt-sched-view') === 'month' ? 'month' : '4w'; } catch { return '4w'; } })();
let schedDay = '';   // picked day (YYYY-MM-DD), '' = today
let schedShift = 0;  // 4 weeks: weeks moved from this week; month: months moved from this month
// weeks start on Sunday
const weekStart = (k) => { const d = new Date(k + 'T12:00:00'); return addDays(k, -d.getDay()); };
function schedTabShown() {
  const b = document.querySelector('.sh-tabs [data-tab="schedule"]');
  const on = shopEnabled() && !fleetOn();
  if (b) b.hidden = !on;
  if (!on && tab === 'schedule') show('home');
}
function schedItems(k) {
  const out = [];
  for (const p of projects || []) {
    if (!p || p.kind !== 'customer') continue;
    const c = p.customer || {};
    if (c.dropOff === k) out.push({ t: 'drop', p, time: c.dropTime || '' });
    if (c.pickup === k && p.status !== 'Done') out.push({ t: 'pick', p, time: c.pickupTime || '' });
    if (c.promised && String(c.promised).slice(0, 10) === k && p.status !== 'Done' && p.status !== 'Ready for pickup') out.push({ t: 'prom', p, time: '' });
  }
  const key = (x) => (x.time || '99:99') + (x.t === 'prom' ? '1' : '0');
  return out.sort((a, b) => key(a).localeCompare(key(b)));
}
function renderSchedule() {
  const box = $('p-schedule');
  if (!box) return;
  if (!projects) { box.innerHTML = `<p class="sh-muted sh-pad">${loadErr ? esc("Couldn't load the schedule: " + loadErr) : 'Loading…'}</p>`; return; }
  const today = dayKey(), day = schedDay || today;
  const fmt = (k, o) => new Date(k + 'T12:00:00').toLocaleDateString('en-US', o);
  let first, last, label, inMonth = () => true;
  if (schedView === 'month') {
    const t = new Date(today + 'T12:00:00'); const m = new Date(t.getFullYear(), t.getMonth() + schedShift, 1, 12);
    const mEnd = new Date(m.getFullYear(), m.getMonth() + 1, 0, 12);
    first = weekStart(dayKey(m.getTime())); last = addDays(weekStart(dayKey(mEnd.getTime())), 6);
    label = m.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const mm = m.getMonth(); inMonth = (k) => new Date(k + 'T12:00:00').getMonth() === mm;
  } else {
    first = addDays(weekStart(today), schedShift * 7); last = addDays(first, 27);
    label = `${fmt(first, { month: 'short', day: 'numeric' })} – ${fmt(last, { month: 'short', day: 'numeric' })}`;
  }
  const cells = [];
  for (let k = first; k <= last; k = addDays(k, 1)) cells.push(k);
  const drops = (k) => schedItems(k).filter((x) => x.t === 'drop').length;
  const dots = (k) => { const it = schedItems(k); const n = (t) => it.filter((x) => x.t === t).length;
    return ['drop', 'pick', 'prom'].map((t) => (n(t) ? `<i class="${t}">${n(t) > 1 ? n(t) : ''}</i>` : '')).join(''); };
  const grid = `<div class="sh-cal" role="grid" aria-label="${esc(label)}">
    ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<span class="sh-calh" aria-hidden="true">${d}</span>`).join('')}
    ${cells.map((k) => { const n = schedItems(k).length, dn = new Date(k + 'T12:00:00').getDate();
      const full = dayLimit && drops(k) >= dayLimit;
      return `<button type="button" data-calday="${k}" class="${k === today ? 'today ' : ''}${inMonth(k) ? '' : 'out '}${k < today ? 'past ' : ''}${full ? 'full' : ''}" aria-pressed="${k === day}" aria-label="${esc(fmt(k, { weekday: 'long', month: 'long', day: 'numeric' }))}, ${n} booking${n === 1 ? '' : 's'}${full ? ', full' : ''}"><b>${dn === 1 ? esc(fmt(k, { month: 'short' })) + ' ' : ''}${dn}</b><span class="sh-dots">${dots(k)}</span></button>`; }).join('')}
  </div>`;
  const items = schedItems(day), dn = drops(day);
  const tm = (t) => { if (!/^\d{1,2}:\d{2}/.test(t || '')) return ''; const [h, mi] = t.split(':').map(Number); return `${(h % 12) || 12}:${String(mi).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`; };
  const row = ({ t, p, time }) => { const c = p.customer || {}, who = c.name || 'Customer';
    // customer.inBy 'collect' = we pick it up from them; customer.ret 'deliver' = we take it back (Job_Board)
    const head = t === 'drop' ? (delOn() && c.inBy === 'collect' ? `Pick up from ${esc(who)}` : `${esc(who)} drops off`) : t === 'pick' ? (delOn() && c.ret === 'deliver' ? `Deliver to ${esc(who)}` : `${esc(who)} picks up`) : `Promised: ${esc(String(p.title || '').trim() || jobNo(p) || 'Job')}`;
    const sub = esc([jobNo(p), t === 'prom' ? who : (p.machine || p.title), t === 'drop' ? c.complaint : p.status].filter(Boolean).join(' · '));
    const pill = t === 'drop' ? (p.status === 'Not started' || !p.status ? '<span class="sh-pill steel">Expected</span>' : '<span class="sh-pill ok">In</span>')
      : t === 'pick' ? (delOn() && c.ret === 'deliver' ? '<span class="sh-pill ok">Delivery</span>' : '<span class="sh-pill ok">Out</span>') : (day < today ? '<span class="sh-pill over">Overdue</span>' : '<span class="sh-pill warn">Due</span>');
    return `<button type="button" class="sh-card sh-sched ${t === 'pick' ? 'pick' : ''}" data-openjob="${esc(p.id)}"><span class="sh-tm">${t === 'prom' ? 'due' : esc(tm(time) || '—')}</span><span style="flex:1;min-width:0"><b>${head}</b><span class="sh-sub">${sub}</span></span>${pill}</button>`; };
  const limitTxt = dayLimit ? `${dn} of ${dayLimit} coming in` : `${dn} coming in`;
  box.innerHTML = `<div class="sh-pad sh-schedpage">
    ${shopClockOn() && seesAllClock() ? whosInHtml() : ''}
    <div class="sh-seg" role="group" aria-label="How much to show"><button type="button" data-schedview="4w" aria-pressed="${schedView === '4w'}">4 weeks</button><button type="button" data-schedview="month" aria-pressed="${schedView === 'month'}">Month</button></div>
    <div class="sh-calbar"><button type="button" class="sh-btn ghost sm" data-schedmove="-1" aria-label="${schedView === 'month' ? 'Previous month' : 'Earlier'}">‹</button><b>${esc(label)}</b><button type="button" class="sh-btn ghost sm" data-schedmove="1" aria-label="${schedView === 'month' ? 'Next month' : 'Later'}">›</button>${schedShift || day !== today ? '<button type="button" class="sh-btn ghost sm" data-schedtoday>Today</button>' : ''}</div>
    ${grid}
    <p class="sh-calkey" aria-hidden="true"><i class="drop"></i>Coming in <i class="pick"></i>Going back <i class="prom"></i>Promised${dayLimit ? ' <span class="full">Full day</span>' : ''}</p>
    <section aria-labelledby="h-schedday"><h2 class="sh-h2" id="h-schedday">${esc(fmt(day, { weekday: 'long', month: 'short', day: 'numeric' }))} <small>${esc(limitTxt)}</small></h2>
      ${items.length ? items.map(row).join('') : `<p class="sh-empty">Nothing booked${day === today ? ' today' : ''}.</p>`}
      ${day >= today ? `<button type="button" class="sh-btn" data-book="${day}" style="width:100%;margin-top:8px">+ Schedule on ${esc(fmt(day, { weekday: 'short', month: 'short', day: 'numeric' }))}</button>
      ${dayLimit && dn >= dayLimit ? `<p class="sh-foot" style="color:var(--warn)">This day already has ${dn} of ${dayLimit} jobs coming in. You can still schedule it.</p>` : ''}` : ''}
    </section></div>`;
}
document.addEventListener('click', (e) => {
  const t = (q) => e.target.closest('#p-schedule ' + q);
  if (t('[data-calday]')) { schedDay = t('[data-calday]').dataset.calday; renderSchedule(); return; }
  if (t('[data-schedview]')) { schedView = t('[data-schedview]').dataset.schedview; schedShift = 0; try { localStorage.setItem('gt-sched-view', schedView); } catch { /* fine */ } renderSchedule(); return; }
  if (t('[data-schedmove]')) { schedShift += +t('[data-schedmove]').dataset.schedmove * (schedView === 'month' ? 1 : 4); if (schedView === 'month') schedShift = Math.round(schedShift); renderSchedule(); return; }
  if (t('[data-schedtoday]')) { schedShift = 0; schedDay = ''; renderSchedule(); return; }
  if (t('[data-openjob]')) { frameFor('jobs').src = '/apps/job-board?shop=1&job=' + encodeURIComponent(t('[data-openjob]').dataset.openjob); show('jobs'); return; }
  if (t('[data-book]')) { frameFor('jobs').src = '/apps/job-board?shop=1&book=' + encodeURIComponent(t('[data-book]').dataset.book); show('jobs'); return; }
});
// Job_Board (inside the Jobs tab) says when a booking started here was saved: come back to the Schedule on that day
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data) return;
  if (e.data.gt === 'go' && e.data.tab === 'home') { show('home'); return; }
  // Job_Board's Key tag / the Logbook's QR tag: print a QR tag on the label printer (src/shop/tags.js)
  if (e.data.gt === 'tag') { const labs = tagLabels(e.data, location.origin, shopOf ? shopOf.shopName || '' : myShopName()); if (labs.length) { openTags(labs, e.data.kind); armBack(); } return; }
  if (e.data.gt === 'go' && e.data.tab === 'upgrade') { openUpgrade(); return; }
  // Job_Board's Shop info / Settings links (?shop=1): open Settings at that field (Shop info, delivery
  // fees or the receipt printer), unfolding its section
  if (e.data.gt === 'settings') { openSettingsAt(String(e.data.focus || 'name')); return; }
  if (e.data.gt === 'paid') { showPaid(String(e.data.feature || ''), +e.data.n || 0); return; }
  // the Logbook opened from a fleet unit (Spec sheet / Parts / Maintenance log): the phone's back button on its first
  // screen returns to the unit, like the ‹ Back bar
  if (e.data.gt === 'frameback') { if (frameBack) { const t = frameBack.tab; frameBack = null; frameBar(); showBack(t); } return; }
  if (e.data.gt !== 'booked') return;
  if (/^\d{4}-\d{2}-\d{2}$/.test(e.data.day || '')) schedDay = e.data.day;
  // (Job_Board saved the job before saying so; leave its frame alone, it has moved on to its own Schedule)
  show('schedule');
});

// ---------- clocks ----------------------------------------------------------------------
// Settings → Clocks (owner): Job clocks (time on a job, Job_Board's clock; on by default) for every
// shop, and with Employees on the Shop clock (clock in / out for the day, for payroll; off by default):
// Owner clocks in too, Job clocks need clock-in first, overtime hours, round to 15 minutes.
// Saved in team.options → shops/{owner}.options. One doc per person per day:
// logbook/{owner}/clock/{personId}_{YYYY-MM-DD} = {person, name, day, in, out, breaks:[{s,e}], note, edited, editedBy, ok, okBy, okAt}
// (times are ISO strings; a shift past midnight stays on the day it started).
const clockOpts = () => (shopOf ? shopOpts : team.options) || {};
const jobClocksOn = () => clockOpts().jobClocks !== false;
const shopClockOn = () => clockOpts().shopClock === true && (shopOf ? true : team.on);
const mustClock = () => shopClockOn() && (!!shopOf || clockOpts().ownerClock === true);
const clockOwner = () => (shopOf ? shopOf.owner : user && user.uid);
const seesAllClock = () => !shopOf || !!(shopOf.perms && shopOf.perms.approveTime);
let clockDays = {}; let clockKey = ''; let clockUnsub = null; let clockErr = '';
let tsWeek = 0; let tsPick = ''; // timesheet: 0 this week, -1 last week; picked docId
let tsFrom = 'home'; // the tab the timesheet was opened from (its Back button returns there)
function syncClockListen() {
  const owner = clockOwner();
  const want = user && owner && shopClockOn() ? `${owner}|${seesAllClock() ? 'all' : myPid()}|${weekStart(dayKey())}` : '';
  if (want === clockKey) return;
  clockKey = want; if (clockUnsub) { clockUnsub(); clockUnsub = null; } clockDays = {}; clockErr = '';
  if (!want) { noteClock(); return; }
  const col = collection(db, 'logbook', owner, 'clock');
  const q = seesAllClock() ? query(col, where('day', '>=', addDays(weekStart(dayKey()), -14))) : query(col, where('person', '==', myPid()));
  clockUnsub = onSnapshot(q, (snap) => { clockDays = {}; snap.docs.forEach((d) => { clockDays[d.id] = d.data(); }); noteClock(); if (tab === 'home') renderHome(); if (tab === 'timesheet') renderTimesheet(); },
    (err) => { clockErr = err.message || err.code || 'error'; if (tab === 'home') renderHome(); });
}
const isoAt = (day, hhmm) => new Date(`${day}T${hhmm}:00`).toISOString();
const hhmmOf = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const clockT = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '—');
const r15 = (ms) => (clockOpts().round15 ? Math.round(ms / 900000) * 900000 : ms);
function workedMs(d, now = Date.now()) {
  if (!d || !d.in) return 0;
  const a = r15(+new Date(d.in)), b = d.out ? r15(+new Date(d.out)) : now;
  const br = (d.breaks || []).reduce((n, x) => n + Math.max(0, (x.e ? +new Date(x.e) : (d.out ? +new Date(d.out) : now)) - +new Date(x.s)), 0);
  return Math.max(0, b - a - br);
}
const hrs = (ms) => (ms / 3600000).toFixed(1);
const myOpenDay = () => Object.entries(clockDays).filter(([, d]) => d.person === myPid() && d.in && !d.out).sort((a, b) => b[1].day.localeCompare(a[1].day))[0] || null;
// tell Job_Board (inside the Jobs tab, same site) whether job clocks are locked until clock-in
function noteClock() {
  try {
    const need = !!user && mustClock() && clockOpts().clockFirst !== false;
    localStorage.setItem('gt-on-clock', JSON.stringify({ uid: user ? user.uid : '', owner: clockOwner() || '', need, on: !!myOpenDay() }));
  } catch { /* private window */ }
}
async function saveDay(id, d) {
  const mine = d.person === myPid();
  const data = { ...d, updatedAt: new Date().toISOString() };
  if (shopOf && !seesAllClock()) data.ok = false; // employees can't approve their own time
  else if (mine && !('ok' in d)) data.ok = true; // the owner's / an approver's own time
  clockDays[id] = data; noteClock();
  await setDoc(doc(db, 'logbook', clockOwner(), 'clock', id), JSON.parse(JSON.stringify(data)));
}
// clocking out also stops your running job clock
async function stopMyJobClock() {
  for (const p of projects || []) {
    const r = running(p); if (!r) continue;
    const log = tlog(p).map((e) => (e === r ? { ...e, end: Date.now() } : e));
    try { await setDoc(doc(db, 'logbook', clockOwner(), 'projects', p.id), { time: { ...(p.time || {}), log } }, { merge: true }); } catch { /* shown in Job_Board */ }
  }
}
let clockOutOpen = false;
function shopClockHtml() {
  if (!mustClock()) return shopClockOn() && seesAllClock() ? whosInHtml() : '';
  if (clockErr) return `<p class="sh-empty">Shop clock: ${esc(clockErr)}</p>`;
  const now = Date.now(), today = dayKey(), me = myPid();
  const open = myOpenDay();
  const weekMs = Object.values(clockDays).filter((d) => d.person === me && d.day >= weekStart(today)).reduce((n, d) => n + workedMs(d, now), 0);
  const jobToday = (projects || []).reduce((n, p) => n + tlog(p).filter((e) => e && !e.manual && (e.by || 'owner') === me && e.start && dayKey(e.start) === today && !e.rejected).reduce((m, e) => m + tMsOf(e), 0), 0);
  const split = (worked) => (jobClocksOn() ? `<div class="sh-kv"><span>On jobs (billable)</span><b>${dur(jobToday)}</b></div><div class="sh-kv"><span>Shop time</span><b>${dur(Math.max(0, worked - jobToday))}</b></div>` : '');
  let h;
  if (open && open[1].day < today && now - +new Date(open[1].in) > 16 * 3600000) {
    const [id, d] = open;
    h = `<div class="sh-big warn"><span class="sh-state" style="color:var(--warn)">Still clocked in</span>
      <b>You didn't clock out on ${esc(shortDay(d.day))} (in at ${esc(clockT(d.in))}).</b>
      <form class="sh-formrow" data-fixout="${esc(id)}"><label class="sh-foot" style="margin:0">What time did you leave?<input type="time" name="t" required value="17:00"></label><button type="submit" class="sh-btn">Save</button></form>
      <p class="sh-foot" style="margin:0">It shows as Edited on the timesheet.</p></div>`;
  } else if (open) {
    const [id, d] = open; const worked = workedMs(d, now); const onBreak = (d.breaks || []).some((x) => !x.e);
    const rj = jobClocksOn() ? (projects || []).map((p) => [p, running(p)]).find(([, r]) => r) : null;
    h = clockOutOpen ? `<div class="sh-big"><span class="sh-state">Clock out · ${esc(shortDay(d.day))}</span>
        <div class="sh-kv"><span>In</span><b>${esc(clockT(d.in))}</b></div>
        ${(d.breaks || []).map((x) => `<div class="sh-kv"><span>Break</span><b>${esc(clockT(x.s))} – ${esc(x.e ? clockT(x.e) : 'now')}</b></div>`).join('')}
        <div class="sh-kv"><span>Out</span><b>${esc(clockT(new Date().toISOString()))}</b></div>
        <div class="sh-kv"><span><b>Worked</b></span><b>${dur(worked)}</b></div>
        ${rj ? `<p class="sh-foot" style="margin:0;color:var(--warn)">Your job clock on ${esc([jobNo(rj[0]), rj[0].title].filter(Boolean).join(' · '))} is running; it stops when you clock out.</p>` : ''}
        <label class="sh-foot" style="margin:0">Note (optional)<input type="text" id="shClockNote" maxlength="300" placeholder="e.g. left early for the parts run" value="${esc(d.note || '')}"></label>
        <div class="sh-formbtns"><button type="button" class="sh-btn" data-clockout="${esc(id)}">Clock out now</button><button type="button" class="sh-btn ghost" data-clockcancel>Cancel</button></div></div>`
      : `<div class="sh-big on"><div class="sh-row"><span class="sh-state" style="color:${onBreak ? 'var(--warn)' : 'var(--ok)'}">● ${onBreak ? 'On break' : 'On the clock'}</span><span class="sh-sub">since ${esc(clockT(d.in))}${d.day < today ? ' ' + esc(shortDay(d.day)) : ''}</span></div>
        <span class="sh-bigtime">${dur(worked)}</span>
        ${rj ? `<div class="sh-row"><span class="sh-sub">On a job now</span><b>${esc([jobNo(rj[0]), rj[0].title].filter(Boolean).join(' · '))}</b></div>` : ''}
        <div class="sh-two"><button type="button" class="sh-btn ghost" data-break="${esc(id)}">${onBreak ? 'End break' : 'Start break'}</button><button type="button" class="sh-btn" data-clockoutask>Clock out</button></div>
        <div class="sh-kv"><span>This week</span><b>${dur(weekMs)}</b></div>${d.day === today ? split(worked) : ''}</div>`;
  } else {
    const t = clockDays[me + '_' + today];
    h = t && t.out ? `<div class="sh-big"><span class="sh-state">Clocked out at ${esc(clockT(t.out))}</span><span class="sh-bigtime">${dur(workedMs(t))}</span>
        <div class="sh-kv"><span>This week</span><b>${dur(weekMs)}</b></div>${split(workedMs(t))}
        <button type="button" class="sh-btn ghost" data-clockback="${esc(me + '_' + today)}">Clock back in</button></div>`
      : `<div class="sh-big"><span class="sh-state">Not clocked in</span><span class="sh-bigtime">${esc(new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }))}</span>
        <button type="button" class="sh-btn ok" data-clockin style="min-height:56px;font-size:17px">Clock in</button>
        <span class="sh-sub">This week so far: ${dur(weekMs)}${jobClocksOn() && clockOpts().clockFirst !== false ? ' · job clocks unlock when you clock in' : ''}</span></div>`;
  }
  return `<section aria-label="Shop clock">${h}${seesAllClock() ? whosInHtml(true) : '<button type="button" class="sh-linkbtn" style="color:var(--accent)" data-timesheet>My hours →</button>'}</section>`;
}
function whosInHtml(small) {
  const inNow = Object.values(clockDays).filter((d) => d.in && !d.out).map((d) => d.name || 'Someone');
  const look = needsLook().length;
  return `<button type="button" class="sh-card" data-timesheet${small ? ' style="margin-top:8px"' : ''}><span style="flex:1;min-width:0"><b>Timesheet</b><span class="sh-sub">${inNow.length ? 'In now: ' + esc(inNow.join(', ')) : 'Nobody clocked in'}${look ? ` · ${look} to look at` : ''}</span></span><span class="sh-pill ${look ? 'warn' : 'steel'}">${look ? 'Look' : 'Open'}</span></button>`;
}
function needsLook() {
  const today = dayKey();
  return Object.entries(clockDays).filter(([, d]) => (d.edited && !d.ok) || (d.in && !d.out && d.day < addDays(today, -1)));
}
function clockPeople() {
  // owner row: when the owner clocks in (or has hours); employees: everyone for approvers, else just you
  const list = shopOf ? peopleOf.map((p) => ({ id: p.id, name: p.name })) : [{ id: 'owner', name: user.displayName || 'You' }, ...team.members.map((m) => ({ id: m.id, name: m.name }))];
  const has = new Set(Object.values(clockDays).map((d) => d.person));
  return list.filter((p) => (seesAllClock() || p.id === myPid()) && (p.id !== 'owner' || clockOpts().ownerClock === true || has.has('owner')));
}
function renderTimesheet() {
  const box = $('p-timesheet'); if (!box) return;
  if (!shopClockOn()) { box.innerHTML = '<p class="sh-empty sh-pad">The shop clock is off.</p>'; return; }
  const start = addDays(weekStart(dayKey()), tsWeek * 7), days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(start, i));
  const ot = +clockOpts().otHours > 0 ? +clockOpts().otHours : 40;
  const people = clockPeople();
  const all = seesAllClock();
  const cell = (p, k) => { const id = p.id + '_' + k, d = clockDays[id];
    if (!d) return '<td>–</td>';
    const flag = (d.edited && !d.ok) || (d.in && !d.out && k < dayKey());
    return `<td><button type="button" class="sh-tsbtn${flag ? ' flag' : ''}${tsPick === id ? ' on' : ''}" data-tspick="${esc(id)}">${d.out ? hrs(workedMs(d)) : '•'}${flag ? '*' : ''}</button></td>`; };
  const rows = people.map((p) => { const ms = days.reduce((n, k) => n + workedMs(clockDays[p.id + '_' + k]), 0); const over = ms / 3600000 - ot;
    return `<tr><td class="n">${esc(p.name)}</td>${days.map((k) => cell(p, k)).join('')}<td class="tot">${hrs(ms)}${over > 0 ? `<span class="ot">+${over.toFixed(1)} OT</span>` : ''}</td></tr>`; }).join('');
  const pick = tsPick && clockDays[tsPick];
  const canEdit = pick && (all || pick.person === myPid());
  const pickHtml = pick ? `<section class="sh-big" aria-label="Day details"><span class="sh-state">${esc(pick.name || '')} · ${esc(shortDay(pick.day))}</span>
      ${canEdit ? `<form class="sh-tsform" data-tsedit="${esc(tsPick)}">
        <label>In<input type="time" name="in" value="${pick.in ? hhmmOf(pick.in) : ''}" required></label>
        <label>Out<input type="time" name="out" value="${pick.out ? hhmmOf(pick.out) : ''}"></label>
        <button type="submit" class="sh-btn ghost">Save times</button></form>` : `<div class="sh-kv"><span>In</span><b>${esc(clockT(pick.in))}</b></div><div class="sh-kv"><span>Out</span><b>${esc(clockT(pick.out))}</b></div>`}
      ${(pick.breaks || []).map((x) => `<div class="sh-kv"><span>Break</span><b>${esc(clockT(x.s))} – ${esc(clockT(x.e))}</b></div>`).join('')}
      <div class="sh-kv"><span><b>Worked</b></span><b>${pick.out ? hrs(workedMs(pick)) + ' h' : 'still clocked in'}</b></div>
      ${pick.note ? `<p class="sh-foot" style="margin:0">Note: ${esc(pick.note)}</p>` : ''}
      ${pick.edited ? `<p class="sh-foot" style="margin:0;color:var(--warn)">Edited${pick.editedBy ? ' by ' + esc(pick.editedBy) : ''}${pick.ok ? ' · OK’d' : ''}</p>` : ''}
      ${all && !pick.ok && pick.out ? `<button type="button" class="sh-btn" data-tsok="${esc(tsPick)}">OK this day</button>` : ''}
      <p class="sh-foot" id="shTsMsg" role="status" style="margin:0"></p></section>` : '';
  const look = needsLook().filter(([id]) => days.includes(clockDays[id].day) || tsWeek === 0);
  const toOk = Object.entries(clockDays).filter(([, d]) => days.includes(d.day) && d.out && !d.ok);
  box.innerHTML = `<div class="sh-pad sh-schedpage">
    <button type="button" class="sh-linkbtn" style="color:var(--accent);align-self:flex-start;min-height:40px" data-tsback>← Back to ${esc(TITLES[tsFrom] || 'Home')}</button>
    <div class="sh-seg" role="group" aria-label="Which week"><button type="button" data-tsweek="0" aria-pressed="${tsWeek === 0}">This week</button><button type="button" data-tsweek="-1" aria-pressed="${tsWeek === -1}">Last week</button></div>
    <b class="sh-tsrange">${esc(new Date(start + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))} – ${esc(new Date(days[6] + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))}</b>
    ${people.length ? `<div class="sh-tswrap"><table class="sh-ts"><thead><tr><th>Who</th>${days.map((k) => `<th>${esc(new Date(k + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'narrow' }))}<br>${new Date(k + 'T12:00:00').getDate()}</th>`).join('')}<th>Total</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="sh-foot" style="margin:0">Hours per day${clockOpts().round15 ? ', in and out rounded to 15 minutes' : ''}. • = still clocked in, * = needs a look. Overtime after ${ot} h a week. Tap a day for its times.</p>` : '<p class="sh-empty">No hours yet this week.</p>'}
    ${pickHtml}
    ${all && look.length ? `<section><h2 class="sh-h2">Needs a look <small>${look.length}</small></h2>${look.map(([id, d]) => `<button type="button" class="sh-card" data-tspick="${esc(id)}"><span style="flex:1;min-width:0"><b>${esc(d.name || '')} · ${esc(shortDay(d.day))}</b><span class="sh-sub">${d.out ? `Edited: ${esc(clockT(d.in))} – ${esc(clockT(d.out))}` : 'Never clocked out'}</span></span><span class="sh-pill warn">Look</span></button>`).join('')}</section>` : ''}
    ${all ? `<div class="sh-two"><button type="button" class="sh-btn ghost" data-tscsv>Export CSV</button><button type="button" class="sh-btn" data-tsokall ${toOk.length ? '' : 'disabled'}>${toOk.length ? `OK week (${toOk.length})` : 'All OK’d'}</button></div><p class="sh-foot" id="shTsAll" role="status" style="margin:0"></p>` : ''}
  </div>`;
}
document.addEventListener('click', async (e) => {
  const t = (q) => e.target.closest(q);
  if (t('[data-timesheet]')) { if (tab !== 'timesheet') tsFrom = tab; show('timesheet'); return; }
  if (t('#p-timesheet [data-tsback]')) { show(tsFrom in TITLES && tsFrom !== 'timesheet' ? tsFrom : 'home'); return; }
  if (t('#p-home [data-clockin]')) {
    const id = myPid() + '_' + dayKey();
    try { await saveDay(id, { person: myPid(), name: String((shopOf ? (peopleOf.find((p) => p.id === myPid()) || {}).name : user.displayName) || user.displayName || 'Me').slice(0, 60), day: dayKey(), in: new Date().toISOString(), out: '', breaks: [] }); } catch (err) { clockErr = "couldn't clock in: " + (err.message || err.code); }
    renderHome(); return;
  }
  if (t('#p-home [data-break]')) { const id = t('[data-break]').dataset.break, d = clockDays[id]; if (!d) return; const now = new Date().toISOString();
    const br = [...(d.breaks || [])]; const i = br.findIndex((x) => !x.e); if (i >= 0) br[i] = { ...br[i], e: now }; else br.push({ s: now, e: '' });
    try { await saveDay(id, { ...d, breaks: br }); } catch (err) { clockErr = err.message || err.code; } renderHome(); return; }
  if (t('#p-home [data-clockoutask]')) { clockOutOpen = true; renderHome(); return; }
  if (t('#p-home [data-clockcancel]')) { clockOutOpen = false; renderHome(); return; }
  if (t('#p-home [data-clockout]')) { const id = t('[data-clockout]').dataset.clockout, d = clockDays[id]; if (!d) return; const now = new Date().toISOString();
    const note = ($('shClockNote') && $('shClockNote').value.trim()) || '';
    const br = (d.breaks || []).map((x) => (x.e ? x : { ...x, e: now }));
    clockOutOpen = false;
    try { await saveDay(id, { ...d, breaks: br, out: now, ...(note ? { note: note.slice(0, 300) } : {}) }); await stopMyJobClock(); } catch (err) { clockErr = err.message || err.code; }
    renderHome(); return; }
  if (t('#p-home [data-clockback]')) { const id = t('[data-clockback]').dataset.clockback, d = clockDays[id]; if (!d) return;
    try { await saveDay(id, { ...d, breaks: [...(d.breaks || []), { s: d.out, e: new Date().toISOString() }], out: '' }); } catch (err) { clockErr = err.message || err.code; } renderHome(); return; }
  if (t('#p-timesheet [data-tsweek]')) { tsWeek = +t('[data-tsweek]').dataset.tsweek; tsPick = ''; renderTimesheet(); return; }
  if (t('[data-tspick]')) { const id = t('[data-tspick]').dataset.tspick; tsPick = tsPick === id ? '' : id; if (tab !== 'timesheet') show('timesheet'); else renderTimesheet(); return; }
  if (t('#p-timesheet [data-tsok]')) { const id = t('[data-tsok]').dataset.tsok, d = clockDays[id];
    try { await saveDay(id, { ...d, ok: true, okBy: myPid(), okAt: new Date().toISOString() }); } catch (err) { $('shTsMsg').textContent = "Couldn't save: " + (err.message || err.code); return; } renderTimesheet(); return; }
  if (t('#p-timesheet [data-tsokall]')) { const start = addDays(weekStart(dayKey()), tsWeek * 7), end = addDays(start, 6); let n = 0;
    for (const [id, d] of Object.entries(clockDays)) { if (d.day >= start && d.day <= end && d.out && !d.ok) { try { await saveDay(id, { ...d, ok: true, okBy: myPid(), okAt: new Date().toISOString() }); n++; } catch { /* keep going */ } } }
    renderTimesheet(); if ($('shTsAll')) $('shTsAll').textContent = `OK'd ${n} day${n === 1 ? '' : 's'}.`; return; }
  if (t('#p-timesheet [data-tscsv]')) { const start = addDays(weekStart(dayKey()), tsWeek * 7), end = addDays(start, 6);
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Person', 'Day', 'In', 'Out', 'Break minutes', 'Hours', 'Edited', "OK'd", 'Note'].map(q).join(',')];
    Object.values(clockDays).filter((d) => d.day >= start && d.day <= end).sort((a, b) => (a.name || '').localeCompare(b.name || '') || a.day.localeCompare(b.day)).forEach((d) => {
      const brk = (d.breaks || []).reduce((n, x) => n + (x.e ? (+new Date(x.e) - +new Date(x.s)) / 60000 : 0), 0);
      lines.push([d.name, d.day, d.in ? clockT(d.in) : '', d.out ? clockT(d.out) : '', Math.round(brk), d.out ? hrs(workedMs(d)) : '', d.edited ? 'yes' : '', d.ok ? 'yes' : '', d.note || ''].map(q).join(','));
    });
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = `timesheet-${start}.csv`; document.body.append(a); a.click(); a.remove(); return; }
});
document.addEventListener('submit', async (e) => {
  const fx = e.target.closest('[data-fixout]');
  if (fx) { e.preventDefault(); const id = fx.dataset.fixout, d = clockDays[id]; if (!d) return; const t = new FormData(fx).get('t');
    let out = isoAt(d.day, t); if (out <= d.in) out = isoAt(addDays(d.day, 1), t);
    try { await saveDay(id, { ...d, out, breaks: (d.breaks || []).map((x) => (x.e ? x : { ...x, e: out })), edited: true, editedBy: String(d.name || '').slice(0, 60) }); } catch (err) { clockErr = err.message || err.code; }
    renderHome(); return; }
  const te = e.target.closest('[data-tsedit]');
  if (te) { e.preventDefault(); const id = te.dataset.tsedit, d = clockDays[id]; if (!d) return; const f = new FormData(te);
    const inIso = isoAt(d.day, f.get('in')); let out = f.get('out') ? isoAt(d.day, f.get('out')) : ''; if (out && out <= inIso) out = isoAt(addDays(d.day, 1), f.get('out'));
    const me = shopOf ? ((peopleOf.find((p) => p.id === myPid()) || {}).name || user.displayName) : (user.displayName || 'Owner');
    const approver = seesAllClock();
    try { await saveDay(id, { ...d, in: inIso, out, edited: true, editedBy: String(me || '').slice(0, 60), ...(approver ? { ok: true, okBy: myPid(), okAt: new Date().toISOString() } : { ok: false }) }); } catch (err) { $('shTsMsg').textContent = "Couldn't save: " + (err.message || err.code); return; }
    renderTimesheet(); return; }
});
function clocksSection() {
  if (shopOf) return '';
  const o = team.options || {};
  const sw = (k, on, label, desc) => `<div class="sh-setrow"><span style="flex:1;min-width:0"><b>${label}</b><span class="sh-sub">${desc}</span></span><button type="button" class="sh-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" data-clocksw="${k}"><span></span></button></div>`;
  return `<section class="sh-set" aria-labelledby="h-clocks"><h2 class="sh-h2" id="h-clocks">Clocks</h2>
    ${sw('jobClocks', o.jobClocks !== false, 'Job clocks', 'Clock in and out of a job in Job_Board to track time on it for labor. Off: type labor hours yourself.')}
    ${team.on ? sw('shopClock', o.shopClock === true, 'Shop clock', 'Employees clock in and out for the day (for payroll), with breaks and a weekly timesheet.') : ''}
    ${team.on && o.shopClock === true ? `<div class="sh-opts">
      <label><input type="checkbox" data-teamopt="ownerClock" ${o.ownerClock ? 'checked' : ''}> The owner clocks in and out too</label>
      ${o.jobClocks !== false ? `<label><input type="checkbox" data-teamopt="clockFirst" ${o.clockFirst !== false ? 'checked' : ''}> Job clocks need clock-in first (in the shop app)</label>` : ''}
      <label><input type="checkbox" data-teamopt="round15" ${o.round15 ? 'checked' : ''}> Round in and out to the nearest 15 minutes</label>
      <label>Overtime after <input type="number" min="1" max="99" inputmode="numeric" data-othours value="${+o.otHours > 0 ? +o.otHours : 40}" style="width:72px"> hours a week</label></div>
    <button type="button" class="sh-btn ghost" data-timesheet>Open timesheet</button>` : ''}
    ${!team.on ? '<p class="sh-foot" style="margin:0">Turn on Employees to get the shop clock (clock in / out for the day).</p>' : ''}
  </section>`;
}

function renderHome() {
  showLanding(authKnown && !user);
  // a link into the app (applyLink) opens once the data is in and the first-run question is answered
  if (pendingLink && user && access === 'ok' && records && projects && !loadErr && (shopOf || shopDocSeen) && !(pendingInvite && !inviteLater())) {
    if (!(modeAsked || needMode())) { applyLink(); return; }
    if (tab !== 'home') { show('home'); return; }
  }
  if (tab === 'schedule') renderSchedule();
  if (tab === 'timesheet') renderTimesheet();
  if (tab === 'units' && records) renderUnits();
  if (tab === 'readings' && records) renderReadings();
  if (tab === 'maint' && records) renderMaint();
  try { syncClockListen(); } catch { /* first call can come before the clock code below has loaded */ }
  schedTabShown();
  if (tab !== 'home') return;
  const box = $('p-home');
  if (!user) {
    box.innerHTML = `<div class="sh-signin"><h2>Your shop, in one app</h2>
      <p>Sign in with Google or with any email address, like your shop email. No Google account needed. Your machines, parts, jobs and customers show up here.</p>
      <button type="button" class="sh-btn" id="shSignIn">Sign in</button>
      <p class="sh-foot" id="shSignMsg" role="status"></p></div>`;
    $('shSignIn').onclick = () => signIn();
    return;
  }
  if (access === 'loading') { box.innerHTML = '<p class="sh-muted sh-pad">Loading…</p>'; return; }
  if (access === 'waiting') {
    box.innerHTML = `<div class="sh-signin"><h2>Coming soon</h2>
      <p>The Garage Terminal shop app is being tested and isn't open yet. Your Logbook and Job_Board work as usual in the meantime.</p>
      <a class="sh-btn ghost" href="/#apps" style="display:flex;align-items:center;justify-content:center;text-decoration:none">Back to Garage Terminal</a></div>`;
    return;
  }
  if (loadErr) { box.innerHTML = `<p class="sh-empty">Couldn't load ${shopOf ? esc(shopOf.shopName || 'the shop') : 'your shop'}'s ${esc(loadErr)}</p><div class="sh-formbtns"><button type="button" class="sh-btn ghost" data-retry>Try again</button></div>`; return; }
  if (pendingInvite && !inviteLater()) {
    box.innerHTML = `<div class="sh-signin"><h2>Join ${esc(pendingInvite.shopName || 'the shop')}?</h2>
      <p>${esc(pendingInvite.ownerName || 'The owner')} added you as <b>${esc(roleLabel(pendingInvite.role))}</b>. Joining opens their shop's jobs, machines and parts here. Your own Logbook stays yours.</p>
      <button type="button" class="sh-btn" data-join>Join</button><button type="button" class="sh-btn ghost" data-joinlater>Not now</button>
      <p class="sh-foot" id="shJoinMsg" role="status"></p></div>`;
    return;
  }
  if (!records || !projects) { box.innerHTML = '<p class="sh-muted sh-pad">Loading your shop…</p>'; return; }
  if (!shopOf && !shopDocSeen) {
    // wait for the account's saved mode (a moment); never longer than 3 s
    if (!modeWait) modeWait = setTimeout(() => { shopDocSeen = true; if (syncWaiting) { syncWaiting = false; syncShop(); } renderHome(); }, 3000);
    box.innerHTML = '<p class="sh-muted sh-pad">Loading your shop…</p>'; return;
  }
  const ask = modeAsked || needMode();
  modeAsked = ask;
  if (!ask) noteSeen();
  countLandingSignup();
  document.querySelector('.sh-tabs').hidden = ask; // just the question until it's answered
  $('shGear').hidden = ask;
  eyebrow();
  schedTabShown();
  if (ask) { $('shEyebrow').textContent = 'Garage Terminal'; box.innerHTML = modeHtml(); return; }
  fleetTabs();
  if (fleetEnabled()) reconcileJobs();
  if (fleetOn()) { const sc = box.scrollTop; box.innerHTML = sideSwitchHtml() + fleetHomeHtml(); box.scrollTop = sc; maybeTour(); return; }

  const today = dayKey();
  const cust = custOn();
  const open = projects.filter((p) => p && p.status !== 'Done' && (cust || p.kind !== 'customer'));
  const brief = buildBrief({ records, projects: [], nowMs: Date.now(), tz: TZ, sections: { lowStock: true, maintenance: true, projects: false }, oilWarn: maintCfg ? maintCfg.oilWarn : undefined });
  const low = brief.sections.lowStock || [];
  const due = (brief.sections.maintenance || []).slice(0, 4);

  // the clock
  // (with the shop clock on, its card already shows the job you're on)
  const rj = jobClocksOn() && !mustClock() ? open.map((p) => [p, running(p)]).find(([, r]) => r) : null;
  const clock = rj ? `<button type="button" class="sh-card sh-clock" data-go="jobs"><span class="sh-dot" aria-hidden="true"></span>
      <span style="flex:1;min-width:0"><b>On the clock · <span class="sh-time">${dur(Date.now() - rj[1].start)}</span></b><span class="sh-sub">${esc([jobNo(rj[0]), rj[0].title].filter(Boolean).join(' · '))}</span></span>
      <span class="sh-pill ok">Open</span></button>` : '';

  // counts
  const ready = open.filter((p) => p.status === 'Ready for pickup');
  const jobParts = open.flatMap((p) => allParts(p).map((x) => ({ ...x, job: p })));
  const jobToOrder = jobParts.filter((x) => x && x.status === 'To order');
  const jobLate = jobParts.filter((x) => x && x.status === 'Ordered' && x.expected && String(x.expected).slice(0, 10) < today);
  const reorder = low.filter((p) => !p.ordered);
  const invLate = low.filter((p) => p.late);
  const toOrderN = jobToOrder.length + reorder.length;

  // Shop mode: jobs and parts; your own garage (Shop mode off): what's due on your machines and parts to reorder
  const allDue = brief.sections.maintenance || [];
  const overN = allDue.filter((d) => d.state === 'over').length, soonN = allDue.filter((d) => d.state === 'soon').length;
  const scanTag = cust ? '<button type="button" class="sh-btn ghost sh-scantag" data-scantag>Scan a tag</button>' : '';
  const stats = cust ? `<div class="sh-stats">
    <button type="button" class="sh-stat" data-go="jobs"><span>Open jobs</span><b>${open.length}</b></button>
    <button type="button" class="sh-stat ${ready.length ? 'ok' : ''}" data-go="jobs"><span>Ready</span><b>${ready.length}</b></button>
    <button type="button" class="sh-stat ${toOrderN ? 'warn' : ''}" data-go="${reorder.length || !jobToOrder.length ? 'parts' : 'jobs'}"><span>To order</span><b>${toOrderN}</b></button></div>`
    : `<div class="sh-stats">
    <button type="button" class="sh-stat ${overN ? 'over' : ''}" data-go="machines"><span>Overdue</span><b>${overN}</b></button>
    <button type="button" class="sh-stat ${soonN ? 'warn' : ''}" data-go="machines"><span>Due soon</span><b>${soonN}</b></button>
    <button type="button" class="sh-stat ${toOrderN ? 'warn' : ''}" data-go="${reorder.length || !jobToOrder.length ? 'parts' : 'jobs'}"><span>To reorder</span><b>${toOrderN}</b></button></div>`;

  // coming up: promised in the next 7 days (or overdue), and jobs ready for pickup
  const horizon = addDays(today, 7);
  const coming = open
    .filter((p) => p.kind === 'customer' && ((p.customer && p.customer.promised && String(p.customer.promised).slice(0, 10) <= horizon) || p.status === 'Ready for pickup'))
    .map((p) => ({ p, key: p.customer && p.customer.promised ? String(p.customer.promised).slice(0, 10) : '' }))
    .sort((a, b) => (a.key || '9999').localeCompare(b.key || '9999'))
    .slice(0, 6);
  const comingHtml = !cust ? '' : `<section aria-labelledby="h-up"><h2 class="sh-h2" id="h-up">Coming up <small>next 7 days</small></h2>${coming.length
    ? coming.map(({ p, key }) => {
      const who = p.customer && p.customer.name ? p.customer.name : '';
      const sub = esc([jobNo(p), who, p.status || 'Not started'].filter(Boolean).join(' · '));
      const right = p.status === 'Ready for pickup' ? '<span class="sh-pill ok">Ready</span>'
        : key ? (() => { const w = whenLabel(key, today); return `<span class="sh-right ${w.cls}">${esc(w.text)}</span>`; })() : '';
      return card('jobs', esc(String(p.title || '').trim() || [jobNo(p), who].filter(Boolean).join(' · ') || 'Untitled job'), sub, right);
    }).join('')
    : '<p class="sh-empty">Nothing promised in the next 7 days.</p>'}</section>`;

  // schedule (Job_Board's Schedule): today's drop-offs and pickups, and the week
  const dropsOn = (k) => projects.filter((p) => p && p.kind === 'customer' && p.customer && p.customer.dropOff === k);
  const picksOn = (k) => projects.filter((p) => p && p.kind === 'customer' && p.customer && p.customer.pickup === k && p.status !== 'Done');
  const tm = (t) => { if (!/^\d{1,2}:\d{2}/.test(t || '')) return ''; const [h, mi] = t.split(':').map(Number); return `${(h % 12) || 12}:${String(mi).padStart(2, '0')}${h < 12 ? 'a' : 'p'}`; };
  const todayRows = [
    ...dropsOn(today).map((p) => ({ t: p.customer.dropTime || '', html: `<b>${delOn() && p.customer.inBy === 'collect' ? 'Pick up from ' + esc(p.customer.name || 'customer') : esc(p.customer.name || 'Customer') + ' drops off'}</b><span class="sh-sub">${esc([jobNo(p), p.machine || p.title].filter(Boolean).join(' · '))}</span>`, pick: false })),
    ...picksOn(today).map((p) => ({ t: p.customer.pickupTime || '', html: `<b>${delOn() && p.customer.ret === 'deliver' ? 'Deliver to ' + esc(p.customer.name || 'customer') : esc(p.customer.name || 'Customer') + ' picks up'}</b><span class="sh-sub">${esc([jobNo(p), p.machine || p.title, p.status === 'Ready for pickup' ? 'ready' : p.status].filter(Boolean).join(' · '))}</span>`, pick: true })),
  ].sort((a, b) => (a.t || '99').localeCompare(b.t || '99'));
  const wk = (() => { const d = new Date(today + 'T12:00:00'); const off = d.getDay(); return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(today, i - off)); })();
  const weekN = wk.reduce((n, k) => n + dropsOn(k).length + picksOn(k).length, 0);
  const schedHtml = !cust ? '' : `<section aria-labelledby="h-today"><h2 class="sh-h2" id="h-today">Today <small>${esc(new Date(today + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }))}${dayLimit ? ` · ${dropsOn(today).length} of ${dayLimit} coming in` : ''}</small></h2>${todayRows.length
      ? todayRows.map((r) => `<button type="button" class="sh-card sh-sched${r.pick ? ' pick' : ''}" data-sched="${today}"><span class="sh-tm">${esc(tm(r.t) || '—')}</span><span style="flex:1;min-width:0">${r.html}</span></button>`).join('')
      : '<p class="sh-empty">No drop-offs or pickups booked today.</p>'}
    <h2 class="sh-h2" style="margin-top:12px">This week <small>${weekN} booking${weekN === 1 ? '' : 's'}</small></h2>
    <div class="sh-week">${wk.map((k) => { const n = dropsOn(k).length + picksOn(k).length; const d = new Date(k + 'T12:00:00');
      return `<button type="button" data-sched="${k}" class="${k === today ? 'today' : ''}" aria-label="${esc(d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }))}, ${n} booking${n === 1 ? '' : 's'}"><span>${esc(d.toLocaleDateString('en-US', { weekday: 'short' }))}</span><b>${d.getDate()}</b><i aria-hidden="true">${n ? '•'.repeat(Math.min(n, 4)) + (n > 4 ? '+' : '') : ''}</i></button>`; }).join('')}</div></section>`;

  // parts
  const partLines = [
    ...jobLate.map((x) => card('jobs', `<span style="color:var(--danger)">Late:</span> ${esc(x.name || 'Part')}`, esc(`${x.job.title || 'Job'} · expected ${shortDay(String(x.expected).slice(0, 10))}`), '')),
    ...invLate.map((p) => card('parts', `<span style="color:var(--danger)">Late:</span> ${esc(p.name)}`, esc(`expected ${p.expected ? shortDay(p.expected) : '—'} · ${p.qty}${p.unit ? ' ' + p.unit : ''} on hand`), '')),
    ...reorder.slice(0, 4).map((p) => card('parts', esc(p.name), esc([p.number && '#' + p.number, `${p.qty}${p.unit ? ' ' + p.unit : ''} on hand`].filter(Boolean).join(' · ')), `<span class="sh-pill ${p.out ? 'over' : 'warn'}">${p.out ? 'Out' : 'Reorder'}</span>`)),
    ...(jobToOrder.length ? [card('jobs', `${jobToOrder.length} part${jobToOrder.length === 1 ? '' : 's'} to order for jobs`, esc([...new Set(jobToOrder.map((x) => x.job.title).filter(Boolean))].slice(0, 3).join(', ')), '<span class="sh-pill warn">Order</span>')] : []),
    ...(low.length - invLate.length - reorder.length > 0 ? [card('parts', `${low.length - invLate.length - reorder.length} on order`, 'Waiting to arrive', '<span class="sh-pill steel">Ordered</span>')] : []),
  ];
  const partsHtml = `<section aria-labelledby="h-parts"><h2 class="sh-h2" id="h-parts">Parts</h2>${partLines.length ? partLines.join('') : '<p class="sh-empty">Nothing to order. Everything is above its reorder level.</p>'}</section>`;

  // your machines
  const dueHtml = `<section aria-labelledby="h-due"><h2 class="sh-h2" id="h-due">Your machines</h2>${due.length
    ? due.map((m) => card('machines', esc(m.machine), esc(`${m.item}${m.detail ? ' · ' + m.detail : ''}`), `<span class="sh-pill ${m.state === 'over' ? 'over' : 'warn'}">${m.state === 'over' ? 'Overdue' : 'Soon'}</span>`)).join('')
    : '<p class="sh-empty">No maintenance coming due.</p>'}</section>`;

  const scroll = box.scrollTop;
  const mine = shopOf ? open.filter((p) => p.assignee && p.assignee === shopOf.memberId) : [];
  const myJobs = shopOf ? `<section aria-labelledby="h-mine"><h2 class="sh-h2" id="h-mine">My jobs <small>${mine.length}</small></h2>${mine.length
      ? mine.map((p) => { const left = (p.tasks || []).filter((t) => !t.done).length; const pr = p.customer && p.customer.promised ? whenLabel(String(p.customer.promised).slice(0, 10), today) : null;
        return card('jobs', esc([jobNo(p), String(p.title || '').trim() || (p.customer && p.customer.name) || ''].filter(Boolean).join(' · ') || 'Untitled job'), esc([p.machine && p.machine !== p.title ? p.machine : '', left ? `${left} task${left === 1 ? '' : 's'} left` : 'all tasks done', p.status].filter(Boolean).join(' · ')), pr ? `<span class="sh-right ${pr.cls}">${esc(pr.text)}</span>` : ''); }).join('')
      : '<p class="sh-empty">Nothing assigned to you right now.</p>'}</section>` : '';
  const waiting = canApproveTime() ? projects.flatMap((p) => tlog(p).filter((e) => e && e.ok === false && !e.rejected && (e.manual || e.end)).map((e) => ({ p, e }))) : [];
  const nameOfP = (id) => { const list = shopOf ? peopleOf : [{ id: 'owner', name: user.displayName || 'You' }, ...team.members]; const x = list.find((q) => q.id === (id || 'owner')); return x ? x.name : 'Someone'; };
  const approveHtml = waiting.length ? `<section aria-labelledby="h-ok"><h2 class="sh-h2" id="h-ok">Time to approve <small>${waiting.length} · ${dur(waiting.reduce((n, w) => n + tMsOf(w.e), 0))}</small></h2>
      ${waiting.slice(0, 8).map(({ p, e }) => `<div class="sh-card"><span style="flex:1;min-width:0"><b>${esc(nameOfP(e.by))} · ${dur(tMsOf(e))}</b><span class="sh-sub">${esc([jobNo(p), p.title].filter(Boolean).join(' '))} · ${esc(e.manual ? (e.date || '') : dayKey(e.start))}${e.manual ? ' · added by hand' : ''}${e.note ? ' · ' + esc(e.note) : ''}</span></span>${e.manual ? '<span class="sh-pill warn">By hand</span>' : ''}</div>`).join('')}
      <button type="button" class="sh-btn" data-okall>Approve all ${waiting.length}</button><p class="sh-foot" id="shOkMsg" role="status" style="margin:0">To check one first, open its job in Job_Board.</p></section>` : '';
  const note = leftMsg ? `<p class="sh-empty" role="status">${esc(leftMsg)} You're back in your own shop.</p>` : '';
  const inShop = shopOf ? `<p class="sh-foot" style="margin:0">You're in <b>${esc(shopOf.shopName || 'the shop')}</b> as ${esc(roleLabel(shopOf.role))}.</p>`
    : awayFrom ? `<p class="sh-foot" style="margin:0">Your own garage · <button type="button" class="sh-linkbtn" style="color:var(--accent);min-height:0;font-size:inherit" data-toshop>Switch to ${esc(awayFrom.shopName || 'the shop')}</button></p>` : '';
  // your own garage (Shop mode off): your machines' maintenance comes before parts
  box.innerHTML = sideSwitchHtml() + note + inShop + (fleetEnabled() ? shopSideFleetHtml() : '') + shopClockHtml() + approveHtml + myJobs + clock + stats + scanTag + (tagMsg ? `<p class="sh-empty" role="status">${esc(tagMsg)}</p>` : '') + schedHtml + comingHtml
    + (shopOf || fleetEnabled() ? partsHtml : cust ? partsHtml + dueHtml : dueHtml + partsHtml) // with Fleet on, your machines are its units (Fleet side)
    + `<p class="sh-foot">Beta: Jobs, Machines and Parts are your Job_Board and Logbook, so everything you do there shows here.</p>`;
  box.scrollTop = scroll;
  maybeTour();
}


// ---------- guided tour + guide (first time, and Settings → Help) -----------------------------
// Owner and employee tours differ, and so do Fleet only and Shop + Fleet; each is marked done per
// account, role and mode on this device (Shop or home garage keeps the original key).
const GUIDE = '/shop/guide';
const tourMode = () => (bothSides() ? '-both' : fleetEnabled() ? '-fleet' : '');
const tourKey = () => 'gt-tour-v1-' + (user ? user.uid : '') + (shopOf ? '-member' : '-owner') + tourMode();
const tourDone = () => { try { return localStorage.getItem(tourKey()) === 'done'; } catch { return true; } };
const markTour = () => { try { localStorage.setItem(tourKey(), 'done'); } catch { /* private window */ } };
const tabBtn = (t) => () => { const b = document.querySelector(`.sh-tabs [data-tab="${t}"]`); return b && !b.hidden ? b : null; };
// Fleet: who's looking. An operator (no "See every unit") sees only their units; managing = unit numbers and who runs what.
function fleetWho() {
  const role = shopOf ? shopOf.role : 'owner';
  const P = shopOf ? { ...(ROLES[role] || ROLES.operator).perms, ...(shopOf.perms || {}) } : {};
  return { role, op: !!shopOf && !P.allUnits, manage: !shopOf || !!P.assignUnits, inv: !shopOf || !!P.inventory };
}
// The Fleet side's steps (Fleet only, and the Fleet half of Shop + Fleet)
function fleetSideSteps(both) {
  const { op, manage } = fleetWho(), side = both ? 'fleet' : undefined;
  const steps = [];
  steps.push({ side, tab: 'home', target: both ? '.sh-side [data-side="fleet"]' : tabBtn('home'), title: both ? 'The Fleet side' : 'Home: the fleet today', text: op
    ? '<p><b>Your units</b> at the top, then anything due on them, readings still waiting and units out of service. Tap a card to open the unit.</p>'
    : `<p>Overdue, due soon and out of service at a glance, then <b>Maintenance</b> (open issues and services due), <b>Readings</b> (who's in and who's late) and units out of service.</p>${both ? '<p>The number on the Fleet button counts "Don\'t run it" issues and overdue units, so you see them from the Shop side too.</p>' : ''}` });
  steps.push({ side, tab: 'units', target: tabBtn('units'), title: op ? 'Units: yours' : 'Units', text: op
    ? '<p>The units you run. Open one to save a reading, <b>log an issue</b> or <b>mark it out of service</b>.</p>'
    : `<p>Every unit with its unit number, hours or miles, and what needs it. Open one for its reading, issues, service schedule${manage ? ', <b>who runs it</b> and its unit number' : ''}, and <b>Maintenance log</b> to log a service.</p>${manage ? '<p><b>+ Add a unit</b> adds a machine; a machine with no hour meter or odometer goes by months and is never asked for readings.</p>' : ''}` });
  steps.push({ side, tab: 'maint', target: tabBtn('maint'), title: 'Maintenance', text: `<p><b>Open issues</b> first ("Don't run it" at the top), then <b>services due</b> and units out of service.</p>${both && !op
    ? '<p>On an issue, <b>Start a job</b> makes a shop job for the unit (no customer, never invoiced), or <b>Add to a job</b> puts it on one already open. When the job is marked Done, the issue is fixed and the unit goes back in service.</p>'
    : '<p>Tap a service to open that unit\'s maintenance log; tap an issue to open the unit and mark it fixed.</p>'}` });
  steps.push({ side, tab: 'readings', target: tabBtn('readings'), title: 'Readings', text: `<p>${op ? 'Your units' : 'Every unit'} in one list: type the hour meter or odometer and tap <b>Save</b>; the cursor moves to the next one. <b>Report an issue</b> is on each unit.</p><p>${shopOf ? 'On reading days you get an email listing your units still waiting for a reading.' : 'On reading days, whoever runs each unit gets an email; you can get one when readings are late.'}</p>` });
  return steps;
}
function fleetTourSteps() {
  const { op, inv } = fleetWho();
  const name = shopOf ? shopOf.shopName || 'the fleet' : myShopName();
  const steps = [{ tab: 'home', title: shopOf ? `Welcome to ${esc(name)}` : 'Welcome to Fleet mode',
    text: shopOf ? `<p>A quick look around. You're signed in as <b>${esc(roleLabel(shopOf.role))}</b>${op ? ', so you see the units you run' : ''}.</p>`
      : '<p>Your tractors, trucks and equipment as a fleet: unit numbers, hours and miles on a schedule, issues, and maintenance across every unit. A one-minute look around.</p>' }];
  steps.push(...fleetSideSteps(false));
  if (!op) {
    steps.push({ tab: 'parts', target: tabBtn('parts'), title: 'Parts', text: inv ? '<p>Your inventory: scan barcodes, mark parts ordered and received, and keep a supplier list.</p>' : '<p>See what\'s on the shelf.</p>' });
    steps.push({ tab: 'tools', target: tabBtn('tools'), title: 'Tools', text: '<p>Spark Plug Finder, Torque Chart, Fuel Mix and Tap Drill Chart. They work with no signal too.</p>' });
  }
  steps.push({ target: '#shGear', title: 'Settings', text: shopOf
    ? '<p>Your account, <b>Switch to my own garage</b> for your own machines, and Sign out.</p>'
    : '<p><b>Team</b>: add people, give them a role and the units they run. <b>Fleet: hours and miles</b>: reading days, the time and estimates. <b>Fleet: emails</b>: reminders and late alerts. Turn on <b>Shop mode</b> too and you get a Shop | Fleet switch.</p>' });
  // (Fleet is a private beta, so the public guide has no Fleet pages yet: no guide link here)
  steps.push({ title: 'That\'s the tour', text: '<p>Take it again any time from <b>Settings → Help</b>.</p>' });
  return steps;
}
// Shop + Fleet: the switch, the Fleet side, then the Shop side and what both share
function bothTourSteps() {
  const emp = !!shopOf, P = (shopOf && shopOf.perms) || {};
  const steps = [{ tab: 'home', title: emp ? `Welcome to ${esc(shopOf.shopName || 'the shop')}` : 'Shop and Fleet together',
    text: emp ? `<p>You're signed in as <b>${esc(roleLabel(shopOf.role))}</b>, so you work both sides: customer jobs in the shop and the company's own units in the fleet.</p>`
      : '<p>Customer jobs on one side, your own units on the other, one team and one parts shelf. A quick look at both.</p>' }];
  steps.push({ tab: 'home', target: '.sh-side', title: 'Shop | Fleet', text: `<p>This switch at the top of Home changes sides. Each side has its own tabs; <b>Parts</b> and <b>Tools</b> are shared.</p><p>${emp ? 'Settings → <b>Opens on</b> picks' : 'Settings → What you use it for → <b>Opens on</b> picks'} the side the app opens on.</p>` });
  steps.push(...fleetSideSteps(true));
  steps.push({ side: 'shop', tab: 'jobs', target: tabBtn('jobs'), title: 'The Shop side: Jobs', text: emp
    ? '<p>Your customer jobs and fleet repairs. Open a job for its checklist; <b>tick tasks</b> as you finish them and clock in on the job.</p><p>A fleet repair has the unit at the top and never goes on an invoice.</p>'
    : '<p>Customer jobs, and fleet repairs started from an issue (marked <b>My equipment</b>, never invoiced). Each job has a checklist, parts, labor and the time clock.</p>' });
  if (tabBtn('schedule')()) steps.push({ side: 'shop', tab: 'schedule', target: tabBtn('schedule'), title: 'Schedule', text: '<p>What\'s <b>coming in</b>, <b>going back</b> and <b>promised</b>, four weeks or a month at a time.</p>' });
  steps.push({ side: 'shop', tab: 'machines', target: tabBtn('machines'), title: 'Machines', text: '<p>Customers\' machines with every visit. Your own units are on the Fleet side.</p>' });
  steps.push({ tab: 'parts', target: tabBtn('parts'), title: 'Parts: one shelf', text: emp && !P.inventory ? '<p>See what\'s on the shelf. Parts used on a job, customer or fleet, come off here.</p>' : '<p>One inventory for both sides: parts used on customer jobs and fleet repairs come off the same shelf.</p>' });
  steps.push({ tab: 'tools', target: tabBtn('tools'), title: 'Tools', text: '<p>Spark Plug Finder, Torque Chart, Fuel Mix and Tap Drill Chart. They work with no signal too.</p>' });
  steps.push({ target: '#shGear', title: 'Settings', text: emp
    ? '<p><b>Opens on</b>: Shop, Fleet or the side you used last. Also your account and Sign out.</p>'
    : '<p><b>What you use it for</b>: the Shop and Fleet switches and Opens on. <b>Team</b>: one team for both; each role shows (Shop), (Fleet) or (Shop + Fleet). The emails sit together at the bottom.</p>' });
  steps.push({ title: 'That\'s the tour', text: '<p>Take it again any time from <b>Settings → Help</b>. The step-by-step guide has pictures of the Shop screens.</p>', link: { href: GUIDE, label: 'Open the guide ↗' } });
  return steps;
}
// switch sides for the tour (the step then opens its tab)
function tourSide(x) {
  if (!bothSides() || savedSide() === x) return;
  sidePicked = x;
  try { localStorage.setItem(sideKey(), x); } catch { /* this visit only */ }
  eyebrow(); fleetTabs(); schedTabShown(); renderHome();
}
function tourSteps() {
  if (bothSides()) return bothTourSteps();
  if (fleetEnabled()) return fleetTourSteps();
  const cust = custOn(), emp = !!shopOf, P = (shopOf && shopOf.perms) || {};
  const clockCard = () => document.querySelector('#p-home section[aria-label="Shop clock"]');
  const steps = [];
  steps.push({ tab: 'home', title: emp ? `Welcome to ${esc(shopOf.shopName || 'the shop')}` : custOn() ? 'Welcome to Garage Terminal Shop' : 'Welcome to Garage Terminal',
    text: emp ? `<p>A quick look at where things are. It takes about a minute.</p><p>You're signed in as <b>${esc(roleLabel(shopOf.role))}</b>, so you see what your role allows.</p>`
      : `<p>Your jobs, customers, machines, parts and schedule in one app. Here's a one-minute look around.</p>` });
  if (emp && mustClock()) steps.push({ tab: 'home', target: clockCard, title: 'Clock in for the day', text: '<p>Tap <b>Clock in</b> when you start. Take breaks and clock out here too; your hours go on the timesheet.</p><p>Job clocks need you clocked in first.</p>' });
  steps.push({ tab: 'home', target: tabBtn('home'), title: 'Home: the shop\'s day', text: emp
    ? '<p><b>My jobs</b> lists the jobs assigned to you. Below that: today\'s drop-offs and pickups, what\'s coming up, and parts to order.</p>'
    : `<p>Everything that needs you today: ${cust ? 'drop-offs and pickups, jobs promised this week, ' : ''}parts to order or running late${cust ? '' : ', and maintenance due on your machines'}. Tap any card to jump to it.</p>` });
  steps.push({ tab: 'jobs', target: tabBtn('jobs'), title: 'Jobs (Job_Board)', text: cust
    ? (emp ? '<p>Open a job for its checklist. <b>Tick tasks</b> as you finish them (your initials go on them), add parts, and clock in on the job to track your time.</p>'
      : '<p><b>+ New job</b> checks a machine in and gives it a job number. Each job has a checklist, parts, labor, time clock, and the <b>invoice, work report and receipt</b>.</p><p>The <b>Customers</b> tab has your customer list and their machines.</p>')
    : '<p>Your own projects: a checklist, parts to buy and what they cost.</p>' });
  if (cust && tabBtn('schedule')()) steps.push({ tab: 'schedule', target: tabBtn('schedule'), title: 'Schedule', text: '<p>Four weeks or the whole month. Dots show what\'s <b>coming in</b>, <b>going back</b> and <b>promised</b>.</p><p>Pick a day, then <b>+ Schedule</b> to book a job on it.</p>' });
  steps.push({ tab: 'machines', target: tabBtn('machines'), title: 'Machines (Logbook)', text: cust
    ? '<p>Customers\' machines and your own: specs and part numbers, every visit, and maintenance due.</p>'
    : '<p>Your engines and vehicles: specs and part numbers, service log and maintenance due.</p>' });
  steps.push({ tab: 'parts', target: tabBtn('parts'), title: 'Parts', text: emp && !P.inventory
    ? '<p>See what\'s on the shelf. Parts you use on a job come off here from the job.</p>'
    : '<p>Your inventory. <b>Scan</b> a barcode to find or add a part, mark parts <b>ordered</b> and <b>received</b>, and keep a supplier list.</p>' });
  steps.push({ tab: 'tools', target: tabBtn('tools'), title: 'Shop tools', text: '<p>Spark Plug Finder, Torque Chart, Fuel Mix and Tap Drill Chart. They work with no signal too.</p>' });
  steps.push({ target: '#shGear', title: 'Settings', text: emp
    ? '<p>Your account, <b>Switch to my own garage</b> for your own machines, and Sign out.</p>'
    : `<p>${cust ? 'Shop mode, ' : '<b>Shop mode</b> (turn it on for customer jobs), '}<b>employees and roles</b>, clocks, the daily job limit and pickup and delivery.</p>${cust ? '<p>Your shop\'s name, address and labor rate are in Jobs → <b>⚙ Settings</b>, so they print on invoices.</p>' : ''}` });
  steps.push({ title: 'That\'s the tour', text: '<p>Take it again any time from <b>Settings → Help</b>. The step-by-step guide has pictures of each screen.</p>', link: { href: GUIDE, label: 'Open the guide ↗' } });
  return steps;
}
function runTour() {
  if (tourOpen()) return;
  const back = tab, was = bothSides() ? savedSide() : '';
  startTour({ steps: tourSteps(), show: (t) => show(t), side: tourSide, onEnd: () => { markTour(); if (was) tourSide(was); show(back === 'settings' ? 'settings' : 'home'); } });
}
let tourChecked = false;
function maybeTour() {
  if (tourChecked || !user || access !== 'ok' || !records || !projects || loadErr || pendingInvite || modeAsked || (!shopOf && !shopDocSeen)) return;
  tourChecked = true;
  if (!tourDone()) setTimeout(() => { if (tab === 'home') runTour(); else tourChecked = false; }, 400); // not on Home yet: try again when it is
}
// ---------- Music button (header) ---------------------------------------------------------------
// A button by ⚙ that opens your music app, for listening in the garage. Spotify unless another is
// picked in Settings → Music button (or Off). Per device (localStorage gt-music). On a phone it opens
// the app itself where the app has its own link (spotify:, pandora://); otherwise its website, which
// the phone hands to the app when it's installed.
const MUSIC = {
  spotify: { name: 'Spotify', web: 'https://open.spotify.com/', app: 'spotify:' },
  ytmusic: { name: 'YouTube Music', web: 'https://music.youtube.com/' },
  apple: { name: 'Apple Music', web: 'https://music.apple.com/' },
  pandora: { name: 'Pandora', web: 'https://www.pandora.com/', app: 'pandora://' },
  amazon: { name: 'Amazon Music', web: 'https://music.amazon.com/' },
  audible: { name: 'Audible', web: 'https://www.audible.com/library' },
};
const musicPick = () => { try { const v = localStorage.getItem('gt-music'); return v === 'off' || MUSIC[v] ? v : 'spotify'; } catch { return 'spotify'; } };
const onPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
function drawMusic() {
  const a = $('shMusic'); if (!a) return;
  const k = musicPick(), m = MUSIC[k];
  a.hidden = !m;
  if (!m) return;
  a.href = onPhone && m.app ? m.app : m.web;
  a.setAttribute('aria-label', 'Open ' + m.name); a.title = 'Open ' + m.name;
}
function musicSection() {
  const k = musicPick();
  return `<section class="sh-set" aria-labelledby="h-music"><h2 class="sh-h2" id="h-music">Music button</h2>
    <span class="sh-sub">A button at the top, next to ⚙, that opens your music or podcast app so it's a tap away in the garage. Saved on this device.</span>
    <label><span class="sh-sub">Opens</span><select class="sh-select" data-music>${Object.entries(MUSIC).map(([v, m]) => `<option value="${v}"${v === k ? ' selected' : ''}>${m.name}</option>`).join('')}<option value="off"${k === 'off' ? ' selected' : ''}>Off (no button)</option></select></label></section>`;
}
drawMusic();

function helpSection() {
  return `<section class="sh-set" aria-labelledby="h-help"><h2 class="sh-h2" id="h-help">Help</h2>
    <div class="sh-help"><button type="button" class="sh-btn ghost" data-tour-start>Take the tour</button><a class="sh-btn ghost" href="${GUIDE}" target="_blank" rel="noopener">Step-by-step guide</a></div>
    <p class="sh-foot" style="margin:0">The tour points out each tab and button. The guide has pictures of each screen${shopOf ? '' : ', for you and your employees'}.</p>
    ${signInHelp()}
    ${installHelp()}</section>`;
}
// Settings → Help → How signing in works (Google, email link, optional password; src/lib/signin.js)
function signInHelp() {
  return `<details class="sh-more" id="shSignHelp">
      <summary>How signing in works</summary>
      <div class="sh-setlist">
      <p><b>Three ways in.</b> Each one opens the same account, as long as it's the same email address.</p>
      <ul>
        <li><b>Continue with Google</b>: for a Gmail or Google account.</li>
        <li><b>Email me a sign-in link</b>: works with any email address, like your shop email. Open the link on the same phone or computer where you asked for it. Each link works once.</li>
        <li><b>Sign in with a password</b>: once you've set one, so you don't have to wait for an email.</li>
      </ul>
      <p><b>Setting a password.</b> Signed in with an email link? Tap <b>Set a password</b> under Account above. It's the same account with the same data, and the email link still works. Use the same button to change it later. If it's been a while since you signed in, it asks for your current password first. No password yet? Sign out, sign back in with an email link, and set it right away.</p>
      <p><b>Forgot your password?</b> On the sign-in window, tap <b>Email me a link instead</b>, sign in with the link, then set a new password here.</p>
      <p><b>Staying signed in.</b> Each phone or computer stays signed in until you tap Sign out. Signing out signs that device out of all of Garage Terminal.</p>
      <p><b>A new phone or computer.</b> Sign in with the same email and everything is there: your machines, jobs, parts and settings live with your account, not on the phone.</p>
      ${shopOf ? '<p><b>Employees.</b> Sign in with the email address your shop invited, so you land in the shop.</p>' : '<p><b>Employees.</b> They sign in with the email address you invited, any of these three ways. A password is up to each person.</p>'}
      <p><b>The email didn't come?</b> It's from Garage Terminal (noreply@garageterminal.com) and can take a minute. Check spam or promotions. A few links an hour can be sent to one address.</p>
      <p><b>Still stuck?</b> Write to <a href="mailto:support@garageterminal.com">support@garageterminal.com</a>.</p>
      </div>
    </details>`;
}
// Settings → Help: putting the app on a phone's home screen (it installs from the browser, no app store)
function installHelp() {
  let installed = false;
  try { installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch { /* not known */ }
  return `<details class="sh-more" id="shInstallHelp">
      <summary>Install it on your phone</summary>
      <div class="sh-setlist">
      ${installed ? '<p><b>You\'re using the installed app now.</b> Nothing more to do on this phone.</p>' : ''}
      <p>Garage Terminal installs straight from the browser: no app store, nothing to pay. You get an icon on your home screen that opens it full screen, and it works with no signal once you've opened it.</p>
      <p><b>Android (Chrome)</b></p>
      <ul>
        <li>Open <b>garageterminal.com/shop</b> in Chrome.</li>
        <li>Tap the <b>⋮</b> menu at the top right, then <b>Add to home screen</b> (or <b>Install app</b>), then <b>Install</b>.</li>
        <li>The icon is called <b>GT Shop</b>. Samsung Internet: menu, then <b>Add page to</b>, then <b>Home screen</b>.</li>
      </ul>
      <p><b>iPhone or iPad (Safari)</b></p>
      <ul>
        <li>Open <b>garageterminal.com/shop</b> in Safari.</li>
        <li>Tap the <b>Share</b> button (the square with an arrow; on newer iPhones it's in the <b>•••</b> menu), then <b>Add to Home Screen</b>, then <b>Add</b>.</li>
        <li>Chrome on an iPhone works too: its Share button, then <b>Add to Home Screen</b>.</li>
      </ul>
      <p><b>Computer (Chrome or Edge).</b> Open garageterminal.com/shop and click the install icon at the right end of the address bar.</p>
      <p><b>Install it from garageterminal.com/shop</b>, not the site's home page, so you get the Garage Terminal app. If you also have a Garage Terminal icon that opens the home page's list of apps, remove it: on Android, two installed copies can make Google sign-in stop with an error.</p>
      <p><b>Once it's installed,</b> open it once with a signal and tap through Jobs, Machines and Parts, so it works in the back of the shop with no signal.</p>
      </div>
    </details>`;
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-tour-start]')) runTour(); });

const inviteLater = () => { try { return sessionStorage.getItem('gt-join-later') === (pendingInvite && pendingInvite.owner); } catch { return false; } };
$('p-home').addEventListener('click', async (e) => {
  if (e.target.closest('[data-toshop]')) { setAway(null); startData(); return; }
  if (e.target.closest('[data-retry]')) { loadErr = ''; renderHome(); startData(); return; }
  if (e.target.closest('[data-scantag]')) { scanTag(); return; }
  if (e.target.closest('[data-okall]')) {
    const owner = shopOf ? shopOf.owner : user.uid, now = new Date().toISOString(); let n = 0;
    try {
      for (const p of projects) {
        const log = tlog(p); if (!log.some((x) => x && x.ok === false && !x.rejected && (x.manual || x.end))) continue;
        const next = log.map((x) => (x && x.ok === false && !x.rejected && (x.manual || x.end) ? (n++, { ...x, ok: true, okBy: myPid(), okAt: now }) : x));
        await setDoc(doc(db, 'logbook', owner, 'projects', p.id), { time: { log: next } }, { merge: true });
      }
    } catch (err) { const m = $('shOkMsg'); if (m) m.textContent = "Couldn't approve: " + (err.message || err.code); return; }
    return;
  }
  if (e.target.closest('[data-joinlater]')) { try { sessionStorage.setItem('gt-join-later', pendingInvite.owner); } catch { /* fine */ } renderHome(); return; }
  if (e.target.closest('[data-join]') && pendingInvite) {
    const inv = pendingInvite;
    try {
      await setDoc(doc(db, 'shops', inv.owner, 'members', user.uid), { email: inv.email, name: String(user.displayName || inv.name || '').slice(0, 60), role: inv.role, perms: inv.perms, memberId: inv.memberId, joinedAt: serverTimestamp() });
      leftMsg = ''; await startData(); renderHome();
    } catch (err) { const m = $('shJoinMsg'); if (m) m.textContent = "Couldn't join: " + (err.message || err.code) + '. Ask the owner to check your email on their team list, and that Employees is on.'; }
    return;
  }
  const s = e.target.closest('[data-sched]');
  // a day opens Job_Board's Schedule on that day
  if (s) { frameFor('jobs').src = '/apps/job-board?shop=1&sched=' + encodeURIComponent(s.dataset.sched); show('jobs'); return; }
  const b = e.target.closest('[data-go]');
  if (b) show(b.dataset.go);
});
setInterval(() => { if (tab === 'home' && user && records && projects && !document.hidden) renderHome(); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) renderHome(); });

// ---------- tools ------------------------------------------------------------------------

const TOOLS = [
  { id: 'torque', name: 'Torque Chart', sub: 'SAE + metric, bolt grades, unit converter', href: '/apps/torque-chart?shop=1',
    icon: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"></path>' },
  { id: 'fuel', name: 'Fuel Mix', sub: '2-stroke oil for any can and ratio', href: '/apps/fuel-mix?shop=1',
    icon: '<path d="M6 8l3-4h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2z"></path><path d="M10 11h5M10 15h5"></path>' },
  { id: 'oiladd', name: 'Oil Additive Calculator', sub: 'Oil and additive by % of your machine\'s oil capacity', href: '/apps/oil-additive?shop=1',
    icon: '<path d="M4 14h11l4-4 2 1-5 7H4z"></path><path d="M7 14v-3h5v3M9 11V8"></path><path d="M19 15c0 0-1.5 2-1.5 3a1.5 1.5 0 0 0 3 0c0-1-1.5-3-1.5-3z"></path>' },
  { id: 'cutlist', name: 'Cut List', sub: 'Boards, sheets or steel to buy and where to cut', href: '/apps/cut-list?shop=1',
    icon: '<path d="M3 17h18M5 17V9h14v8M10 9v8M15 9v8"></path><path d="M16 3l3 3M19 3l-3 3"></path>' },
  // private while Ryan tests it: sysop only (apps/compression, src/pages/compression.js)
  { id: 'compression', name: 'Compression Check', sub: 'What a compression reading means; wet test, leak-down', href: '/apps/compression?shop=1', sysop: true,
    icon: '<circle cx="12" cy="11" r="7"></circle><path d="M12 11l4-3M10 21h4M12 18v3"></path>' },
  { id: 'plugs', name: 'Spark Plug Finder', sub: 'Cross-reference any plug to NGK; plug + gap by machine', href: '/apps/spark-plugs?shop=1',
    icon: '<path d="M10 2h4v3h-4zM9 5h6l-1 7h-4zM8 12h8v3H8zM10 15h4v4h-4zM12 19v3"></path>' },
  { id: 'tap', name: 'Tap Drill Chart', sub: 'Drill size for any tap', href: '/apps/tap-drill-chart?shop=1',
    icon: '<path d="M12 3v12M8 7l4-4 4 4M7 15h10l-2 6H9z"></path>' },
  { id: 'rivnut', name: 'Riv Nut Chart', sub: 'Hole size and grip for riv nuts', href: '/apps/rivnut-chart?shop=1',
    icon: '<path d="M6 5h12v3H6zM9 8h6v7l-1 3h-4l-1-3zM12 11v5"></path>' },
];

function renderTools() {
  const box = $('p-tools');
  box.className = 'sh-panel sh-scroll';
  box.innerHTML = `
    ${TOOLS.filter((t) => !t.sysop || sysop).map((t) => `<button type="button" class="sh-card sh-tool" data-tool="${t.id}">
      <span class="sh-ticon" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#eaf2fb" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${t.icon}</svg></span>
      <span class="sh-tbody"><b>${t.name}</b><span class="sh-sub">${t.sub}</span></span><span class="sh-right" aria-hidden="true">&gt;</span></button>`).join('')}
    <p class="sh-foot">The charts work with no signal once they've been opened.</p>`;
}

$('p-tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tool]');
  if (b) {
    const t = TOOLS.find((x) => x.id === b.dataset.tool);
    const box = $('p-tools');
    box.className = 'sh-panel sh-framebox';
    box.innerHTML = `<div class="sh-toolbar"><button type="button" class="sh-back" data-toolsback>&lt; Tools</button></div>`;
    const f = document.createElement('iframe');
    f.className = 'sh-frame'; f.title = t.name; f.src = t.href;
    box.append(f);
    return;
  }
  if (e.target.closest('[data-toolsback]')) renderTools();
});

// ---------- settings ---------------------------------------------------------------------

function teamSection() {
  const fl = fleetEnabled();
  const word = fl && !shopEnabled() ? 'fleet' : 'shop';
  if (shopOf) {
    return `<section class="sh-set" aria-labelledby="h-team"><h2 class="sh-h2" id="h-team">Your ${word}</h2>
      <p class="sh-setnow">You're in ${esc(shopOf.shopName || 'the shop')} as ${esc(roleLabel(shopOf.role))}.</p>
      <p class="sh-foot" style="margin:0">${esc(shopOf.ownerName || 'The owner')} manages the team. Your own garage stays yours.</p>
      <div class="sh-formbtns"><button type="button" class="sh-btn" data-toown>Switch to my own garage</button><button type="button" class="sh-btn ghost" data-leaveshop>Leave this ${word}</button></div>
      <p class="sh-foot" style="margin:0">Switch to my own garage opens your own machines, jobs and parts on this device; you stay signed in and on the team, and can switch back any time.</p></section>`;
  }
  if (awayFrom) {
    return `<section class="sh-set" aria-labelledby="h-team"><h2 class="sh-h2" id="h-team">Your shop</h2>
      <p class="sh-setnow">You're in your own garage.</p>
      <p class="sh-foot" style="margin:0">You're still on the team at ${esc(awayFrom.shopName || 'the shop')} as ${esc(roleLabel(awayFrom.role))}.</p>
      <button type="button" class="sh-btn" data-toshop>Switch to ${esc(awayFrom.shopName || 'the shop')}</button></section>`;
  }
  const me = user ? (user.displayName || user.email || 'You') : 'You';
  const head = `<div class="sh-setrow"><h2 class="sh-h2" id="h-team">${fl ? 'Team' : 'Employees'}</h2>
      <button type="button" class="sh-switch${team.on ? ' on' : ''}" role="switch" aria-checked="${team.on}" aria-labelledby="h-team" data-teamon><span></span></button></div>`;
  if (!team.on) {
    return `<section class="sh-set" aria-labelledby="h-team">${head}
      <p class="sh-setnow">Off: it's just you.</p>
      <p class="sh-foot" style="margin:0">Nothing about employees shows anywhere: no Assigned to, no Done by, no people to manage. Turn it on to add the people who work in your shop.${team.members.length ? ` Your ${team.members.length} saved ${team.members.length === 1 ? 'person is' : 'people are'} kept for when you turn it back on.` : ''}</p></section>`;
  }
  const row = (m) => `<button type="button" class="sh-card sh-person" data-member="${esc(m.id)}"><span class="sh-av">${esc(initials(m.name))}</span>
      <span style="flex:1;min-width:0"><b>${esc(m.name || 'No name')}</b><span class="sh-sub">${esc(roleLabel(m.role))} · ${esc(m.email)}</span>${fl ? (() => { const mine = unitsForAssign().filter((u) => u.assigned.includes(m.id)); return mine.length ? `<span class="fl-chips">${mine.map((u) => `<span class="fl-unit">${esc(u.unit || '—')}</span>`).join('')}</span>` : (m.role === 'operator' ? '<span class="sh-sub" style="color:var(--warn)">No units assigned</span>' : ''); })() : ''}</span>
      <span class="sh-pill ${joinedBy[m.id] ? 'ok' : inviteErr[m.id] ? 'over' : 'warn'}">${joinedBy[m.id] ? 'Joined' : inviteErr[m.id] ? 'Problem' : 'Invited'}</span></button>
      ${inviteErr[m.id] ? `<p class="sh-foot" style="margin:-2px 0 4px;color:var(--danger)">${esc(m.name)}: ${esc(inviteErr[m.id])}</p>` : joinedBy[m.id] ? '' : `<div class="sh-invrow"><a class="sh-btn ghost" href="${esc(inviteMail(m))}">Email the invite</a><button type="button" class="sh-btn ghost" data-copyinv="${esc(m.id)}">Copy invite</button></div>`}`;
  const can = (role) => PERMS.filter(([k]) => permsOf(role)[k]).map(([, l]) => l.toLowerCase()).join(', ') || 'nothing more';
  const form = (m) => { const role = (m && roleKeys().includes(m.role) && m.role) || defaultRole();
    const unitsBox = fl ? `<fieldset class="sh-roles fl-assign"><legend>Units ${m ? esc(m.name || 'they') : 'they'} run</legend>${unitsForAssign().map((u) => `<label class="fl-check"><input type="checkbox" name="unit" value="${esc(u.id)}" ${m && u.assigned.includes(m.id) ? 'checked' : ''}> <span class="fl-unit">${esc(u.unit || '—')}</span> ${esc(u.name)}${u.others ? ` <span class="sh-sub">· ${esc(u.others)}</span>` : ''}</label>`).join('') || '<p class="sh-foot" style="margin:0">No units yet.</p>'}
      <p class="sh-foot" style="margin:0">Operators see only these units. A unit can have more than one person.</p></fieldset>` : '';
    return `<form class="sh-teamform" data-teamform="${m ? esc(m.id) : 'new'}">
      <b>${m ? 'Edit ' + esc(m.name || 'employee') : 'Add an employee'}</b>
      <label>Name<input name="name" required maxlength="60" value="${esc(m ? m.name : '')}" autocomplete="off"></label>
      <label>Their email<input name="email" type="email" required maxlength="120" value="${esc(m ? m.email : '')}" autocomplete="off" inputmode="email"></label>
      <fieldset class="sh-roles"><legend>Role</legend>${Object.entries(ROLES).filter(([k]) => roleKeys().includes(k)).map(([k, r]) => `<label class="sh-role"><input type="radio" name="role" value="${k}" ${k === role ? 'checked' : ''}><span><b>${esc(roleLabel(k))}${sideTag(k)}</b><span class="sh-sub">${r.does}.${r.fleet ? '' : ` Also: ${esc(can(k))}.`}</span></span></label>`).join('')}</fieldset>
      ${fl ? unitsBox : '<p class="sh-foot" style="margin:0">What each role can see and do is set below, under What each role can do.</p>'}
      <div class="sh-formbtns"><button type="submit" class="sh-btn">${m ? 'Save' : 'Add'}</button><button type="button" class="sh-btn ghost" data-teamcancel>Cancel</button></div>
      ${m ? `<button type="button" class="sh-linkbtn" data-teamremove="${esc(m.id)}">Remove ${esc(m.name || 'this person')}</button>` : ''}
      <p class="sh-foot" id="shTeamMsg" role="status" style="margin:0"></p></form>`; };
  const editing = teamEdit && teamEdit !== 'new' ? team.members.find((m) => m.id === teamEdit) : null;
  if (fl) {
    return `<section class="sh-set" aria-labelledby="h-team">${head}
    <div class="sh-card sh-person" style="cursor:default"><span class="sh-av own">${esc(initials(me))}</span><span style="flex:1;min-width:0"><b>${esc(me)}</b><span class="sh-sub">Owner · the data is on your account</span></span></div>
    ${team.members.map((m) => (editing && editing.id === m.id ? form(m) : row(m))).join('')}
    ${teamEdit === 'new' ? form(null) : '<button type="button" class="sh-btn ghost" data-teamadd>+ Add a person</button>'}
    <p class="sh-foot" style="margin:0">Each person signs in at garageterminal.com/shop with the email you entered here (Google, an email link or a password), then taps Join.</p>
    ${rolesBlock()}
    <p class="sh-foot" style="margin:0">Turning the team off hides all of this. Nothing is deleted.</p></section>`;
  }
  return `<section class="sh-set" aria-labelledby="h-team">${head}
    <div class="sh-card sh-person" style="cursor:default"><span class="sh-av own">${esc(initials(me))}</span><span style="flex:1;min-width:0"><b>${esc(me)}</b><span class="sh-sub">Owner · this shop's data is on your account</span></span></div>
    ${team.members.map((m) => (editing && editing.id === m.id ? form(m) : row(m))).join('')}
    ${teamEdit === 'new' ? form(null) : `<button type="button" class="sh-btn ghost" data-teamadd>+ Add ${fl ? 'a person' : 'an employee'}</button>`}
    <p class="sh-foot" style="margin:0">Each person signs in at garageterminal.com/shop with the email you entered here (with Google, or by email if it isn't a Google account), then taps Join. They see your shop's jobs, machines and parts; their role decides what they can change.</p>
    ${rolesBlock()}
    <div class="sh-opts"><b>Turn on</b>${OPTS.map(([k, l]) => `<label><input type="checkbox" data-teamopt="${k}" ${team.options[k] ? 'checked' : ''}> ${l}</label>`).join('')}
      <p class="sh-foot" style="margin:0">Your own time never needs approval. Hiding My equipment also hides your own machines from them in Machines.</p></div>
    <p class="sh-foot" style="margin:0">Turning Employees off hides all of this. Nothing is deleted.</p></section>`;
}
// Settings → Team → Roles: what each role does, and Edit roles (rename, permissions, back to the usual).
// Everyone with a role follows it; saveTeam copies the permissions to each person's invite and membership.
// "(Shop)", "(Fleet)" or "(Shop + Fleet)" after a role's name, when both modes are on
const sideTag = (k) => { if (!(fleetEnabled() && shopEnabled())) return ''; const x = ROLE_SIDES[k] || ['shop']; return ` <span class="sh-sidetag">(${x.length > 1 ? 'Shop + Fleet' : x[0] === 'fleet' ? 'Fleet' : 'Shop'})</span>`; };
function rolesBlock() {
  const keys = roleKeys();
  if (!rolesEdit) {
    return `<div class="sh-opts"><div class="sh-setrow"><b>Roles</b><button type="button" class="sh-btn ghost sh-smallbtn" data-rolesedit>Edit roles</button></div>
      ${keys.map((k) => `<p class="sh-foot" style="margin:0"><b style="color:var(--ink)">${esc(roleLabel(k))}</b>${sideTag(k)}: ${esc(ROLES[k].does)}.</p>`).join('')}</div>`;
  }
  return `<div class="sh-opts"><div class="sh-setrow"><b>Edit roles</b><button type="button" class="sh-btn sh-smallbtn" data-rolesedit>Done</button></div>
    <p class="sh-foot" style="margin:0 0 4px">Rename a role or choose what it can do. Everyone with that role follows it; changes reach them right away. Every role can work jobs${fleetEnabled() ? ', log readings and issues' : ''}, clock in, add machines and log services, and take parts off the shelf.</p>
    ${keys.map((k) => { const n = team.members.filter((m) => m.role === k).length; const open = roleOpen === k; const ps = permsFor(k);
      return `<div class="sh-rolebox"><button type="button" class="sh-rolehead" data-roleopen="${k}" aria-expanded="${open}"><b>${esc(roleLabel(k))}${sideTag(k)}</b><span class="sh-sub">${n} ${n === 1 ? 'person' : 'people'} · ${ps.filter(([p]) => permsOf(k)[p]).length} of ${ps.length} on</span><span aria-hidden="true">${open ? '▴' : '▾'}</span></button>
        ${open ? `<div class="sh-perms"><label class="sh-rolename">Name<input data-rolename="${k}" maxlength="30" autocomplete="off" value="${esc(roleLabel(k))}" placeholder="${esc(ROLES[k].label)}"></label>
          ${ps.map(([p, l]) => `<label><input type="checkbox" data-roleperm="${k}.${p}" ${permsOf(k)[p] ? 'checked' : ''}> ${l}</label>`).join('')}
          <button type="button" class="sh-linkbtn" style="color:var(--steel)" data-roledefault="${k}">Back to the usual for ${esc(ROLES[k].label)}</button></div>` : ''}</div>`; }).join('')}
  </div>`;
}
const inviteText = (m) => `${(user && user.displayName) || 'I'} added you to ${myShopName()} on Garage Terminal. Open https://garageterminal.com/shop, sign in as ${m.email} (Continue with Google, or have a sign-in link emailed to you), and tap Join.`;
const inviteMail = (m) => `mailto:${encodeURIComponent(m.email)}?subject=${encodeURIComponent('Join ' + myShopName() + ' on Garage Terminal')}&body=${encodeURIComponent(inviteText(m))}`;
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';

// Account: who's signed in, Sign out and Switch account, so the installed app never needs the website
// Membership, shown under the account: a membership or free plan given in /mod → Access
// (access/{email}; Founding shop and Tester are never advertised), an employee's shop, or
// during the beta the plan their use matches (all free while in beta).
// Fleet given or taken away (sysop status or /mod → Access): tabs, Home and the team follow
function fleetAccessChanged() {
  if (!user || shopOf) return;
  listenFleet(fleetAllowed() ? user.uid : '');
  eyebrow(); fleetTabs(); schedTabShown(); renderHome();
  if (tab === 'settings') renderSettings();
  if (team.on || team.members.length) syncShop();
}
function planLine() { return planLineInner() + (fleetGranted(myPlan, dayKey()) && !shopOf ? `<p class="sh-setnow sh-plan" style="margin:0"><span class="sh-pill ok">Fleet</span> <b>Fleet mode</b> (private beta), on us.</p>` : ''); }
function planLineInner() {
  const today = dayKey();
  const row = (pill, cls, text) => `<p class="sh-setnow sh-plan" style="margin:0"><span class="sh-pill ${cls}">${esc(pill)}</span> ${text}</p>`;
  if (grantActive(myPlan, today)) {
    const p = PLANS[myPlan.plan];
    const until = myPlan.until ? ` until ${esc(new Date(myPlan.until + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }))}` : '';
    return p.special
      ? row(p.name, 'ok', `<b>${esc(ACCESS_NAMES[p.access])}</b> included, on us${until}. Thanks for ${myPlan.plan === 'founding' ? 'being one of our first shops' : 'testing Garage Terminal'}!`)
      : row('Free plan', 'ok', `<b>${esc(p.name)}</b>, on us${until}.`);
  }
  if (shopOf) return row('Membership', 'steel', `${esc(roleLabel(shopOf.role))} at <b>${esc(shopOf.shopName || 'the shop')}</b> (their plan). Your own garage is Home Garage.`);
  const k = !custOn() ? 'home' : team.on ? 'proEmployees' : 'pro';
  return row('Membership', 'steel', k === 'home' ? '<b>Home Garage</b> · free' : `<b>${esc(ACCESS_NAMES[k])}</b> · free while in beta`);
}

// What this account's own plan unlocks: a free plan / membership from /mod → Access, else Home Garage.
// (During the beta Shop mode is free for everyone; this is what they'd need once plans start.)
const myAccess = () => (grantActive(myPlan, dayKey()) ? accessOf(myPlan.plan) : 'home');
const covers = (need) => { const order = ['home', 'homePlus', 'pro', 'proEmployees']; return order.indexOf(myAccess()) >= order.indexOf(need); };
// The Logbook (framed) reads this to know whether to show the free-limit window.
function notePlan() {
  if (!user) return;
  try { localStorage.setItem('gt-plan', JSON.stringify({ uid: user.uid, access: shopOf ? 'member' : myAccess() })); } catch { /* fine */ }
}

// ---------- Plans (upgrade) screen ----------------------------------------------------------
// The four plans, home first, all free while in beta. "I'm interested" saves upgradeInterest/{uid}
// { plan, at } (counted in /mod → Stats; support@ gets an email about it). Opened from Settings → Account, the Shop mode note,
// the Logbook's free-limit window ({gt:'go', tab:'upgrade'}) and /shop?tab=upgrade.
let upFrom = 'settings';
let myInterest = null;
function openUpgrade() { if (tab !== 'upgrade') upFrom = tab; show('upgrade'); }
const UP_PLANS = [
  ['home', 'Home Garage', 'Free', ['Up to 5 small engines and 3 vehicles', 'Logbook and maintenance due', 'Your own parts and all the tools']],
  ['homePlus', 'Home Garage Plus', 'Free in beta', ['Unlimited engines and vehicles', 'Share your garage with your household', 'Everything in Home Garage']],
  ['pro', 'Pro Shop', 'Free in beta', ['Customer jobs, invoices and receipts', 'Customers, schedule, pickup and delivery', 'Job clock', 'Everything in Home Garage Plus']],
  ['proEmployees', 'Pro + Employees', 'Free in beta', ['Unlimited employees, one flat price', 'Roles and permissions', 'Shop clock and approved timesheets', 'Everything in Pro Shop']],
];
async function renderUpgrade() {
  const box = $('p-upgrade'); if (!box) return;
  if (user && myInterest === null) { myInterest = false; try { const d = await getDoc(doc(db, 'upgradeInterest', user.uid)); myInterest = d.exists() ? d.data() : false; } catch { /* leave it */ } }
  const mine = shopOf ? '' : myAccess();
  const using = !shopOf && myAccess() === 'home' && custOn() ? (team.on ? 'proEmployees' : 'pro') : '';
  box.innerHTML = `<div class="sh-pad sh-up">
    <button type="button" class="sh-btn ghost sh-back" data-upback>← Back</button>
    <h2 class="sh-up-h">Plans</h2>
    ${user ? planLine() : ''}
    <p class="sh-up-beta"><span class="sh-pill warn">Beta</span> Everything is free while Garage Terminal is in beta. Paid plan prices will be posted before the beta ends, and shops that join early lock in a founding price.</p>
    <div class="sh-up-list">${UP_PLANS.map(([k, name, price, items]) => {
      const cur = k === mine;
      const want = myInterest && myInterest.plan === k;
      return `<section class="sh-up-card${cur ? ' cur' : ''}${k === 'proEmployees' ? ' pick' : ''}" aria-label="${esc(name)}">
        <div class="sh-up-top"><b>${esc(name)}</b>${cur ? '<span class="sh-pill ok">Your plan</span>' : k === using ? '<span class="sh-pill steel">Using in beta</span>' : ''}</div>
        <div class="sh-up-price">${esc(price)}</div>
        <ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        ${k === 'home' || cur || (mine && covers(k)) ? '' : want
          ? `<p class="sh-up-want"><span class="sh-pill ok">Thanks!</span> We know you're interested in ${esc(name)}. We'll be in touch when paid plans start.</p>`
          : `<button type="button" class="sh-btn${k === 'proEmployees' ? '' : ' ghost'}" data-upwant="${k}">I'm interested in ${esc(name)}</button>`}
      </section>`; }).join('')}</div>
    <p class="sh-foot" id="shUpMsg" role="status"></p>
  </div>`;
}
// ---------- "Paid feature" window -------------------------------------------------------------
// Shown when someone crosses into a paid feature: turning on Shop mode (Pro Shop; Employees and
// timesheets are Pro + Employees), turning on Employees (Pro + Employees), or adding past the free 5 small engines / 3 vehicles (the
// Logbook posts {gt:'paid', feature:'engine'|'vehicle', n}). During the beta nothing is blocked.
// "I'm interested in upgrading" saves upgradeInterest/{uid}; scripts/send-interest-emails.mjs
// emails support@garageterminal.com about it.
const PAID = {
  shop: ['Shop mode is part of Pro Shop', 'Customer jobs, invoices, the customer list, scheduling and the job clock are Pro Shop features. Employees, the shop clock and timesheets are part of Pro + Employees.', 'pro'],
  employees: ['Employees are part of Pro + Employees', 'Adding employees, roles and permissions, the shop clock and approved timesheets are Pro + Employees features: one flat price, however many employees.', 'proEmployees'],
  engine: ['More than 5 small engines is Home Garage Plus', 'Home Garage is free for up to 5 small engines and 3 vehicles. Home Garage Plus has no limit.', 'homePlus'],
  vehicle: ['More than 3 vehicles is Home Garage Plus', 'Home Garage is free for up to 5 small engines and 3 vehicles. Home Garage Plus has no limit.', 'homePlus'],
};
let paidPlan = '';
let paidBack = null;
function showPaid(feature, n) {
  const f = PAID[feature];
  if (!f || !user || shopOf || covers(f[2])) return;
  paidPlan = f[2];
  $('shPaidH').textContent = f[0];
  $('shPaidT').textContent = (feature !== 'shop' && n ? `That's your ${ordinal(n)} ${feature === 'engine' ? 'small engine' : 'vehicle'}. ` : '') + f[1];
  $('shPaidMsg').textContent = '';
  const want = $('shPaid').querySelector('[data-paidwant]');
  want.disabled = false; want.textContent = "I'm interested in upgrading";
  paidBack = document.activeElement;
  $('shPaid').hidden = false;
  $('shPaid').querySelector('[data-paidok]').focus();
}
const ordinal = (n) => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));
function closePaid() { $('shPaid').hidden = true; if (paidBack && paidBack.focus) try { paidBack.focus(); } catch { /* gone */ } }
$('shPaid').addEventListener('click', async (e) => {
  if (e.target === $('shPaid') || e.target.closest('[data-paidok]')) { closePaid(); return; }
  if (e.target.closest('[data-paidplans]')) { closePaid(); openUpgrade(); return; }
  const b = e.target.closest('[data-paidwant]');
  if (!b) return;
  b.disabled = true;
  try {
    await setDoc(doc(db, 'upgradeInterest', user.uid), { plan: paidPlan, at: serverTimestamp() });
    myInterest = { plan: paidPlan };
    b.textContent = 'Thanks!';
    $('shPaidMsg').textContent = "We've let Garage Terminal know. We'll be in touch when paid plans start.";
  } catch (err) { b.disabled = false; $('shPaidMsg').textContent = "Couldn't send: " + (err.code || err.message); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('shPaid').hidden) closePaid(); });

$('p-upgrade').addEventListener('click', async (e) => {
  if (e.target.closest('[data-upback]')) { show(upFrom in TITLES && upFrom !== 'upgrade' ? upFrom : 'settings'); return; }
  const b = e.target.closest('[data-upwant]');
  if (!b || !user) return;
  b.disabled = true;
  try {
    await setDoc(doc(db, 'upgradeInterest', user.uid), { plan: b.dataset.upwant, at: serverTimestamp() });
    myInterest = { plan: b.dataset.upwant };
    renderUpgrade();
  } catch (err) { b.disabled = false; const m = $('shUpMsg'); if (m) m.textContent = "Couldn't save: " + (err.code || err.message); }
});

function accountSection() {
  if (!user) return '';
  const name = user.displayName || 'Signed in';
  return `<section class="sh-set" aria-labelledby="h-acct"><h2 class="sh-h2" id="h-acct">Account</h2>
    <div class="sh-card sh-person" style="cursor:default"><span class="sh-av own">${esc(initials(name))}</span><span style="flex:1;min-width:0"><b>${esc(name)}</b><span class="sh-sub">${esc(user.email || '')}${shopOf ? ' · in ' + esc(shopOf.shopName || 'a shop') : ''}</span></span></div>
    ${planLine()}
    <div class="sh-formbtns">${shopOf ? '' : `<button type="button" class="sh-btn${myAccess() === 'home' ? '' : ' ghost'}" data-upopen>${myAccess() === 'home' ? 'Upgrade' : 'See plans'}</button>`}</div>
    ${canSetPassword(user) ? `<div class="sh-formbtns"><button type="button" class="sh-btn ghost" data-setpw>Set a password</button></div>
    <p class="sh-foot" style="margin:0">Sign in with your email and a password instead of waiting for a link. Already set one? This changes it. <a href="#shSignHelp" data-signhelp>How signing in works</a></p>` : ''}
    <div class="sh-formbtns"><button type="button" class="sh-btn ghost" data-switchacct>Switch account</button><button type="button" class="sh-btn ghost" data-signout>Sign out</button></div>
    <p class="sh-foot" id="shAcctMsg" role="status" style="margin:0">Signing out here signs this device out of all of Garage Terminal (Logbook, Job_Board and the other apps too).</p></section>`;
}

// ---------- daily shop email (Settings) ------------------------------------------------------
// shopEmails/{uid}: { enabled, shop (whose shop: the owner's uid), hour, minute, days, tz, to, confirm,
// sendNow, updatedAt }; scripts/send-shop-emails.mjs sends it (with the Morning Brief's workflow) and
// writes shopEmailStatus/{uid}. For the owner (Shop mode on) and Managers (their own copy).
// "to" = '' for the sign-in email, or another address: the sender mails it a confirm link
// (/shop?confirmemail=<code>), and opening that link while signed in saves the code here.
let mailCfg = null;      // the saved doc (null = never set up)
let mailStatus = {};
let mailUnsubs = [];
let mailMsg = '';
let mailCode = '';       // from a confirm link, saved once the doc is in
let mailOther = null;    // the "Another address" choice before it's saved
function listenMail() {
  mailUnsubs.forEach((x) => x()); mailUnsubs = []; mailCfg = null; mailStatus = {}; myPlan = null; myInterest = null;
  if (!user) return;
  const uid = user.uid;
  mailUnsubs = [
    ...(user.email && user.emailVerified ? [onSnapshot(doc(db, 'access', String(user.email).toLowerCase()), (d) => { const fw = fleetAllowed(); myPlan = d.exists() ? d.data() : null; notePlan(); if (fw !== fleetAllowed()) fleetAccessChanged(); if (tab === 'settings') renderSettings(); if (tab === 'upgrade') renderUpgrade(); }, () => { myPlan = null; })] : []),
    onSnapshot(doc(db, 'maintEmails', uid), (d) => { maintCfg = d.exists() ? d.data() : null; if (tab === 'settings') renderSettings(); }, () => {}),
    onSnapshot(doc(db, 'maintEmailStatus', uid), (d) => { maintStatus = d.exists() ? d.data() || {} : {}; if (tab === 'settings') renderSettings(); }, () => {}),
    onSnapshot(doc(db, 'shopEmails', uid), (d) => { mailCfg = d.exists() ? d.data() : null; sendMailCode(); if (tab === 'settings') renderSettings(); }, () => {}),
    onSnapshot(doc(db, 'shopEmailStatus', uid), (d) => { mailStatus = d.exists() ? d.data() || {} : {}; if (tab === 'settings') renderSettings(); }, () => {}),
  ];
  notePlan();
}
const mailShown = () => !!user && (shopOf ? shopOf.role === 'manager' : custOn());
const mailBase = () => ({
  enabled: false, hour: DEFAULT_TIME.hour, minute: DEFAULT_TIME.minute, days: [...DEFAULT_DAYS], to: '', confirm: '',
  ...(mailCfg || {}),
  shop: shopOf ? shopOf.owner : user.uid, tz: TZ, sendNow: false, updatedAt: serverTimestamp(),
});
async function saveMail(patch, msg) {
  const next = { ...mailBase(), ...patch };
  for (const k of Object.keys(next)) if (!['enabled', 'shop', 'hour', 'minute', 'days', 'tz', 'to', 'confirm', 'sendNow', 'updatedAt'].includes(k)) delete next[k];
  try { await setDoc(doc(db, 'shopEmails', user.uid), next); mailMsg = msg || ''; } catch (err) { mailMsg = "Couldn't save: " + (err.code || err.message); }
  if (tab === 'settings') renderSettings();
}
function sendMailCode() {
  if (!mailCode || !user || !mailCfg) return;
  const code = mailCode; mailCode = '';
  saveMail({ confirm: code }, 'Thanks. The address is being confirmed; it shows as confirmed within half an hour.');
}
const hm = (h, m) => `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
function mailSection() {
  if (!mailShown()) return '';
  const c = mailBase();
  const on = !!(mailCfg && mailCfg.enabled);
  const mine = String(user.email || '');
  const other = mailOther !== null ? mailOther : !!c.to;
  const confirmed = !!c.to && String(mailStatus.confirmedTo || '').toLowerCase() === c.to.toLowerCase();
  const asked = !!c.to && !confirmed && String(mailStatus.confirmSentTo || '').toLowerCase() === c.to.toLowerCase();
  const times = []; for (let h = 0; h < 24; h++) for (const m of [0, 30]) times.push([h, m]);
  const st = mailStatus.lastResult ? `Last: ${mailStatus.lastResult}${mailStatus.lastSentDate ? ` (${mailStatus.lastSentDate})` : ''}` : '';
  const shop = shopOf ? (shopOf.shopName || 'the shop') : myShopName();
  return `<section class="sh-set" aria-labelledby="h-email">
      <div class="sh-setrow"><span style="flex:1;min-width:0"><b id="h-email" class="sh-h2" style="display:block">Daily shop email</b><span class="sh-sub">${esc(shop)}'s day in your inbox: today's drop-offs and pickups, promised jobs that are overdue or at risk, jobs ready but not picked up, and parts to order. Separate from the Morning Brief.</span></span>
        <button type="button" class="sh-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-labelledby="h-email" data-mailon><span></span></button></div>
      <form class="sh-mailform" data-mailform>
        <fieldset class="sh-mailto"><legend>Send to</legend>
          <label class="sh-radio"><input type="radio" name="dest" value="me" ${other ? '' : 'checked'}> My sign-in email <span class="sh-sub">${esc(mine)}</span></label>
          <label class="sh-radio"><input type="radio" name="dest" value="other" ${other ? 'checked' : ''}> Another address</label>
          ${other ? `<input type="email" name="to" value="${esc(c.to)}" placeholder="shop@example.com" maxlength="254" autocomplete="email" aria-label="Another address">
          <span class="sh-sub">${confirmed ? '<span class="sh-pill ok">Confirmed</span>' : asked ? `Waiting for you to confirm: open the link we emailed to ${esc(c.to)}. Until then it goes to your sign-in email.` : c.to ? 'We\'ll email this address a link to confirm it. Until then it goes to your sign-in email.' : 'We\'ll email this address a link to confirm it first.'}</span>` : ''}
        </fieldset>
        <div class="sh-limitrow"><label>Time<select name="time">${times.map(([h, m]) => `<option value="${h}:${m}" ${h === c.hour && m === c.minute ? 'selected' : ''}>${hm(h, m)}</option>`).join('')}</select></label></div>
        <fieldset class="sh-days"><legend>Days</legend>${DAYS.map((d, i) => `<label><input type="checkbox" name="day" value="${i}" ${c.days.includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</fieldset>
        <div class="sh-formbtns"><button type="submit" class="sh-btn">Save</button><button type="button" class="sh-btn ghost" data-mailtest>Send a test now</button></div>
        <p class="sh-foot" id="shMailMsg" role="status" style="margin:0">${esc(mailMsg || st)}</p>
        <p class="sh-foot" style="margin:0">Times are ${esc(TZ.replace(/_/g, ' '))}; it goes out within half an hour of the time you pick.</p>
      </form>
    </section>`;
}
$('p-settings').addEventListener('change', (e) => {
  if (e.target.matches('[data-music]')) { try { localStorage.setItem('gt-music', e.target.value); } catch { /* fine */ } drawMusic(); return; }
  const r = e.target.closest('[data-mailform] input[name="dest"]');
  if (!r) return;
  mailOther = r.value === 'other'; mailMsg = ''; renderSettings();
  if (mailOther) { const i = $('p-settings').querySelector('[data-mailform] input[name="to"]'); if (i) i.focus(); }
});
$('p-settings').addEventListener('submit', (e) => {
  const f = e.target.closest('[data-mailform]');
  if (!f) return;
  e.preventDefault();
  const fd = new FormData(f);
  const [h, m] = String(fd.get('time') || '6:30').split(':').map(Number);
  const days = fd.getAll('day').map(Number).filter((n) => n >= 0 && n <= 6).sort();
  const to = fd.get('dest') === 'other' ? String(fd.get('to') || '').trim() : '';
  if (fd.get('dest') === 'other' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { mailMsg = 'Type the whole address, like shop@example.com.'; renderSettings(); return; }
  if (!days.length) { mailMsg = 'Pick at least one day.'; renderSettings(); return; }
  const changed = to.toLowerCase() !== String((mailCfg && mailCfg.to) || '').toLowerCase();
  mailOther = null;
  saveMail({ hour: h, minute: m === 30 ? 30 : 0, days, to, ...(changed ? { confirm: '' } : {}), enabled: mailCfg ? mailCfg.enabled : true },
    `Saved. ${hm(h, m === 30 ? 30 : 0)}, ${days.length === 7 ? 'every day' : days.map((d) => DAYS[d]).join(' ')}.${changed && to ? ` We'll email ${to} a link to confirm it.` : ''}`);
});
$('p-settings').addEventListener('click', (e) => {
  if (e.target.closest('[data-mailon]')) { const on = !(mailCfg && mailCfg.enabled); saveMail({ enabled: on }, on ? 'On. The first one goes out at your next chosen time.' : 'Off. No more daily shop emails.'); return; }
  if (e.target.closest('[data-mailtest]')) { saveMail({ sendNow: true }, 'A test goes out within half an hour.'); }
});

// ---------- maintenance emails (Settings, your own garage) -----------------------------------------
// maintEmails/{uid}: { enabled, kind ('alerts' | 'daily' | 'weekly'), hour, weekday, tz, sendNow, updatedAt };
// sent by scripts/send-maint-emails.mjs to the sign-in email, status in maintEmailStatus/{uid}.
// Its own settings and email, separate from the Morning Brief (briefs/{uid}).
let maintCfg = null;
let maintStatus = {};
let maintMsg = '';
let maintKind = '';      // a choice not saved yet (shows the right fields)
const maintShown = () => !!user && !shopOf && !custOn();
const maintBase = () => ({ enabled: false, kind: 'alerts', hour: 6, weekday: 1, oilWarn: OIL_WARN, ...(maintCfg || {}), tz: TZ, sendNow: false, updatedAt: serverTimestamp() });
async function saveMaint(patch, msg) {
  if (!user.email || !user.emailVerified) { maintMsg = 'This account has no verified email address to send to.'; renderSettings(); return; }
  const next = { ...maintBase(), ...patch };
  for (const k of Object.keys(next)) if (!['enabled', 'kind', 'hour', 'weekday', 'tz', 'sendNow', 'updatedAt', 'oilWarn'].includes(k)) delete next[k];
  next.oilWarn = oilWarnOf(next.oilWarn);
  try { await setDoc(doc(db, 'maintEmails', user.uid), next); maintMsg = msg || ''; maintKind = ''; } catch (err) { maintMsg = "Couldn't save: " + (err.code || err.message); }
  if (tab === 'settings') renderSettings();
}
function maintMailSection() {
  if (!maintShown()) return '';
  const b = maintBase();
  const on = !!(maintCfg && maintCfg.enabled);
  const k = maintKind || b.kind;
  const st = maintStatus.lastResult ? `Last: ${maintStatus.lastResult}` : '';
  return `<section class="sh-set" aria-labelledby="h-maintmail">
      <div class="sh-setrow"><span style="flex:1;min-width:0"><b id="h-maintmail" class="sh-h2" style="display:block">Maintenance emails</b><span class="sh-sub">An email when service comes due on your machines (by hours, miles or months, the same as the Due list) and low oil life %, plus your Home Projects upkeep. Goes to ${esc(user.email || 'your sign-in email')}.</span></span>
        <button type="button" class="sh-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-labelledby="h-maintmail" data-mainton><span></span></button></div>
      <form class="sh-mailform" data-maintform>
        <fieldset><legend>What to send</legend>
          <label class="sh-radio"><input type="radio" name="kind" value="alerts" ${k === 'alerts' ? 'checked' : ''}> Only when something comes due <span class="sh-sub">Checked every morning. One email when something new comes due, then a reminder once a week while it stays due.</span></label>
          <label class="sh-radio"><input type="radio" name="kind" value="daily" ${k === 'daily' ? 'checked' : ''}> A morning summary every day <span class="sh-sub">What's due, parts running low and your open projects.</span></label>
          <label class="sh-radio"><input type="radio" name="kind" value="weekly" ${k === 'weekly' ? 'checked' : ''}> A weekly summary</label>
        </fieldset>
        <div class="sh-limitrow">
          <label>${k === 'alerts' ? 'Check at' : 'Send at'}<select name="hour">${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === b.hour ? 'selected' : ''}>${hm(h, 0)}</option>`).join('')}</select></label>
          ${k === 'weekly' ? `<label>On<select name="weekday">${WEEKDAYS.map((d, i) => `<option value="${i}" ${i === b.weekday ? 'selected' : ''}>${d}</option>`).join('')}</select></label>` : ''}
        </div>
        <div class="sh-limitrow">
          <label>Oil life email at<select name="oilWarn">${OIL_WARN_CHOICES.map((v) => `<option value="${v}" ${v === oilWarnOf(b.oilWarn) ? 'selected' : ''}>${v ? `${v}% or less` : 'Off'}</option>`).join('')}</select></label>
        </div>
        <p class="sh-foot" style="margin:0">For machines with oil life % turned on (Logbook Edit → Oil life monitor, or Fleet → Track oil life %). 5% or less shows as overdue.</p>
        <div class="sh-formbtns"><button type="submit" class="sh-btn">Save</button><button type="button" class="sh-btn ghost" data-mainttest>Send a test now</button></div>
        <p class="sh-foot" id="shMaintMsg" role="status" style="margin:0">${esc(maintMsg || st)}</p>
      </form>
    </section>`;
}
$('p-settings').addEventListener('change', (e) => {
  const r = e.target.closest('[data-maintform] input[name="kind"]');
  if (!r) return;
  maintKind = r.value; maintMsg = 'Tap Save to keep this.'; renderSettings();
});
$('p-settings').addEventListener('submit', (e) => {
  const f = e.target.closest('[data-maintform]');
  if (!f) return;
  e.preventDefault();
  const fd = new FormData(f);
  const kind = ['alerts', 'daily', 'weekly'].includes(fd.get('kind')) ? fd.get('kind') : 'alerts';
  const hour = Math.min(23, Math.max(0, parseInt(fd.get('hour'), 10) || 0));
  const weekday = fd.get('weekday') != null ? parseInt(fd.get('weekday'), 10) : maintBase().weekday;
  const oilWarn = oilWarnOf(parseInt(fd.get('oilWarn'), 10));
  // the first save switches it on; after that, Save keeps the switch as it is
  saveMaint({ kind, hour, weekday, oilWarn, enabled: maintCfg && typeof maintCfg.enabled === 'boolean' ? maintCfg.enabled : true },
    kind === 'alerts' ? `Saved. Checked each morning around ${hm(hour, 0)}; you'll get an email when something comes due.` : `Saved. ${kind === 'weekly' ? `Every ${WEEKDAYS[weekday]}` : 'Every day'} shortly after ${hm(hour, 0)}.`);
});
$('p-settings').addEventListener('click', (e) => {
  if (e.target.closest('[data-mainton]')) { const on = !(maintCfg && maintCfg.enabled); saveMaint({ enabled: on }, on ? 'On.' : 'Off. No more maintenance emails.'); return; }
  if (e.target.closest('[data-mainttest]')) saveMaint({ sendNow: true }, 'A test goes out within half an hour.');
});

// Settings → Fleet mode (private beta: sysop + accounts given Fleet): the switch, then its settings
// Settings → What you use it for: Shop mode and Fleet mode (Fleet: private beta, sysop + accounts given Fleet)
function modesSection() {
  if (shopOf) return '';
  const shop = custOn(), fleet = fleetFlag && fleetAllowed();
  const sw = (on, label, attr) => `<button type="button" class="sh-switch${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" ${attr}><span></span></button>`;
  const now = shop && fleet ? 'Both on: a <b>Shop | Fleet</b> switch shows at the top of Home.'
    : shop ? 'Shop: set up for working on other people\'s machines.' : fleet ? 'Fleet: your own machines as a fleet. Only you can see Fleet mode.' : 'Both off: your home garage. Just your own machines, projects, parts and tools.';
  return `<section class="sh-set" aria-labelledby="h-modes"><h2 class="sh-h2" id="h-modes">What you use it for</h2>
    <div class="sh-setrow"><span style="flex:1;min-width:0"><b>Shop mode</b><span class="sh-sub">Customer jobs, invoices, the schedule, customer machines.</span></span>${sw(shop, 'Shop mode', 'data-shopmode')}</div>
    ${shop && !covers('pro') ? `<p class="sh-upnote"><span class="sh-pill warn">Pro Shop</span> Shop mode is part of Pro Shop. It's free while Garage Terminal is in beta. <button type="button" class="sh-linkbtn" data-upopen>See plans</button></p>` : ''}
    ${fleetAllowed() ? `<div class="sh-setrow"><span style="flex:1;min-width:0"><b>Fleet mode <small class="sh-beta">private beta</small></b><span class="sh-sub">Your own machines as units: unit numbers, readings, issues, operators.</span></span>${sw(fleet, 'Fleet mode', 'data-fleetmode')}</div>` : ''}
    <p class="sh-setnow">${now}</p>
    ${shop || fleet ? '<p class="sh-foot" style="margin:0">Both off is for a home garage: just your own machines, projects, parts and tools.</p>' : ''}
    ${opensOnInner()}
    <details class="sh-more">
      <summary>What shop mode turns on</summary>
      <div class="sh-setlist">
      <ul>
        <li><b>Customer jobs</b> in Jobs, with job numbers, promised dates and Ready for pickup</li>
        <li>The <b>customer list</b>: name, phone, address and every job they've had</li>
        <li><b>Invoices, work reports and receipts</b> (PDF, print, receipt printer), with Notes for the customer</li>
        <li><b>Labor clock</b> and labor rate on jobs</li>
        <li><b>Shop info</b>: your shop's name, address and phone on invoices</li>
        <li><b>Inventory check on customer jobs</b>: which of their parts are on your shelf</li>
        <li><b>Scheduling</b>: the Schedule tab, drop-offs and pickups in Job_Board, and Today + This week on Home</li>
        <li><b>Coming up</b> on Home: promised dates and pickups for the next 7 days</li>
      </ul>
      </div>
      <p class="sh-foot">Turning it off hides customer jobs; nothing is deleted, and they come back when you turn it on. Saved on this device, and the same switch as Customer jobs in Job_Board's ⚙ Settings. The Morning Brief has its own "Include Job_Board customer jobs" box.</p>
    </details>
  </section>`;
}
// Settings → Opens on (when there are two sides to open on)
function opensOnSection() {
  if (!bothSides() || !shopOf) return ''; // the owner's is inside What you use it for (opensOnInner)
  return `<section class="sh-set" aria-labelledby="h-opens"><h2 class="sh-h2" id="h-opens">Opens on</h2>${opensOnInner()}</section>`;
}
function opensOnInner() {
  if (!bothSides()) return '';
  const v = opensPref();
  const opt = (k, label, sub) => `<label class="sh-radio fl-opens"><input type="radio" name="gtOpens" value="${k}" ${v === k ? 'checked' : ''} data-opens><span><b>${label}</b>${sub ? `<span class="sh-sub">${sub}</span>` : ''}</span></label>`;
  return `<fieldset class="fl-opensset"><legend class="sh-sub fl-openslegend">Opens on</legend>${opt('last', 'The side I used last', 'On this phone or computer.')}${opt('shop', 'Always Shop', '')}${opt('fleet', 'Always Fleet', '')}</fieldset>`;
}
// Employees shows only with Shop mode on, Team only with Fleet mode on (people in someone else's shop or
// fleet always see theirs). Switching the mode off hides it; the team and their access stay as they were.
const teamShown = () => !!(shopOf || awayFrom || fleetEnabled() || custOn());
// Settings sections fold: each heading gets an arrow; tap it to show just the heading. Which ones are
// folded is remembered on this device (gt-settings-folded, by the heading's id).
const FOLD_KEY = 'gt-settings-folded';
const foldedSet = () => { try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch { return new Set(); } };
function foldSections() {
  const folded = foldedSet();
  for (const sec of $('p-settings').querySelectorAll(':scope > section.sh-set')) {
    const head = sec.firstElementChild;
    const title = head && (head.matches('h2') ? head : head.querySelector('h2, b[id]'));
    if (!title || title.querySelector('.sh-fold')) continue;
    const key = title.id || title.textContent.trim().slice(0, 40);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'sh-fold'; btn.dataset.fold = key;
    btn.innerHTML = '<span class="sh-foldarrow" aria-hidden="true"></span>';
    while (title.firstChild) btn.append(title.firstChild);
    title.append(btn);
    // a heading with its description beside it (Pickup and delivery, Daily shop email): fold the description too
    if (title.parentElement !== head) for (const el of title.parentElement.children) if (el !== title) el.classList.add('sh-foldhide');
    const closed = folded.has(key);
    sec.classList.toggle('sh-closed', closed);
    btn.setAttribute('aria-expanded', String(!closed));
  }
}
$('p-settings').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fold]'); if (!b) return;
  const sec = b.closest('section.sh-set'); const closed = !sec.classList.contains('sh-closed');
  sec.classList.toggle('sh-closed', closed); b.setAttribute('aria-expanded', String(!closed));
  const set = foldedSet(); if (closed) set.add(b.dataset.fold); else set.delete(b.dataset.fold);
  try { localStorage.setItem(FOLD_KEY, JSON.stringify([...set])); } catch { /* this visit only */ }
});
function renderSettings() { renderSettingsInner(); foldSections(); }
function openSettingsAt(field) {
  show('settings');
  setTimeout(() => {
    const el = field === 'receiptWidth' ? $('shRcpt')
      : document.querySelector(`#p-settings [data-shopinfo] [name="${CSS.escape(field)}"], #p-settings [data-delfees] [name="${CSS.escape(field)}"]`)
      || document.querySelector('#p-settings [data-shopinfo] [name="name"]');
    if (!el) return; // (not allowed to change shop settings: Settings opens all the same)
    const sec = el.closest('section.sh-set');
    if (sec && sec.classList.contains('sh-closed')) { sec.classList.remove('sh-closed'); const fb = sec.querySelector('[data-fold]'); if (fb) fb.setAttribute('aria-expanded', 'true'); }
    el.scrollIntoView({ block: 'center' });
    el.focus({ preventScroll: true });
  }, 60);
}
// Settings are grouped under the mode they belong to, and a group is left out while its mode is off
const groupHead = (name, sub) => `<div class="sh-group" role="presentation"><span>${esc(name)}</span><small>${esc(sub)}</small></div>`;
const mayShopSettings = () => !shopOf || !!(shopOf.perms && shopOf.perms.settings);
function shopInfoSection() {
  const i = shopInfo, v = (k) => esc(i[k] === undefined ? '' : String(i[k]));
  return `<section class="sh-set" aria-labelledby="h-shopinfo">
    <h2 class="sh-h2" id="h-shopinfo">Shop info</h2>
    <form class="sh-delform" data-shopinfo>
      <p class="sh-foot" style="margin:0;grid-column:1/-1">Printed at the top of every invoice and work report.</p>
      <label style="grid-column:1/-1">Shop name<input name="name" maxlength="80" value="${v('name')}" placeholder="e.g. Ryan's Small Engine Repair" autocomplete="organization"></label>
      <label>Phone<input name="phone" type="tel" maxlength="40" value="${v('phone')}" autocomplete="tel"></label>
      <label>Email<input name="email" type="email" maxlength="80" value="${v('email')}" autocomplete="email"></label>
      <label style="grid-column:1/-1">Address<input name="address" maxlength="160" value="${v('address')}" placeholder="Also where Maps starts for pickups and deliveries" autocomplete="street-address"></label>
      <label>Default labor rate, $ per hour<input name="rate" type="number" min="0" step="0.01" inputmode="decimal" value="${v('rate')}" placeholder="e.g. 65.00"></label>
      <label style="grid-column:1/-1">Note at the bottom of invoices<input name="footer" maxlength="200" value="${v('footer')}" placeholder="e.g. Thank you! Payment due on pickup."></label>
      <button type="submit" class="sh-btn ghost">Save shop info</button>
      <p class="sh-foot" id="shInfoMsg" role="status" style="margin:0;grid-column:1/-1">${esc(shopInfoMsg)}</p>
    </form>
  </section>`;
}
function renderSettingsInner() {
  const on = shopEnabled();
  const fleetMine = fleetFlag && fleetAllowed();
  $('p-settings').innerHTML = accountSection() + helpSection() + musicSection() + modesSection() + `
    ${teamShown() ? teamSection() : ''}
    ${opensOnSection()}
    ${on ? groupHead('Shop', 'Customer jobs, invoices, the schedule. Hidden while Shop mode is off.') : ''}
    ${on && mayShopSettings() ? shopInfoSection() : ''}
    ${on && mayShopSettings() ? `<section class="sh-set" aria-labelledby="h-limit">
      <h2 class="sh-h2" id="h-limit">Daily job limit</h2>
      <form class="sh-limit" data-limit><label for="shLimit" class="sh-foot" style="margin:0">Scheduling warns when a day already has this many jobs coming in (drop-offs and pickups). It never blocks. Leave empty for no limit.</label>
        <div class="sh-limitrow"><input id="shLimit" type="number" min="1" max="99" step="1" inputmode="numeric" value="${dayLimit || ''}" placeholder="No limit"><button type="submit" class="sh-btn ghost">Save</button></div>
        <p class="sh-foot" id="shLimitMsg" role="status" style="margin:0"></p></form>
    </section>` : ''}
    ${on ? clocksSection() : ''}
    ${on && mayShopSettings() ? `<section class="sh-set" aria-labelledby="h-rcpt">
      <h2 class="sh-h2" id="h-rcpt">Receipt printer</h2>
      <label for="shRcpt" class="sh-foot" style="margin:0">Paper width for <b>Invoice receipt</b> and <b>Work report receipt</b> on a job. It's printed on the printer's box or in its manual; 80 mm is the most common.</label>
      <select id="shRcpt" data-rcpt class="sh-select">${RCPT_WIDTHS.map(([k, l, d]) => `<option value="${k}" ${receiptWidth === k ? 'selected' : ''}>${esc(l)} · ${esc(d)}</option>`).join('')}</select>
      <p class="sh-foot" id="shRcptMsg" role="status" style="margin:0">${esc(rcptMsg)}</p>
      <p class="sh-foot" style="margin:0">In the print dialog, set margins to <b>None</b> and scale to <b>100%</b> if a receipt comes out shrunk or cut off.</p>
    </section>
    <section class="sh-set" aria-labelledby="h-deliv">
      <div class="sh-setrow"><span style="flex:1;min-width:0"><b id="h-deliv" class="sh-h2" style="display:block">Pickup and delivery</b><span class="sh-sub">Jobs get "How it comes in" (they drop it off, or you pick it up) and "How it goes back" (they pick it up, or you deliver it). Shows on the Schedule.</span></span><button type="button" class="sh-switch${del.delivery ? ' on' : ''}" role="switch" aria-checked="${del.delivery}" aria-label="Pickup and delivery" data-delsw="delivery"><span></span></button></div>
      ${del.delivery ? `<div class="sh-setrow"><span style="flex:1;min-width:0"><b>Delivery fees</b><span class="sh-sub">Charge per mile for each pickup or delivery trip. It goes on the invoice as its own line.</span></span><button type="button" class="sh-switch${del.delivFees ? ' on' : ''}" role="switch" aria-checked="${del.delivFees}" aria-label="Delivery fees" data-delsw="delivFees"><span></span></button></div>` : ''}
      ${del.delivery && del.delivFees ? `<form class="sh-delform" data-delfees>
        <label>Rate, $ per mile<input type="number" name="delRate" min="0" step="0.01" inputmode="decimal" value="${del.delRate}" placeholder="1.50"></label>
        <label>Minimum per trip, $<input type="number" name="delMin" min="0" step="0.01" inputmode="decimal" value="${del.delMin}" placeholder="15"></label>
        <label>Free within (miles)<input type="number" name="delFree" min="0" step="0.5" inputmode="decimal" value="${del.delFree}" placeholder="0"></label>
        <label>Miles charged<select name="delRound"><option value="rt" ${del.delRound ? 'selected' : ''}>There and back</option><option value="one" ${del.delRound ? '' : 'selected'}>One way</option></select></label>
        <button type="submit" class="sh-btn ghost">Save delivery fees</button>
        <p class="sh-foot" id="shDelMsg" role="status" style="margin:0;grid-column:1/-1">${esc(delMsg)}</p></form>` : ''}
    </section>` : ''}
    ${on ? mailSection() : ''}
    ${fleetMine ? groupHead('Fleet', 'Your own units, readings and issues. Hidden while Fleet mode is off.') : ''}
    ${fleetMine ? fleetHoursHtml() : ''}
    ${fleetMine ? fleetQrHtml() : ''}
    ${fleetMine ? fleetEmailsHtml() : ''}
    ${maintShown() ? groupHead('Your garage', 'Your own machines.') : ''}
    ${maintMailSection()}`;
}

$('p-settings').addEventListener('submit', async (e) => {
  const si = e.target.closest('[data-shopinfo]');
  if (si) {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(si)), t = (k, n) => String(d[k] || '').trim().slice(0, n);
    const rate = +d.rate > 0 ? Math.round(+d.rate * 100) / 100 : '';
    const info = { name: t('name', 80), phone: t('phone', 40), email: t('email', 80), address: t('address', 160), rate, footer: t('footer', 200) };
    shopInfo = info; shopInfoMsg = 'Saved.';
    try {
      // merge: the same doc holds the modes, the daily limit, delivery and the receipt width
      await setDoc(doc(db, 'logbook', shopOf ? shopOf.owner : user.uid, 'trackerSettings', 'shop'), info, { merge: true });
    } catch (err) { shopInfoMsg = "Couldn't save: " + (err.message || err.code); }
    if ($('shInfoMsg')) $('shInfoMsg').textContent = shopInfoMsg;
    return;
  }
  const tf = e.target.closest('[data-teamform]');
  if (tf) {
    e.preventDefault();
    const fd = new FormData(tf);
    const name = String(fd.get('name') || '').trim(), email = String(fd.get('email') || '').trim().toLowerCase(), role = ROLES[fd.get('role')] && roleKeys().includes(fd.get('role')) ? fd.get('role') : defaultRole();
    const unitIds = fd.getAll('unit').map(String);
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $('shTeamMsg').textContent = 'Add a name and a full email address.'; return; }
    const id = tf.dataset.teamform;
    if (team.members.some((m) => m.email === email && m.id !== id) || (user && String(user.email || '').toLowerCase() === email)) { $('shTeamMsg').textContent = 'That email is already on your team.'; return; }
    const perms = permsOf(role);
    const newId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    if (id === 'new') team.members.push({ id: newId, name, email, role, perms, status: 'added', addedAt: new Date().toISOString() });
    else { const was = team.members.find((m) => m.id === id); if (was && lower(was.email) !== email) await dropMember(was); Object.assign(was || {}, { name, email, role, perms }); }
    teamEdit = null;
    if (fleetEnabled()) setAssignments(id === 'new' ? newId : id, unitIds).catch(() => {});
    try { await saveTeam(); } catch (err) { renderSettings(); $('p-settings').querySelector('.sh-set:nth-of-type(2) .sh-foot')?.append(" Couldn't save: " + (err.message || err.code)); return; }
    renderSettings();
    return;
  }
  const df = e.target.closest('[data-delfees]');
  if (df) {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(df));
    const n = (v, r) => (+v > 0 ? Math.round(+v * r) / r : '');
    try {
      await setDoc(doc(db, 'logbook', shopOf ? shopOf.owner : user.uid, 'trackerSettings', 'shop'), { delRate: n(d.delRate, 100), delMin: n(d.delMin, 100), delFree: n(d.delFree, 10), delRound: d.delRound !== 'one' }, { merge: true });
      delMsg = 'Saved.';
    } catch (err) { delMsg = "Couldn't save: " + (err.message || err.code); }
    if ($('shDelMsg')) $('shDelMsg').textContent = delMsg;
    return;
  }
  const f = e.target.closest('[data-limit]');
  if (!f) return;
  e.preventDefault();
  const v = +$('shLimit').value;
  const n = v > 0 ? Math.min(99, Math.round(v)) : '';
  try {
    await setDoc(doc(db, 'logbook', shopOf ? shopOf.owner : user.uid, 'trackerSettings', 'shop'), { dayLimit: n }, { merge: true }); // (the shop's settings, also for a member allowed to change them)
    $('shLimitMsg').textContent = n ? `Saved: ${n} jobs coming in a day.` : 'Saved: no limit.';
  } catch (err) { $('shLimitMsg').textContent = "Couldn't save: " + (err.message || err.code); }
});

$('p-settings').addEventListener('change', async (e) => {
  const rc = e.target.closest('[data-rcpt]');
  if (rc) {
    const w = rc.value;
    rcptMsg = `Saved: ${w} mm paper.`; // (the settings redraw as the save lands, so the message lives here)
    receiptWidth = w;
    try {
      await setDoc(doc(db, 'logbook', shopOf ? shopOf.owner : user.uid, 'trackerSettings', 'shop'), { receiptWidth: w }, { merge: true }); // the shop's, like the daily job limit
    } catch (err) { rcptMsg = "Couldn't save: " + (err.message || err.code); }
    if ($('shRcptMsg')) $('shRcptMsg').textContent = rcptMsg;
    return;
  }
  const ot = e.target.closest('[data-othours]');
  if (ot) { const n = Math.round(+ot.value); team.options.otHours = n > 0 && n < 100 ? n : 40; saveTeam().catch(() => {}); return; }
  const o = e.target.closest('[data-teamopt]');
  if (o) { team.options[o.dataset.teamopt] = o.checked; saveTeam().catch(() => {}); return; } // saveTeam also updates shops/{me}.options
  // What each role can do: applies to everyone with that role
  const rp = e.target.closest('[data-roleperm]');
  if (rp) { const [role, k] = rp.dataset.roleperm.split('.'); team.roles = team.roles || roleDefaults(); team.roles[role] = { ...permsOf(role), [k]: rp.checked }; saveTeam().catch(() => {}); renderSettings(); return; }
  const rn = e.target.closest('[data-rolename]');
  if (rn) {
    const k = rn.dataset.rolename, v = String(rn.value || '').trim().slice(0, 30);
    team.labels = { ...(team.labels || {}) };
    if (v && v !== ROLES[k].label) team.labels[k] = v; else delete team.labels[k];
    saveTeam().catch(() => {}); renderSettings(); return;
  }
});

$('p-settings').addEventListener('click', (e) => {
  const ds = e.target.closest('[data-delsw]');
  if (ds) {
    const k = ds.dataset.delsw, v = !del[k];
    del = { ...del, [k]: v, ...(k === 'delivery' && !v ? { delivFees: false } : {}) };
    setDoc(doc(db, 'logbook', shopOf ? shopOf.owner : user.uid, 'trackerSettings', 'shop'), k === 'delivery' && !v ? { delivery: false, delivFees: false } : { [k]: v }, { merge: true }).catch(() => {});
    renderSettings(); return;
  }
  const csw = e.target.closest('[data-clocksw]');
  if (csw) { const k = csw.dataset.clocksw; team.options[k] = !(k === 'jobClocks' ? team.options.jobClocks !== false : team.options[k] === true); saveTeam().catch(() => {}); renderSettings(); renderHome(); return; }
  const t = (sel) => e.target.closest(sel);
  if (t('[data-signout]')) {
    const b = t('[data-signout]');
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to sign out'; return; }
    logOff().then(() => show('home'), (err) => { $('shAcctMsg').textContent = "Couldn't sign out: " + (err.message || err.code); });
    return;
  }
  if (t('[data-setpw]')) { openSetPassword(); return; }
  if (t('[data-signhelp]')) { e.preventDefault(); const d = $('shSignHelp'); if (d) { const sec = d.closest('section.sh-set'); if (sec && sec.classList.contains('sh-closed')) { sec.classList.remove('sh-closed'); const fb = sec.querySelector('[data-fold]'); if (fb) fb.setAttribute('aria-expanded', 'true'); } d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); d.querySelector('summary').focus({ preventScroll: true }); } return; }
  if (t('[data-switchacct]')) {
    // sign out, then the sign-in window (Google's account picker, or an email link) for the next one
    logOff().then(() => { show('home'); return signIn(); }).catch((err) => {
      const m = $('shSignMsg') || $('shAcctMsg'); if (m) m.textContent = "Couldn't switch: " + (err.message || err.code);
    });
    return;
  }
  if (t('[data-teamon]')) { team.on = !team.on; teamEdit = null; saveTeam().catch(() => {}); renderSettings(); $('p-settings').querySelector('[data-teamon]').focus(); if (team.on && !fleetOn()) showPaid('employees'); return; }
  if (t('[data-teamadd]')) { teamEdit = 'new'; renderSettings(); $('p-settings').querySelector('[data-teamform] input[name="name"]').focus(); return; }
  if (t('[data-member]')) { teamEdit = t('[data-member]').dataset.member; renderSettings(); $('p-settings').querySelector('[data-teamform] input[name="name"]').focus(); return; }
  if (t('[data-teamcancel]')) { teamEdit = null; renderSettings(); return; }
  if (t('[data-roleopen]')) { const k = t('[data-roleopen]').dataset.roleopen; roleOpen = roleOpen === k ? '' : k; renderSettings(); return; }
  if (t('[data-rolesedit]')) { rolesEdit = !rolesEdit; roleOpen = ''; renderSettings(); const b = $('p-settings').querySelector('[data-rolesedit]'); if (b) b.focus(); return; }
  if (t('[data-roledefault]')) { const k = t('[data-roledefault]').dataset.roledefault; team.roles = team.roles || roleDefaults(); team.roles[k] = { ...ROLES[k].perms }; if (team.labels) { team.labels = { ...team.labels }; delete team.labels[k]; } saveTeam().catch(() => {}); renderSettings(); return; }
  if (t('[data-copyinv]')) { const m = team.members.find((x) => x.id === t('[data-copyinv]').dataset.copyinv); const b = t('[data-copyinv]');
    if (m) { (navigator.clipboard ? navigator.clipboard.writeText(inviteText(m)) : Promise.reject()).then(() => { b.textContent = 'Copied'; }, () => { b.textContent = 'Copy failed'; }); } return; }
  if (t('[data-toown]') && shopOf) { setAway(shopOf.owner); startData().then(() => show('home')); return; }
  if (t('[data-toshop]')) { setAway(null); startData().then(() => show('home')); return; }
  if (t('[data-leaveshop]')) {
    const b = t('[data-leaveshop]');
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to leave ' + (shopOf.shopName || 'the shop'); return; }
    deleteDoc(doc(db, 'shops', shopOf.owner, 'members', user.uid)).then(() => { leftMsg = 'You left ' + (shopOf.shopName || 'the shop') + '.'; startData(); show('home'); }, (err) => { b.textContent = "Couldn't leave: " + (err.code || err.message); });
    return;
  }
  if (t('[data-teamremove]')) {
    const id = t('[data-teamremove]').dataset.teamremove; const m = team.members.find((x) => x.id === id);
    if (m && t('[data-teamremove]').dataset.sure !== '1') { const b = t('[data-teamremove]'); b.dataset.sure = '1'; b.textContent = `Tap again to remove ${m.name || 'them'}`; return; }
    if (m) dropMember(m);
    if (m && fleetEnabled()) setAssignments(id, []).catch(() => {});
    team.members = team.members.filter((x) => x.id !== id); teamEdit = null; saveTeam().catch(() => {}); renderSettings(); return;
  }
  if (!e.target.closest('[data-shopmode]')) return;
  if (shopOf) return;
  setCustOn(!custOn());
  tourChecked = false; // a new combination (Shop, or Shop + Fleet) has its own first-time tour
  saveMode(custOn() ? 'shop' : 'home');
  if (custOn()) setTimeout(() => showPaid('shop'), 0);
  if (custOn() && fleetFlag) { sidePicked = 'shop'; try { localStorage.setItem(sideKey(), 'shop'); } catch { /* fine */ } }
  if (team.on || team.members.length) syncShop(); // the team's apps follow (shops/{me}.options.shop)
  eyebrow(); fleetTabs(); schedTabShown();
  // Job_Board reads the setting when it opens: reload it if it's already open
  const f = $('p-jobs').querySelector('iframe');
  if (f) f.src = FRAMES.jobs;
  renderSettings();
  renderHome();
  $('p-settings').querySelector('[data-shopmode]').focus();
});

$('p-settings').addEventListener('click', (e) => { if (e.target.closest('[data-upopen]')) openUpgrade(); });
$('p-settings').addEventListener('click', (e) => {
  if (onFleetSettingsClick(e)) return;
  if (!e.target.closest('[data-fleetmode]') || !fleetAllowed()) return;
  fleetFlag = !fleetFlag;
  tourChecked = false; // Fleet, and Shop + Fleet, have their own first-time tours
  // Fleet is its own switch now (the older appMode 'fleet' becomes 'home' + fleet)
  setDoc(doc(db, 'logbook', user.uid, 'trackerSettings', 'shop'), { fleet: fleetFlag, ...(appMode === 'fleet' ? { appMode: 'home' } : {}) }, { merge: true }).catch(() => {});
  if (appMode === 'fleet') appMode = 'home';
  if (fleetFlag && custOn()) { sidePicked = 'fleet'; try { localStorage.setItem(sideKey(), 'fleet'); } catch { /* fine */ } }
  listenFleet(fleetFlag ? user.uid : '');
  for (const k of Object.keys(FRAMES)) { const f = $('p-' + k).querySelector('iframe'); if (f) f.src = FRAMES[k]; }
  eyebrow(); fleetTabs(); renderSettings(); renderHome();
  if (team.on || team.members.length) syncShop(); // the team's apps follow (shops/{me}.options.fleet)
  const b = $('p-settings').querySelector('[data-fleetmode]'); if (b) b.focus();
});
$('p-settings').addEventListener('change', (e) => {
  if (e.target.matches('[data-opens]')) {
    try { localStorage.setItem(opensKey(), e.target.value); } catch { /* fine */ }
    if (e.target.value !== 'last') { sidePicked = ''; try { localStorage.setItem(sideKey(), e.target.value); } catch { /* fine */ } }
    eyebrow(); fleetTabs(); schedTabShown();
    return;
  }
  onFleetSettingsChange(e);
});
$('shGear').addEventListener('click', () => show(tab === 'settings' ? lastTab : 'settings'));

// Flipped inside Job_Board (Jobs tab): keep Home and Settings in step
window.addEventListener('storage', (e) => {
  if (e.key !== 'jb-customers') return;
  if (tab === 'settings') renderSettings();
  renderHome();
});

// ---------- start --------------------------------------------------------------------------

show((location.hash || '').slice(1) || 'home');

// ---------- offline: keep the app on this phone, and say when there's no signal ----------
// /shop-sw.js keeps this page (scope /shop); /apps/sw.js keeps the pages the tabs show (Job_Board, Logbook, tools).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/shop-sw.js', { scope: '/shop' }).catch(() => {});
    navigator.serviceWorker.register('/apps/sw.js', { scope: '/apps/' }).catch(() => {});
  });
}
let netTimer = 0;
function netBar() {
  let b = $('shNet');
  if (navigator.onLine) {
    if (b && !b.hidden && !b.classList.contains('ok')) {
      b.textContent = 'Back online. Your changes are syncing.';
      b.classList.add('ok');
      clearTimeout(netTimer);
      netTimer = setTimeout(() => { b.hidden = true; b.classList.remove('ok'); }, 3000);
    }
    return;
  }
  if (!b) {
    b = document.createElement('div');
    b.id = 'shNet';
    b.className = 'sh-net';
    b.setAttribute('role', 'status');
    const top = document.querySelector('.sh-top');
    if (top) top.after(b); else document.body.prepend(b);
  }
  clearTimeout(netTimer);
  b.classList.remove('ok');
  b.textContent = "No signal. Keep working: changes save on this phone and sync when you're back online.";
  b.hidden = false;
}
window.addEventListener('online', netBar);
window.addEventListener('offline', netBar);
netBar();

document.addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b && modeAsked) setMode(b.dataset.mode); });

// ---------- landing page for visitors who aren't signed in (shop/index.html #landing) ----------
// ---------- usage counts for /mod → Stats (totals only; nothing about what anyone has in the app) ----------
// pageViews/{YYYY-MM-DD}: landing page counts, once per browser per day: landing, from_<where from>,
// dev_<phone|computer>, h<hour, Eastern>; cta / cta_<from> on tapping Sign in or Start free; su_<from>
// when a new account signs in on a browser that came through the landing page (within 3 days).
// seen/{uid}: once a day per device: { day, at, mode ('home' | 'shop' | 'member'), installed }.
const installedNow = () => { try { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch { return false; } };
// the sysop's own browsers aren't counted (gt-nocount, set by session.js when the sysop signs in)
const noCount = () => { try { return localStorage.getItem('gt-nocount') === '1'; } catch { return false; } };
const once = (key, day) => { try { if (localStorage.getItem(key) === day) return false; localStorage.setItem(key, day); return true; } catch { return false; } };
// Where a landing visitor came from: Facebook (its in-app browser often hides the link it came from,
// so also its fbclid tag and its browser name), a search engine, Reddit, this site, another site, or
// nothing (typed, bookmarked, a text message or an email app). utm_source=… in a link says it outright.
function landingSource() {
  try {
    const q = new URLSearchParams(location.search);
    const utm = (q.get('utm_source') || '').toLowerCase();
    let host = '';
    try { host = document.referrer ? new URL(document.referrer).hostname.toLowerCase() : ''; } catch { /* no referrer */ }
    const ua = navigator.userAgent || '';
    if (/facebook|^fb|instagram|messenger/.test(utm) || q.has('fbclid') || /(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com|instagram\.com)$/.test(host) || /FBAN|FBAV|FB_IAB|Instagram/.test(ua)) return 'facebook';
    if (/reddit/.test(utm) || /(^|\.)reddit\.com$/.test(host)) return 'reddit';
    if (/google|bing|duckduckgo|yahoo/.test(utm) || /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.com|ecosia\.org|search\.brave\.com)$/.test(host)) return 'search';
    if (host && (host === location.hostname || /(^|\.)garageterminal\.com$/.test(host))) return 'site';
    if (host || utm) return 'other';
  } catch { /* fall through */ }
  return 'direct';
}
const LSRC_KEY = 'gt-lsrc'; // {src, at}: this browser came through the landing page (for su_<src>)
function countLanding() {
  const day = dayKey();
  if (noCount() || !once('gt-lv', day)) return;
  const src = landingSource();
  let phone = false;
  try { phone = /Mobi|Android|iPhone|iPad/.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches; } catch { /* computer */ }
  let hr = '00';
  try { hr = new Intl.DateTimeFormat('en-US', { hour: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' }).format(new Date()).padStart(2, '0'); } catch { /* midnight */ }
  try { localStorage.setItem(LSRC_KEY, JSON.stringify({ src, at: Date.now() })); } catch { /* not kept */ }
  setDoc(doc(db, 'pageViews', day), { landing: increment(1), ['from_' + src]: increment(1), ['dev_' + (phone ? 'phone' : 'computer')]: increment(1), ['h' + hr]: increment(1) }, { merge: true }).catch(() => {});
}
const landingSrc = () => { try { const v = JSON.parse(localStorage.getItem(LSRC_KEY) || 'null'); return v && Date.now() - v.at < 3 * 864e5 ? v.src : ''; } catch { return ''; } };
// Tapped Sign in / Start free on the landing page (once a day per browser)
function countLandingTap() {
  if (noCount() || !once('gt-lcta', dayKey())) return;
  const src = landingSrc() || landingSource();
  setDoc(doc(db, 'pageViews', dayKey()), { cta: increment(1), ['cta_' + src]: increment(1) }, { merge: true }).catch(() => {});
}
// A brand-new account (made in the last half hour) on a browser that came through the landing page
function countLandingSignup() {
  if (!user || noCount()) return;
  const src = landingSrc();
  const made = Date.parse((user.metadata && user.metadata.creationTime) || '') || 0;
  if (!src || Date.now() - made > 30 * 60000 || !once('gt-lsu-' + user.uid, 'y')) return;
  setDoc(doc(db, 'pageViews', dayKey()), { ['su_' + src]: increment(1) }, { merge: true }).catch(() => {});
}
function noteSeen(installed = installedNow()) {
  if (!user || access !== 'ok') return;
  const day = dayKey();
  if (!once('gt-seen-' + user.uid + (installed ? '-i' : ''), day)) return; // at most once a day (and once more the day it's installed)
  setDoc(doc(db, 'seen', user.uid), { day, at: serverTimestamp(), mode: shopOf ? 'member' : custOn() ? 'shop' : 'home', ...(installed ? { installed: true } : {}) }, { merge: true }).catch(() => {});
}
window.addEventListener('appinstalled', () => noteSeen(true));

function showLanding(on) {
  const el = $('landing');
  if (!el || el.hidden === !on) return;
  el.hidden = !on;
  if (on) countLanding();
  document.documentElement.classList.toggle('landing', on);
  if (on) document.title = 'Garage Terminal Shop · Shop app for small engine and repair shops';
  else document.title = 'Garage Terminal Shop';
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('#landing [data-signin]');
  if (!b) return;
  countLandingTap();
  signIn();
});
