// Riv Nut Chart page (apps/rivnut-chart). Data and helpers in src/rivnut/rivnut.js.
// Remembers the last size, style and thickness on this device (gt-rivnut).
import { INCH, METRIC, STYLES, inchDrill, findSize, parseThickness, gripFor } from '../rivnut/rivnut.js';
import { styleSvg, HOW_TO_TELL } from '../rivnut/pictures.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const in3 = (v) => v.toFixed(3).replace(/^0/, '') + '″';
const mm = (v) => (v * 25.4).toFixed(2) + ' mm';
const gIn = ([a, b]) => `${a.toFixed(3).replace(/^0/, '')}–${b.toFixed(3).replace(/^0/, '')}″`;
const gMm = ([a, b]) => `${a}–${b} mm`;
const QUICK = ['10-24', '1/4-20', '5/16-18', '3/8-16', 'M6', 'M8'];

const S = { size: '1/4-20', style: 'knurled', thick: '', tab: 'inch' };
try { Object.assign(S, JSON.parse(localStorage.getItem('gt-rivnut') || '{}')); } catch { /* fine */ }
if (!STYLES.some(([k]) => k === S.style)) S.style = 'knurled';
const save = () => { try { localStorage.setItem('gt-rivnut', JSON.stringify(S)); } catch { /* fine */ } };

$('size').value = S.size;
$('thick').value = S.thick;

function drawChips() {
  const f = findSize(S.size);
  $('quick').innerHTML = QUICK.map((q) => `<button type="button" class="chip" data-q="${q}" aria-pressed="${f && f.row.size === findSize(q).row.size}">${q}</button>`).join('');
  // a picture of each body style, so you can tell which one you have
  $('styles').innerHTML = STYLES.map(([k, l]) => `<button type="button" class="rn-style" data-s="${k}" aria-pressed="${k === S.style}">${styleSvg(k)}<span>${l}</span></button>`).join('');
  $('tell').textContent = HOW_TO_TELL[S.style] || '';
}

function answer() {
  const f = findSize(S.size);
  const out = $('out');
  if (!f) {
    out.innerHTML = `<div class="miss"><p><b>No riv nut found for "${esc(S.size)}".</b></p><p>Try a thread like 10-24, 1/4-20, 5/16-18, 3/8-16, 1/2-13, or metric M4 to M12.</p></div>`;
    return null;
  }
  const t = parseThickness(S.thick);
  const thickBad = S.thick.trim() && !(t > 0);
  const style = STYLES.find(([k]) => k === S.style);
  let figs, grips, metric = false, tip = '';
  if (f.kind === 'metric') {
    const r = f.row;
    metric = true;
    const hexNote = S.style === 'hex' ? '<p class="tip">Full hex metric sizes vary by brand. Use the across-flats size on the package and punch or file a hex hole.</p>' : '';
    figs = `<div class="fig"><span class="lbl">Drill</span><span class="big">${r.drill}</span>${r.inch ? `<span class="alt">or ${r.inch}</span>` : ''}</div>
      <div class="fig"><span class="lbl">Hole size</span><span class="big m">${(r.hole - 0.1).toFixed(1)}–${(r.hole + 0.1).toFixed(1)} mm</span><span class="alt">${(r.hole / 25.4).toFixed(3).replace(/^0/, '')}″ nominal</span></div>`;
    grips = r.grips;
    tip = hexNote || (S.style === 'halfhex' || S.style === 'smooth' ? '<p class="tip">Metric holes shown are for round knurled riv nuts. Smooth and half-hex metric riv nuts can be a little different, so check the package.</p>' : '');
  } else {
    const r = f.row;
    const hole = r.d[S.style];
    if (hole == null) {
      out.innerHTML = `<div class="res-head"><h2>${esc(r.size)}</h2><span class="tag">${style[1]}</span></div><div class="miss"><p>${style[1]} riv nuts aren't listed in ${esc(r.size)}. Try ${Object.keys(r.d).map((k) => STYLES.find(([s]) => s === k)[1].toLowerCase()).join(' or ')}.</p></div>`;
      return f;
    }
    if (S.style === 'hex') {
      figs = `<div class="fig"><span class="lbl">Hex hole, across flats</span><span class="big">${in3(hole)}</span><span class="alt">${mm(hole)}</span></div>
        <div class="fig"><span class="lbl">Make it</span><span class="big m">Punch a hex</span><span class="alt">or drill ${inchDrill(hole).drill} and file to hex</span></div>`;
      tip = '<p class="tip">A full hex riv nut won\'t pull in tight in a round hole that\'s big enough to fit it. Punch the hex, or file a smaller round hole out to the flats.</p>';
    } else {
      const d = inchDrill(hole);
      figs = `<div class="fig"><span class="lbl">Drill</span><span class="big">${d.drill}</span><span class="alt">${d.letter ? `or letter ${d.letter} · ` : ''}${d.size.toFixed(4).replace(/^0/, '')}″</span></div>
        <div class="fig"><span class="lbl">Hole size</span><span class="big m">${in3(hole).replace('″', '')}–${in3(hole + 0.006)}</span><span class="alt">${mm(hole)}</span></div>`;
      if (S.style === 'smooth') tip = '<p class="tip">Smooth riv nuts spin more easily than knurled ones. Keep the hole tight and don\'t enlarge it.</p>';
    }
    grips = r.grips[S.style] || null;
  }
  // grip ranges, with the one that holds the sheet
  const g = thickBad ? null : gripFor(grips, t, metric);
  const tTxt = t > 0 ? `${in3(t)} (${(t * 25.4).toFixed(2)} mm)` : '';
  let fit = '';
  if (thickBad) fit = '<p class="fit no">Couldn\'t read that thickness. Try 0.075, 1/8, 14 ga or 2 mm.</p>';
  else if (g && g.fits) fit = `<p class="fit ok">✓ Your ${tTxt} sheet is in the ${metric ? gMm(grips[g.i]) : gIn(grips[g.i])} grip range. Buy that grip length.</p>`;
  else if (g && g.why === 'thin') fit = `<p class="fit no">Your ${tTxt} sheet is thinner than the shortest grip. It won't clamp tight: use a smaller size or a thin-sheet riv nut.</p>`;
  else if (g && g.why === 'thick') fit = `<p class="fit no">Your ${tTxt} sheet is thicker than the longest grip here. Look for a long-grip riv nut, or a different style.</p>`;
  else if (t > 0 && !grips) fit = '<p class="fit">Grip ranges for this one vary by brand; check the package for your thickness.</p>';
  const gripHtml = grips ? `<div class="grips"><span class="lbl">Grip ranges (sheet thickness)</span><div class="glist">${grips.map((r, i) => `<span class="g${g && g.fits && g.i === i ? ' yes' : ''}">${metric ? gMm(r) : gIn(r)}</span>`).join('')}</div>${fit}</div>`
    : (fit ? `<div class="grips">${fit}</div>` : '');
  out.innerHTML = `<div class="res-head"><h2>${esc(f.row.size)}</h2><span class="tag">${style[1]}</span></div><div class="figs">${figs}</div>${gripHtml}${tip}`;
  return f;
}

