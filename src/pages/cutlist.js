// Cut List page (apps/cut-list). Free, works signed out.
//
// Pick Wood or Metal, then type every cut for the job, each with its own size (2×4, 2×6, ¾ ply,
// 2" square tube…), how many and how long. The answer is one shopping list (which sizes and which
// lengths to buy) and a board-by-board (or sheet-by-sheet) cut list for each size. Math in
// src/cutlist/calc.js. Choices and cuts are remembered on this device (gt-cutlist).
//
// Lengths: "Best mix" (the default) picks the lengths that buy the least wood or steel, from the
// lengths you tick as ones you can buy; or pick one length for a size.
//
// "I bought these" keeps what you bought (S.bought) so the cut list is laid out on your boards
// after the trip to the store, and only asks for more if you add cuts.
//
// Scrap pile: offcuts worth keeping (at least `keep` inches, 12 by default), used before new
// stock when "Use my scrap pile first" is on. Signed out it's kept on this device
// (gt-cutlist-drops); signed in it's cutlist/{uid}/drops/{id} {mat, len | w+h, qty, at}, and
// pieces from this device are moved to the account the first time.
//
// Save to a Home Project (signed in): adds a task to one of your Home Projects projects or rooms
// (homeprojects/{uid}/projects/{id}, the app's own format): the cuts as to-dos, what to buy on its
// shopping list, the layout in its notes, and an "Open in Cut List" link (?c=...).
import { collection, getDocs, getDoc, doc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { db } from '../lib/firebase.js';
import { watchSession, signIn } from '../lib/session.js';
import {
  WOOD, METAL, SHAPES, MATERIALS, KERFS, material, parseLen, fmtIn, fmtFtIn, fmtStock,
  packSticks, bestSticks, packSheets, weightLb,
} from '../cutlist/calc.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const SHOP = new URLSearchParams(location.search).get('shop') === '1';
const money = (v) => '$' + (Math.round(v * 100) / 100).toFixed(2).replace(/\.00$/, '');
const qtyOf = (v) => { const n = Math.floor(+String(v ?? '').trim()); return n > 0 && n <= 999 ? n : NaN; };
const num = (v) => parseFloat(String(v ?? '').replace(/[$,\s]/g, ''));

// ---------- state ---------------------------------------------------------------------------

const S = {
  type: 'wood', wood: '2x4', metal: 'sq2-14', stock: {}, allow: {}, kerf: { wood: 0.125, metal: 0.0625 },
  ppf: {}, price: {}, grain: false, useScrap: true, keep: 12, cuts: {}, bought: {},
};
try { Object.assign(S, JSON.parse(localStorage.getItem('gt-cutlist') || '{}')); } catch { /* fine */ }
if (S.type !== 'metal') S.type = 'wood';
if (!WOOD.some((m) => m.key === S.wood)) S.wood = '2x4';
if (!METAL.some((m) => m.key === S.metal)) S.metal = 'sq2-14';
if (!(S.keep >= 0)) S.keep = 12;
for (const k of ['stock', 'allow', 'ppf', 'price', 'cuts', 'bought']) if (!S[k] || typeof S[k] !== 'object') S[k] = {};
const save = () => { try { localStorage.setItem('gt-cutlist', JSON.stringify(S)); } catch { /* fine */ } };

const blankCut = (mat) => ({ id: newId(), mat, label: '', qty: '1', len: '', w: '', h: '', angle: '' });
const def = () => material(S[S.type]); // the size new cuts get, and whose settings are shown
const ofType = (t) => (t === 'metal' ? METAL : WOOD);

// one list of cuts per Wood / Metal, each cut with its own size (older saves had one list per kind)
for (const t of ['wood', 'metal']) {
  if (Array.isArray(S.cuts[t])) continue;
  const rows = [];
  for (const kind of ['stick', 'sheet']) {
    const old = S.cuts[t + kind];
    if (!Array.isArray(old)) continue;
    const d = material(S[t]);
    const mat = d && d.kind === kind ? d.key : ofType(t).find((m) => m.kind === kind)?.key;
    for (const r of old) if (mat && (r.len || r.w || r.h || r.label)) rows.push({ ...blankCut(mat), ...r, mat });
    delete S.cuts[t + kind];
  }
  S.cuts[t] = rows;
}
const cuts = () => {
  const l = S.cuts[S.type];
  for (const r of l) if (!material(r.mat) || material(r.mat).type !== S.type) r.mat = def().key;
  if (!l.length) l.push(blankCut(def().key));
  return l;
};

const autoLen = (m) => S.stock[m.key] === undefined || S.stock[m.key] === 'auto';
const allowed = (m) => { const a = (S.allow[m.key] || []).filter((x) => m.stocks.includes(x)); return a.length ? a : m.stocks; };
const kerfOf = () => (KERFS[S.type].some(([v]) => v === S.kerf[S.type]) ? S.kerf[S.type] : KERFS[S.type][0][0]);

// opened from a saved job's "Open in Cut List" link
try {
  const c = new URLSearchParams(location.search).get('c');
  if (c) {
    const j = JSON.parse(decodeURIComponent(escape(atob(c.replace(/-/g, '+').replace(/_/g, '/')))));
    const first = material(j.m || (j.p && j.p[0] && j.p[0][6]));
    if (first) {
      const t = first.type;
      S.type = t;
      if (typeof j.k === 'number') S.kerf[t] = j.k;
      if (j.m && j.s > 0) S.stock[j.m] = j.s;
      if (j.st) for (const [k, v] of Object.entries(j.st)) if (material(k)) S.stock[k] = v;
      S.cuts[t] = (j.p || []).slice(0, 300).map((p) => {
        const m = material(p[6] || j.m);
        return m && m.type === t ? { ...blankCut(m.key), label: String(p[0] || ''), qty: String(p[1] || 1), len: p[2] ? String(p[2]) : '', w: p[3] ? String(p[3]) : '', h: p[4] ? String(p[4]) : '', angle: p[5] || '' } : null;
      }).filter(Boolean);
      S[t] = S.cuts[t][0]?.mat || S[t];
      save();
    }
  }
} catch { /* a bad link just opens the tool */ }

// ---------- scrap pile ------------------------------------------------------------------------

let drops = [];      // [{id, mat, len?, w?, h?, qty, at}]
let user = null;     // signed-in uid
let msg = '';        // a line under the answer after "I bought these" / "I made the cuts"
const localDrops = () => { try { const d = JSON.parse(localStorage.getItem('gt-cutlist-drops') || '[]'); return Array.isArray(d) ? d : []; } catch { return []; } };
const saveLocal = () => { try { localStorage.setItem('gt-cutlist-drops', JSON.stringify(drops)); } catch { /* fine */ } };
drops = localDrops();
const dropRef = (id) => doc(db, 'cutlist', user, 'drops', id);
const cleanDrop = (d) => {
  const o = { mat: d.mat, qty: d.qty, at: d.at };
  if (d.len) o.len = d.len; else { o.w = d.w; o.h = d.h; }
  return o;
};

async function putDrop(d) {
  if (user) await setDoc(dropRef(d.id), cleanDrop(d)); else saveLocal();
}
async function takeDrop(id, n = 1) {
  const d = drops.find((x) => x.id === id);
  if (!d) return;
  d.qty -= n;
  if (d.qty <= 0) {
    drops = drops.filter((x) => x !== d);
    if (user) await deleteDoc(dropRef(id)); else saveLocal();
  } else if (user) await updateDoc(dropRef(id), { qty: d.qty }); else saveLocal();
}
/** Add a piece, stacking it on one the same size. */
async function addDrop(matKey, size, qty = 1) {
  const same = drops.find((d) => d.mat === matKey && (size.len ? Math.abs((d.len || 0) - size.len) < 1 / 32 : Math.abs((d.w || 0) - size.w) < 1 / 32 && Math.abs((d.h || 0) - size.h) < 1 / 32));
  if (same) { same.qty += qty; if (user) await updateDoc(dropRef(same.id), { qty: same.qty }); else saveLocal(); return; }
  const d = { id: newId(), mat: matKey, qty, at: new Date().toISOString().slice(0, 10), ...(size.len ? { len: Math.round(size.len * 16) / 16 } : { w: Math.round(size.w * 16) / 16, h: Math.round(size.h * 16) / 16 }) };
  drops.push(d);
  await putDrop(d);
}
const dropsFor = (m) => drops.filter((d) => d.mat === m.key && (m.kind === 'sheet' ? d.w > 0 && d.h > 0 : d.len > 0));
const dropSize = (d) => (d.len ? fmtIn(d.len) : `${fmtIn(d.w, { mark: false })} × ${fmtIn(d.h)}`);

// boards you bought: S.bought[key] = [{len, n}] for sticks, [{n}] for sheets
const boughtOf = (m) => (Array.isArray(S.bought[m.key]) ? S.bought[m.key].filter((b) => b.n > 0) : []);
const anyBought = () => Object.keys(S.bought).some((k) => material(k)?.type === S.type && boughtOf(material(k)).length);

// ---------- material picker + settings --------------------------------------------------------

function drawPick() {
  document.querySelectorAll('#pick .seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === S.type)));
  const m = def();
  const chip = (x, txt) => `<button type="button" class="chip${txt ? ' txt' : ''}" data-mat="${x.key}" aria-pressed="${x.key === m.key}">${esc(x.short)}</button>`;
  let html;
  if (S.type === 'wood') {
    html = `<span class="lbl">Lumber</span><div class="chips">${WOOD.filter((x) => x.kind === 'stick').map((x) => chip(x)).join('')}</div>
      <span class="lbl">Sheet goods</span><div class="chips">${WOOD.filter((x) => x.kind === 'sheet').map((x) => chip(x, true)).join('')}</div>
      <p class="actual">${esc(m.label)} is actually ${esc(m.actual)} in.</p>`;
  } else {
    html = `<span class="lbl">Shape</span><div class="chips">${SHAPES.map(([k, l]) => `<button type="button" class="chip txt" data-shape="${k}" aria-pressed="${k === m.group}">${l}</button>`).join('')}</div>
      <span class="lbl">Size</span><div class="chips">${METAL.filter((x) => x.group === m.group).map((x) => chip(x, true)).join('')}</div>
      <p class="actual">${esc(m.actual)} in · about ${m.lbft} lb per foot</p>`;
  }
  $('matBox').innerHTML = html;
  const mixed = new Set(cuts().map((c) => c.mat)).size > 1;
  $('setFor').hidden = !mixed;
  $('setFor').textContent = `New cuts get ${m.label}. The settings below are for ${m.label}; tap another size to change its own.`;

  const unit = m.kind === 'sheet' ? 'sheet' : S.type === 'wood' ? 'board' : 'stick';
  const kerfSel = `<label class="opt"><span class="lbl">Blade (kerf)</span><select class="sel" id="kerf">${KERFS[S.type].map(([v, l]) => `<option value="${v}"${v === kerfOf() ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
  if (m.kind === 'sheet') {
    $('stockBox').innerHTML = `<div class="opt"><span class="lbl">Sheet</span><p class="actual" style="min-height:46px;display:flex;align-items:center">4 × 8 ft (48 × 96 in)</p></div>${kerfSel}
      <label class="opt"><span class="lbl">Price per sheet (optional)</span><input class="inp m" id="price" inputmode="decimal" autocomplete="off" placeholder="$" value="${esc(S.price[m.key] || '')}"></label>
      <label class="check"><input type="checkbox" id="grain"${S.grain ? ' checked' : ''}><span>Grain runs the long way<small>Don't turn parts sideways</small></span></label>`;
  } else {
    const auto = autoLen(m);
    const st = auto ? 0 : +S.stock[m.key], other = !auto && !m.stocks.includes(st);
    const allow = allowed(m);
    $('stockBox').innerHTML = `<label class="opt"><span class="lbl">${unit[0].toUpperCase() + unit.slice(1)} length</span><select class="sel" id="stock"><option value="auto"${auto ? ' selected' : ''}>Best mix for my cuts</option>${m.stocks.map((v) => `<option value="${v}"${v === st ? ' selected' : ''}>All ${fmtStock(v)}</option>`).join('')}<option value="other"${other ? ' selected' : ''}>Other…</option></select>
        <input class="inp m" id="stockOther" placeholder="e.g. 7 ft or 84" autocomplete="off" value="${other ? esc(fmtFtIn(st)) : ''}"${other ? '' : ' hidden'} aria-label="Other length"></label>${kerfSel}
      <label class="opt"><span class="lbl">Price per foot (optional)</span><input class="inp m" id="ppf" inputmode="decimal" autocomplete="off" placeholder="$" value="${esc(S.ppf[m.key] || '')}"></label>
      ${auto ? `<div class="opt" style="grid-column:1/-1"><span class="lbl">Lengths you can buy</span><div class="lens" role="group" aria-label="Lengths you can buy">${m.stocks.map((v) => `<button type="button" class="chip" data-len="${v}" aria-pressed="${allow.includes(v)}">${fmtStock(v)}</button>`).join('')}</div><p class="note">Untick a length your store doesn't have or that won't fit in your truck.</p></div>` : ''}`;
  }
  wireStock();
}

function wireStock() {
  const m = def();
  $('kerf').onchange = (e) => { S.kerf[S.type] = +e.target.value; save(); render(); };
  if ($('price')) $('price').oninput = (e) => { S.price[m.key] = e.target.value.trim(); save(); render(); };
  if ($('ppf')) $('ppf').oninput = (e) => { S.ppf[m.key] = e.target.value.trim(); save(); render(); };
  if ($('grain')) $('grain').onchange = (e) => { S.grain = e.target.checked; save(); render(); };
  document.querySelectorAll('#stockBox [data-len]').forEach((b) => {
    b.onclick = () => {
      const v = +b.dataset.len;
      let a = allowed(m).slice();
      a = a.includes(v) ? a.filter((x) => x !== v) : [...a, v];
      if (!a.length) return; // keep at least one
      S.allow[m.key] = a.sort((x, y) => x - y); save(); drawPick(); render();
      document.querySelector(`#stockBox [data-len="${v}"]`)?.focus();
    };
  });
  const sel = $('stock'), oth = $('stockOther');
  if (!sel) return;
  sel.onchange = () => {
    if (sel.value === 'other') { oth.hidden = false; oth.focus(); return; }
    S.stock[m.key] = sel.value === 'auto' ? 'auto' : +sel.value; save(); drawPick(); render();
    $('stock').focus();
  };
  oth.oninput = () => {
    const v = parseLen(oth.value);
    oth.classList.toggle('bad', !!oth.value.trim() && !(v > 0));
    if (v > 0) { S.stock[m.key] = v; save(); render(); }
  };
}

$('pick').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || t.closest('#stockBox')) return;
  if (t.dataset.type && t.dataset.type !== S.type) { S.type = t.dataset.type; save(); drawAll(); return; }
  let key = t.dataset.mat;
  if (t.dataset.shape) {
    if (def().group === t.dataset.shape) return;
    key = METAL.find((x) => x.group === t.dataset.shape)?.key;
  }
  if (!key) return;
  // one size so far: switch every cut to the new size (the old one-size behavior);
  // a mix of sizes: only new cuts get it
  const l = cuts();
  const oneSize = new Set(l.map((c) => c.mat)).size === 1;
  if (oneSize) for (const c of l) c.mat = key;
  S[S.type] = key; save(); drawAll();
});

