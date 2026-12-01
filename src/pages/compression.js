// Compression Check page (apps/compression). No sign-in needed to use it once it's public;
// choices are remembered on this device.
//
// PRIVATE while Ryan tests it: the tool only shows for the signed-in sysop. To open it to everyone,
// set PRIVATE = false here, drop data-sysop from its home page card (index.html) and `sysop: true`
// from its entry in the shop app's Tools (src/pages/shop.js), and remove the robots noindex.
import { watchSession } from '../lib/session.js';
import { ENGINES, LEAKS, bandsFor, verdict, spread, wetTest, leakdown, toPsi, altitudeFactor } from '../compression/check.js';

const PRIVATE = true;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : NaN; };

const S = { engine: 'acr', unit: 'psi', n: 1, dry: ['', '', '', ''], wet: ['', '', '', ''], spec: '', alt: '', tab: 'how', leak: '', where: [] };
try { Object.assign(S, JSON.parse(localStorage.getItem('gt-compression') || '{}')); } catch { /* fine */ }
if (!ENGINES[S.engine]) S.engine = 'acr';
if (!['psi', 'bar', 'kPa'].includes(S.unit)) S.unit = 'psi';
if (![1, 2, 3, 4].includes(S.n)) S.n = 1;
if (!['how', 'wet', 'leak', 'nogauge'].includes(S.tab)) S.tab = 'how';
for (const k of ['dry', 'wet']) if (!Array.isArray(S[k]) || S[k].length !== 4) S[k] = ['', '', '', ''];
if (!Array.isArray(S.where)) S.where = [];
const save = () => { try { localStorage.setItem('gt-compression', JSON.stringify(S)); } catch { /* fine */ } };

const psiOf = (v) => toPsi(num(v), S.unit);
const fromPsi = (p) => (S.unit === 'bar' ? p / 14.5038 : S.unit === 'kPa' ? p / 0.145038 : p);
const show = (p) => {
  const v = fromPsi(p);
  return S.unit === 'bar' ? `${v.toFixed(1)} bar` : `${Math.round(v)} ${S.unit}`;
};
const two = () => S.engine === 'two';
const WORD = { good: 'Healthy', worn: 'Worn', low: 'Low', bad: 'Needs work', uneven: 'Uneven' };

// ---------- inputs ----------------------------------------------------------------------

