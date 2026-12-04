// Oil Additive Calculator page (apps/oil-additive). Works signed out (type the capacity); signed in, a
// Machine dropdown lists your Logbook engines and vehicles and fills in each one's Oil capacity.
// Choices are remembered on this device (localStorage gt-oiladd).
//
// The percentage is a scroll wheel (1-30% by 1, then 35-50%), starting at 10%.
// ?cap=<oil capacity text>&m=<machine id> (the Logbook's "Additive mix" link) opens with that machine.
// With a machine picked, "Add to <machine>'s spec sheet" asks which additive was used and saves the mix
// on the Logbook record as `oilAdditive` {name, pct, cap, unit, oil, add, at, src: 'oiladd'} (one per
// machine; adding again replaces it). The Logbook shows it under Oil capacity and on the print record.
import { collection, getDocs, doc, updateDoc } from 'firebase/firestore';
import { db } from '../lib/firebase.js';
import { watchSession, signIn } from '../lib/session.js';
import { UNITS, PCTS, DEFAULT_PCT, ML, split, convert, fmt, parseCapacity, unitLabel } from '../oiladd/calc.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : NaN; };

const S = { unit: 'qt', cap: '', pct: DEFAULT_PCT, m: '' };
try { Object.assign(S, JSON.parse(localStorage.getItem('gt-oiladd') || '{}')); } catch { /* fine */ }
if (!ML[S.unit]) S.unit = 'qt';
if (!PCTS.includes(S.pct)) S.pct = DEFAULT_PCT;
const save = () => { try { localStorage.setItem('gt-oiladd', JSON.stringify(S)); } catch { /* fine */ } };

// opened from the Logbook: that machine's capacity
const qs = new URLSearchParams(location.search);
if (qs.has('cap') || qs.has('m')) {
  const p = parseCapacity(qs.get('cap'));
  if (p) { S.cap = String(p.amount); if (p.unit) S.unit = p.unit; }
  S.m = qs.get('m') || '';
}

const capIn = $('cap'), unitSel = $('unit');
capIn.value = S.cap;
unitSel.innerHTML = UNITS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
unitSel.value = S.unit;

// ---------- the wheel ---------------------------------------------------------------------

const wheel = $('wheel');
const ROW = 40;
wheel.innerHTML = PCTS.map((p) => `<div class="wi" role="option" data-p="${p}">${p}%</div>`).join('');
const items = [...wheel.children];
let settle = 0, programmatic = true; // true until the wheel is set to the saved percentage

function markWheel() {
  items.forEach((el) => { const on = +el.dataset.p === S.pct; el.classList.toggle('on', on); el.setAttribute('aria-selected', String(on)); });
  $('pctNow').textContent = S.pct + '%';
  wheel.setAttribute('aria-activedescendant', '');
}
function scrollToPct(p, smooth) {
  const i = Math.max(0, PCTS.indexOf(p));
  programmatic = true;
  wheel.scrollTo({ top: i * ROW, behavior: smooth ? 'smooth' : 'auto' });
  setTimeout(() => { programmatic = false; }, smooth ? 400 : 50);
}
function setPct(p, smooth = true) {
  if (!PCTS.includes(p)) return;
  S.pct = p; save(); markWheel(); render();
  scrollToPct(p, smooth);
}
wheel.addEventListener('scroll', () => {
  // highlight the row in the middle while it rolls; settle on it when the rolling stops
  const i = Math.min(PCTS.length - 1, Math.max(0, Math.round(wheel.scrollTop / ROW)));
  if (PCTS[i] !== S.pct && !programmatic) { S.pct = PCTS[i]; markWheel(); render(); }
  clearTimeout(settle);
  settle = setTimeout(() => { save(); if (Math.abs(wheel.scrollTop - i * ROW) > 1 && !programmatic) scrollToPct(PCTS[i], true); }, 140);
}, { passive: true });
wheel.addEventListener('click', (e) => { const it = e.target.closest('.wi'); if (it) setPct(+it.dataset.p); });
wheel.addEventListener('keydown', (e) => {
  const i = PCTS.indexOf(S.pct);
  if (e.key === 'ArrowUp') { e.preventDefault(); setPct(PCTS[Math.max(0, i - 1)]); }
  if (e.key === 'ArrowDown') { e.preventDefault(); setPct(PCTS[Math.min(PCTS.length - 1, i + 1)]); }
});
$('pctDown').onclick = () => setPct(PCTS[Math.max(0, PCTS.indexOf(S.pct) - 1)]);
$('pctUp').onclick = () => setPct(PCTS[Math.min(PCTS.length - 1, PCTS.indexOf(S.pct) + 1)]);

