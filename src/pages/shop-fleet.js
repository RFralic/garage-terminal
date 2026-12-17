// shop-fleet.js: Fleet mode in the shop app (private beta: the sysop and accounts given Fleet in /mod → Access, see shop.js
// fleetAllowed). A third mode next to My own garage and Repair shop, for a farm's tractors or a company's
// trucks: unit numbers, hours and miles read on a schedule, maintenance due across the fleet.
//
// Step 1 (this file): Fleet Home, the Units tab (list + one unit), the Readings tab, Settings → Fleet.
// Later steps: team roles (operator / mechanic / fleet manager) and assigning units to people;
// reading reminders by notice and email; a Fleet plan.
//
// Data and rules: src/fleet/fleet.js. Everything is on the account's own Logbook machines
// (logbook/{uid}/records) plus logbook/{uid}/trackerSettings/fleet, so the Logbook, its Due tab and
// the maintenance emails see the same hours and miles.

import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../lib/firebase.js';
import { dueList } from '../brief/brief.js';
import { QR_LABEL_SIZES, drawQrLabel, printQrLabels, saveQrLabels } from '../fleet/qrlabel.js';
import { DEFAULT_CFG, SEV, nextQrNumber, qrCsv, qrKey, qrLink, qrRun, unitByQr, addIssue, addReading, fixIssue, fixedIssues, openIssues, cfgOf, hasMeter, cleanUnit, fmt, isUnit, lastAskDay, lastReading, meterNow, meterWord, nextAskDay, nextUnit, num, perDay, readingProblem, readingState, unitCompare, hasOilLife, oilPctOf, oilState, oilProblem } from '../fleet/fleet.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONGDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayKey = (ms = Date.now()) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const hm = (h) => `${(h % 12) || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
const ago = (iso) => {
  if (!iso) return 'never';
  const d = Math.round((new Date(dayKey()).getTime() - new Date(dayKey(Date.parse(iso))).getTime()) / 86400000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 14 ? `${d} days ago` : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

let ctx = null;            // from shop.js: { uid(), user(), records(), show(tab), openMachine(id), changed(), me(), people() }
let cfg = cfgOf(null);
let cfgUid = '';
let cfgUnsub = null;
let mailStatus = {};       // fleetEmailStatus/{owner}: when reminders / the late alert last went out
let statusUnsub = null;
let testMsg = '';
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'; } catch { return 'America/New_York'; } })();
let openId = '';           // the unit open on the Units tab ('' = the list)
let q = '';                // Units search
let kindPick = 'all';      // Units filter: all | vehicle | engine
let flash = {};            // unit id -> a message under its reading box
let downOpen = false;      // "Mark out of service" note box open
let unitMsg = '';
let issueOpen = false;     // "+ Log an issue" form open on the unit page
let fixSure = '';         // the issue whose Fixed button was tapped once
let addOpen = '';         // the issue whose "Add to a job" list is open
let qrMsg = '';            // unit page: what happened with its QR label
let qrSure = '';           // the unit whose Unlink was tapped once
let qrPick = '';           // a scanned code nobody has yet: Units shows "Which unit is it on?"
let scanMsg = '';          // Units list: what a scan found (or didn't)
let pendingQr = '';        // /shop?qr=… waiting for the units to load
let runMsg = '';
let fromList = false;
let printJob = null;       // labels to print yourself: {where: 'unit' | 'settings', labs: [{code, link, unit, name}], msg}
let printSize = (() => { try { return localStorage.getItem('gt-qrlabel-size') || '40x30'; } catch { return '40x30'; } })();
let ownKind = 'units', ownCount = 10; // Settings → print your own: units without a label, or blank labels      // the open unit was opened from the Units list (back returns there)           // Settings → Fleet: QR labels
let focusAfter = '';      // Readings tab: the unit whose box gets the cursor after a save

export const fleetCfg = () => cfg;
export const units = () => (ctx && ctx.records() ? ctx.records().filter(isUnit) : []);
// The team (step 2): operators see only the units assigned to them; mechanics, fleet managers and the
// owner see every unit. Owners and fleet managers assign people and set unit numbers.
// A unit's people: assigned = ['owner' | member id, ...] on the record.
const me = () => (ctx && ctx.me ? ctx.me() : { id: 'owner', role: 'owner' });
// what a team member may do comes from their role's permissions (Settings → Team → Edit roles)
const isOperator = () => { const m = me(); return m.role !== 'owner' && !(m.perms && m.perms.allUnits); };
const canManage = () => me().role === 'owner' || !!(me().perms && me().perms.assignUnits);
export const assignedOf = (r) => (Array.isArray(r && r.assigned) ? r.assigned.filter((x) => typeof x === 'string') : []);
const isMine = (r) => assignedOf(r).includes(me().id);
/** The units this person works with. */
export const visible = () => (isOperator() ? units().filter(isMine) : units());
const peopleNames = (r) => { const ps = ctx && ctx.people ? ctx.people() : []; return assignedOf(r).map((id) => (ps.find((p) => p.id === id) || {}).name).filter(Boolean); };
/** Units for the Team form: id, unit number, name, who's on it, and the others' names. */
export function unitsForAssign() {
  return units().sort((a, b) => unitCompare(a.unit, b.unit)).map((r) => ({ id: r.id, unit: r.unit || '', name: nameOf(r), assigned: assignedOf(r), others: peopleNames(r).join(', ') }));
}
/** Give one person exactly these units (Team form). */
export async function setAssignments(personId, unitIds) {
  const want = new Set(unitIds);
  await Promise.all(units().map((r) => {
    const has = assignedOf(r).includes(personId);
    if (has === want.has(r.id)) return null;
    return saveUnit(r.id, { assigned: has ? assignedOf(r).filter((x) => x !== personId) : [...assignedOf(r), personId] });
  }));
}
export const nameOf = (r) => String(r.name || '').trim()
  || [r.kind === 'vehicle' ? r.year : '', r.make, r.model].map((x) => String(x || '').trim()).filter(Boolean).join(' ')
  || r.equipment || (r.kind === 'vehicle' ? 'Vehicle' : 'Machine');

/** Every tracked service on a unit, using today's estimated meter when estimates are on. */
function statusOf(r, today = dayKey()) {
  const m = meterNow(r, cfg);
  const e = m.est ? { ...r, hours: String(m.v) } : r;
  const due = dueList(e, today).filter((d) => !d.snoozed);
  const rank = { over: 0, soon: 1, ok: 2, none: 3 };
  due.sort((a, b) => rank[a.state] - rank[b.state] || b.pct - a.pct);
  const worst = r.down && r.down.on ? 'down' : due.some((d) => d.state === 'over') ? 'over' : due.some((d) => d.state === 'soon') ? 'soon' : 'ok';
  return { m, due, worst };
}
const PILL = { down: ['steel', 'Out of service'], over: ['over', 'Overdue'], soon: ['warn', 'Due soon'], ok: ['ok', 'OK'] };
const unitChip = (r, big) => `<span class="fl-unit${big ? ' big' : ''}${r.unit ? '' : ' none'}">${esc(r.unit || '—')}</span>`;
// Redraw a panel without losing what's being typed: inputs keep their text, and the cursor stays put.
const inKey = (i) => { const f = i.closest('form'); return [f ? f.dataset.fread || (f.matches('[data-funitnum]') ? 'num' : f.matches('[data-fdown]') ? 'down' : '') : '', i.name, i.id].join('|'); };
function keepInputs(box, draw) {
  const textLike = (i) => !['radio', 'checkbox', 'submit', 'button'].includes(i.type);
  const typed = new Map([...box.querySelectorAll('input')].filter((i) => textLike(i) && i.value && i.dataset.typed).map((i) => [inKey(i), i.value]));
  const a = document.activeElement;
  const focus = box.contains(a) && a.tagName === 'INPUT' ? inKey(a) : '';
  draw();
  for (const i of box.querySelectorAll('input')) {
    const k = inKey(i);
    if (textLike(i) && typed.has(k)) { i.value = typed.get(k); i.dataset.typed = '1'; }
    if (focus && k === focus) i.focus();
  }
}
const showMeter = (r, v) => fmt(r.kind === 'vehicle' ? Math.round(v) : v);
const meterText = (r, m) => (!hasMeter(r) ? (r.kind === 'vehicle' ? 'No odometer' : 'No hour meter') : m.v == null ? `No ${r.kind === 'vehicle' ? 'mileage' : 'hours'} yet` : `${m.est ? '~' : ''}${showMeter(r, m.v)} ${meterWord(r)}${m.est ? ' est.' : ''}`);

export function initFleet(c) {
  ctx = c;
  $('p-units').addEventListener('click', onUnitsClick);
  $('p-units').addEventListener('submit', onSubmit);
  $('p-units').addEventListener('change', onPrintChange);
  $('p-units').addEventListener('input', (e) => { e.target.dataset.typed = '1'; const im = e.target.closest('[data-fissueform]'); if (im) im.querySelector('.fl-msg').textContent = ''; if (e.target.id === 'flSearch') { q = e.target.value; drawList(); } });
  $('p-readings').addEventListener('input', (e) => { e.target.dataset.typed = '1'; });
  $('p-readings').addEventListener('submit', onSubmit);
  $('p-readings').addEventListener('click', (e) => { const b = e.target.closest('[data-fissue]'); if (b) { openUnit(b.dataset.fissue); issueOpen = true; renderUnits(); focusIssue(); } });
  $('p-maint').addEventListener('click', (e) => {
    if (onJobClick(e)) return;
    const l = e.target.closest('[data-flog]'); if (l) { ctx.openMachine(l.dataset.flog); return; }
    const u = e.target.closest('[data-funit]'); if (u) openUnit(u.dataset.funit);
  });
  $('p-home').addEventListener('click', (e) => {
    if (onJobClick(e)) return;
    const sd = e.target.closest('[data-side]'); if (sd && ctx.setSide) { ctx.setSide(sd.dataset.side); return; }
    const u = e.target.closest('[data-funit]'); if (u) { openUnit(u.dataset.funit); return; }
    if (e.target.closest('[data-freadings]')) ctx.show('readings');
    if (e.target.closest('[data-fmaint]')) ctx.show('maint');
    if (e.target.closest('[data-funits]')) { openId = ''; ctx.show('units'); }
    if (e.target.closest('[data-fqrscan]')) scanQr('open');
  });
}

// ---------- QR labels ---------------------------------------------------------------------------
// Scan a unit's label to open it (Home and Units), or link a label from the unit's page. A code nobody
// has yet: a manager picks the unit it's on. /shop?qr=GT-U0001 (our labels, scanned with the phone's
// camera) opens the unit once the units are loaded.

const unitLabel = (r) => (r.unit ? r.unit + ' · ' : '') + nameOf(r);
function scanQr(mode) {
  if (!window.GTScan) { scanMsg = "The scanner didn't load. Check the signal and try again."; openId = ''; ctx.show('units'); renderUnits(); return; }
  GTScan.open({
    title: mode === 'link' ? 'Scan the QR label on this unit' : "Scan a unit's QR label",
    onCode: ({ text }) => { setTimeout(() => qrFound(qrKey(text), mode), 0); },
  });
}
function qrFound(key, mode) {
  if (!key) return;
  if (mode === 'link') { linkQr(openId, key); return; }
  const r = unitByQr(units(), key);
  if (r && visible().some((x) => x.id === r.id)) { qrPick = ''; scanMsg = ''; openUnit(r.id); return; }
  openId = ''; qrPick = '';
  if (r) scanMsg = `That's ${unitLabel(r)}, which isn't one of your units.`;
  else if (canManage()) { qrPick = key; scanMsg = ''; }
  else scanMsg = "That label isn't linked to a unit yet. Ask your fleet manager to link it.";
  ctx.show('units'); renderUnits();
}
async function linkQr(id, key) {
  const r = units().find((x) => x.id === id); if (!r) return;
  const other = unitByQr(units(), key);
  if (other && other.id !== id) { qrMsg = `That label is already on ${unitLabel(other)}. Unlink it there first.`; renderUnits(); return; }
  try {
    await saveUnit(id, { qr: key });
    qrMsg = `Linked. Scanning this label opens ${r.unit || nameOf(r)}.`;
    // our numbered codes: the next run starts after the highest one used
    const next = nextQrNumber(units().map((x) => (x.id === id ? key : x.qr)), cfg.qrNext);
    if (next !== cfg.qrNext) saveCfg({ qrNext: next });
  } catch (err) { qrMsg = "Couldn't link it: " + (err.code || err.message); }
  renderUnits();
}
// ---- printing labels yourself (src/fleet/qrlabel.js) ----
const ours = (k) => /^GT-U\d+$/.test(String(k || ''));
const labelFor = (r, key) => ({ code: key, link: ours(key) ? qrLink(key, location.origin.includes('localhost') ? undefined : location.origin) : key, unit: r ? r.unit || '' : '', name: r ? nameOf(r) : '' });
/** Gives units without a label the next GT-U numbers and links them; returns their labels. */
async function labelUnits(list) {
  let next = nextQrNumber(units().map((x) => x.qr), cfg.qrNext);
  const labs = [];
  for (const r of list) {
    const key = r.qr || qrRun(next++, 1)[0];
    if (!r.qr) await saveUnit(r.id, { qr: key });
    labs.push(labelFor(r, key));
  }
  if (next !== cfg.qrNext) saveCfg({ qrNext: Math.max(next, cfg.qrNext) });
  return labs;
}
function printPanelHtml(where) {
  if (!printJob || printJob.where !== where) return '';
  const n = printJob.labs.length;
  return `<div class="sh-card fl-printpanel" style="cursor:default;flex-direction:column;align-items:stretch">
    <span><b>${n === 1 ? 'Label for ' + esc(printJob.labs[0].unit || printJob.labs[0].code) : n + ' labels: ' + esc(printJob.labs[0].code) + ' to ' + esc(printJob.labs[n - 1].code)}</b><span class="sh-sub">For labels out of the weather. Outdoor ones: order weatherproof vinyl (How to order QR labels).</span></span>
    <label><span class="sh-sub">Print on</span><select data-fqrsize class="sh-select">${Object.entries(QR_LABEL_SIZES).map(([k, v]) => `<option value="${k}"${k === printSize ? ' selected' : ''}>${esc(v.name)}</option>`).join('')}</select></label>
    <div class="fl-qrprev" data-fqrprev></div>
    <div class="fl-inrow">${QR_LABEL_SIZES[printSize].sheet ? '' : `<button type="button" class="sh-btn" data-fqrsave>Save ${n === 1 ? 'label' : n + ' labels'} to phone</button>`}<button type="button" class="sh-btn ${QR_LABEL_SIZES[printSize].sheet ? '' : 'ghost'}" data-fqrprintgo>Print</button><button type="button" class="sh-btn ghost" data-fqrprintdone>Done</button></div>
    <p class="sh-foot" role="status" style="margin:0">${esc(printJob.msg || (QR_LABEL_SIZES[printSize].sheet ? 'Prints 12 to a Letter page with cut lines: plain paper, label sheets or sticker paper.' : 'Katasymbol: start a label of this size in its app, add the saved image, stretch it to fill and print. Print is for label printers your phone or computer can print to.'))}</p></div>`;
}
function fillPreview() {
  const box = document.querySelector('[data-fqrprev]');
  if (!box || !printJob) return;
  box.replaceChildren();
  const c = drawQrLabel(printJob.labs[0], printSize, 8, { upright: true });
  c.className = 'fl-qrimg'; c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Label preview: ' + (printJob.labs[0].unit || printJob.labs[0].code));
  box.append(c);
}
async function onPrintClick(e) {
  const t = (q) => e.target.closest(q);
  if (t('[data-fqrprint]')) {
    const r = units().find((x) => x.id === openId); if (!r) return true;
    try { printJob = { where: 'unit', labs: await labelUnits([r]), msg: r.qr ? '' : '' }; if (!r.qr) qrMsg = `This unit now has label ${printJob.labs[0].code}.`; } catch (err) { qrMsg = "Couldn't make the label: " + (err.code || err.message); }
    renderUnits(); setTimeout(fillPreview, 80); return true;
  }
  if (t('[data-fqrown]')) {
    try {
      if (ownKind === 'units') {
        const list = units().filter((r) => !r.qr).sort((a, b) => unitCompare(a.unit, b.unit));
        if (!list.length) { runMsg = 'Every unit already has a label. Open a unit to print its label again.'; ctx.changed(); return true; }
        printJob = { where: 'settings', labs: await labelUnits(list), msg: '' };
        runMsg = `${list.length} unit${list.length === 1 ? '' : 's'} linked to new labels.`;
      } else {
        const st = document.querySelector('[data-fqrstart]');
        const start = Math.max(1, Math.floor(num(st && st.value) || 1));
        const codes = qrRun(start, ownCount);
        printJob = { where: 'settings', labs: codes.map((c) => labelFor(null, c)), msg: '' };
        saveCfg({ qrNext: Math.max(cfg.qrNext, start + ownCount) });
        runMsg = `Blank labels ${codes[0]} to ${codes[codes.length - 1]}: stick one on a unit and scan it from the unit's page.`;
      }
    } catch (err) { runMsg = "Couldn't make the labels: " + (err.code || err.message); }
    ctx.changed(); setTimeout(fillPreview, 80); return true;
  }
  if (!printJob) return false;
  if (t('[data-fqrsave]')) { const b = t('[data-fqrsave]'); b.disabled = true; await saveQrLabels(printJob.labs, printSize); b.disabled = false; printJob.msg = `Saved ${printJob.labs.length} image${printJob.labs.length === 1 ? '' : 's'} to Downloads${printJob.labs.length > 1 ? ' (if the phone asks, allow more than one download)' : ''}.`; rerenderPrint(); return true; }
  if (t('[data-fqrprintgo]')) { if (!printQrLabels(printJob.labs, printSize)) { printJob.msg = 'Allow pop-ups for this site to print.'; rerenderPrint(); } return true; }
  if (t('[data-fqrprintdone]')) { printJob = null; rerenderPrint(); return true; }
  return false;
}
function rerenderPrint() { if (printJob && printJob.where === 'settings' || !openId) ctx.changed(); else renderUnits(); setTimeout(fillPreview, 80); }
function onPrintChange(e) {
  if (e.target.matches('[data-fqrsize]')) { printSize = e.target.value; try { localStorage.setItem('gt-qrlabel-size', printSize); } catch { /* fine */ } if (printJob) printJob.msg = ''; rerenderPrint(); return true; }
  if (e.target.matches('[data-fqrownkind]')) { ownKind = e.target.value; ctx.changed(); return true; }
  if (e.target.matches('[data-fqrowncount]')) { ownCount = +e.target.value || 10; return true; }
  return false;
}

function qrHtml(r) {
  if (!canManage()) return '';
  const k = r.qr ? String(r.qr) : '';
  const shown = k.length > 40 ? k.slice(0, 37) + '…' : k;
  return `<section class="fl-sec" aria-labelledby="h-fqr"><h2 class="sh-h2" id="h-fqr">QR label</h2>
    ${k ? `<p class="sh-foot" style="margin:0">Linked: <b>${esc(shown)}</b>. Scanning it opens this unit.</p>
      <div class="fl-inrow"><button type="button" class="sh-btn ghost" data-fqrprint>Print its label</button><button type="button" class="sh-btn ghost" data-fqrlink>Scan a new label</button><button type="button" class="sh-btn ghost" data-fqrunlink>${qrSure === r.id ? 'Tap again to unlink' : 'Unlink'}</button></div>`
    : `<div class="fl-inrow"><button type="button" class="sh-btn ghost" data-fqrlink>Link a QR label</button><button type="button" class="sh-btn ghost" data-fqrprint>Print a label</button></div>
      <p class="sh-foot" style="margin:0">Stick a label on it, then scan it here. Any QR code or barcode works: your print shop's labels, an asset tag or a sticker already on it. Or print one yourself for a unit kept out of the weather: it gets the next number and is linked right away.</p>`}
    ${printPanelHtml('unit')}
    ${qrMsg ? `<p class="sh-foot fl-msg" role="status" style="margin:0">${esc(qrMsg)}</p>` : ''}</section>`;
}
function qrPickHtml() {
  const free = visible().filter((r) => !r.qr).sort((a, b) => unitCompare(a.unit, b.unit));
  const shown = qrPick.length > 40 ? qrPick.slice(0, 37) + '…' : qrPick;
  return `<div class="sh-card fl-qrpick" style="cursor:default;flex-direction:column;align-items:stretch">
    <span><b>New label: ${esc(shown)}</b><span class="sh-sub">It isn't linked to a unit yet. Which unit is it on?</span></span>
    ${free.length ? free.map((r) => `<button type="button" class="sh-card fl-card" data-fqrpick="${esc(r.id)}">${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(nameOf(r))}</b></span><span class="sh-pill steel">Link</span></button>`).join('')
      : '<span class="sh-sub">Every unit already has a label. Open a unit and use Scan a new label to replace one.</span>'}
    <button type="button" class="sh-linkbtn" data-fqrpickcancel>Cancel</button></div>`;
}
/** /shop?qr=…: open that unit once the units are loaded. */
export function fleetQrLink(text) { pendingQr = qrKey(text); tryPendingQr(); }
function tryPendingQr() {
  if (!pendingQr || !ctx || !ctx.records()) return;
  const k = pendingQr; pendingQr = '';
  setTimeout(() => qrFound(k, 'open'), 0);
}

// Settings → Fleet: QR labels: a numbered run of codes as a list for a print shop
export function fleetQrHtml() {
  if (!canManage()) return '';
  const linked = units().filter((r) => r.qr).length;
  const start = nextQrNumber(units().map((r) => r.qr), cfg.qrNext);
  return `<section class="sh-set" aria-labelledby="h-fqrs"><h2 class="sh-h2" id="h-fqrs">Fleet: QR labels</h2>
    <p class="sh-setnow" style="margin:0">${linked} of ${units().length} unit${units().length === 1 ? ' has' : 's have'} a label. Scan one on Home or Units to open the unit.</p>
    <span class="sh-sub">Order weatherproof labels: download a numbered list and send it to a vinyl print shop. Each row is the code to print under the QR and the link to put in it. Then stick one on each unit and scan it from the unit's page.</span>
    <div class="fl-two"><label><span class="sh-sub">Start at</span><input data-fqrstart inputmode="numeric" value="${start}" aria-label="Start at number"></label>
      <label><span class="sh-sub">How many</span><select data-fqrcount>${[10, 25, 50, 100].map((n) => `<option value="${n}"${n === 25 ? ' selected' : ''}>${n}</option>`).join('')}</select></label></div>
    <button type="button" class="sh-btn ghost" data-fqrcsv>Download the list (CSV)</button>
    <p class="sh-foot" role="status" style="margin:0">${esc(runMsg || `Next label: ${qrRun(start, 1)[0]}. Scanning one with the phone's camera opens the unit too.`)}</p>
    <div class="fl-ownprint"><span class="sh-h3">Print your own</span>
      <span class="sh-sub">For units kept out of the weather (indoors, in a cab). A label printer like the Katasymbol, or any printer on Letter paper.</span>
      <div class="fl-two"><label><span class="sh-sub">Labels for</span><select data-fqrownkind class="sh-select"><option value="units"${ownKind === 'units' ? ' selected' : ''}>Units without a label (${units().filter((r) => !r.qr).length})</option><option value="blank"${ownKind === 'blank' ? ' selected' : ''}>Blank numbered labels</option></select></label>
        ${ownKind === 'blank' ? `<label><span class="sh-sub">How many</span><select data-fqrowncount class="sh-select">${[1, 5, 10, 12, 24].map((n) => `<option value="${n}"${n === ownCount ? ' selected' : ''}>${n}</option>`).join('')}</select></label>` : ''}</div>
      <button type="button" class="sh-btn ghost" data-fqrown>${ownKind === 'units' ? 'Make labels and link them' : 'Make blank labels'}</button>
      ${printPanelHtml('settings')}</div>
    ${qrGuideHtml(start)}</section>`;
}

/** What to tell a print shop, with the next number filled in (after every label linked or listed before). */
function qrOrderText(start, count = 25) {
  const codes = qrRun(start, count);
  return `QR label order for ${location.host || 'garageterminal.com'} fleet units
- Weatherproof outdoor vinyl (UV and water resistant), about 2 x 2 in, one QR code per label
- ${count} labels, numbered ${codes[0]} through ${codes[codes.length - 1]} (GT-U, then 4 digits; start at ${codes[0]})
- Print the number (for example ${codes[0]}) under each QR code
- Inside each QR code put the link from the attached list, for example: ${qrLink(codes[0], location.origin.includes('localhost') ? undefined : location.origin)}
  (the attached CSV has one row per label: Code, QR link)
- Every label must be different; please don't repeat or skip numbers`;
}
function qrGuideHtml(start) {
  const first = qrRun(start, 1)[0];
  return `<details class="sh-more fl-qrguide"><summary>How to order QR labels</summary>
    <ol class="fl-steps">
      <li><b>Number them GT-U and 4 digits.</b> Your next label is <b>${esc(first)}</b>: that's one past the highest number already linked to a machine or put on a list you downloaded, so no two labels ever match. Change <i>Start at</i> above only if you know those numbers were never printed.</li>
      <li><b>Download the list</b> (above) and send it to the print shop. Each row is the number to print under the QR and the link to put inside it. Our links let the phone's own camera open the machine too.</li>
      <li><b>Ask for weatherproof labels:</b> outdoor vinyl, UV and water resistant, about 2 × 2 in. Big enough to scan from a step away.</li>
      <li><b>Stick one on each machine</b> somewhere clean and flat that doesn't get scraped (a cab post, the dash, a fender).</li>
      <li><b>Link it:</b> open the machine in Units → <b>Link a QR label</b> → scan it. From then on, Scan on Home or Units (or the phone's camera) opens that machine.</li>
    </ol>
    <p class="sh-foot" style="margin:0">Already have labels with other codes on them (the print shop's own numbers, an asset tag)? Those work too: link them the same way. They open the machine from the app's Scan button, not the phone's camera.</p>
    <button type="button" class="sh-btn ghost" data-fqrcopy>Copy the order to send</button>
    <p class="sh-foot" role="status" id="flQrCopyMsg" style="margin:0"></p></details>`;
}
function downloadRun() {
  const st = document.querySelector('[data-fqrstart]'), ct = document.querySelector('[data-fqrcount]');
  const start = Math.max(1, Math.floor(num(st && st.value) || 1)), count = +(ct && ct.value) || 25;
  const codes = qrRun(start, count);
  const blob = new Blob([qrCsv(codes, location.origin.includes('localhost') ? undefined : location.origin)], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = `fleet-qr-labels-${codes[0]}-to-${codes[codes.length - 1]}.csv`;
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  runMsg = `Downloaded ${codes[0]} to ${codes[codes.length - 1]}. The next list starts at ${start + count}.`;
  saveCfg({ qrNext: Math.max(cfg.qrNext, start + count) });
}

/** Follow the account's fleet settings (call with '' to stop). */
export function listenFleet(uid) {
  if (uid === cfgUid) return;
  if (cfgUnsub) cfgUnsub();
  if (statusUnsub) statusUnsub();
  cfgUnsub = null; statusUnsub = null; cfgUid = uid; cfg = cfgOf(null); mailStatus = {};
  if (!uid) return;
  cfgUnsub = onSnapshot(doc(db, 'logbook', uid, 'trackerSettings', 'fleet'), (d) => { cfg = cfgOf(d.exists() ? d.data() : null); ctx.changed(); }, () => {});
  if (me().role === 'owner') statusUnsub = onSnapshot(doc(db, 'fleetEmailStatus', uid), (d) => { mailStatus = d.exists() ? d.data() || {} : {}; ctx.changed(); }, () => {});
}

function openUnit(id) { fromList = false; if (printJob && printJob.where === 'unit' && id !== openId) printJob = null; if (ctx.toFleetSide) ctx.toFleetSide(); if (id !== openId) { qrMsg = ''; qrSure = ''; } openId = id; downOpen = false; issueOpen = false; fixSure = ''; unitMsg = ''; scanMsg = ''; ctx.show('units'); }
const focusIssue = () => { const i = $('p-units').querySelector('[data-fissueform] input[name="text"]'); if (i) i.focus(); };

// Everything due across the fleet (worst first), and every open issue (Don't run it first)
function dueAcross(today) {
  return visible().map((r) => ({ r, ...statusOf(r, today) }))
    .flatMap((x) => x.due.filter((d) => d.state === 'over' || d.state === 'soon').map((d) => ({ ...x, d })))
    .sort((a, b) => (a.d.state === b.d.state ? b.d.pct - a.d.pct : a.d.state === 'over' ? -1 : 1));
}
const SEV_RANK = { stop: 0, soon: 1, note: 2 };
const issuesAcross = () => visible().flatMap((r) => openIssues(r).map((i) => ({ r, i })))
  .sort((a, b) => (SEV_RANK[a.i.sev] ?? 2) - (SEV_RANK[b.i.sev] ?? 2) || String(b.i.at).localeCompare(String(a.i.at)));
const sevPill = (sev) => `<span class="sh-pill ${sev === 'stop' ? 'over' : sev === 'soon' ? 'warn' : 'steel'}">${esc(SEV[sev] || SEV.soon)}</span>`;
const issueCard = ({ r, i }) => { const j = jobOf(i); return `<button type="button" class="sh-card fl-card" data-funit="${esc(r.id)}">${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(i.text)}</b><span class="sh-sub">${esc(nameOf(r))} · ${j ? 'in the shop: ' + esc(j.title || 'a job') : esc(ago(i.at)) + (i.name ? ' by ' + esc(i.name) : '')}</span></span>${j ? '<span class="sh-pill steel">In the shop</span>' : sevPill(i.sev)}</button>`; };

// ---------- Shop + Fleet: fleet repairs become shop jobs ------------------------------------------
// With Shop mode on too, a fleet issue can be turned into a job: an own-equipment Job_Board project
// linked to the unit (logbookId) with fleetIssue {unit, issue}; the issue gets job = that project's id.
// Or it can be added to a job already open on that unit ("Add to a job"): a new task on that job, and
// the issue gets job = its id (the job lists it in fleetIssues).
// When the job is marked Done (in Job_Board), reconcileJobs marks the issue fixed, and puts the unit back
// in service when it has no other Don't run it issue. Fleet jobs have no customer and are never invoiced.
const projectsOf = () => (ctx && ctx.projects ? ctx.projects() || [] : []);
const jobOf = (i) => (i && i.job ? projectsOf().find((p) => p.id === i.job && p.status !== 'Done') || null : null);
const canStart = () => !!(ctx && ctx.canStartJobs && ctx.canStartJobs());
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^a-zA-Z0-9-]/g, '').slice(0, 36);
/** Turn an open issue into a shop job (with the unit's services due as more tasks); opens it. */
export async function startJob(unitId, issueId) {
  const r = units().find((x) => x.id === unitId); if (!r) return;
  const i = openIssues(r).find((x) => x.id === issueId); if (!i) return;
  const due = statusOf(r).due.filter((d) => d.state === 'over' || d.state === 'soon');
  const task = (title, notes) => ({ id: newId(), title, done: false, notes: notes || '', parts: [], links: [] });
  const id = newId();
  const now = Date.now();
  const p = {
    title: `${r.unit ? r.unit + ' · ' : ''}${i.text}`.slice(0, 120), kind: 'mine', status: 'In progress',
    logbookId: r.id, logbook: nameOf(r), machine: nameOf(r), notes: '',
    customer: { name: '', phone: '', dropOff: '', promised: '', complaint: '' },
    tasks: [task(i.text, `Fleet issue (${SEV[i.sev] || SEV.soon}) logged ${String(i.at).slice(0, 10)}${i.name ? ' by ' + i.name : ''}`), ...due.map((d) => task(d.task, `Due on ${r.unit || nameOf(r)}: ${d.text}`))],
    fleetIssue: { unit: r.id, issue: i.id }, assignee: me().id, createdAt: now, updatedAt: now,
  };
  await setDoc(doc(db, 'logbook', ctx.uid(), 'projects', id), p);
  await saveUnit(r.id, { issues: (r.issues || []).map((x) => (x.id === i.id ? { ...x, job: id } : x)) });
  ctx.openJob(id, backLabel());
}
/** Jobs still open on a unit (not customers' jobs), newest first. */
export const openJobsOn = (r) => projectsOf().filter((p) => p.logbookId === r.id && p.kind !== 'customer' && p.status !== 'Done')
  .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
/** Add an open issue to a job already open on its unit: a new task there; opens the job. */
export async function addToJob(unitId, issueId, projectId) {
  const r = units().find((x) => x.id === unitId); if (!r) return;
  const i = openIssues(r).find((x) => x.id === issueId); if (!i) return;
  const p = projectsOf().find((x) => x.id === projectId); if (!p) return;
  const task = { id: newId(), title: i.text, done: false, notes: `Fleet issue (${SEV[i.sev] || SEV.soon}) logged ${String(i.at).slice(0, 10)}${i.name ? ' by ' + i.name : ''}`, parts: [], links: [] };
  const fleetIssues = [...(Array.isArray(p.fleetIssues) ? p.fleetIssues : []), { unit: r.id, issue: i.id }];
  await setDoc(doc(db, 'logbook', ctx.uid(), 'projects', projectId), { tasks: [...(Array.isArray(p.tasks) ? p.tasks : []), task], fleetIssues, updatedAt: Date.now() }, { merge: true });
  await saveUnit(r.id, { issues: (r.issues || []).map((x) => (x.id === i.id ? { ...x, job: projectId } : x)) });
  addOpen = '';
  ctx.openJob(projectId, backLabel());
}
/** Issues whose shop job is Done: mark them fixed (once). Safe to call on every change. */
let reconciling = false;
export async function reconcileJobs() {
  if (reconciling || !ctx || !ctx.records() || !ctx.projects()) return;
  const done = new Map(projectsOf().filter((p) => p.status === 'Done').map((p) => [p.id, p]));
  if (!done.size) return;
  reconciling = true;
  try {
    for (const r of units()) {
      const hit = openIssues(r).filter((i) => i.job && done.has(i.job));
      if (!hit.length) continue;
      let patch = { issues: r.issues };
      for (const i of hit) patch = fixIssue({ ...r, issues: patch.issues }, i.id, { name: 'Shop job', note: done.get(i.job).title || '' });
      const stopLeft = openIssues({ ...r, issues: patch.issues }).some((x) => x.sev === 'stop');
      if (r.down && r.down.on && !stopLeft) patch.down = { on: false, note: '', at: new Date().toISOString() };
      await saveUnit(r.id, patch).catch(() => {});
    }
  } finally { reconciling = false; }
}
/** How many things on the Fleet side need a look (the switch's badge): Don't run it issues + overdue units. */
export function fleetAttention() {
  const today = dayKey();
  const list = visible();
  const stop = list.filter((r) => openIssues(r).some((i) => i.sev === 'stop' && !jobOf(i))).length;
  const over = list.filter((r) => statusOf(r, today).due.some((d) => d.state === 'over')).length;
  return stop + over;
}
/** Shop side Home: fleet repairs waiting for a job, for people who can start one. */
export function shopSideFleetHtml() {
  if (!units().length) return '';
  const waiting = issuesAcross().filter(({ i }) => !jobOf(i)).slice(0, 4);
  const n = fleetAttention();
  const head = n ? `<button type="button" class="sh-card fl-card fl-alert" data-side="fleet"><span style="flex:1;min-width:0"><b>Fleet: ${n} need${n === 1 ? 's' : ''} a look</b><span class="sh-sub">${esc(issuesAcross().filter(({ i }) => i.sev === 'stop').map(({ r }) => (r.unit || nameOf(r)) + " Don't run it").slice(0, 2).join(' · ') || 'Overdue services on the Fleet side')}</span></span><span class="sh-pill over">Fleet ›</span></button>` : '';
  if (!canStart() || !waiting.length) return head ? `<section aria-label="Fleet">${head}</section>` : '';
  return `<section aria-labelledby="h-frep">${head}<h2 class="sh-h2" id="h-frep" style="margin-top:${head ? '12px' : '0'}">Fleet repairs waiting <small>${waiting.length}</small></h2>
    ${waiting.map(({ r, i }) => `<div class="sh-card fl-card" style="cursor:default">${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(i.text)}</b><span class="sh-sub">${esc(SEV[i.sev] || SEV.soon)} · ${esc(ago(i.at))}${i.name ? ' by ' + esc(i.name) : ''}</span></span><span class="fl-issueacts"><button type="button" class="sh-btn ghost fl-fix" data-fstart="${esc(r.id)}|${esc(i.id)}">Start a job</button>${openJobsOn(r).length ? `<button type="button" class="sh-btn ghost fl-fix" data-faddfrom="${esc(r.id)}|${esc(i.id)}">Add to a job</button>` : ''}</span></div>`).join('')}</section>`;
}
/** Fleet side Home: units being worked on in the shop. */
function inShopHtml() {
  const rows = visible().flatMap((r) => openIssues(r).map((i) => ({ r, i, j: jobOf(i) })).filter((x) => x.j));
  if (!rows.length) return '';
  return `<section aria-labelledby="h-finshop"><h2 class="sh-h2" id="h-finshop">In the shop <small>${rows.length}</small></h2>${rows.map(({ r, j }) =>
    `<button type="button" class="sh-card fl-card" data-fjob="${esc(j.id)}">${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(j.title || 'Shop job')}</b><span class="sh-sub">${esc(j.status || 'In progress')}</span></span><span class="sh-pill steel">Job ›</span></button>`).join('')}</section>`;
}
// toLog: open the unit's maintenance log in the Logbook (the Maintenance tab), else its Fleet page
const dueCard = ({ r, d, m }, toLog) => `<button type="button" class="sh-card fl-card" ${toLog ? 'data-flog' : 'data-funit'}="${esc(r.id)}"${toLog ? ` aria-label="${esc(`${d.task}, ${r.unit || nameOf(r)}: open the maintenance log`)}"` : ''}>${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(d.task)}</b><span class="sh-sub">${esc(nameOf(r))} · ${esc(meterText(r, m))}</span></span><span class="sh-pill ${d.state === 'over' ? 'over' : 'warn'}">${esc(d.short || (d.state === 'over' ? 'Overdue' : 'Soon'))}</span></button>`;
const downCard = (r) => `<button type="button" class="sh-card fl-card" data-funit="${esc(r.id)}">${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(r.down.note || 'No reason given')}</b><span class="sh-sub">${esc(nameOf(r))} · since ${esc(ago(r.down.at))}</span></span></button>`;

// ---------- Maintenance tab ----------------------------------------------------------------------

export function renderMaint() {
  const box = $('p-maint');
  const today = dayKey();
  const issues = issuesAcross();
  const due = dueAcross(today);
  const down = visible().filter((r) => r.down && r.down.on).sort((a, b) => unitCompare(a.unit, b.unit));
  const scroll = box.scrollTop;
  box.innerHTML = `<section aria-labelledby="h-miss"><h2 class="sh-h2" id="h-miss">Open issues <small>${issues.length}</small></h2>${issues.length ? issues.map(issueCard).join('')
      : '<p class="sh-empty">No open issues. Log one from a unit\'s page or the Readings tab.</p>'}</section>
    <section aria-labelledby="h-mdue"><h2 class="sh-h2" id="h-mdue">Services due <small>${due.length}</small></h2>${due.length ? due.map((x) => dueCard(x, true)).join('') : '<p class="sh-empty">Nothing due. Every unit is on schedule.</p>'}</section>
    ${down.length ? `<section aria-labelledby="h-mdown"><h2 class="sh-h2" id="h-mdown">Out of service <small>${down.length}</small></h2>${down.map(downCard).join('')}</section>` : ''}
    <p class="sh-foot">Tap a service to open that unit's maintenance log and log it. Tap an issue to open the unit and mark it fixed.</p>`;
  box.scrollTop = scroll;
}

async function saveUnit(id, patch) {
  await setDoc(doc(db, 'logbook', ctx.uid(), 'records', id), patch, { merge: true });
}

// ---------- Home --------------------------------------------------------------------------------

export function fleetHomeHtml() {
  const today = dayKey();
  const list = visible();
  if (!list.length && isOperator()) return `<div class="sh-signin" style="margin:0"><h2>No units yet</h2><p>Your fleet manager hasn't given you any units. Once they do, your units' readings and issues show here.</p></div>`;
  if (!list.length) {
    return `<section class="fl-start"><h2 class="sh-h2">Your fleet</h2>
      <div class="sh-signin" style="margin:0"><h2>Add your first unit</h2>
      <p>Each tractor, truck or mower is a machine in the Logbook. Add them in <b>Units → + Add a unit</b>, then give each one its unit number.</p>
      <button type="button" class="sh-btn" data-funits>Go to Units</button></div></section>`;
  }
  const st = list.map((r) => ({ r, ...statusOf(r, today) }));
  const over = st.filter((x) => x.due.some((d) => d.state === 'over'));
  const soon = st.filter((x) => !over.includes(x) && x.due.some((d) => d.state === 'soon'));
  const down = st.filter((x) => x.r.down && x.r.down.on);
  const stat = (n, label, cls, attr) => `<button type="button" class="sh-stat${n && cls ? ' ' + cls : ''}" ${attr}><b>${n}</b><span>${label}</span></button>`;
  const stats = `<div class="sh-stats fl-stats">${stat(over.length, 'Overdue', 'over', 'data-fmaint')}${stat(soon.length, 'Due soon', 'warn', 'data-fmaint')}${stat(down.length, 'Out of service', 'steel', 'data-funits')}${stat(list.length, 'Units', '', 'data-funits')}</div>`;

  const dueRows = dueAcross(today);
  const issues = issuesAcross();
  const dueHtml = `<section aria-labelledby="h-fdue"><h2 class="sh-h2" id="h-fdue">Maintenance <small>${issues.length ? `${issues.length} issue${issues.length === 1 ? '' : 's'} · ` : ''}${dueRows.length} due</small></h2>${issues.length || dueRows.length
    ? issues.slice(0, 2).map(issueCard).join('') + dueRows.slice(0, 3).map((x) => dueCard(x)).join('')
      + (issues.length > 2 || dueRows.length > 3 ? `<button type="button" class="sh-btn ghost fl-wide" data-fmaint>See all on Maintenance</button>` : '')
    : '<p class="sh-empty">Nothing due and no open issues.</p>'}</section>`;

  const rs = list.filter(hasMeter).map((r) => ({ r, s: readingState(r, cfg, today) }));
  const inN = rs.filter((x) => x.s === 'in').length;
  const behind = rs.filter((x) => x.s === 'late' || x.s === 'never').sort((a, b) => unitCompare(a.r.unit, b.r.unit));
  const ask = lastAskDay(cfg, today);
  const next = nextAskDay(cfg, today);
  const readHtml = `<section aria-labelledby="h-fread"><h2 class="sh-h2" id="h-fread">Readings <small>${cfg.days.length ? `${cfg.days.map((d) => DAYS[d]).join(' & ')}` : 'no reading days set'}</small></h2>
    <div class="sh-card fl-readcard" style="cursor:default"><span style="flex:1;min-width:0"><b>${inN} of ${rs.length} in${ask ? ` since ${ask === today ? 'this morning' : LONGDAYS[new Date(ask + 'T12:00:00').getDay()]}` : ''}</b><span class="sh-sub">${next ? `Next: ${LONGDAYS[new Date(next + 'T12:00:00').getDay()]} ${hm(cfg.hour)}` : 'Pick reading days in Settings → Fleet'}</span></span>
      <span class="fl-meter" aria-hidden="true"><span style="width:${rs.length ? Math.round((inN / rs.length) * 100) : 0}%"></span></span></div>
    ${behind.slice(0, 4).map(({ r, s }) => `<button type="button" class="sh-card fl-card" data-funit="${esc(r.id)}">${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(nameOf(r))}</b><span class="sh-sub">${s === 'never' ? 'No reading yet' : 'Last reading ' + esc(ago(lastReading(r).at))}</span></span><span class="sh-pill warn">${s === 'never' ? 'Missing' : 'Late'}</span></button>`).join('')}
    <button type="button" class="sh-btn ghost fl-wide" data-freadings>Log readings</button></section>`;

  const downHtml = down.length ? `<section aria-labelledby="h-fdown"><h2 class="sh-h2" id="h-fdown">Out of service <small>${down.length}</small></h2>${down.map(({ r }) => downCard(r)).join('')}</section>` : '';

  tryPendingQr();
  const scanBtn = window.GTScan && (canManage() || list.some((r) => r.qr)) ? '<button type="button" class="sh-btn ghost fl-wide fl-scan" data-fqrscan>Scan a unit\'s QR label</button>' : '';
  const mine = isOperator() ? `<p class="sh-foot" style="margin:0">Your units: ${list.map((r) => esc(r.unit || nameOf(r))).join(', ')}</p>` : '';
  return mine + stats + scanBtn + dueHtml + inShopHtml() + readHtml + downHtml + (me().role === 'owner' ? '<p class="sh-foot">Fleet mode is a private beta: only you and your team can see it. Units are your Logbook machines, so services you log there count here.</p>' : '');
}

// ---------- Units -------------------------------------------------------------------------------

export function renderUnits() {
  const box = $('p-units');
  const r = openId && visible().find((x) => x.id === openId);
  if (openId && !r) openId = '';
  const scroll = box.scrollTop;
  const sameView = box.dataset.view === (r ? r.id : 'list');
  box.dataset.view = r ? r.id : 'list';
  if (r) { if (sameView) keepInputs(box, () => { box.innerHTML = unitHtml(r); }); else box.innerHTML = unitHtml(r); }
  else if (sameView && $('flList')) drawList();
  else {
    box.innerHTML = `<div class="fl-bar"><label class="fl-search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
        <input type="search" id="flSearch" placeholder="Unit #, make, model" aria-label="Search units" value="${esc(q)}"></label>
        ${window.GTScan ? '<button type="button" class="sh-btn ghost fl-scanbtn" data-fqrscan aria-label="Scan a unit\'s QR label"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10"></path></svg>Scan</button>' : ''}
        ${isOperator() ? '' : '<button type="button" class="sh-btn" data-fadd>+ Add a unit</button>'}</div>
      <div class="fl-seg" role="group" aria-label="Show">${[['all', isOperator() ? 'My units' : 'All'], ...(!isOperator() && units().some(isMine) ? [['mine', 'Mine']] : []), ['vehicle', 'Vehicles'], ['engine', 'Engines & equipment']].map(([k, l]) => `<button type="button" data-fkind="${k}" aria-pressed="${kindPick === k}">${l}</button>`).join('')}</div>
      <div id="flList"></div>`;
    drawList();
  }
  box.scrollTop = sameView ? scroll : 0;
}

function drawList() {
  const el = $('flList'); if (!el) return;
  tryPendingQr();
  const top = qrPick ? qrPickHtml() : scanMsg ? `<p class="sh-foot fl-note" role="status">${esc(scanMsg)}</p>` : '';
  const today = dayKey();
  const rank = { down: 0, over: 1, soon: 2, ok: 3 };
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const all = visible();
  const rows = all.filter((r) => kindPick === 'all' || (kindPick === 'mine' ? isMine(r) : kindPick === 'vehicle' ? r.kind === 'vehicle' : r.kind !== 'vehicle'))
    .filter((r) => { const hay = [r.unit, nameOf(r), r.make, r.model, r.equipment, r.year].join(' ').toLowerCase(); return words.every((w) => hay.includes(w)); })
    .map((r) => ({ r, ...statusOf(r, today) }))
    .sort((a, b) => rank[a.worst] - rank[b.worst] || unitCompare(a.r.unit, b.r.unit));
  const noNum = canManage() ? all.filter((r) => !r.unit).length : 0;
  el.innerHTML = top + (noNum ? `<p class="sh-foot fl-note">${noNum} unit${noNum === 1 ? ' has' : 's have'} no unit number yet. Open one to give it a number.</p>` : '')
    + (rows.length ? rows.map(({ r, m, worst, due }) => { const p = PILL[worst]; const d = due.find((x) => x.state === worst);
      const who = peopleNames(r);
      return `<button type="button" class="sh-card fl-row" data-funit="${esc(r.id)}">${unitChip(r, true)}<span style="flex:1;min-width:0"><b>${esc(nameOf(r))}</b><span class="sh-sub">${esc(meterText(r, m))}${hasOilLife(r) && oilState(oilPctOf(r)) ? ` · oil life ${fmt(oilPctOf(r))}%` : ''}${d && worst !== 'ok' ? ' · ' + esc(d.task) : ''}${who.length && !isOperator() ? ' · ' + esc(who.join(', ')) : ''}</span></span><span class="sh-pill ${p[0]}">${p[1]}</span></button>`; }).join('')
      : `<p class="sh-empty">${all.length ? 'No units match.' : 'No units yet. Tap + Add a unit.'}</p>`);
}

function unitHtml(r) {
  const today = dayKey();
  const { m, due } = statusOf(r, today);
  const last = lastReading(r);
  const pd = perDay(r);
  const per = pd ? (r.kind === 'vehicle' ? `about ${fmt(Math.round(pd * 7))} mi a week` : `about ${fmt(Math.round(pd * 7 * 10) / 10)} hrs a week`) : '';
  const mm = r.kind === 'vehicle' ? [r.year, r.make, r.model].filter(Boolean).join(' ') : [r.make, r.model].filter(Boolean).join(' ');
  const kindLine = [String(r.name || '').trim() && mm !== nameOf(r) ? mm : '', r.equipment !== nameOf(r) ? r.equipment : ''].filter(Boolean).join(' · ');
  const bar = (d) => { const c = d.state === 'over' ? 'var(--danger)' : d.state === 'soon' ? 'var(--warn)' : 'var(--ok)';
    return `<div class="fl-svc"><div class="fl-svch"><b>${esc(d.task)}</b><span style="color:${d.state === 'none' ? 'var(--muted)' : c}">${d.state === 'none' ? 'Not logged yet' : esc(d.short || '')}</span></div>
      ${d.state === 'none' ? '' : `<span class="fl-meter wide" aria-hidden="true"><span style="width:${Math.round(Math.max(0.04, d.pct) * 100)}%;background:${c}"></span></span>`}
      <span class="sh-sub">${esc(d.state === 'none' ? 'Log it once in the Logbook to start tracking.' : d.text)}</span></div>`; };
  const recent = [...(Array.isArray(r.readings) ? r.readings.filter(Boolean) : [])].reverse().slice(0, 5);
  const down = r.down && r.down.on;
  return `<div class="fl-unitpage">
    <button type="button" class="sh-linkbtn fl-back" data-fback>‹ All units</button>
    <div class="fl-head">${unitChip(r, true)}<div style="min-width:0"><h2>${esc(nameOf(r))}</h2>${kindLine ? `<span class="sh-sub">${esc(kindLine)}</span>` : ''}</div></div>
    <div class="fl-links" role="group" aria-label="This unit in the Logbook">
      <button type="button" class="sh-btn ghost" data-fsheet="specs">Spec sheet</button>
      <button type="button" class="sh-btn ghost" data-fsheet="parts">Parts</button>
      <button type="button" class="sh-btn ghost" data-fsheet="log">Maintenance log</button>
    </div>
    ${down ? `<div class="sh-card fl-downcard" style="cursor:default"><span style="flex:1"><b>Out of service</b><span class="sh-sub">${esc(r.down.note || 'No reason given')} · since ${esc(ago(r.down.at))}</span></span><button type="button" class="sh-btn ghost" data-fup>Back in service</button></div>` : ''}

    ${!hasMeter(r) ? `<div class="sh-card fl-readform" style="cursor:default"><span class="fl-k">${r.kind === 'vehicle' ? 'Miles' : 'Hours'}</span><b class="fl-big" style="font-size:1.3rem">${r.kind === 'vehicle' ? 'No odometer' : 'No hour meter'}</b><span class="sh-sub">Services go by months, and nobody is asked for readings. Change it in the Logbook (Edit).</span></div>` : `<form class="sh-card fl-readform" data-fread="${esc(r.id)}" style="cursor:default">
      <span class="fl-k">${r.kind === 'vehicle' ? 'Miles' : 'Hours'}</span>
      <b class="fl-big">${m.v == null ? '—' : `${m.est ? '~' : ''}${showMeter(r, m.v)}`}${m.est ? ' <small>est.</small>' : ''}</b>
      <span class="sh-sub">${last ? `Last reading ${fmt(last.v)} ${meterWord(r)}, ${esc(ago(last.at))}${last.name ? ' by ' + esc(last.name) : ''}` : 'No readings yet'}${per ? ' · ' + per : ''}</span>
      ${oilLine(r)}
      <label class="fl-inrow"><span class="sr">New reading</span><input name="v" inputmode="decimal" autocomplete="off" placeholder="${m.v == null ? (r.kind === 'vehicle' ? 'Odometer' : 'Hour meter') : esc(fmt(Math.ceil(m.v)))}" aria-label="New ${r.kind === 'vehicle' ? 'odometer' : 'hour meter'} reading">${oilInput(r)}<button type="submit" class="sh-btn">Save reading</button></label>
      <p class="sh-foot fl-msg" role="status">${esc(flash[r.id] || '')}</p>
    </form>`}

    ${issuesHtml(r)}

    <section class="fl-sec" aria-labelledby="h-fsched"><h2 class="sh-h2" id="h-fsched">Service schedule</h2>
      <div class="sh-card fl-svcs" style="cursor:default">${due.map(bar).join('') || '<span class="sh-sub">No services tracked.</span>'}</div>
      <button type="button" class="sh-btn ghost fl-wide" data-flogbook>Maintenance log: log a service</button></section>

    ${assignHtml(r)}

    ${qrHtml(r)}

    ${canManage() ? `<section class="fl-sec" aria-labelledby="h-fnum"><h2 class="sh-h2" id="h-fnum">Unit number</h2>
      <form class="fl-inrow" data-funitnum><input name="u" maxlength="12" autocomplete="off" value="${esc(r.unit || '')}" placeholder="${esc(nextUnit(units().map((x) => x.unit).filter(Boolean)))}" aria-label="Unit number"><button type="submit" class="sh-btn ghost">Save</button></form>
      <p class="sh-foot" role="status">${esc(unitMsg || 'The number painted or stickered on it, like T-04 or TR-12. Shows everywhere in Fleet.')}</p></section>` : ''}

    ${canManage() && hasMeter(r) ? `<section class="fl-sec" aria-labelledby="h-foil"><h2 class="sh-h2" id="h-foil">Oil life</h2>
      <button type="button" class="sh-btn ghost fl-wide fl-oiltog" data-foil aria-pressed="${!!r.oilLife}">${r.oilLife ? '✓ Tracking oil life %' : 'Track oil life %'}</button>
      <p class="sh-foot" style="margin:0">${r.oilLife ? 'Readings ask for the oil life % from the dash along with the ' + (r.kind === 'vehicle' ? 'miles' : 'hours') + '. Tap to stop.' : 'For units with an oil life monitor on the dash: readings ask for the % along with the ' + (r.kind === 'vehicle' ? 'miles' : 'hours') + '.'}</p></section>` : ''}

    ${down ? '' : `<section class="fl-sec">${downOpen ? `<form class="fl-inrow" data-fdown><input name="note" maxlength="120" placeholder="What's wrong? (optional)" aria-label="What's wrong"><button type="submit" class="sh-btn">Mark out of service</button></form>
      <button type="button" class="sh-linkbtn" data-fdowncancel>Cancel</button>` : '<button type="button" class="sh-btn ghost fl-wide" data-fdownopen>Mark out of service</button>'}</section>`}

    ${recent.length ? `<section class="fl-sec" aria-labelledby="h-frec"><h2 class="sh-h2" id="h-frec">Recent readings</h2><div class="sh-card fl-list" style="cursor:default">${recent.map((x) => `<div class="fl-li"><span>${fmt(num(x.v))} ${meterWord(r)}${x.oil != null ? ` · oil ${fmt(num(x.oil))}%` : ''}</span><span class="sh-sub">${esc(ago(x.at))}${x.name ? ' · ' + esc(x.name) : ''}</span></div>`).join('')}</div></section>` : ''}
  </div>`;
}

function assignHtml(r) {
  const ps = (ctx && ctx.people ? ctx.people() : []);
  const on = assignedOf(r);
  if (!canManage()) {
    const names = peopleNames(r);
    return names.length ? `<section class="fl-sec" aria-labelledby="h-fwho"><h2 class="sh-h2" id="h-fwho">Runs it</h2><p class="sh-foot" style="margin:0">${esc(names.join(', '))}</p></section>` : '';
  }
  if (ps.length < 2) return ''; // just the owner: nobody to assign
  return `<section class="fl-sec" aria-labelledby="h-fwho"><h2 class="sh-h2" id="h-fwho">Who runs it <small>${on.length ? on.length + ' assigned' : 'nobody yet'}</small></h2>
    <div class="fl-people" role="group" aria-labelledby="h-fwho">${ps.map((p) => `<button type="button" data-fassign="${esc(p.id)}" aria-pressed="${on.includes(p.id)}">${esc(p.name || 'No name')}<span class="sh-sub">${esc(ctx.roleLabel ? ctx.roleLabel(p.role) : p.role)}</span></button>`).join('')}</div>
    <p class="sh-foot" style="margin:0">Operators only see the units they run. Tap a name to add or take them off.</p></section>`;
}

function issuesHtml(r) {
  const open = openIssues(r);
  const fixed = fixedIssues(r).slice(0, 3);
  const down = r.down && r.down.on;
  const form = issueOpen ? `<form class="sh-card fl-issueform" data-fissueform style="cursor:default">
      <label class="fl-lbl" for="flIssue">What's wrong?</label>
      <input id="flIssue" name="text" maxlength="300" autocomplete="off" placeholder="PTO slipping, cracked windshield…">
      <fieldset class="fl-sev"><legend class="fl-lbl">How bad?</legend>
        ${Object.entries(SEV).map(([k, l]) => `<label><input type="radio" name="sev" value="${k}"${k === 'soon' ? ' checked' : ''}> ${esc(l)}</label>`).join('')}</fieldset>
      ${down ? '' : '<label class="fl-check"><input type="checkbox" name="down"> Mark it out of service too</label>'}
      <div class="fl-inrow"><button type="submit" class="sh-btn">Log issue</button><button type="button" class="sh-btn ghost" data-fissuecancel>Cancel</button></div>
      <p class="sh-foot fl-msg" role="status"></p></form>`
    : '<button type="button" class="sh-btn ghost fl-wide" data-fissueopen>+ Log an issue</button>';
  return `<section class="fl-sec" aria-labelledby="h-fiss"><h2 class="sh-h2" id="h-fiss">Issues <small>${open.length} open</small></h2>
    ${open.map((i) => { const j = jobOf(i); const jobs = !j && canStart() ? openJobsOn(r) : [];
      return `<div class="sh-card fl-issue" style="cursor:default">
      <div class="fl-issuehead"><span style="flex:1;min-width:0"><b>${esc(i.text)}</b><span class="sh-sub">${esc(ago(i.at))}${i.name ? ' by ' + esc(i.name) : ''}${j ? ' · in the shop: ' + esc(j.title || 'a job') : ''}</span></span>${sevPill(i.sev)}</div>
      <div class="fl-issueacts">${j ? `<button type="button" class="sh-btn ghost fl-fix" data-fjob="${esc(i.job)}">Open the job ›</button>`
        : canStart() ? `<button type="button" class="sh-btn ghost fl-fix" data-fstart="${esc(r.id)}|${esc(i.id)}">Start a job</button>${jobs.length ? `<button type="button" class="sh-btn ghost fl-fix" data-faddopen="${esc(i.id)}" aria-expanded="${addOpen === i.id}">Add to a job</button>` : ''}` : ''}<button type="button" class="sh-btn ghost fl-fix" data-ffix="${esc(i.id)}">${fixSure === i.id ? 'Tap to confirm' : 'Fixed'}</button></div>
      ${addOpen === i.id && jobs.length ? `<div class="fl-jobpick" role="group" aria-label="Add to which job?"><span class="sh-sub">Add it to which job on ${esc(r.unit || nameOf(r))}?</span>${jobs.map((p) => `<button type="button" class="sh-card fl-card" data-faddjob="${esc(r.id)}|${esc(i.id)}|${esc(p.id)}"><span style="flex:1;min-width:0"><b>${esc(p.title || 'Untitled job')}</b><span class="sh-sub">${esc(p.status || 'Not started')} · ${(p.tasks || []).filter((t) => !t.done).length} task${(p.tasks || []).filter((t) => !t.done).length === 1 ? '' : 's'} left</span></span><span class="sh-pill steel">Add</span></button>`).join('')}</div>` : ''}
    </div>`; }).join('')}
    ${form}
    ${fixed.length ? `<details class="sh-more fl-fixed"><summary>Fixed recently (${fixed.length})</summary>${fixed.map((i) => `<div class="fl-li"><span>${esc(i.text)}</span><span class="sh-sub">fixed ${esc(ago(i.fixed.at))}${i.fixed.name ? ' by ' + esc(i.fixed.name) : ''}</span></div>`).join('')}</details>` : ''}
  </section>`;
}

// Start a job / open a job (Units, Maintenance, Home)
// the "‹ Back to …" label when a job or the Logbook opens: the unit when one is open on the Units tab
const backLabel = () => { const box = $('p-units'); if (box && !box.hidden && openId) { const r = units().find((x) => x.id === openId); if (r) return r.unit || nameOf(r); } return ''; };
function onJobClick(e) {
  const s = e.target.closest('[data-fstart]');
  if (s) {
    const [u, i] = s.dataset.fstart.split('|'); s.disabled = true; s.textContent = 'Starting…';
    startJob(u, i).catch((err) => { s.disabled = false; s.textContent = "Couldn't start: " + (err.code || err.message); });
    return true;
  }
  const a = e.target.closest('[data-faddjob]');
  if (a) {
    const [u, i, pid] = a.dataset.faddjob.split('|'); a.disabled = true;
    addToJob(u, i, pid).catch((err) => { a.disabled = false; flash[u] = "Couldn't add it: " + (err.code || err.message); renderUnits(); });
    return true;
  }
  const af = e.target.closest('[data-faddfrom]');
  if (af) { const [u, i] = af.dataset.faddfrom.split('|'); openUnit(u); addOpen = i; renderUnits(); return true; }
  const ao = e.target.closest('[data-faddopen]');
  if (ao) { addOpen = addOpen === ao.dataset.faddopen ? '' : ao.dataset.faddopen; renderUnits(); return true; }
  const j = e.target.closest('[data-fjob]');
  if (j) { ctx.openJob(j.dataset.fjob, backLabel()); return true; }
  return false;
}
function onUnitsClick(e) {
  if (onJobClick(e)) return;
  const t = (s) => e.target.closest(s);
  if (e.target.closest('[data-fqrprint], [data-fqrsave], [data-fqrprintgo], [data-fqrprintdone]')) { onPrintClick(e); return; }
  if (t('[data-fqrscan]')) { scanQr('open'); return; }
  if (t('[data-fqrlink]')) { qrMsg = ''; scanQr('link'); return; }
  if (t('[data-fqrunlink]')) {
    if (qrSure !== openId) { qrSure = openId; renderUnits(); return; }
    qrSure = '';
    saveUnit(openId, { qr: '' }).then(() => { qrMsg = 'Unlinked. Scan a new label to link one.'; renderUnits(); }).catch((err) => { qrMsg = "Couldn't unlink: " + (err.code || err.message); renderUnits(); });
    return;
  }
  if (t('[data-fqrpick]')) { const id = t('[data-fqrpick]').dataset.fqrpick; const k = qrPick; qrPick = ''; openUnit(id); linkQr(id, k); return; }
  if (t('[data-fqrpickcancel]')) { qrPick = ''; renderUnits(); return; }
  if (t('[data-funit]')) { openUnit(t('[data-funit]').dataset.funit); fromList = true; return; }
  if (t('[data-fback]')) { openId = ''; renderUnits(); return; }
  if (t('[data-fkind]')) { kindPick = t('[data-fkind]').dataset.fkind; renderUnits(); return; }
  if (t('[data-fadd]')) { ctx.openMachine(''); return; }
  if (t('[data-fsheet]')) {
    // the unit's spec sheet or maintenance log in the Logbook, or the parts on the shelf for it
    const r = units().find((x) => x.id === openId), label = r ? r.unit || nameOf(r) : '';
    const which = t('[data-fsheet]').dataset.fsheet;
    if (which === 'parts') ctx.openParts(openId, label); else ctx.openMachine(openId, label, which);
    return;
  }
  if (t('[data-flogbook]')) { const r = units().find((x) => x.id === openId); ctx.openMachine(openId, r ? r.unit || nameOf(r) : ''); return; }
  if (t('[data-fassign]') && canManage()) {
    const pid = t('[data-fassign]').dataset.fassign;
    const r = units().find((x) => x.id === openId); if (!r) return;
    const on = assignedOf(r);
    saveUnit(openId, { assigned: on.includes(pid) ? on.filter((x) => x !== pid) : [...on, pid] }).catch((err) => { flash[openId] = "Couldn't save: " + (err.code || err.message); renderUnits(); });
    return;
  }
  if (t('[data-fissueopen]')) { issueOpen = true; renderUnits(); focusIssue(); return; }
  if (t('[data-fissuecancel]')) { issueOpen = false; renderUnits(); return; }
  if (t('[data-ffix]')) {
    const id = t('[data-ffix]').dataset.ffix;
    if (fixSure !== id) { fixSure = id; renderUnits(); return; }
    fixSure = '';
    const r = units().find((x) => x.id === openId); const u = ctx.user();
    if (r) saveUnit(openId, fixIssue(r, id, { by: u ? u.uid : '', name: u && u.displayName ? u.displayName.split(' ')[0] : '' })).catch((err) => { flash[openId] = "Couldn't save: " + (err.code || err.message); renderUnits(); });
    return;
  }
  if (t('[data-foil]')) { const r = units().find((x) => x.id === openId); if (r) saveUnit(openId, { oilLife: !r.oilLife }).catch((err) => { flash[openId] = "Couldn't save: " + (err.code || err.message); renderUnits(); }); return; }
  if (t('[data-fdownopen]')) { downOpen = true; renderUnits(); const i = $('p-units').querySelector('[data-fdown] input'); if (i) i.focus(); return; }
  if (t('[data-fdowncancel]')) { downOpen = false; renderUnits(); return; }
  if (t('[data-fup]')) { saveUnit(openId, { down: { on: false, note: '', at: new Date().toISOString() } }).catch((err) => { flash[openId] = "Couldn't save: " + (err.code || err.message); renderUnits(); }); }
}

/** Oil life: the % now on a unit that tracks it, with a warning when it's low. */
function oilLine(r) {
  if (!hasOilLife(r)) return '';
  const p = oilPctOf(r), st = oilState(p);
  return `<span class="fl-oil ${st}">Oil life <b>${p == null ? 'not read yet' : fmt(p) + '%'}</b>${st === 'now' ? ' · change the oil' : st === 'soon' ? ' · oil change coming up' : ''}${r.oilPctAt ? ` <span class="sh-sub">(${esc(r.oilPctAt)})</span>` : ''}</span>`;
}
const oilInput = (r) => (hasOilLife(r) ? `<input name="oil" class="fl-oilin" inputmode="numeric" autocomplete="off" maxlength="4" placeholder="Oil %" aria-label="Oil life % for ${esc(r.unit || nameOf(r))}">` : '');

async function onSubmit(e) {
  const f = e.target;
  if (f.matches('[data-fread]')) {
    e.preventDefault();
    const id = f.dataset.fread;
    const r = units().find((x) => x.id === id); if (!r) return;
    const v = num(f.elements.v.value);
    const msgEl = f.querySelector('.fl-msg');
    const oilIn = f.elements.oil, oilTxt = oilIn ? String(oilIn.value).trim() : '';
    const oil = oilTxt === '' ? null : num(oilTxt);
    if (oilTxt !== '' && (oil == null || oilProblem(oil))) { msgEl.textContent = oilProblem(oil) || 'Type the oil life %, like 42.'; oilIn.focus(); return; }
    const problem = String(f.elements.v.value).trim() === '' ? 'Type the number on the meter.' : readingProblem(r, v);
    if (problem && !(f.dataset.sure === String(v) && problem.startsWith('Lower'))) {
      if (problem.startsWith('Lower')) { f.dataset.sure = String(v); msgEl.textContent = problem + ' Tap Save again to save it anyway.'; } else msgEl.textContent = problem;
      f.elements.v.focus(); return;
    }
    const u = ctx.user();
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      await saveUnit(id, addReading(r, v, { by: u ? u.uid : '', name: u && u.displayName ? u.displayName.split(' ')[0] : '', oil }));
      flash[id] = `Saved ${fmt(v)} ${meterWord(r)}${oil != null ? ` and oil life ${fmt(oil)}%` : ''}.${oilState(oil) === 'now' ? ' Oil change needed.' : oilState(oil) === 'soon' ? ' Oil change coming up.' : ''}`;
      f.elements.v.value = ''; delete f.elements.v.dataset.typed; if (oilIn) { oilIn.value = ''; delete oilIn.dataset.typed; }
      if ($('p-readings').contains(f)) {
        let nx = f.nextElementSibling; while (nx && !nx.matches('[data-fread]')) nx = nx.nextElementSibling;
        focusAfter = nx ? nx.dataset.fread : '';
        f.elements.v.value = ''; btn.disabled = false;
        renderReadings();
        const done = $('p-readings').querySelector(`[data-fread="${CSS.escape(id)}"] .fl-msg`); if (done) done.textContent = flash[id];
      }
    } catch (err) { btn.disabled = false; msgEl.textContent = "Couldn't save: " + (err.code || err.message); }
    return;
  }
  if (f.matches('[data-funitnum]')) {
    e.preventDefault();
    const u = cleanUnit(f.elements.u.value);
    const clash = u && units().find((x) => x.id !== openId && cleanUnit(x.unit) === u);
    if (clash) { unitMsg = `${u} is already ${nameOf(clash)}. Pick another number.`; renderUnits(); return; }
    delete f.elements.u.dataset.typed;
    try { await saveUnit(openId, { unit: u }); unitMsg = u ? `Saved: ${u}.` : 'Unit number removed.'; } catch (err) { unitMsg = "Couldn't save: " + (err.code || err.message); }
    renderUnits();
    return;
  }
  if (f.matches('[data-fissueform]')) {
    e.preventDefault();
    const r = units().find((x) => x.id === openId); if (!r) return;
    const u = ctx.user();
    const patch = addIssue(r, { text: f.elements.text.value, sev: (f.querySelector('input[name="sev"]:checked') || {}).value, by: u ? u.uid : '', name: u && u.displayName ? u.displayName.split(' ')[0] : '' });
    if (!patch) { f.querySelector('.fl-msg').textContent = 'Say what\'s wrong first.'; f.elements.text.focus(); return; }
    if (f.elements.down && f.elements.down.checked) patch.down = { on: true, note: String(f.elements.text.value).trim().slice(0, 120), at: new Date().toISOString() };
    delete f.elements.text.dataset.typed;
    try { await saveUnit(openId, patch); issueOpen = false; } catch (err) { f.querySelector('.fl-msg').textContent = "Couldn't save: " + (err.code || err.message); return; }
    renderUnits();
    return;
  }
  if (f.matches('[data-fdown]')) {
    e.preventDefault();
    const note = String(f.elements.note.value || '').trim().slice(0, 120);
    try { await saveUnit(openId, { down: { on: true, note, at: new Date().toISOString() } }); downOpen = false; } catch (err) { flash[openId] = "Couldn't save: " + (err.code || err.message); }
    renderUnits();
  }
}

