// qrlabel.js: Fleet unit QR labels you print yourself (Settings → Fleet: QR labels, a unit's QR label).
// For labels that stay out of the weather (indoors, a cab, a key board); outdoor ones are ordered
// on vinyl from a print shop instead.
//
//   Label printer (Katasymbol T50M and the like): one image per label at the label's size in printer
//   dots (8 per mm, 203 dpi), pure black and white, saved to the phone and printed from the printer's
//   app, like the Pantry labels. 40 x 30 mm (QR left, text right) or 50 x 50 mm (QR over the text).
//   Sheet: Letter pages of 2 x 2 in squares with cut lines, for any printer (Print).
//
// Each label: the QR (our link, so the phone's camera opens the unit too), the code (GT-U0001), the
// unit number and name when it's for a unit ("" for a blank label), and ">_ Garage Terminal".
import { qrMatrix } from '../lib/qr.js';
import { labelBlob, saveToPhone } from '../pantry/label.js';

export const QR_LABEL_SIZES = {
  '40x30': { w: 40, h: 30, name: '40 × 30 mm label' },
  '50x50': { w: 50, h: 50, name: '50 × 50 mm label' },
  sheet: { w: 50.8, h: 50.8, name: '2 × 2 in squares on Letter paper', sheet: true },
};
const SANS = 'Inter, "Helvetica Neue", Arial, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';

function fit(ctx, weight, family, text, maxW, start, min) {
  for (let px = start; px > min; px--) { ctx.font = `${weight} ${px}px ${family}`; if (ctx.measureText(text).width <= maxW) return px; }
  ctx.font = `${weight} ${min}px ${family}`; return min;
}
function clip(ctx, t, maxW) { t = String(t || ''); if (ctx.measureText(t).width <= maxW) return t; while (t && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1); return t + '…'; }
function wrap2(ctx, t, maxW) {
  const words = String(t || '').split(/\s+/).filter(Boolean); const lines = ['']; 
  for (const w of words) { const s = lines[lines.length - 1] ? lines[lines.length - 1] + ' ' + w : w; if (ctx.measureText(s).width <= maxW || !lines[lines.length - 1]) lines[lines.length - 1] = s; else if (lines.length < 2) lines.push(w); else { lines[1] = clip(ctx, lines[1] + ' ' + w, maxW); break; } }
  return lines.filter(Boolean);
}

/** Draws the QR with its 4-module quiet zone inside a box of `box` dots; whole dots per module. */
function drawQr(ctx, text, x, y, box) {
  const q = qrMatrix(text);
  const mod = Math.max(1, Math.floor(box / (q.size + 8)));
  const off = Math.floor((box - mod * q.size) / 2);
  ctx.fillStyle = '#000';
  for (let r = 0; r < q.size; r++) for (let c = 0; c < q.size; c++) if (q.get(r, c)) ctx.fillRect(x + off + c * mod, y + off + r * mod, mod, mod);
}

