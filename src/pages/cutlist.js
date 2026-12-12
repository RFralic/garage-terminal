// Cut List page (apps/cut-list). Free, works signed out.
//
// Pick Wood or Metal and a material, type the cuts (what it's for, how many, how long), and the
// answer shows what to buy and a stick-by-stick (or sheet-by-sheet) layout with the scrap at the
// end. Math in src/cutlist/calc.js. Choices and cuts are remembered on this device (gt-cutlist).
//
// Scrap pile: offcuts worth keeping (at least `keep` inches, 12 by default), used before new
// stock when "Use my scrap pile first" is on. Signed out it's kept on this device
// (gt-cutlist-drops); signed in it's cutlist/{uid}/drops/{id} {mat, len | w+h, qty, at}, and
// pieces from this device are moved to the account the first time.
//
// Save to a Home Project (signed in): adds a task to one of your Home Projects projects or rooms
// (homeprojects/{uid}/projects/{id}, the app's own format): the stick-by-stick cuts as to-dos, the
// stock on its shopping list, the layout in its notes, and an "Open in Cut List" link (?c=...).
import { collection, getDocs, getDoc, doc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { db } from '../lib/firebase.js';
import { watchSession, signIn } from '../lib/session.js';
import {
  WOOD, METAL, SHAPES, MATERIALS, KERFS, material, parseLen, fmtIn, fmtFtIn, fmtStock,
  packSticks, packSheets, weightLb,
} from '../cutlist/calc.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const SHOP = new URLSearchParams(location.search).get('shop') === '1';
const money = (v) => '$' + (Math.round(v * 100) / 100).toFixed(2).replace(/\.00$/, '');
const qtyOf = (v) => { const n = Math.floor(+String(v ?? '').trim()); return n > 0 && n <= 999 ? n : NaN; };

// ---------- state ---------------------------------------------------------------------------

const blankCut = () => ({ id: newId(), label: '', qty: '1', len: '', w: '', h: '', angle: '' });
const S = {
  type: 'wood', wood: '2x4', metal: 'sq2-14', stock: {}, kerf: { wood: 0.125, metal: 0.0625 },
  price: {}, grain: false, useScrap: true, keep: 12, cuts: {},
};
try { Object.assign(S, JSON.parse(localStorage.getItem('gt-cutlist') || '{}')); } catch { /* fine */ }
if (S.type !== 'metal') S.type = 'wood';
if (!WOOD.some((m) => m.key === S.wood)) S.wood = '2x4';
if (!METAL.some((m) => m.key === S.metal)) S.metal = 'sq2-14';
if (!(S.keep >= 0)) S.keep = 12;
const save = () => { try { localStorage.setItem('gt-cutlist', JSON.stringify(S)); } catch { /* fine */ } };

const mat = () => material(S[S.type]);
const listKey = () => S.type + mat().kind; // woodstick, woodsheet, metalstick
const cuts = () => {
  const k = listKey();
  if (!Array.isArray(S.cuts[k]) || !S.cuts[k].length) S.cuts[k] = [blankCut()];
  return S.cuts[k];
};
const stockOf = (m) => {
  const v = +S.stock[m.key];
  return v > 0 ? v : m.stocks[0];
};
const kerfOf = () => (KERFS[S.type].some(([v]) => v === S.kerf[S.type]) ? S.kerf[S.type] : KERFS[S.type][0][0]);

// opened from a saved job's "Open in Cut List" link
try {
  const c = new URLSearchParams(location.search).get('c');
  if (c) {
    const j = JSON.parse(decodeURIComponent(escape(atob(c.replace(/-/g, '+').replace(/_/g, '/')))));
    const m = material(j.m);
    if (m) {
      S.type = m.type; S[m.type] = m.key;
      if (j.s > 0 && m.kind === 'stick') S.stock[m.key] = j.s;
      if (typeof j.k === 'number') S.kerf[m.type] = j.k;
      S.cuts[m.type + m.kind] = (j.p || []).slice(0, 200).map((p) => ({ ...blankCut(), label: String(p[0] || ''), qty: String(p[1] || 1), len: p[2] ? String(p[2]) : '', w: p[3] ? String(p[3]) : '', h: p[4] ? String(p[4]) : '', angle: p[5] || '' }));
      save();
    }
  }
} catch { /* a bad link just opens the tool */ }

// ---------- scrap pile ------------------------------------------------------------------------

let drops = [];      // [{id, mat, len?, w?, h?, qty, at}]
let user = null;     // signed-in uid
let pileMsg = '';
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

// ---------- material picker -------------------------------------------------------------------

function drawPick() {
  document.querySelectorAll('#pick .seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === S.type)));
  const m = mat();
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

  const kerfSel = `<label class="opt"><span class="lbl">Blade (kerf)</span><select class="sel" id="kerf">${KERFS[S.type].map(([v, l]) => `<option value="${v}"${v === kerfOf() ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
  const price = `<label class="opt"><span class="lbl">Price per ${m.kind === 'sheet' ? 'sheet' : S.type === 'wood' ? 'board' : 'stick'} (optional)</span><input class="inp m" id="price" inputmode="decimal" autocomplete="off" placeholder="$" value="${esc(S.price[m.key] || '')}"></label>`;
  if (m.kind === 'sheet') {
    $('stockBox').innerHTML = `<div class="opt"><span class="lbl">Sheet</span><p class="actual" style="min-height:46px;display:flex;align-items:center">4 × 8 ft (48 × 96 in)</p></div>${kerfSel}${price}
      <label class="check"><input type="checkbox" id="grain"${S.grain ? ' checked' : ''}><span>Grain runs the long way<small>Don't turn parts sideways</small></span></label>`;
  } else {
    const st = stockOf(m), other = !m.stocks.includes(st);
    $('stockBox').innerHTML = `<label class="opt"><span class="lbl">${S.type === 'wood' ? 'Board' : 'Stick'} length</span><select class="sel" id="stock">${m.stocks.map((v) => `<option value="${v}"${v === st ? ' selected' : ''}>${fmtStock(v)}</option>`).join('')}<option value="other"${other ? ' selected' : ''}>Other…</option></select>
      <input class="inp m" id="stockOther" placeholder="e.g. 7 ft or 84" autocomplete="off" value="${other ? esc(fmtFtIn(st)) : ''}"${other ? '' : ' hidden'} aria-label="Other length"></label>${kerfSel}${price}`;
  }
  wireStock();
}

function wireStock() {
  const m = mat();
  $('kerf').onchange = (e) => { S.kerf[S.type] = +e.target.value; save(); render(); };
  $('price').oninput = (e) => { S.price[m.key] = e.target.value.trim(); save(); render(); };
  if ($('grain')) $('grain').onchange = (e) => { S.grain = e.target.checked; save(); render(); };
  const sel = $('stock'), oth = $('stockOther');
  if (!sel) return;
  sel.onchange = () => {
    if (sel.value === 'other') { oth.hidden = false; oth.focus(); return; }
    oth.hidden = true; S.stock[m.key] = +sel.value; save(); render();
  };
  oth.oninput = () => {
    const v = parseLen(oth.value);
    oth.classList.toggle('bad', !!oth.value.trim() && !(v > 0));
    if (v > 0) { S.stock[m.key] = v; save(); render(); }
  };
}

$('pick').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.type && t.dataset.type !== S.type) { S.type = t.dataset.type; save(); drawAll(); return; }
  if (t.dataset.mat) { S[S.type] = t.dataset.mat; save(); drawAll(); return; }
  if (t.dataset.shape) {
    const first = METAL.find((x) => x.group === t.dataset.shape);
    if (first && mat().group !== t.dataset.shape) { S.metal = first.key; save(); drawAll(); }
  }
});