// ---------- the answer --------------------------------------------------------------------

function render() {
  const u = S.unit, U = unitLabel(u);
  const r = split(num(capIn.value), u, S.pct);
  if (!r) {
    $('out').innerHTML = '<div class="miss">Pick a machine or type its oil capacity.</div>';
    drawSave(null);
    $('table').hidden = true;
    return;
  }
  const others = (v) => UNITS.filter(([k]) => k !== u).map(([k, , l]) => `${fmt(convert(v, u, k), k)} ${l}`).join(' · ');
  const addSmall = u === 'qt' || u === 'gal' || u === 'L' ? ` (${fmt(convert(r.add, u, 'oz'), 'oz')} fl oz · ${fmt(convert(r.add, u, 'mL'), 'mL')} mL)` : '';
  $('out').innerHTML = `<div class="res">
      <span class="lbl">Pour in</span>
      <div class="pour">
        <div class="p-oil"><span class="lbl">Oil</span><span class="big">${fmt(r.oil, u)} <small>${U}</small></span><span class="alt">${esc(fmt(100 - S.pct, 'qt'))}%</span></div>
        <div class="p-add"><span class="lbl">Additive</span><span class="big">${fmt(r.add, u)} <small>${U}</small></span><span class="alt">${S.pct}%</span></div>
      </div>
      <div class="bar" aria-hidden="true"><span style="flex:${100 - S.pct}"></span><span style="flex:${S.pct}"></span></div>
      <p class="say"><b>${fmt(r.oil, u)} ${U}</b> of oil and <b>${fmt(r.add, u)} ${U}</b> of additive${esc(addSmall)} fill <b>${fmt(r.total, u)} ${U}</b>.</p>
      <p class="alt">Additive: ${esc(others(r.add))}</p>
    </div>
    ${S.pct > 20 ? '<div class="tip">That\'s a lot of additive. Check the bottle: many say not to go over 20% of the oil.</div>' : ''}`;
  drawSave(r);
  $('table').hidden = false;
  $('table').innerHTML = `<h2>In every unit</h2>
    <p class="note">${S.pct}% additive for ${fmt(r.total, u)} ${U} of capacity.</p>
    <div class="scroll"><table>
      <thead><tr><th>Unit</th><th>Oil</th><th>Additive</th><th>Total</th></tr></thead>
      <tbody>${UNITS.map(([k, name]) => `<tr class="${k === u ? 'cur' : ''}"><td>${name}</td><td>${fmt(convert(r.oil, u, k), k)}</td><td>${fmt(convert(r.add, u, k), k)}</td><td>${fmt(convert(r.total, u, k), k)}</td></tr>`).join('')}</tbody>
    </table></div>`;
}

capIn.addEventListener('input', () => { S.cap = capIn.value; save(); render(); });
unitSel.addEventListener('change', () => {
  // keep the same amount when switching units
  const v = num(capIn.value);
  if (v > 0) capIn.value = fmt(convert(v, S.unit, unitSel.value), unitSel.value);
  S.unit = unitSel.value; S.cap = capIn.value; save(); render();
});

// ---------- your machines -------------------------------------------------------------------

const kindOf = (e) => (e && e.kind === 'vehicle' ? 'vehicle' : e && e.kind === 'part' ? 'part' : 'engine');
function dname(e) {
  if ((e.name || '').trim()) return e.name.trim();
  const mm = (kindOf(e) === 'vehicle' ? [e.year, e.make, e.model] : [e.make, e.model]).map((x) => String(x || '').trim()).filter(Boolean).join(' ');
  return mm || (e.equipment && kindOf(e) !== 'vehicle' ? e.equipment : '') || (kindOf(e) === 'vehicle' ? 'Unnamed vehicle' : 'Unnamed engine');
}
let machines = [], lbUid = '';

// ---------- add it to the machine's spec sheet ----------------------------------------------