function renderInputs() {
  $('etypes').innerHTML = Object.entries(ENGINES).map(([k, e]) => `<button type="button" class="etype" data-engine="${k}" aria-pressed="${S.engine === k}"><b>${esc(e.name)}</b><span>${esc(e.sub)}</span></button>`).join('');
  $('units').innerHTML = ['psi', 'bar', 'kPa'].map((u) => `<button type="button" data-unit="${u}" aria-pressed="${S.unit === u}">${u}</button>`).join('');
  $('ncyl').innerHTML = [1, 2, 3, 4].map((n) => `<button type="button" class="chip" data-n="${n}" aria-pressed="${S.n === n}">${n}</button>`).join('');
  const cyl = (i) => (S.n > 1 ? `<span class="cn">#${i + 1}</span>` : '<span class="cn"></span>');
  const box = $('cyls');
  const keep = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : '';
  box.innerHTML = `<span></span><span class="lbl">Dry (${S.unit})</span><span class="lbl">Wet (${S.unit}, optional)</span>`
    + Array.from({ length: S.n }, (_, i) => `${cyl(i)}
      <input id="dry${i}" class="num sm" type="text" inputmode="decimal" autocomplete="off" aria-label="Dry reading${S.n > 1 ? ', cylinder ' + (i + 1) : ''}" value="${esc(S.dry[i])}" placeholder="${S.unit === 'psi' ? 'e.g. 85' : ''}">
      <input id="wet${i}" class="num sm" type="text" inputmode="decimal" autocomplete="off" aria-label="Wet reading${S.n > 1 ? ', cylinder ' + (i + 1) : ''}" value="${esc(S.wet[i])}" placeholder="—">`).join('');
  if (keep && $(keep)) { const el = $(keep); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}

// ---------- what it means ------------------------------------------------------------------

function meaning(v) {
  if (v === 'good') return 'Compression is fine. If it won\'t start or runs badly, look at spark and fuel first.';
  if (v === 'worn') return 'It still makes compression, but wear is showing. It may start harder and pull less. Keep the number and test again later: a drop means it\'s getting worse.';
  if (two()) return 'Low for a 2-stroke: it may be hard to start, weak, or not run at all. Do a wet test, and take the muffler off to look at the piston through the exhaust port.';
  if (S.engine === 'acr') return 'Low, but engines with a compression release read unreliably. Before buying parts: check the valve clearance (a tight valve reads low), do a wet test, and if you can, a leak-down test. Turning the flywheel backward with the plug in is a quick check: a sharp rebound means it\'s probably fine.';
  return 'Low. Check the valve clearance, then do a wet test to tell rings from valves.';
}

function wetMeaning(w) {
  if (w.cause === 'rings') return two()
    ? `Jumped ${w.rise} psi (${w.pct}%) with oil: the rings, piston or cylinder are worn. Look through the exhaust port for scoring.`
    : `Jumped ${w.rise} psi (${w.pct}%) with oil: the rings or cylinder are worn.`;
  if (w.cause === 'both') return `Jumped ${w.rise} psi with oil but is still very low: more than worn rings. Think a broken ring, a hole in the piston, or a valve that's badly off as well. Pull the head and look.`;
  return two()
    ? `Barely changed with oil (${w.rise >= 0 ? '+' : ''}${w.rise} psi): not the rings. Look at the head gasket, a cracked head, or damage to the piston crown.`
    : `Barely changed with oil (${w.rise >= 0 ? '+' : ''}${w.rise} psi): not the rings. Look at the valves (clearance first, then burned valves or seats), the head gasket, or a compression release stuck open.`;
}

function renderOut() {
  const spec = psiOf(S.spec);
  const bands = bandsFor(S.engine, spec > 0 ? spec : 0, num(S.alt));
  const dry = Array.from({ length: S.n }, (_, i) => psiOf(S.dry[i]));
  const wet = Array.from({ length: S.n }, (_, i) => psiOf(S.wet[i]));
  const any = dry.some((d) => d >= 0);
  if (!any) { $('out').innerHTML = '<p class="note">Enter a dry reading to see what it means.</p>'; return; }
  const parts = [];
  if (!bands) parts.push(`<div class="answer warn"><p class="st">Enter the manual's spec to judge it.</p><span class="alt">Engines without a compression release usually read well over 100 psi when healthy, but it varies too much by engine for a rule of thumb. Comparing cylinders and a wet test still help.</span></div>`);
  const sp = spread(dry.map((d) => (d >= 0 ? d : 0)));
  dry.forEach((d, i) => {
    if (!(d >= 0)) return;
    const weak = sp && sp.weak.includes(i);
    let v = verdict(d, bands);
    if (weak && (v === 'good' || !v)) v = 'uneven'; // fine on its own, but well under its neighbor
    const w = wet[i] >= 0 ? wetTest(d, wet[i], S.engine) : null;
    const lines = [];
    if (v && v !== 'uneven') lines.push(esc(meaning(v)));
    if (weak) lines.push(`<b>More than 10% under the best cylinder (${esc(show(sp.best))}).</b> Look at this one first, even if the number looks OK by itself.`);
    if (w && (v !== 'good' || w.cause !== 'top' || weak)) lines.push(esc(wetMeaning(w)));
    parts.push(`<div class="cylres">
      ${v ? `<span class="pill ${v === 'uneven' ? 'worn' : v}">${WORD[v]}</span>` : '<span class="pill">?</span>'}
      <div><span class="num-big">${esc(show(d))}</span>${S.n > 1 ? ` <span class="note">cylinder ${i + 1}</span>` : ''}${w ? ` <span class="note">· wet ${esc(show(wet[i]))}</span>` : ''}</div>
      <span></span><div style="display:flex;flex-direction:column;gap:6px">${lines.map((l) => `<p>${l}</p>`).join('') || '<p class="note">Enter the manual\'s spec to judge this number.</p>'}</div>
    </div>`);
  });
  if (sp && !sp.weak.length) parts.push(`<p class="note">The cylinders are within ${sp.pct}% of each other: even.</p>`);
  if (bands) {
    const f = altitudeFactor(num(S.alt));
    const by = bands.from === 'spec' ? `the manual's spec of ${show(spec)}` : `the rule of thumb for a ${ENGINES[S.engine].name.toLowerCase()}`;
    parts.push(`<p class="note">Judged against ${esc(by)}${f < 0.99 ? `, lowered ${Math.round((1 - f) * 100)}% for ${Math.round(num(S.alt)).toLocaleString('en-US')} ft` : ''}: healthy from ${esc(show(bands.good))}, worn from ${esc(show(bands.worn))}, low under that.</p>`);
  }
  $('out').innerHTML = parts.join('');
}

// ---------- leak-down ----------------------------------------------------------------------

function renderLeak() {
  const p = num(S.leak);
  const v = String(S.leak).trim() === '' ? '' : leakdown(p);
  const say = { good: 'Under 10%: rings and valves are sealing well.', worn: '10 to 20%: worn but usable. Start planning for the work.', bad: 'Over 20%: something is leaking badly. Find where the air comes out.' };
  $('leakOut').innerHTML = v ? `<div class="cylres"><span class="pill ${v}">${WORD[v]}</span><div><span class="num-big">${esc(String(p))}%</span></div><span></span><p>${esc(say[v])}</p></div>` : '';
  const list = LEAKS.filter((l) => (two() ? !l.not2 : !l.only2));
  $('leaks').innerHTML = list.map((l) => `<label><input type="checkbox" data-where="${l.id}" ${S.where.includes(l.id) ? 'checked' : ''}><span><b>${esc(l.where)}</b><small>${esc(l.means)}</small></span></label>`).join('');
  const picked = list.filter((l) => S.where.includes(l.id));
  $('leakWhere').innerHTML = picked.map((l) => `<div class="answer"><p class="st">${esc(l.means)}</p><span class="alt">${esc(l.what)}</span></div>`).join('');
}

// ---------- all together ----------------------------------------------------------------

function render() {
  renderInputs();
  $('spec').value = S.spec; $('alt').value = S.alt; $('leakpct').value = S.leak;
  renderOut();
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.t === S.tab));
  for (const t of ['how', 'wet', 'leak', 'nogauge']) $('p-' + t).hidden = S.tab !== t;
  if (S.tab === 'leak') renderLeak();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.engine) { S.engine = b.dataset.engine; S.where = []; }
  else if (b.dataset.unit && b.dataset.unit !== S.unit) {
    // keep the same pressures when switching units
    const conv = (v) => { const p = psiOf(v); if (!(p >= 0)) return v; const was = S.unit; S.unit = b.dataset.unit; const out = fromPsi(p); S.unit = was; return b.dataset.unit === 'bar' ? out.toFixed(1) : String(Math.round(out)); };
    S.dry = S.dry.map(conv); S.wet = S.wet.map(conv); S.spec = conv(S.spec);
    S.unit = b.dataset.unit;
  } else if (b.dataset.n) S.n = +b.dataset.n;
  else if (b.dataset.t) S.tab = b.dataset.t;
  else return;
  save(); render();
});
document.addEventListener('input', (e) => {
  const t = e.target;
  const m = /^(dry|wet)(\d)$/.exec(t.id || '');
  if (m) S[m[1]][+m[2]] = t.value;
  else if (t.id === 'spec') S.spec = t.value;
  else if (t.id === 'alt') S.alt = t.value;
  else if (t.id === 'leakpct') { S.leak = t.value; save(); renderLeak(); return; }
  else return;
  save(); renderOut();
});
document.addEventListener('change', (e) => {
  const c = e.target.closest('[data-where]');
  if (!c) return;
  S.where = c.checked ? [...new Set([...S.where, c.dataset.where])] : S.where.filter((x) => x !== c.dataset.where);
  save(); renderLeak();
});

// ---------- private while testing ------------------------------------------------------------

let started = false;
function open() {
  if (started) return;
  started = true;
  $('gate').hidden = true;
  $('tool').hidden = false;
  render();
}
if (!PRIVATE) open();
else {
  watchSession((s) => {
    if (s && s.state === 'member' && s.isSysop) open();
    else if (s && s.state !== 'loading') { $('gate').textContent = 'This tool isn\'t open yet.'; }
  });
}