// ---------- cuts ------------------------------------------------------------------------------

const ANGLES = [['', 'Square ends'], ['l', '45° one end'], ['b', '45° both ends']];

function matOptions(sel) {
  if (S.type === 'wood') {
    const o = (x) => `<option value="${x.key}"${x.key === sel ? ' selected' : ''}>${esc(x.short)}</option>`;
    return `<optgroup label="Lumber">${WOOD.filter((x) => x.kind === 'stick').map(o).join('')}</optgroup><optgroup label="Sheet goods">${WOOD.filter((x) => x.kind === 'sheet').map(o).join('')}</optgroup>`;
  }
  return SHAPES.map(([k, l]) => `<optgroup label="${l}">${METAL.filter((x) => x.group === k).map((x) => `<option value="${x.key}"${x.key === sel ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</optgroup>`).join('');
}

function rowHtml(c, i) {
  const m = material(c.mat), n = i + 1, sheet = m.kind === 'sheet', metal = S.type === 'metal';
  const inp = (f, label, ph, mode = 'decimal') => `<label class="f"><span>${label}</span><input class="inp n" data-f="${f}" aria-label="${label}, cut ${n}" inputmode="${mode}" autocomplete="off" placeholder="${ph}" value="${esc(c[f])}"></label>`;
  const l2 = sheet
    ? `<div class="l2 sheet">${inp('qty', 'Qty', '1', 'numeric')}${inp('w', 'Width', 'in')}${inp('h', 'Length', 'in')}</div>`
    : `<div class="l2${metal ? ' metal' : ''}">${inp('qty', 'Qty', '1', 'numeric')}${inp('len', 'Length', 'in')}${metal ? `<label class="f"><span>Ends</span><select class="sel" data-f="angle" aria-label="Ends, cut ${n}">${ANGLES.map(([v, l]) => `<option value="${v}"${v === c.angle ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}</div>`;
  return `<div class="cut" data-id="${c.id}">
    <div class="l1">
      <input class="inp" data-f="label" aria-label="What cut ${n} is for" maxlength="60" autocomplete="off" placeholder="${sheet ? 'e.g. Shelf' : metal ? 'e.g. Legs' : 'e.g. Top rails'}" value="${esc(c.label)}">
      <select class="sel matsel" data-f="mat" aria-label="Size, cut ${n}">${matOptions(c.mat)}</select>
      <button type="button" class="rm" data-rm="${c.id}" aria-label="Remove cut ${n}">×</button>
    </div>
    ${l2}
  </div>`;
}

function drawCuts() {
  $('cuts').innerHTML = cuts().map(rowHtml).join('');
  markBad();
}

function markBad() {
  document.querySelectorAll('#cuts .cut').forEach((row) => {
    const c = cuts().find((x) => x.id === row.dataset.id);
    if (!c) return;
    row.querySelectorAll('input[data-f]').forEach((inp) => {
      const f = inp.dataset.f, v = c[f];
      let bad = false;
      if (f === 'qty') bad = String(v).trim() !== '' && !(qtyOf(v) > 0);
      if (f === 'len' || f === 'w' || f === 'h') bad = String(v).trim() !== '' && !(parseLen(v) > 0);
      inp.classList.toggle('bad', bad);
    });
  });
}

const rowOf = (el) => { const row = el.closest('.cut'); return row ? cuts().find((x) => x.id === row.dataset.id) : null; };
$('cuts').addEventListener('input', (e) => {
  const f = e.target.dataset.f, c = rowOf(e.target);
  if (!f || !c || f === 'mat' || f === 'angle') return;
  c[f] = e.target.value; msg = ''; save(); markBad(); render();
});
$('cuts').addEventListener('change', (e) => {
  const f = e.target.dataset.f, c = rowOf(e.target);
  if (!c) return;
  if (f === 'angle') { c.angle = e.target.value; save(); render(); }
  if (f === 'mat') {
    const was = material(c.mat).kind;
    c.mat = e.target.value; save();
    if (material(c.mat).kind !== was) {
      // stick <-> sheet: the row's fields change
      const row = e.target.closest('.cut');
      row.outerHTML = rowHtml(c, cuts().indexOf(c));
      document.querySelector(`.cut[data-id="${c.id}"] [data-f="mat"]`)?.focus();
    }
    drawPick(); render();
  }
});
$('cuts').addEventListener('click', (e) => {
  const id = e.target.closest('[data-rm]')?.dataset.rm;
  if (!id) return;
  S.cuts[S.type] = cuts().filter((c) => c.id !== id);
  save(); drawCuts(); drawPick(); render();
});
$('cuts').addEventListener('keydown', (e) => {
  // Enter in the last cut adds a cut
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
  const rows = [...document.querySelectorAll('#cuts .cut')];
  if (e.target.closest('.cut') === rows[rows.length - 1]) { e.preventDefault(); $('addCut').click(); }
});
$('addCut').onclick = () => {
  // a new cut gets the size of the last one (or the picked size)
  const l = cuts();
  l.push(blankCut(l.length ? l[l.length - 1].mat : def().key)); save(); drawCuts();
  const rows = document.querySelectorAll('#cuts .cut');
  rows[rows.length - 1]?.querySelector('input').focus();
};
$('clearCuts').onclick = () => { S.cuts[S.type] = [blankCut(def().key)]; msg = ''; save(); drawCuts(); drawPick(); render(); };
$('useScrap').onchange = (e) => { S.useScrap = e.target.checked; save(); render(); };

/** The typed cuts that can be laid out, grouped by size in the order they first appear. */
function groups() {
  const g = new Map();
  cuts().forEach((c, gi) => {
    const m = material(c.mat), qty = qtyOf(c.qty);
    if (!m || !(qty > 0)) return;
    let p = null;
    if (m.kind === 'sheet') {
      const w = parseLen(c.w), h = parseLen(c.h);
      if (w > 0 && h > 0) p = { w, h, qty, label: c.label.trim(), angle: '', gi };
    } else {
      const len = parseLen(c.len);
      if (len > 0) p = { len, qty, label: c.label.trim(), angle: c.angle || '', gi };
    }
    if (!p) return;
    if (!g.has(m.key)) g.set(m.key, { m, ps: [] });
    g.get(m.key).ps.push(p);
  });
  return [...g.values()];
}

// ---------- the answer ------------------------------------------------------------------------

let last = null; // {groups: [{m, ps, r, kind, stock?, auto, buy, have}], kerf}

const COL = (type, gi) => `var(--${type === 'wood' ? 'wood' : 'steel'}${(gi % 6) + 1})`;
const pieceName = (p) => p.label || `Cut ${p.gi + 1}`;
const angleTxt = (a) => (a === 'b' ? ' 45°/45°' : a === 'l' ? ' 45°' : '');

function layout(g, kerf) {
  const { m, ps } = g;
  const scrap = S.useScrap ? dropsFor(m) : [];
  if (m.kind === 'sheet') {
    const have = boughtOf(m).reduce((n, b) => n + b.n, 0);
    const owned = [...(have ? [{ id: 'b:sheet', w: m.w, h: m.h, qty: have, src: 'bought' }] : []), ...scrap.map((d) => ({ id: d.id, w: d.w, h: d.h, qty: d.qty }))];
    const r = packSheets({ pieces: ps, sheet: { w: m.w, h: m.h }, kerf, grain: S.grain, drops: owned });
    return { ...g, kind: 'sheet', r, buy: r.newCount ? [{ n: r.newCount }] : [], have: have ? [{ n: have }] : [] };
  }
  const have = boughtOf(m);
  const owned = [...have.map((b) => ({ id: 'b:' + b.len, len: b.len, qty: b.n, src: 'bought' })), ...scrap.map((d) => ({ id: d.id, len: d.len, qty: d.qty }))];
  if (autoLen(m)) {
    const r = bestSticks({ pieces: ps, stocks: allowed(m), kerf, drops: owned, keep: S.keep });
    return { ...g, kind: 'stick', auto: true, r, buy: r.buy, have };
  }
  const stock = +S.stock[m.key];
  const r = packSticks({ pieces: ps, stock, kerf, drops: owned, stocks: m.stocks, keep: S.keep });
  return { ...g, kind: 'stick', auto: false, stock, r, buy: r.newCount ? [{ len: stock, n: r.newCount }] : [], have };
}

const buyLine = (m, b) => (m.kind === 'sheet' ? `${b.n} × ${m.label}` : `${b.n} × ${m.label} @ ${fmtStock(b.len)}`);
const unitOf = (m) => (m.kind === 'sheet' ? 'sheet' : m.type === 'wood' ? 'board' : 'stick');

function stickHtml(s, i, g) {
  const unit = unitOf(g.m);
  const title = s.src === 'drop' ? `From your scrap pile · ${fmtIn(s.len)}` : s.src === 'bought' ? `Your ${unit} · ${fmtStock(s.len)}` : `${unit[0].toUpperCase() + unit.slice(1)} ${i + 1} · ${fmtStock(s.len)}`;
  const end = s.left < 1 / 32 ? '<span>no scrap</span>' : s.keep ? `<span class="keepit">keep ${fmtIn(s.left)}</span>` : `<span>scrap ${fmtIn(s.left)}</span>`;
  const parts = s.cuts.map((c) => {
    const p = g.ps[c.pi], pct = (c.len / s.len) * 100, name = pieceName(p);
    const cls = c.angle === 'b' ? ' m45b' : c.angle === 'l' ? ' m45l' : '';
    const txt = pct > 24 ? `${fmtIn(c.len, { mark: false })} · ${esc(name)}` : fmtIn(c.len, { mark: false });
    return `<div class="p${cls}" style="width:${pct}%;background:${COL(S.type, p.gi)}" title="${esc(name)}: ${fmtIn(c.len)}">${txt}</div>`;
  }).join('');
  const rest = s.left >= 1 / 32 ? (s.keep ? `<div class="k" style="flex:1">${(s.left / s.len) > 0.22 ? 'keep' : ''}</div>` : '<div class="s" style="flex:1"></div>') : '';
  const list = s.cuts.map((c) => `<li>${fmtIn(c.len)} ${esc(pieceName(g.ps[c.pi]))}${angleTxt(c.angle)}</li>`).join('');
  return `<div class="stick"><div class="top"><span>${title}</span>${end}</div><div class="bar" role="img" aria-label="${esc(title)}: ${s.cuts.map((c) => fmtIn(c.len)).join(', ')}">${parts}${rest}</div><ul class="cutlist">${list}</ul></div>`;
}

function sheetHtml(s, i, g) {
  const title = s.src === 'drop' ? `From your scrap pile · ${fmtIn(s.w, { mark: false })} × ${fmtIn(s.h)}` : s.src === 'bought' ? 'Your sheet' : `Sheet ${i + 1}`;
  const fs = Math.max(2.4, Math.min(4.2, s.w / 12));
  const rects = s.parts.map((p) => {
    const pc = g.ps[p.pi], name = pieceName(pc);
    const big = p.w > fs * 5 && p.h > fs * 2.6;
    return `<g><title>${esc(name)}: ${fmtIn(p.w, { mark: false })} × ${fmtIn(p.h)}${p.turned ? ' (turned)' : ''}</title><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" style="fill:${COL(S.type, pc.gi)}" stroke="rgba(0,0,0,.35)" stroke-width=".3"></rect>${big ? `<text x="${p.x + p.w / 2}" y="${p.y + p.h / 2}" font-size="${fs}" text-anchor="middle" dominant-baseline="middle" style="fill:var(--part-ink);font-family:var(--f-mono);font-weight:700">${fmtIn(p.w, { mark: false })}×${fmtIn(p.h, { mark: false })}</text>` : ''}</g>`;
  }).join('');
  const keep = s.free && s.free.w >= S.keep && s.free.h >= S.keep ? ` · keep ${fmtIn(s.free.w, { mark: false })} × ${fmtIn(s.free.h)}` : '';
  return `<div class="sheetbox"><div>${title}</div><svg viewBox="0 0 ${s.w} ${s.h}" role="img" aria-label="${esc(title)}: ${s.parts.length} parts">${rects}</svg><span>${Math.round((s.usedArea / (s.w * s.h)) * 100)}% used${keep}</span></div>`;
}

function groupHtml(g) {
  const { m, r } = g;
  const unit = unitOf(m);
  let how;
  if (m.kind === 'sheet') how = '4 × 8 sheets';
  else if (g.auto) { const a = allowed(m); how = a.length > 1 ? `best mix of ${fmtStock(a[0]).replace(' ft', '')}–${fmtStock(a[a.length - 1])}` : `${fmtStock(a[0])} ${unit}s`; }
  else how = `${fmtStock(g.stock)} ${unit}s`;
  const items = m.kind === 'sheet' ? r.sheets : r.sticks;
  const nNew = (x) => items.filter((y) => y.src === 'new').indexOf(x);
  let warn = '';
  if (m.kind === 'sheet' && r.tooBig.length) warn = `<p class="warnbox">Too big for a 4 × 8 sheet${S.grain ? ' with the grain the long way' : ''}: ${[...new Set(r.tooBig.map((c) => c.pi))].map((pi) => `${esc(pieceName(g.ps[pi]))} (${fmtIn(g.ps[pi].w, { mark: false })} × ${fmtIn(g.ps[pi].h)})`).join(', ')}.</p>`;
  if (m.kind === 'stick' && r.tooLong.length) {
    const longest = g.auto ? Math.max(...allowed(m)) : g.stock;
    warn = `<p class="warnbox">Longer than a ${fmtStock(longest)} ${unit}: ${[...new Set(r.tooLong.map((c) => c.pi))].map((pi) => `${esc(pieceName(g.ps[pi]))} (${fmtIn(g.ps[pi].len)})`).join(', ')}. ${g.auto ? 'Tick a longer length above' : `Pick a longer ${unit}`}.</p>`;
  }
  const alt = !g.auto && r.alt ? `<p class="alt">Shorter ${unit}s work too: <b>${r.alt.map((a) => `${a.n} × ${fmtStock(a.len)}`).join(' + ')}</b> instead of ${r.newCount} × ${fmtStock(g.stock)}.</p>` : '';
  const body = m.kind === 'sheet'
    ? `<div class="sheets">${r.sheets.map((s) => sheetHtml(s, nNew(s), g)).join('')}</div>`
    : `<div class="sticks">${r.sticks.map((s) => stickHtml(s, nNew(s), g)).join('')}</div>`;
  return `<section class="group" aria-label="${esc(m.label)}"><h3>${esc(m.label)} <span>${how}${m.kind === 'stick' && r.scrap > 0 ? ` · scrap ${fmtFtIn(r.scrap)}` : ''}</span></h3>${warn}${alt}${body}</section>`;
}

function render() {
  const out = $('result');
  const d = def();
  const scrapMats = [...new Set(cuts().map((c) => c.mat))].map(material).filter((m) => m && dropsFor(m).length);
  const nScrap = scrapMats.reduce((n, m) => n + dropsFor(m).reduce((t, x) => t + x.qty, 0), 0);
  $('useScrapRow').hidden = !nScrap;
  $('useScrap').checked = S.useScrap;
  $('useScrapSub').textContent = nScrap ? `${nScrap} piece${nScrap === 1 ? '' : 's'} on it for these sizes` : '';
  $('cutHint').textContent = 'inches · 34 1/2, 2\' 10", 900mm all work';
  const gs = groups();
  if (!gs.length) {
    last = null;
    out.innerHTML = `<h2>Your cut list</h2><p class="miss">Type a cut above (size, how many and how long) to see what to buy.</p>${anyBought() ? clearBoughtHtml() : ''}`;
    wireResult();
    drawSave();
    return;
  }
  const kerf = kerfOf();
  const L = gs.map((g) => layout(g, kerf));
  last = { groups: L, kerf };

  // shopping list + what you already have
  const buys = L.flatMap((g) => g.buy.map((b) => ({ g, b })));
  const haves = L.flatMap((g) => g.have.map((b) => ({ g, b })));
  let cost = 0, costAll = true;
  for (const { g, b } of buys) {
    if (g.kind === 'sheet') { const p = num(S.price[g.m.key]); if (p > 0) cost += p * b.n; else costAll = false; } else { const p = num(S.ppf[g.m.key]); if (p > 0) cost += (p * b.len * b.n) / 12; else costAll = false; }
  }
  const nCuts = L.reduce((n, g) => n + g.ps.reduce((t, p) => t + p.qty, 0), 0);
  const scrapIn = L.filter((g) => g.kind === 'stick').reduce((t, g) => t + g.r.scrap, 0);
  const lb = L.filter((g) => g.kind === 'stick').reduce((t, g) => t + weightLb(g.m, g.r.cutLen), 0);
  const keepN = L.filter((g) => g.kind === 'stick').reduce((t, g) => t + g.r.offcuts.length, 0);
  const fromScrap = L.reduce((t, g) => t + Object.entries(g.r.dropsUsed).filter(([k]) => !k.startsWith('b:')).reduce((a, [, v]) => a + v, 0), 0);
  const buyBox = `<div class="buy"><span class="lbl">${haves.length ? 'Still to buy' : 'Buy'}</span>
      ${buys.length ? `<ul class="buyl">${buys.map(({ g, b }) => `<li>${esc(buyLine(g.m, b))}</li>`).join('')}</ul>` : `<span class="big">${haves.length ? 'Nothing more' : 'Nothing new'}</span><span>${haves.length ? 'Your boards cover every cut.' : 'It all comes out of your scrap pile.'}</span>`}
      <div class="stats"><div><b>${nCuts}</b><span>cuts</span></div>${L.some((g) => g.kind === 'stick') ? `<div><b>${fmtFtIn(scrapIn)}</b><span>scrap</span></div>` : ''}${keepN ? `<div><b>${keepN}</b><span>offcut${keepN === 1 ? '' : 's'} to keep</span></div>` : ''}${fromScrap ? `<div><b>${fromScrap}</b><span>from scrap</span></div>` : ''}${lb ? `<div><b>${Math.round(lb)} lb</b><span>of parts</span></div>` : ''}${cost > 0 ? `<div><b>${costAll ? '' : '≥ '}${money(cost)}</b><span>cost</span></div>` : ''}</div></div>
    ${haves.length ? `<p class="have">You have: <b>${haves.map(({ g, b }) => esc(buyLine(g.m, b))).join(' · ')}</b></p>` : ''}`;

  const legend = `<div class="legend">${L.flatMap((g) => g.ps).sort((a, b) => a.gi - b.gi).map((p) => `<span><i style="background:${COL(S.type, p.gi)}"></i>${esc(pieceName(p))} ×${p.qty}</span>`).join('')}</div>`;
  const pileChange = L.some((g) => (g.kind === 'stick' && g.r.offcuts.length) || Object.keys(g.r.dropsUsed).length);
  out.innerHTML = `<h2>Your cut list</h2>${buyBox}
    <div class="btnrow noprint">
      ${buys.length ? '<button type="button" class="btn solid" id="bought">I bought these</button>' : ''}
      ${haves.length ? '<button type="button" class="btn quiet" id="clearBought">Clear my boards</button>' : ''}
    </div>
    ${L.map(groupHtml).join('')}${legend}
    <p class="note">${KERFS[S.type].find(([v]) => v === kerf)?.[1] || ''} · offcuts ${fmtIn(S.keep)} and longer are worth keeping</p>
    <div class="btnrow noprint">
      <button type="button" class="btn solid" id="toProject">Save to a Home Project</button>
      <button type="button" class="btn" id="printIt">Print for the shop</button>
      <button type="button" class="btn" id="copyIt">Copy as text</button>
      ${pileChange ? '<button type="button" class="btn quiet" id="toPile">I made the cuts: update my scrap pile</button>' : ''}
    </div>
    ${msg ? `<p class="okmsg noprint" id="resMsg">${esc(msg)}</p>` : ''}`;
  wireResult();
  drawSave();
}

const clearBoughtHtml = () => '<div class="btnrow noprint"><button type="button" class="btn quiet" id="clearBought">Clear my boards</button></div>';

function wireResult() {
  if ($('printIt')) $('printIt').onclick = () => window.print();
  if ($('copyIt')) $('copyIt').onclick = copyText;
  if ($('toProject')) $('toProject').onclick = openSave;
  if ($('toPile')) $('toPile').onclick = madeTheCuts;
  if ($('bought')) $('bought').onclick = boughtThese;
  if ($('clearBought')) $('clearBought').onclick = () => {
    for (const k of Object.keys(S.bought)) if (material(k)?.type === S.type) delete S.bought[k];
    msg = ''; save(); render();
  };
}

/** Keep what's on the shopping list as boards you have; the cut list then uses them. */
function boughtThese() {
  if (!last) return;
  for (const g of last.groups) {
    if (!g.buy.length) continue;
    const have = boughtOf(g.m).map((b) => ({ ...b }));
    for (const b of g.buy) {
      if (g.kind === 'sheet') { if (have[0]) have[0].n += b.n; else have.push({ n: b.n }); continue; }
      const same = have.find((x) => x.len === b.len);
      if (same) same.n += b.n; else have.push({ len: b.len, n: b.n });
    }
    S.bought[g.m.key] = have.sort((a, b) => (b.len || 0) - (a.len || 0));
  }
  msg = 'Got it. The cut list below is laid out on the boards you bought, and it stays here until you clear it.';
  save(); render();
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/** The answer as plain text (copy, share, the Home Projects task's notes). */
function asText() {
  if (!last) return '';
  const L = ['Cut list'];
  const buys = last.groups.flatMap((g) => g.buy.map((b) => buyLine(g.m, b)));
  const haves = last.groups.flatMap((g) => g.have.map((b) => buyLine(g.m, b)));
  if (haves.length) L.push(`Have: ${haves.join(', ')}`);
  L.push(buys.length ? `Buy: ${buys.join(', ')}` : 'Nothing to buy');
  for (const g of last.groups) {
    const { m, r } = g;
    L.push('', `${m.label}:`);
    if (g.kind === 'sheet') {
      let n = 0;
      for (const s of r.sheets) {
        L.push(s.src === 'drop' ? `  From scrap (${fmtIn(s.w, { mark: false })} × ${fmtIn(s.h)}):` : s.src === 'bought' ? '  Your sheet:' : `  Sheet ${++n}:`);
        for (const p of s.parts) L.push(`    ${fmtIn(p.w, { mark: false })} × ${fmtIn(p.h)}  ${pieceName(g.ps[p.pi])}${p.turned ? ' (turned)' : ''}`);
      }
    } else {
      const unit = unitOf(m);
      let n = 0;
      for (const s of r.sticks) {
        const head = s.src === 'drop' ? `From scrap (${fmtIn(s.len)})` : s.src === 'bought' ? `Your ${unit} (${fmtStock(s.len)})` : `${unit[0].toUpperCase() + unit.slice(1)} ${++n} (${fmtStock(s.len)})`;
        L.push(`  ${head}: ${s.cuts.map((c) => `${fmtIn(c.len)} ${pieceName(g.ps[c.pi])}${angleTxt(c.angle)}`).join(', ')}${s.left >= 1 / 32 ? ` · ${s.keep ? 'keep' : 'scrap'} ${fmtIn(s.left)}` : ''}`);
      }
    }
  }
  L.push('', `Blade: ${fmtIn(last.kerf)} · garageterminal.com/apps/cut-list`);
  return L.join('\n');
}

async function copyText() {
  const t = asText(), b = $('copyIt');
  try {
    if (navigator.share && matchMedia('(pointer:coarse)').matches) { await navigator.share({ title: 'Cut list', text: t }); return; }
    await navigator.clipboard.writeText(t);
    b.textContent = 'Copied';
  } catch { b.textContent = 'Couldn\'t copy'; }
  setTimeout(() => { if ($('copyIt')) $('copyIt').textContent = 'Copy as text'; }, 1800);
}

/** After cutting: offcuts onto the scrap pile; the scrap and boards you used come off. */
async function applyCuts(L) {
  let added = [], usedScrap = 0;
  for (const g of L) {
    for (const [id, n] of Object.entries(g.r.dropsUsed)) {
      if (id.startsWith('b:')) {
        const have = boughtOf(g.m);
        const b = g.kind === 'sheet' ? have[0] : have.find((x) => 'b:' + x.len === id);
        if (b) b.n = Math.max(0, b.n - n);
        S.bought[g.m.key] = have.filter((x) => x.n > 0);
        if (!S.bought[g.m.key].length) delete S.bought[g.m.key];
      } else { await takeDrop(id, n); usedScrap += n; }
    }
    if (g.kind === 'stick') for (const len of g.r.offcuts) { await addDrop(g.m.key, { len }); added.push(`${g.m.short} ${fmtIn(len)}`); }
  }
  save();
  return { added, usedScrap };
}

async function madeTheCuts() {
  if (!last) return;
  try {
    const { added, usedScrap } = await applyCuts(last.groups);
    msg = [added.length ? `Added ${added.join(', ')} to your scrap pile` : '', usedScrap ? `took off the ${usedScrap} scrap piece${usedScrap === 1 ? '' : 's'} you used` : ''].filter(Boolean).join(' and ');
    msg = (msg ? msg[0].toUpperCase() + msg.slice(1) + '.' : 'Done.') + ' Tap Clear under the cuts to start the next job.';
  } catch (err) {
    msg = `Couldn't update the scrap pile (${err.code || err.message}).`;
  }
  drawPile(); render();
}

// ---------- scrap pile card ---------------------------------------------------------------------

const PS = { mat: '', msg: '', err: '' };
function drawPile() {
  const box = $('pileCard');
  if (!PS.mat || !material(PS.mat)) PS.mat = def().key;
  const am = material(PS.mat);
  const group = (type, title) => {
    const l = drops.filter((d) => material(d.mat)?.type === type).sort((a, b) => MATERIALS.indexOf(material(a.mat)) - MATERIALS.indexOf(material(b.mat)) || (b.len || b.w * b.h) - (a.len || a.w * a.h));
    return l.length ? `<span class="lbl">${title}</span><div class="pile">${l.map((d) => `<div class="drop"><b>${esc(material(d.mat).short)}</b><span>${dropSize(d)}${d.qty > 1 ? ` <small>× ${d.qty}</small>` : ''}</span><button type="button" class="rm" data-drop="${d.id}" aria-label="Take one ${esc(material(d.mat).short)} ${esc(dropSize(d))} off the pile">×</button></div>`).join('')}</div>` : '';
  };
  const opt = (x) => `<option value="${x.key}"${x.key === PS.mat ? ' selected' : ''}>${esc(x.label)}</option>`;
  const sizeIn = am.kind === 'sheet'
    ? '<input class="inp m" id="pW" aria-label="Width" placeholder="W" inputmode="decimal" autocomplete="off"><input class="inp m" id="pH" aria-label="Length" placeholder="L" inputmode="decimal" autocomplete="off">'
    : '<input class="inp m" id="pLen" aria-label="Length" placeholder="Length" inputmode="decimal" autocomplete="off">';
  box.innerHTML = `<h2>Scrap pile</h2>
    <p class="note">Offcuts worth keeping. Turn on "Use my scrap pile first" and cuts come out of these before new stock. ${user ? 'Saved with your account.' : 'Kept on this device; sign in to keep it with your account.'}</p>
    ${drops.length ? group('wood', 'Wood') + group('metal', 'Metal') : '<p class="miss">Nothing on it yet. After a job, "I made the cuts" adds the offcuts here, or add a piece below.</p>'}
    <form id="pileForm" class="opt" novalidate>
      <span class="lbl">Add a piece</span>
      <div class="addrow${am.kind === 'sheet' ? ' sheet' : ''}">
        <select class="sel" id="pMat" aria-label="Material"><optgroup label="Wood">${WOOD.map(opt).join('')}</optgroup><optgroup label="Metal">${METAL.map(opt).join('')}</optgroup></select>
        ${sizeIn}
        <input class="inp m" id="pQty" aria-label="How many" value="1" inputmode="numeric" autocomplete="off">
      </div>
      ${PS.err ? `<p class="errmsg">${esc(PS.err)}</p>` : ''}${PS.msg ? `<p class="okmsg">${esc(PS.msg)}</p>` : ''}
      <div class="btnrow"><button type="submit" class="btn solid">Add to scrap pile</button>
      <label class="check" style="font-size:.92rem">Keep offcuts at least <input class="inp m" id="keep" style="width:72px;min-height:40px" inputmode="decimal" value="${esc(fmtIn(S.keep, { mark: false }))}" aria-label="Shortest offcut worth keeping, inches"> in</label></div>
    </form>`;
  box.querySelectorAll('[data-drop]').forEach((b) => { b.onclick = async () => { try { await takeDrop(b.dataset.drop); } catch (err) { PS.err = `Couldn't change it (${err.code || err.message}).`; } drawPile(); render(); }; });
  $('pMat').onchange = (e) => { PS.mat = e.target.value; PS.err = ''; PS.msg = ''; drawPile(); $('pMat').focus(); };
  $('keep').onchange = (e) => { const v = parseLen(e.target.value); if (v > 0) { S.keep = v; save(); render(); } e.target.value = fmtIn(S.keep, { mark: false }); };
  $('pileForm').onsubmit = async (e) => {
    e.preventDefault();
    const q = qtyOf($('pQty').value);
    let size;
    if (am.kind === 'sheet') { const w = parseLen($('pW').value), h = parseLen($('pH').value); if (w > 0 && h > 0) size = { w, h }; } else { const len = parseLen($('pLen').value); if (len > 0) size = { len }; }
    if (!size || !(q > 0)) { PS.err = am.kind === 'sheet' ? 'Type the width and length, in inches.' : 'Type the length, like 31 or 2\' 7".'; PS.msg = ''; drawPile(); return; }
    try { await addDrop(am.key, size, q); PS.err = ''; PS.msg = `Added ${q > 1 ? q + ' × ' : ''}${am.short} ${size.len ? fmtIn(size.len) : `${fmtIn(size.w, { mark: false })} × ${fmtIn(size.h)}`}.`; } catch (err) { PS.err = `Couldn't add it (${err.code || err.message}).`; }
    drawPile(); render();
    (am.kind === 'sheet' ? $('pW') : $('pLen'))?.focus();
  };
}

// ---------- save to a Home Project ------------------------------------------------------------

const SV = { open: false, busy: false, err: '', msg: '', projects: null, pick: '', name: '', newName: '', shop: true, pile: false };

async function openSave() {
  if (!user) { signIn('Sign in to save this cut list to one of your Home Projects.'); return; }
  SV.open = true; SV.msg = ''; SV.err = '';
  if (!SV.name) SV.name = 'Cut list';
  drawSave();
  $('saveCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!SV.projects) {
    try {
      const snap = await getDocs(collection(db, 'homeprojects', user, 'projects'));
      SV.projects = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => (p.kind === 'project' || p.kind === 'room') && !p.example)
        .sort((a, b) => (a.kind === b.kind ? String(a.name || '').localeCompare(String(b.name || '')) : a.kind === 'project' ? -1 : 1));
      if (!SV.pick) SV.pick = SV.projects[0]?.id || 'new';
    } catch (err) { SV.err = `Couldn't load your projects (${err.code || err.message}).`; SV.projects = []; SV.pick = 'new'; }
    drawSave();
  }
  setTimeout(() => $('svName')?.focus(), 50);
}

function drawSave() {
  const box = $('saveCard');
  if (!SV.open || !user) { box.hidden = true; return; }
  box.hidden = false;
  if (!last) { box.innerHTML = '<h2>Save to a Home Project</h2><p class="miss">Type a cut first.</p>'; return; }
  const L = last.groups;
  const had = document.activeElement?.id;
  const buys = L.flatMap((g) => g.buy.map((b) => buyLine(g.m, b)));
  const pileChange = L.some((g) => (g.kind === 'stick' && g.r.offcuts.length) || Object.keys(g.r.dropsUsed).some((k) => !k.startsWith('b:')));
  const ps = SV.projects;
  const opts = ps === null ? '<option>Loading…</option>'
    : `${ps.filter((p) => p.kind === 'project').length ? `<optgroup label="Projects">${ps.filter((p) => p.kind === 'project').map((p) => `<option value="${esc(p.id)}"${p.id === SV.pick ? ' selected' : ''}>${esc(p.name || 'Untitled project')}</option>`).join('')}</optgroup>` : ''}${ps.filter((p) => p.kind === 'room').length ? `<optgroup label="Rooms">${ps.filter((p) => p.kind === 'room').map((p) => `<option value="${esc(p.id)}"${p.id === SV.pick ? ' selected' : ''}>${esc(p.name || 'Room')}</option>`).join('')}</optgroup>` : ''}<option value="new"${SV.pick === 'new' ? ' selected' : ''}>+ New project…</option>`;
  box.innerHTML = `<h2>Save to a Home Project</h2>
    ${SV.msg ? `<p class="okmsg">${esc(SV.msg)}${SHOP ? '' : ' <a href="/apps/home-projects">Open Home Projects</a>'}</p>` : `
    <form id="svForm" class="opt" novalidate>
      <label class="opt"><span class="lbl">Name this cut job</span><input class="inp" id="svName" maxlength="80" autocomplete="off" value="${esc(SV.name)}"></label>
      <label class="opt"><span class="lbl">Project</span><select class="sel" id="svPick"${ps === null ? ' disabled' : ''}>${opts}</select></label>
      ${SV.pick === 'new' ? `<label class="opt"><span class="lbl">New project name</span><input class="inp" id="svNew" maxlength="80" autocomplete="off" placeholder="e.g. Garage workbench" value="${esc(SV.newName)}"></label>` : ''}
      ${buys.length ? `<label class="check"><input type="checkbox" id="svShop"${SV.shop ? ' checked' : ''}><span>Put what to buy on its shopping list<small>${esc(buys.join(', '))}</small></span></label>` : ''}
      ${pileChange ? `<label class="check"><input type="checkbox" id="svPile"${SV.pile ? ' checked' : ''}><span>I've made the cuts: update my scrap pile too</span></label>` : ''}
      <p class="note">It's added as a task with each board's cuts as a checklist.</p>
      ${SV.err ? `<p class="errmsg">${esc(SV.err)}</p>` : ''}
      <div class="btnrow"><button type="submit" class="btn solid"${SV.busy || ps === null ? ' disabled' : ''}>${SV.busy ? 'Saving…' : 'Save cut job'}</button><button type="button" class="btn quiet" id="svCancel">Cancel</button></div>
    </form>`}`;
  if (SV.msg) return;
  $('svName').oninput = (e) => { SV.name = e.target.value; };
  if ($('svPick')) $('svPick').onchange = (e) => { SV.pick = e.target.value; drawSave(); if (SV.pick === 'new') $('svNew')?.focus(); };
  if ($('svNew')) $('svNew').oninput = (e) => { SV.newName = e.target.value; };
  if ($('svShop')) $('svShop').onchange = (e) => { SV.shop = e.target.checked; };
  if ($('svPile')) $('svPile').onchange = (e) => { SV.pile = e.target.checked; };
  $('svCancel').onclick = () => { SV.open = false; drawSave(); };
  $('svForm').onsubmit = (e) => { e.preventDefault(); saveJob(); };
  if (had && $(had) && had.startsWith('sv')) $(had).focus();
}

/** A link that opens this job in the Cut List again. */
function jobLink() {
  const r16 = (x) => (x ? Math.round(x * 16) / 16 : 0);
  const j = { k: last.kerf, p: cuts().map((c) => [c.label, qtyOf(c.qty) || 1, r16(parseLen(c.len)), r16(parseLen(c.w)), r16(parseLen(c.h)), c.angle || '', c.mat]), st: {} };
  for (const g of last.groups) if (!g.auto && g.stock) j.st[g.m.key] = g.stock;
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(j)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}/apps/cut-list?c=${b64}`;
}

async function saveJob() {
  if (!last || SV.busy) return;
  const L = last.groups;
  const name = SV.name.trim() || 'Cut list';
  if (SV.pick === 'new' && !SV.newName.trim()) { SV.err = 'Give the new project a name.'; drawSave(); return; }
  const todos = [];
  for (const g of L) {
    const { m, r } = g;
    const unit = unitOf(m), U = unit[0].toUpperCase() + unit.slice(1);
    let n = 0;
    for (const s of m.kind === 'sheet' ? r.sheets : r.sticks) {
      const size = m.kind === 'sheet' ? m.short : `${m.short} ${fmtStock(s.len)}`;
      const head = s.src === 'drop' ? `${m.short} from scrap (${m.kind === 'sheet' ? `${fmtIn(s.w, { mark: false })} × ${fmtIn(s.h)}` : fmtIn(s.len)})` : s.src === 'bought' ? `Your ${size}` : `${U} ${++n}, ${size}`;
      const list = m.kind === 'sheet'
        ? s.parts.map((p) => `${fmtIn(p.w, { mark: false })} × ${fmtIn(p.h)} ${pieceName(g.ps[p.pi])}`)
        : s.cuts.map((c) => `${fmtIn(c.len)} ${pieceName(g.ps[c.pi])}${angleTxt(c.angle)}`);
      todos.push({ id: newId(), text: `${head}: ${list.join(', ')}`, done: false });
    }
  }
  const shop = [];
  if (SV.shop) {
    for (const g of L) {
      for (const b of [...g.buy.map((x) => ({ ...x, got: false })), ...g.have.map((x) => ({ ...x, got: true }))]) {
        let price = '';
        if (g.kind === 'sheet') { const p = num(S.price[g.m.key]); if (p > 0) price = p; } else { const p = num(S.ppf[g.m.key]); if (p > 0) price = Math.round(((p * b.len) / 12) * 100) / 100; }
        shop.push({ id: newId(), name: g.kind === 'sheet' ? g.m.label : `${g.m.label} · ${fmtStock(b.len)}`, qty: b.n, price, store: '', got: b.got, url: '' });
      }
    }
  }
  const task = { id: newId(), title: name, status: 'To do', notes: asText(), todos, shop, links: [{ id: newId(), label: 'Open in Cut List', url: jobLink() }], photos: [] };
  SV.busy = true; SV.err = ''; drawSave();
  try {
    let pname;
    if (SV.pick === 'new') {
      const id = newId();
      pname = SV.newName.trim();
      const p = { id, kind: 'project', name: pname, area: '', status: 'Planning', target: '', budget: '', desc: '', notes: '', tasks: [task], links: [], photos: [], createdAt: new Date().toISOString() };
      await setDoc(doc(db, 'homeprojects', user, 'projects', id), p);
      SV.projects.push(p); SV.pick = id;
    } else {
      const ref = doc(db, 'homeprojects', user, 'projects', SV.pick);
      const snap = await getDoc(ref);
      if (!snap.exists()) throw Object.assign(new Error('That project was deleted.'), { code: 'not-found' });
      const tasks = Array.isArray(snap.data().tasks) ? snap.data().tasks : [];
      await updateDoc(ref, { tasks: [...tasks, task] });
      pname = snap.data().name || 'your project';
    }
    if (SV.pile) { await applyCuts(L); drawPile(); }
    SV.busy = false; SV.msg = `Saved "${name}" to ${pname}.`;
    render();
  } catch (err) {
    SV.busy = false; SV.err = `Couldn't save it (${err.code || err.message}). Try again.`;
    drawSave();
  }
}

// ---------- sign-in ---------------------------------------------------------------------------

watchSession(async (s) => {
  if (!s || s.state === 'loading') return;
  const uid = s.user ? s.user.uid : null;
  if (uid === user) return;
  user = uid; SV.projects = null; SV.open = false; SV.msg = '';
  if (!user) { drops = localDrops(); drawPile(); render(); return; }
  try {
    // pieces kept on this device before signing in go to the account
    const local = localDrops();
    for (const d of local) await setDoc(dropRef(d.id), cleanDrop(d));
    if (local.length) try { localStorage.removeItem('gt-cutlist-drops'); } catch { /* fine */ }
    const snap = await getDocs(collection(db, 'cutlist', user, 'drops'));
    drops = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => material(d.mat) && d.qty > 0);
  } catch (err) {
    PS.err = `Couldn't load your scrap pile (${err.code || err.message}).`;
  }
  drawPile(); render();
});

function drawAll() { drawPick(); drawCuts(); render(); drawPile(); }
drawAll();