// ---------- cuts ------------------------------------------------------------------------------

const ANGLES = [['', 'Square ends'], ['l', '45° one end'], ['b', '45° both ends']];

function drawCuts() {
  const m = mat(), sheet = m.kind === 'sheet', metal = S.type === 'metal';
  const box = $('cuts');
  box.className = 'cuts' + (sheet ? ' sheet' : metal ? ' metal' : '');
  const head = sheet
    ? '<div class="cuthead" aria-hidden="true"><span>What it\'s for</span><span>Qty</span><span>Width</span><span>Length</span><span></span></div>'
    : '<div class="cuthead" aria-hidden="true"><span>What it\'s for</span><span>Qty</span><span>Length</span><span></span></div>';
  box.innerHTML = head + cuts().map((c, i) => {
    const n = i + 1;
    const dims = sheet
      ? `<input class="inp n" data-f="w" aria-label="Width, cut ${n}" inputmode="decimal" autocomplete="off" placeholder="in" value="${esc(c.w)}"><input class="inp n" data-f="h" aria-label="Length, cut ${n}" inputmode="decimal" autocomplete="off" placeholder="in" value="${esc(c.h)}">`
      : `<input class="inp n" data-f="len" aria-label="Length, cut ${n}" inputmode="decimal" autocomplete="off" placeholder="in" value="${esc(c.len)}">`;
    const ang = metal ? `<select class="sel angle" data-f="angle" aria-label="Ends, cut ${n}" style="min-height:40px;padding:4px 8px;font-size:.9rem">${ANGLES.map(([v, l]) => `<option value="${v}"${v === c.angle ? ' selected' : ''}>${l}</option>`).join('')}</select>` : '';
    return `<div class="cut" data-id="${c.id}">
      <input class="inp" data-f="label" aria-label="What cut ${n} is for" maxlength="60" autocomplete="off" placeholder="${sheet ? 'e.g. Shelf' : metal ? 'e.g. Legs' : 'e.g. Top rails'}" value="${esc(c.label)}">
      <input class="inp n" data-f="qty" aria-label="How many, cut ${n}" inputmode="numeric" autocomplete="off" value="${esc(c.qty)}">
      ${dims}
      <button type="button" class="rm" data-rm="${c.id}" aria-label="Remove cut ${n}">×</button>
      ${ang}
    </div>`;
  }).join('');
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

$('cuts').addEventListener('input', (e) => {
  const f = e.target.dataset.f, row = e.target.closest('.cut');
  if (!f || !row) return;
  const c = cuts().find((x) => x.id === row.dataset.id);
  if (!c) return;
  c[f] = e.target.value; save(); markBad(); render();
});
$('cuts').addEventListener('change', (e) => { if (e.target.dataset.f === 'angle') { const row = e.target.closest('.cut'); const c = cuts().find((x) => x.id === row.dataset.id); if (c) { c.angle = e.target.value; save(); render(); } } });
$('cuts').addEventListener('click', (e) => {
  const id = e.target.closest('[data-rm]')?.dataset.rm;
  if (!id) return;
  const k = listKey();
  S.cuts[k] = cuts().filter((c) => c.id !== id);
  save(); drawCuts(); render();
});
$('cuts').addEventListener('keydown', (e) => {
  // Enter in the last row's length adds a row
  if (e.key !== 'Enter' || !e.target.dataset.f) return;
  const rows = [...document.querySelectorAll('#cuts .cut')];
  if (e.target.closest('.cut') === rows[rows.length - 1]) { e.preventDefault(); $('addCut').click(); }
});
$('addCut').onclick = () => {
  cuts().push(blankCut()); save(); drawCuts();
  const rows = document.querySelectorAll('#cuts .cut');
  rows[rows.length - 1]?.querySelector('input').focus();
};
$('clearCuts').onclick = () => { S.cuts[listKey()] = [blankCut()]; save(); drawCuts(); render(); };
$('useScrap').onchange = (e) => { S.useScrap = e.target.checked; save(); render(); };

/** The typed cuts that can be laid out, with the calc's piece shape. */
function pieces() {
  const sheet = mat().kind === 'sheet';
  return cuts().map((c) => {
    const qty = qtyOf(c.qty);
    if (!(qty > 0)) return null;
    if (sheet) {
      const w = parseLen(c.w), h = parseLen(c.h);
      return w > 0 && h > 0 ? { w, h, qty, label: c.label.trim(), angle: '' } : null;
    }
    const len = parseLen(c.len);
    return len > 0 ? { len, qty, label: c.label.trim(), angle: c.angle || '' } : null;
  }).filter(Boolean);
}

// ---------- the answer ------------------------------------------------------------------------

let last = null; // {m, r, ps, stock, kerf, used} for saving, copying and the scrap pile

const colors = (type) => Array.from({ length: 6 }, (_, i) => `var(--${type === 'wood' ? 'wood' : 'steel'}${i + 1})`);
const pieceName = (p, i) => p.label || `Cut ${i + 1}`;

function stickHtml(s, i, m, ps, col) {
  const title = s.src === 'drop' ? `From your scrap pile · ${fmtIn(s.len)}` : `${S.type === 'wood' ? 'Board' : 'Stick'} ${i + 1} · ${fmtStock(s.len)}`;
  const end = s.left < 1 / 32 ? '<span>no scrap</span>' : s.keep ? `<span class="keepit">keep ${fmtIn(s.left)}</span>` : `<span>scrap ${fmtIn(s.left)}</span>`;
  const parts = s.cuts.map((c) => {
    const pct = (c.len / s.len) * 100;
    const name = pieceName(ps[c.pi], c.pi);
    const cls = c.angle === 'b' ? ' m45b' : c.angle === 'l' ? ' m45l' : '';
    const txt = pct > 24 ? `${fmtIn(c.len, { mark: false })} · ${esc(name)}` : fmtIn(c.len, { mark: false });
    return `<div class="p${cls}" style="width:${pct}%;background:${col[c.pi % 6]}" title="${esc(name)}: ${fmtIn(c.len)}">${txt}</div>`;
  }).join('');
  const rest = s.left >= 1 / 32 ? (s.keep ? `<div class="k" style="flex:1">${(s.left / s.len) > 0.22 ? 'keep' : ''}</div>` : '<div class="s" style="flex:1"></div>') : '';
  const list = s.cuts.map((c) => `<li>${fmtIn(c.len)} ${esc(pieceName(ps[c.pi], c.pi))}${c.angle === 'b' ? ' (45° both)' : c.angle === 'l' ? ' (45° one end)' : ''}</li>`).join('');
  return `<div class="stick"><div class="top"><span>${title}</span>${end}</div><div class="bar" role="img" aria-label="${esc(title)}: ${s.cuts.map((c) => fmtIn(c.len)).join(', ')}">${parts}${rest}</div><ul class="cutlist">${list}</ul></div>`;
}

function sheetHtml(s, i, ps, col) {
  const title = s.src === 'drop' ? `From your scrap pile · ${fmtIn(s.w, { mark: false })} × ${fmtIn(s.h)}` : `Sheet ${i + 1}`;
  const fs = Math.max(2.4, Math.min(4.2, s.w / 12));
  const rects = s.parts.map((p) => {
    const name = pieceName(ps[p.pi], p.pi);
    const big = p.w > fs * 5 && p.h > fs * 2.6;
    return `<g><title>${esc(name)}: ${fmtIn(p.w, { mark: false })} × ${fmtIn(p.h)}${p.turned ? ' (turned)' : ''}</title><rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" style="fill:${col[p.pi % 6]}" stroke="rgba(0,0,0,.35)" stroke-width=".3"></rect>${big ? `<text x="${p.x + p.w / 2}" y="${p.y + p.h / 2}" font-size="${fs}" text-anchor="middle" dominant-baseline="middle" style="fill:var(--part-ink);font-family:var(--f-mono);font-weight:700">${fmtIn(p.w, { mark: false })}×${fmtIn(p.h, { mark: false })}</text>` : ''}</g>`;
  }).join('');
  const keep = s.free && s.free.w >= S.keep && s.free.h >= S.keep ? ` · keep ${fmtIn(s.free.w, { mark: false })} × ${fmtIn(s.free.h)}` : '';
  return `<div class="sheetbox"><div>${title}</div><svg viewBox="0 0 ${s.w} ${s.h}" role="img" aria-label="${esc(title)}: ${s.parts.length} parts">${rects}</svg><span>${Math.round((s.usedArea / (s.w * s.h)) * 100)}% used${keep}</span></div>`;
}

function render() {
  const m = mat(), out = $('result');
  const ps = pieces();
  const mine = dropsFor(m);
  $('useScrapRow').hidden = !mine.length;
  $('useScrap').checked = S.useScrap;
  $('useScrapSub').textContent = mine.length ? `${mine.reduce((n, d) => n + d.qty, 0)} piece${mine.reduce((n, d) => n + d.qty, 0) === 1 ? '' : 's'} of ${m.short} on it` : '';
  $('cutHint').textContent = m.kind === 'sheet' ? 'inches · width runs across the 4 ft side' : 'inches · 34 1/2, 2\' 10", 900mm all work';
  if (!ps.length) {
    last = null;
    out.innerHTML = '<h2>Your cut list</h2><p class="miss">Type a cut above (how many and how long) to see what to buy.</p>';
    drawSave();
    return;
  }
  const kerf = kerfOf(), col = colors(S.type);
  const price = parseFloat(String(S.price[m.key] || '').replace(/[$,\s]/g, ''));
  const legend = `<div class="legend">${ps.map((p, i) => `<span><i style="background:${col[i % 6]}"></i>${esc(pieceName(p, i))} ×${p.qty}</span>`).join('')}</div>`;
  const useDrops = S.useScrap ? mine : [];
  let html;
  if (m.kind === 'sheet') {
    const r = packSheets({ pieces: ps, sheet: { w: m.w, h: m.h }, kerf, grain: S.grain, drops: useDrops.map((d) => ({ id: d.id, w: d.w, h: d.h, qty: d.qty })) });
    last = { m, r, ps, kerf };
    const nParts = ps.reduce((n, p) => n + p.qty, 0);
    const area = r.sheets.reduce((t, s) => t + s.w * s.h, 0);
    html = `<div class="buy"><span class="lbl">Buy</span><span class="big">${r.newCount ? `${r.newCount} × ${esc(m.label)}` : 'Nothing new'}</span>
        ${r.newCount ? '' : '<span>It all comes out of your scrap pile.</span>'}
        <div class="stats"><div><b>${nParts}</b><span>parts</span></div><div><b>${area ? Math.round((r.partArea / area) * 100) : 0}%</b><span>of the wood used</span></div>${Object.keys(r.dropsUsed).length ? `<div><b>${Object.values(r.dropsUsed).reduce((a, b) => a + b, 0)}</b><span>from scrap</span></div>` : ''}${price > 0 && r.newCount ? `<div><b>${money(price * r.newCount)}</b><span>cost</span></div>` : ''}</div></div>
      ${r.tooBig.length ? `<p class="warnbox">Too big for a 4 × 8 sheet${S.grain ? ' with the grain the long way' : ''}: ${[...new Set(r.tooBig.map((c) => c.pi))].map((pi) => `${esc(pieceName(ps[pi], pi))} (${fmtIn(ps[pi].w, { mark: false })} × ${fmtIn(ps[pi].h)})`).join(', ')}.</p>` : ''}
      <div class="sheets">${r.sheets.map((s, i) => sheetHtml(s, r.sheets.filter((x) => x.src === 'new').indexOf(s), ps, col)).join('')}</div>`;
  } else {
    const stock = stockOf(m);
    const r = packSticks({ pieces: ps, stock, kerf, drops: useDrops.map((d) => ({ id: d.id, len: d.len, qty: d.qty })), stocks: m.stocks, keep: S.keep });
    last = { m, r, ps, kerf, stock };
    const nCuts = r.sticks.reduce((n, s) => n + s.cuts.length, 0);
    const lb = weightLb(m, r.cutLen);
    const unit = S.type === 'wood' ? 'board' : 'stick';
    html = `<div class="buy"><span class="lbl">Buy</span><span class="big">${r.newCount ? `${r.newCount} × ${esc(m.label)} @ ${fmtStock(stock)}` : 'Nothing new'}</span>
        ${r.newCount ? '' : '<span>It all comes out of your scrap pile.</span>'}
        <div class="stats"><div><b>${nCuts}</b><span>cuts</span></div><div><b>${fmtFtIn(r.scrap)}</b><span>scrap</span></div>${r.offcuts.length ? `<div><b>${r.offcuts.length}</b><span>offcut${r.offcuts.length === 1 ? '' : 's'} to keep</span></div>` : ''}${Object.keys(r.dropsUsed).length ? `<div><b>${Object.values(r.dropsUsed).reduce((a, b) => a + b, 0)}</b><span>from scrap</span></div>` : ''}${lb ? `<div><b>${Math.round(lb)} lb</b><span>of parts</span></div>` : ''}${price > 0 && r.newCount ? `<div><b>${money(price * r.newCount)}</b><span>cost</span></div>` : ''}</div></div>
      ${r.alt ? `<p class="alt">Shorter ${unit}s work too: <b>${r.alt.map((a) => `${a.n} × ${fmtStock(a.len)}`).join(' + ')}</b> instead of ${r.newCount} × ${fmtStock(stock)}.</p>` : ''}
      ${r.tooLong.length ? `<p class="warnbox">Longer than a ${fmtStock(stock)} ${unit}: ${[...new Set(r.tooLong.map((c) => c.pi))].map((pi) => `${esc(pieceName(ps[pi], pi))} (${fmtIn(ps[pi].len)})`).join(', ')}. Pick a longer ${unit}.</p>` : ''}
      <div class="sticks">${r.sticks.map((s) => stickHtml(s, r.sticks.filter((x) => x.src === 'new').indexOf(s), m, ps, col)).join('')}</div>`;
  }
  const r = last.r;
  const pileChange = (r.offcuts?.length || 0) + Object.keys(r.dropsUsed).length;
  out.innerHTML = `<h2>Your cut list</h2>${html}${legend}
    <p class="note">${esc(m.label)} · ${KERFS[S.type].find(([v]) => v === kerf)?.[1] || ''}${m.kind === 'stick' ? ` · offcuts ${fmtIn(S.keep)} and longer are worth keeping` : ''}</p>
    <div class="btnrow noprint">
      <button type="button" class="btn solid" id="toProject">Save to a Home Project</button>
      <button type="button" class="btn" id="printIt">Print for the shop</button>
      <button type="button" class="btn" id="copyIt">Copy as text</button>
      ${pileChange && m.kind === 'stick' ? '<button type="button" class="btn quiet" id="toPile">I made the cuts: update my scrap pile</button>' : ''}
    </div>
    ${pileMsg ? `<p class="okmsg noprint">${esc(pileMsg)}</p>` : ''}`;
  $('printIt').onclick = () => window.print();
  $('copyIt').onclick = copyText;
  $('toProject').onclick = openSave;
  if ($('toPile')) $('toPile').onclick = madeTheCuts;
  drawSave();
}

/** The answer as plain text (copy, share, the Home Projects task's notes). */
function asText() {
  if (!last) return '';
  const { m, r, ps } = last;
  const L = [];
  if (m.kind === 'sheet') {
    L.push(`Cut list: ${m.label}`, `Buy: ${r.newCount} sheet${r.newCount === 1 ? '' : 's'}`);
    let n = 0;
    for (const s of r.sheets) {
      L.push('', s.src === 'drop' ? `From scrap (${fmtIn(s.w, { mark: false })} × ${fmtIn(s.h)}):` : `Sheet ${++n}:`);
      for (const p of s.parts) L.push(`  ${fmtIn(p.w, { mark: false })} × ${fmtIn(p.h)}  ${pieceName(ps[p.pi], p.pi)}${p.turned ? ' (turned)' : ''}`);
    }
  } else {
    const unit = S.type === 'wood' ? 'board' : 'stick';
    L.push(`Cut list: ${m.label}`, `Buy: ${r.newCount} × ${fmtStock(last.stock)} ${unit}${r.newCount === 1 ? '' : 's'}`);
    if (r.alt) L.push(`  (or ${r.alt.map((a) => `${a.n} × ${fmtStock(a.len)}`).join(' + ')})`);
    let n = 0;
    for (const s of r.sticks) {
      const head = s.src === 'drop' ? `From scrap (${fmtIn(s.len)})` : `${unit[0].toUpperCase() + unit.slice(1)} ${++n} (${fmtStock(s.len)})`;
      L.push(`${head}: ${s.cuts.map((c) => `${fmtIn(c.len)} ${pieceName(ps[c.pi], c.pi)}${c.angle === 'b' ? ' 45°/45°' : c.angle === 'l' ? ' 45°' : ''}`).join(', ')}${s.left >= 1 / 32 ? ` · ${s.keep ? 'keep' : 'scrap'} ${fmtIn(s.left)}` : ''}`);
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

async function madeTheCuts() {
  if (!last || last.m.kind !== 'stick') return;
  const { m, r } = last;
  try {
    for (const [id, n] of Object.entries(r.dropsUsed)) await takeDrop(id, n);
    for (const len of r.offcuts) await addDrop(m.key, { len });
    const used = Object.values(r.dropsUsed).reduce((a, b) => a + b, 0);
    pileMsg = [r.offcuts.length ? `Added ${r.offcuts.map((x) => fmtIn(x)).join(', ')} to your scrap pile` : '', used ? `took off the ${used} piece${used === 1 ? '' : 's'} you used` : ''].filter(Boolean).join(' and ') + '.';
    pileMsg = pileMsg[0].toUpperCase() + pileMsg.slice(1);
  } catch (err) {
    pileMsg = `Couldn't update the scrap pile (${err.code || err.message}).`;
  }
  drawPile(); render();
  setTimeout(() => { pileMsg = ''; }, 100);
}

// ---------- scrap pile card ---------------------------------------------------------------------

const PS = { mat: '', msg: '', err: '' };
function drawPile() {
  const box = $('pileCard');
  if (!PS.mat || !material(PS.mat)) PS.mat = mat().key;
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

const SV = { open: false, busy: false, err: '', msg: '', projects: null, pick: '', name: '', newName: '', shop: true, pile: true };

async function openSave() {
  if (!user) { signIn('Sign in to save this cut list to one of your Home Projects.'); return; }
  SV.open = true; SV.msg = ''; SV.err = '';
  if (!SV.name) SV.name = `${mat().short} cut list`;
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
  const { m, r } = last;
  const had = document.activeElement?.id;
  const buyTxt = m.kind === 'sheet' ? `${r.newCount} × ${m.label}` : `${r.newCount} × ${m.label} @ ${fmtStock(last.stock)}`;
  const ps = SV.projects;
  const opts = ps === null ? '<option>Loading…</option>'
    : `${ps.filter((p) => p.kind === 'project').length ? `<optgroup label="Projects">${ps.filter((p) => p.kind === 'project').map((p) => `<option value="${esc(p.id)}"${p.id === SV.pick ? ' selected' : ''}>${esc(p.name || 'Untitled project')}</option>`).join('')}</optgroup>` : ''}${ps.filter((p) => p.kind === 'room').length ? `<optgroup label="Rooms">${ps.filter((p) => p.kind === 'room').map((p) => `<option value="${esc(p.id)}"${p.id === SV.pick ? ' selected' : ''}>${esc(p.name || 'Room')}</option>`).join('')}</optgroup>` : ''}<option value="new"${SV.pick === 'new' ? ' selected' : ''}>+ New project…</option>`;
  box.innerHTML = `<h2>Save to a Home Project</h2>
    ${SV.msg ? `<p class="okmsg">${esc(SV.msg)}${SHOP ? '' : ' <a href="/apps/home-projects">Open Home Projects</a>'}</p>` : `
    <form id="svForm" class="opt" novalidate>
      <label class="opt"><span class="lbl">Name this cut job</span><input class="inp" id="svName" maxlength="80" autocomplete="off" value="${esc(SV.name)}"></label>
      <label class="opt"><span class="lbl">Project</span><select class="sel" id="svPick"${ps === null ? ' disabled' : ''}>${opts}</select></label>
      ${SV.pick === 'new' ? `<label class="opt"><span class="lbl">New project name</span><input class="inp" id="svNew" maxlength="80" autocomplete="off" placeholder="e.g. Garage workbench" value="${esc(SV.newName)}"></label>` : ''}
      ${r.newCount ? `<label class="check"><input type="checkbox" id="svShop"${SV.shop ? ' checked' : ''}><span>Put ${esc(buyTxt)} on its shopping list</span></label>` : ''}
      ${m.kind === 'stick' && (r.offcuts.length || Object.keys(r.dropsUsed).length) ? `<label class="check"><input type="checkbox" id="svPile"${SV.pile ? ' checked' : ''}><span>Update my scrap pile too<small>${r.offcuts.length ? `Adds ${r.offcuts.map((x) => fmtIn(x)).join(', ')}` : ''}${r.offcuts.length && Object.keys(r.dropsUsed).length ? '; ' : ''}${Object.keys(r.dropsUsed).length ? 'takes off the scrap it uses' : ''}</small></span></label>` : ''}
      <p class="note">It's added as a task with each ${m.kind === 'sheet' ? 'sheet' : S.type === 'wood' ? 'board' : 'stick'}'s cuts as a checklist.</p>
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
  const { m, ps } = last;
  const j = { m: m.key, k: last.kerf, p: ps.map((p) => [p.label, p.qty, p.len ? Math.round(p.len * 16) / 16 : 0, p.w ? Math.round(p.w * 16) / 16 : 0, p.h ? Math.round(p.h * 16) / 16 : 0, p.angle || ''].map((x, i) => (i > 2 && !x ? 0 : x))) };
  if (last.stock) j.s = last.stock;
  const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(j)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${location.origin}/apps/cut-list?c=${b64}`;
}

async function saveJob() {
  if (!last || SV.busy) return;
  const { m, r, ps } = last;
  const name = SV.name.trim() || `${m.short} cut list`;
  if (SV.pick === 'new' && !SV.newName.trim()) { SV.err = 'Give the new project a name.'; drawSave(); return; }
  const unit = m.kind === 'sheet' ? 'Sheet' : S.type === 'wood' ? 'Board' : 'Stick';
  let n = 0;
  const todos = (m.kind === 'sheet' ? r.sheets : r.sticks).map((s) => {
    const head = s.src === 'drop' ? `From scrap (${m.kind === 'sheet' ? `${fmtIn(s.w, { mark: false })} × ${fmtIn(s.h)}` : fmtIn(s.len)})` : `${unit} ${++n}${m.kind === 'sheet' ? '' : ` (${fmtStock(s.len)})`}`;
    const list = m.kind === 'sheet'
      ? s.parts.map((p) => `${fmtIn(p.w, { mark: false })} × ${fmtIn(p.h)} ${pieceName(ps[p.pi], p.pi)}`)
      : s.cuts.map((c) => `${fmtIn(c.len)} ${pieceName(ps[c.pi], c.pi)}${c.angle === 'b' ? ' 45°/45°' : c.angle === 'l' ? ' 45°' : ''}`);
    return { id: newId(), text: `${head}: ${list.join(', ')}`, done: false };
  });
  const price = parseFloat(String(S.price[m.key] || '').replace(/[$,\s]/g, ''));
  const shop = SV.shop && r.newCount ? [{ id: newId(), name: m.kind === 'sheet' ? m.label : `${m.label} · ${fmtStock(last.stock)}`, qty: r.newCount, price: price > 0 ? price : '', store: '', got: false, url: '' }] : [];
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
    if (SV.pile && m.kind === 'stick') {
      for (const [id, k] of Object.entries(r.dropsUsed)) await takeDrop(id, k);
      for (const len of r.offcuts) await addDrop(m.key, { len });
      drawPile();
    }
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