const SV = { open: false, name: '', msg: '', err: '', busy: false };
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDay = (iso) => { const [y, m, d] = String(iso || '').slice(0, 10).split('-'); return y ? `${+m}/${+d}/${y}` : ''; };
const mixText = (a) => `${a.pct}% · ${a.add} ${unitLabel(a.unit)} additive + ${a.oil} ${unitLabel(a.unit)} oil (${a.cap} ${unitLabel(a.unit)})`;

function drawSave(r) {
  const box = $('saveBox');
  const m = machines.find((x) => x.id === S.m);
  if (!r || !m || !lbUid) { box.hidden = true; return; }
  box.hidden = false;
  const name = esc(dname(m)), u = S.unit;
  const now = m.oilAdditive && m.oilAdditive.name ? m.oilAdditive : null;
  const sum = `${S.pct}% · ${fmt(r.add, u)} ${unitLabel(u)} additive + ${fmt(r.oil, u)} ${unitLabel(u)} oil (${fmt(r.total, u)} ${unitLabel(u)})`;
  const had = document.activeElement && document.activeElement.id === 'oaName';
  if (!SV.open) {
    box.innerHTML = `<h2>Save it to ${name}</h2>
      ${now ? `<p class="note">On its spec sheet now: <b>${esc(now.name)}</b>, ${esc(mixText(now))}${now.at ? ', added ' + fmtDay(now.at) : ''}.</p>` : ''}
      ${SV.msg ? `<p class="okmsg">${esc(SV.msg)}${qs.get('shop') === '1' ? '' : ` <a href="/apps/logbook?m=${encodeURIComponent(m.id)}">Open its spec sheet</a>`}</p>` : ''}
      <button type="button" class="linkbtn" id="oaAdd">${now ? 'Replace it on' : '+ Add to'} ${name}'s spec sheet</button>`;
    $('oaAdd').onclick = () => { SV.open = true; SV.msg = ''; SV.err = ''; SV.name = SV.name || S.lastAdditive || ''; render(); setTimeout(() => $('oaName') && $('oaName').focus(), 0); };
    return;
  }
  box.innerHTML = `<h2>Add to ${name}'s spec sheet</h2>
    <form id="oaForm" class="saveform">
      <label class="lbl" for="oaName">What additive did you use?</label>
      <input id="oaName" class="sel" type="text" maxlength="120" autocomplete="off" placeholder="e.g. Lucas Oil Stabilizer" value="${esc(SV.name)}">
      <p class="note" id="oaSum">At this mix: <b>${esc(sum)}</b></p>
      ${now ? `<p class="note">This replaces ${esc(now.name)} (${esc(now.pct + '%')}) on its spec sheet.</p>` : ''}
      ${SV.err ? `<p class="capnote warn" id="oaErr">${esc(SV.err)}</p>` : ''}
      <div class="step savebtns"><button type="submit" class="savebtn" ${SV.busy ? 'disabled' : ''}>${SV.busy ? 'Saving…' : 'Save to spec sheet'}</button><button type="button" class="cancelbtn" id="oaCancel">Cancel</button></div>
    </form>`;
  const inp = $('oaName');
  inp.addEventListener('input', () => { SV.name = inp.value; if (SV.err && inp.value.trim()) { SV.err = ''; const er = $('oaErr'); if (er) er.remove(); } });
  if (had) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  $('oaCancel').onclick = () => { SV.open = false; SV.err = ''; render(); };
  $('oaForm').onsubmit = async (e) => {
    e.preventDefault();
    const additive = inp.value.trim();
    if (!additive) { SV.err = 'Type the additive you used (brand and name).'; render(); return; }
    const rr = split(num(capIn.value), S.unit, S.pct);
    if (!rr) return;
    const n = (v) => +fmt(v, S.unit);
    const entry = { name: additive, pct: S.pct, cap: n(rr.total), unit: S.unit, oil: n(rr.oil), add: n(rr.add), at: localDay(), src: 'oiladd' };
    SV.busy = true; SV.err = ''; render();
    try {
      const at = new Date().toISOString();
      await updateDoc(doc(db, 'logbook', lbUid, 'records', m.id), { oilAdditive: entry, updatedAt: at });
      m.oilAdditive = entry; m.updatedAt = at;
      S.lastAdditive = additive; save();
      SV.open = false; SV.busy = false; SV.name = additive; SV.msg = `Added to ${dname(m)}'s spec sheet.`;
    } catch (err) {
      SV.busy = false; SV.err = `Couldn't save it (${err.code || err.message}). Try again.`;
    }
    render();
  };
}