// ---------- Readings ----------------------------------------------------------------------------

export function renderReadings() {
  const box = $('p-readings');
  const today = dayKey();
  const noMeter = visible().filter((r) => !hasMeter(r)).length;
  const list = visible().filter(hasMeter).map((r) => ({ r, s: readingState(r, cfg, today), m: meterNow(r, cfg) }))
    .sort((a, b) => ({ never: 0, late: 1, due: 2, in: 3 }[a.s] - { never: 0, late: 1, due: 2, in: 3 }[b.s]) || unitCompare(a.r.unit, b.r.unit));
  const ask = lastAskDay(cfg, today);
  const inN = list.filter((x) => x.s === 'in').length;
  const pill = { in: ['ok', 'In'], due: ['warn', 'Due'], late: ['over', 'Late'], never: ['warn', 'Missing'] };
  const scroll = box.scrollTop;
  keepInputs(box, () => { box.innerHTML = `<p class="sh-foot fl-note">${cfg.days.length ? `Reading days: <b>${cfg.days.map((d) => LONGDAYS[d]).join(', ')}</b> at ${hm(cfg.hour)}. ${inN} of ${list.length} in since ${ask === today ? 'this morning' : esc(LONGDAYS[new Date(ask + 'T12:00:00').getDay()])}.` : 'No reading days set. Pick them in Settings → Fleet.'} Type each meter and tap Save.${noMeter ? ` ${noMeter} unit${noMeter === 1 ? ' has' : 's have'} no hour meter or odometer, so ${noMeter === 1 ? "it isn't" : "they aren't"} listed.` : ''}</p>
    ${list.length ? list.map(({ r, s, m }) => { const last = lastReading(r); const p = pill[s];
      return `<form class="sh-card fl-readrow" data-fread="${esc(r.id)}" style="cursor:default">
        <div class="fl-rrh">${unitChip(r)}<span style="flex:1;min-width:0"><b>${esc(nameOf(r))}</b><span class="sh-sub">${last ? `${fmt(last.v)} ${meterWord(r)}${hasOilLife(r) && oilPctOf(r) != null ? ` · oil ${fmt(oilPctOf(r))}%` : ''} · ${esc(ago(last.at))}` : 'No reading yet'}</span></span><span class="sh-pill ${p[0]}">${p[1]}</span></div>
        <label class="fl-inrow"><span class="sr">${r.kind === 'vehicle' ? 'Odometer' : 'Hour meter'} for ${esc(r.unit || nameOf(r))}</span><input name="v" inputmode="decimal" autocomplete="off" placeholder="${m.v == null ? (r.kind === 'vehicle' ? 'Odometer' : 'Hour meter') : (m.est ? '~' : '') + esc(fmt(Math.ceil(m.v)))}"><span class="fl-unitword">${meterWord(r)}</span>${oilInput(r)}<button type="submit" class="sh-btn ghost">Save</button></label>
        <div class="fl-rrf"><p class="sh-foot fl-msg" role="status">${esc(flash[r.id] || '')}</p><button type="button" class="sh-linkbtn" data-fissue="${esc(r.id)}">Report an issue${openIssues(r).length ? ` (${openIssues(r).length} open)` : ''}</button></div></form>`; }).join('') : '<p class="sh-empty">No units yet. Add them on the Units tab.</p>'}`; });
  box.scrollTop = scroll;
  if (focusAfter) { const i = box.querySelector(`[data-fread="${CSS.escape(focusAfter)}"] input`); focusAfter = ''; if (i) i.focus(); }
}