function chart(match) {
  const tab = S.tab;
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === tab)));
  if (tab === 'metric') {
    $('note').textContent = 'Round body riv nuts. Hole ±0.1 mm. Grip ranges for the common thin-sheet style; long-grip riv nuts list theirs on the package.';
    $('tbl').innerHTML = `<thead><tr><th>Thread</th><th>Drill</th><th>Inch drill</th><th>Hole</th><th>Grip range</th></tr></thead><tbody>${METRIC.map((r) => `<tr class="${match && match.row === r ? 'match' : ''}"><td class="size"><button type="button" data-q="${r.size}">${r.size}</button></td><td class="dr">${r.drill}</td><td>${r.inch || '<span class="dim">—</span>'}</td><td>${(r.hole - 0.1).toFixed(1)}–${(r.hole + 0.1).toFixed(1)} mm</td><td>${r.grips ? r.grips.map(gMm).join(', ') : '<span class="dim">see package</span>'}</td></tr>`).join('')}</tbody>`;
    return;
  }
  $('note').textContent = 'Drill for each body style. Hole +.006/−.000. Grip ranges are for knurled riv nuts; full hex is the across-flats size of a hex hole.';
  const cell = (r, k) => (r.d[k] == null ? '<td><span class="dim">—</span></td>' : k === 'hex' ? `<td>${in3(r.d[k])} <span class="dim">hex</span></td>` : `<td class="${k === 'knurled' ? 'dr' : ''}">${inchDrill(r.d[k]).drill} <span class="dim">${in3(r.d[k])}</span></td>`);
  $('tbl').innerHTML = `<thead><tr><th>Thread</th><th>Knurled</th><th>Smooth</th><th>Half hex</th><th>Full hex</th><th>Grip ranges (knurled)</th></tr></thead><tbody>${INCH.map((r) => `<tr class="${match && match.row === r ? 'match' : ''}"><td class="size"><button type="button" data-q="${r.size}">${r.size}</button></td>${cell(r, 'knurled')}${cell(r, 'smooth')}${cell(r, 'halfhex')}${cell(r, 'hex')}<td>${r.grips.knurled.map(gIn).join(', ')}</td></tr>`).join('')}</tbody>`;
}

function render() {
  drawChips();
  const f = answer();
  if (f && f.kind !== S.tab) S.tab = f.kind;
  chart(f);
  save();
}

$('size').addEventListener('input', (e) => { S.size = e.target.value; render(); });
$('thick').addEventListener('input', (e) => { S.thick = e.target.value; render(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.q) { S.size = b.dataset.q; $('size').value = S.size; render(); if (b.closest('#tbl')) $('size').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (b.dataset.s) { S.style = b.dataset.s; render(); return; }
  if (b.dataset.t) { S.tab = b.dataset.t; chart(findSize(S.size)); save(); }
});
render();