/** One label as a canvas. lab = {code, link, unit, name}; scale = dots per mm (8 for a label printer). */
export function drawQrLabel(lab, sizeKey, scale = 8) {
  const sz = QR_LABEL_SIZES[sizeKey] || QR_LABEL_SIZES['40x30'];
  const W = Math.round(sz.w * scale), H = Math.round(sz.h * scale);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic';
  const pad = Math.round(1.5 * scale);
  const title = lab.unit || lab.code;
  const sub = lab.unit ? lab.name : lab.name || 'Scan to link it to a unit';
  if (sizeKey === '40x30') {
    const box = Math.min(H - pad, Math.round(23 * scale)); // QR on the left; the rest is for the words
    drawQr(ctx, lab.link, 0, Math.floor((H - box) / 2), box);
    const tx = box + Math.round(0.5 * scale), tw = W - tx - pad / 2;
    let y = pad + 2;
    const tpx = fit(ctx, '700', SANS, title, tw, Math.round(6 * scale), Math.round(2.6 * scale)); ctx.fillText(clip(ctx, title, tw), tx, y + tpx); y += tpx + Math.round(0.8 * scale);
    ctx.font = `400 ${Math.round(2.6 * scale)}px ${SANS}`;
    for (const line of wrap2(ctx, sub, tw)) { ctx.fillText(line, tx, y + Math.round(2.6 * scale)); y += Math.round(3.2 * scale); }
    if (lab.unit) { fit(ctx, '400', MONO, lab.code, tw, Math.round(2.6 * scale), Math.round(1.6 * scale)); ctx.fillText(clip(ctx, lab.code, tw), tx, H - pad - Math.round(3 * scale)); }
    fit(ctx, '700', MONO, '>_ GARAGE TERMINAL', tw, Math.round(2.2 * scale), Math.round(1.4 * scale)); ctx.fillText(clip(ctx, '>_ GARAGE TERMINAL', tw), tx, H - pad + 2);
  } else {
    // square: brand line, the QR, then the unit and code under it
    const brandPx = Math.round((sz.sheet ? 2.6 : 2.4) * scale);
    ctx.font = `700 ${brandPx}px ${MONO}`; ctx.textAlign = 'center'; ctx.fillText('>_ GARAGE TERMINAL', W / 2, pad + brandPx);
    const textH = Math.round(11 * scale);
    const box = H - pad * 2 - brandPx - textH;
    drawQr(ctx, lab.link, Math.floor((W - box) / 2), pad + brandPx + Math.round(0.6 * scale), box);
    let y = H - textH + Math.round(1 * scale);
    const tpx = fit(ctx, '700', SANS, title, W - pad * 2, Math.round(5.5 * scale), Math.round(3 * scale)); ctx.fillText(clip(ctx, title, W - pad * 2), W / 2, y + tpx); y += tpx + Math.round(0.6 * scale);
    ctx.font = `400 ${Math.round(2.8 * scale)}px ${SANS}`; ctx.fillText(clip(ctx, lab.unit ? `${lab.name || ''}${lab.name ? ' · ' : ''}${lab.code}` : sub, W - pad * 2), W / 2, y + Math.round(2.8 * scale));
    ctx.textAlign = 'left';
  }
  // pure black and white so a thermal printer prints it sharp
  const im = ctx.getImageData(0, 0, W, H), d = im.data;
  for (let i = 0; i < d.length; i += 4) { const v = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < 160 ? 0 : 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
  ctx.putImageData(im, 0, 0);
  return cv;
}

const fileName = (lab, sizeKey) => `qr-${String(lab.unit || lab.code).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'label'}-${lab.code.toLowerCase()}-${sizeKey}mm.png`;

/** Saves one image per label (one download at a time). */
export async function saveQrLabels(labs, sizeKey) {
  for (let i = 0; i < labs.length; i++) {
    saveToPhone(await labelBlob(drawQrLabel(labs[i], sizeKey)), fileName(labs[i], sizeKey));
    if (i < labs.length - 1) await new Promise((r) => setTimeout(r, 600));
  }
}

/** Opens the print dialog: a page per label for a label printer, or Letter sheets of 2 in squares (12 a page, cut lines). */
export function printQrLabels(labs, sizeKey) {
  const sz = QR_LABEL_SIZES[sizeKey] || QR_LABEL_SIZES['40x30'];
  const w = window.open('', '_blank');
  if (!w) return false;
  const img = (lab) => `<img alt="" src="${drawQrLabel(lab, sizeKey, sz.sheet ? 12 : 8).toDataURL('image/png')}">`;
  const css = sz.sheet
    ? '@page{size:letter;margin:0.5in 0.75in}body{margin:0}.pg{display:grid;grid-template-columns:repeat(3,2in);grid-auto-rows:2in;gap:0.25in 0.25in;page-break-after:always}img{width:2in;height:2in;outline:1px dashed #999;outline-offset:0.06in}'
    : `@page{size:${sz.w}mm ${sz.h}mm;margin:0}body{margin:0}img{display:block;width:${sz.w}mm;height:${sz.h}mm;page-break-after:always}`;
  const pages = sz.sheet ? Array.from({ length: Math.ceil(labs.length / 12) }, (_, p) => `<div class="pg">${labs.slice(p * 12, p * 12 + 12).map(img).join('')}</div>`).join('') : labs.map(img).join('');
  w.document.write(`<!doctype html><title>QR labels</title><style>${css}</style>${pages}<script>onload=()=>{print()}<\/script>`);
  w.document.close();
  return true;
}