// ---------- Settings → Fleet --------------------------------------------------------------------

// Settings → Fleet: hours and miles (the reading schedule); Fleet: emails sits with the other emails
export function fleetHoursHtml() {
  return `<section class="sh-set" aria-labelledby="h-fset"><h2 class="sh-h2" id="h-fset">Fleet: hours and miles</h2>
    <p class="sh-setnow" style="margin:0">Readings keep every unit's meter current, so maintenance comes due on time.</p>
    <span class="sh-sub">Reading days</span>
    <div class="fl-days" role="group" aria-label="Reading days">${DAYS.map((d, i) => `<button type="button" data-fday="${i}" aria-pressed="${cfg.days.includes(i)}" aria-label="${LONGDAYS[i]}">${d[0]}</button>`).join('')}</div>
    <div class="fl-two"><label><span class="sh-sub">Remind at</span><select data-fhour>${Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === cfg.hour ? ' selected' : ''}>${hm(h)}</option>`).join('')}</select></label>
      <label><span class="sh-sub">Late after</span><select data-flate>${[0, 1, 2, 3, 5, 7].map((n) => `<option value="${n}"${n === cfg.lateDays ? ' selected' : ''}>${n === 0 ? 'Right away' : `${n} more day${n === 1 ? '' : 's'}`}</option>`).join('')}</select></label></div>
    <div class="sh-setrow"><span><b>Estimate between readings</b><span class="sh-sub">From each unit's average use, shown with ~ and "est." until the next real reading.</span></span>
      <button type="button" class="sh-switch${cfg.estimate ? ' on' : ''}" role="switch" aria-checked="${cfg.estimate}" aria-label="Estimate between readings" data-fest><span></span></button></div>
    <p class="sh-foot" id="flSetMsg" role="status" style="margin:0"></p></section>`;
}
export function fleetEmailsHtml() {
  return `<section class="sh-set" aria-labelledby="h-fmail"><h2 class="sh-h2" id="h-fmail">Fleet: emails</h2>
    <div class="sh-setrow"><span><b>Reading-day reminders</b><span class="sh-sub">On each reading day at ${hm(cfg.hour)}, everyone who runs a unit gets an email listing the units still waiting for a reading. Units nobody runs come to you.</span></span>
      <button type="button" class="sh-switch${cfg.remind ? ' on' : ''}" role="switch" aria-checked="${cfg.remind}" aria-label="Reading-day reminders" data-fremind><span></span></button></div>
    <div class="sh-setrow"><span><b>Tell me what's late</b><span class="sh-sub">At ${hm(cfg.hour)}, an email to you when readings are late or missing, or a unit has a "Don't run it" issue. Sent when that changes, and once a week while it stays. Nothing late, no email.</span></span>
      <button type="button" class="sh-switch${cfg.lateEmail ? ' on' : ''}" role="switch" aria-checked="${cfg.lateEmail}" aria-label="Late reading emails" data-flatemail><span></span></button></div>
    <button type="button" class="sh-btn ghost" data-ftest>Send me a test now</button>
    <p class="sh-foot" role="status" style="margin:0">${esc(testMsg || mailLine())}</p>
    <p class="sh-foot" style="margin:0">Emails go to your sign-in email and to team members who have joined. Times are in ${esc(cfg.tz.replace(/_/g, ' '))}.</p></section>`;
}

const mailLine = () => {
  const parts = [];
  if (mailStatus.lastRemindDate) parts.push(`Last reminders: ${new Date(mailStatus.lastRemindDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`);
  if (mailStatus.lastLateDate) parts.push(`last late email: ${new Date(mailStatus.lastLateDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`);
  if (String(mailStatus.lastResult || '').startsWith('error')) parts.push("the last try didn't go through; we'll try again");
  return parts.join(' · ');
};
export function onFleetSettingsClick(e) {
  if (e.target.closest('[data-fqrcsv]')) { downloadRun(); return true; }
  if (e.target.closest('[data-fqrown], [data-fqrsave], [data-fqrprintgo], [data-fqrprintdone]')) { onPrintClick(e); return true; }
  if (e.target.closest('[data-fqrcopy]')) {
    const st = document.querySelector('[data-fqrstart]'), ct = document.querySelector('[data-fqrcount]');
    const start = Math.max(1, Math.floor(num(st && st.value) || 1)), count = +(ct && ct.value) || 25;
    const text = qrOrderText(start, count), m = $('flQrCopyMsg');
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard')))
      .then(() => { if (m) m.textContent = `Copied. Paste it into your email to the print shop and attach the list (Download the list above).`; })
      .catch(() => { if (m) m.textContent = text; });
    return true;
  }
  if (e.target.closest('[data-fremind]')) { saveCfg({ remind: !cfg.remind }); return true; }
  if (e.target.closest('[data-flatemail]')) { saveCfg({ lateEmail: !cfg.lateEmail }); return true; }
  if (e.target.closest('[data-ftest]')) {
    setDoc(doc(db, 'logbook', ctx.uid(), 'trackerSettings', 'fleet'), { ...DEFAULT_CFG, ...cfg, tz: TZ, sendNow: true }, { merge: true })
      .then(() => { testMsg = 'A test is on its way to your email within half an hour: a reminder and, if anything is late, the late email.'; ctx.changed(); })
      .catch((err) => { testMsg = "Couldn't ask for a test: " + (err.code || err.message); ctx.changed(); });
    return true;
  }
  const day = e.target.closest('[data-fday]');
  const est = e.target.closest('[data-fest]');
  if (!day && !est) return false;
  if (day) { const d = +day.dataset.fday; const days = cfg.days.includes(d) ? cfg.days.filter((x) => x !== d) : [...cfg.days, d]; saveCfg({ days: days.sort() }); }
  if (est) saveCfg({ estimate: !cfg.estimate });
  return true;
}
export function onFleetSettingsChange(e) {
  if (onPrintChange(e)) return true;
  if (e.target.matches('[data-fhour]')) { saveCfg({ hour: +e.target.value }); return true; }
  if (e.target.matches('[data-flate]')) { saveCfg({ lateDays: +e.target.value }); return true; }
  return false;
}
function saveCfg(patch) {
  cfg = cfgOf({ ...cfg, ...patch });
  ctx.changed();
  setDoc(doc(db, 'logbook', ctx.uid(), 'trackerSettings', 'fleet'), { ...DEFAULT_CFG, ...cfg, tz: TZ }, { merge: true })
    .catch((err) => { const m = $('flSetMsg'); if (m) m.textContent = "Couldn't save: " + (err.code || err.message); });
}

export const fleetOpenUnit = () => openId;
/** The phone's back button on Units: 'peek' says whether a unit is open; 'close' closes it and says
 *  'list' (back on the list it was opened from) or 'away' (opened from Home, Maintenance, a scan… :
 *  go back there). '' when no unit is open. */
export function fleetBack(mode) {
  if (!openId) return '';
  if (mode === 'peek') return 'open';
  const back = fromList ? 'list' : 'away';
  openId = ''; fromList = false; issueOpen = false; downOpen = false; qrMsg = ''; qrSure = ''; if (printJob && printJob.where === 'unit') printJob = null;
  renderUnits();
  return back;
}
export function resetFleetView() { printJob = null; openId = ''; q = ''; kindPick = 'all'; flash = {}; issueOpen = false; fixSure = ''; addOpen = ''; qrMsg = ''; qrSure = ''; qrPick = ''; scanMsg = ''; }