function capNote(text, warn) {
  const n = $('capNote');
  n.hidden = !text; n.className = 'capnote' + (warn ? ' warn' : ''); n.textContent = text || '';
}

function pickMachine(id) {
  if (id !== S.m) { SV.open = false; SV.msg = ''; SV.err = ''; }
  S.m = id; save();
  const m = machines.find((x) => x.id === id);
  if (!m) { capNote(''); render(); return; }
  const p = parseCapacity(m.oilCapacity);
  if (!p) { capNote(m.oilCapacity ? `Its oil capacity says "${m.oilCapacity}". Type the amount above.` : 'No oil capacity on this machine yet. Type it above, and add it to the machine in the Logbook.', true); render(); return; }
  capIn.value = String(p.amount);
  if (p.unit) unitSel.value = p.unit;
  S.cap = capIn.value; S.unit = unitSel.value; save();
  capNote(`From the Logbook: ${m.oilCapacity}${p.unit ? '' : ' (no unit given; check the unit)'}`, !p.unit);
  render();
}

function drawMachines() {
  const box = $('machineIn');
  if (!machines.length) {
    box.innerHTML = '<p class="capnote">No engines or vehicles in your Logbook yet. Type the capacity below.</p>';
    return;
  }
  const opt = (m) => `<option value="${esc(m.id)}">${esc(dname(m))}${m.oilCapacity ? ' · ' + esc(m.oilCapacity) : ''}</option>`;
  const byName = (a, b) => dname(a).localeCompare(dname(b));
  const mine = machines.filter((m) => !m.owner).sort(byName);
  const cust = machines.filter((m) => m.owner).sort(byName);
  const group = (k, label) => { const l = mine.filter((m) => kindOf(m) === k); return l.length ? `<optgroup label="${label}">${l.map(opt).join('')}</optgroup>` : ''; };
  box.innerHTML = `<select id="machine" class="sel"><option value="">Type the capacity instead</option>${group('vehicle', 'Vehicles')}${group('engine', 'Engines')}${cust.length ? `<optgroup label="Customers' machines">${cust.map(opt).join('')}</optgroup>` : ''}</select>`;
  const sel = $('machine');
  sel.addEventListener('change', () => pickMachine(sel.value));
  if (S.m && machines.some((m) => m.id === S.m)) { sel.value = S.m; pickMachine(S.m); }
}

watchSession(async (s) => {
  const box = $('machineIn');
  if (!s || s.state === 'loading') return;
  if (!s.user) {
    box.innerHTML = '<button type="button" class="linkbtn" id="oaSignIn">Sign in to pick your machine</button><p class="capnote">Or just type the capacity below.</p>';
    $('oaSignIn').onclick = () => signIn('Sign in to pick one of your machines.');
    return;
  }
  // in the shop app, an employee works on the owner's machines
  let uid = s.user.uid;
  try { const of = JSON.parse(localStorage.getItem('gt-shop-of') || 'null'); if (qs.get('shop') === '1' && of && of.member === uid && of.owner) uid = of.owner; } catch { /* own */ }
  let custOn = true;
  try { custOn = localStorage.getItem('jb-customers') !== 'off'; } catch { /* on */ }
  try {
    const snap = await getDocs(collection(db, 'logbook', uid, 'records'));
    lbUid = uid;
    machines = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((e) => kindOf(e) !== 'part' && (custOn || !(e.owner && (e.owner.id || e.owner.name))));
    drawMachines();
  } catch (err) {
    box.innerHTML = `<p class="capnote warn">Couldn't load your machines (${esc(err.code || err.message)}). Type the capacity below.</p>`;
  }
});

markWheel();
render();
// start on the saved percentage (10% the first time); scroll events before then don't count
wheel.scrollTop = PCTS.indexOf(S.pct) * ROW;
setTimeout(() => { wheel.scrollTop = PCTS.indexOf(S.pct) * ROW; programmatic = false; }, 250);
