// qrlabel.js: Fleet unit QR labels you print yourself (Settings → Fleet: QR labels, a unit's QR label).
// For labels that stay out of the weather (indoors, a cab, a key board); outdoor ones are ordered
// on vinyl from a print shop instead.
//
//   Label printer (Katasymbol T50M and the like): one image per label at the label's size in printer
//   dots (8 per mm, 203 dpi), pure black and white, saved to the phone and printed from the printer's
//   app, like the Pantry labels: the Pantry's 30 x 20, 40 x 30 and 50 x 80 mm, or 50 x 50 mm.
//   Wide labels have the QR on the left and the words on the right; square and tall ones the QR over the words.
//   Sheet: Letter pages of 2 x 2 in squares with cut lines, for any printer (Print).
//
// Each label: the QR (our link, so the phone's camera opens the unit too) with the Garage Terminal
// logo in its middle, the code (GT-U0001), the
// unit number and name when it's for a unit ("" for a blank label), and ">_ Garage Terminal".
import { qrMatrix } from '../lib/qr.js';
import { labelBlob, saveToPhone } from '../pantry/label.js';

// The first three are the Pantry's Katasymbol label sizes (src/pantry/label.js).
export const QR_LABEL_SIZES = {
  // 30 x 20 is drawn standing up (20 wide, 30 tall: the QR across the full 20 mm, the words under it)
  // and turned a quarter turn in the saved image, so it prints on the 30 x 20 label as it feeds
  '30x20': { w: 30, h: 20, name: '30 × 20 mm label (standing up)', turn: true },
  '40x30': { w: 40, h: 30, name: '40 × 30 mm label' },
  '50x80': { w: 50, h: 80, name: '50 × 80 mm label' },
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

/** The Garage Terminal logo (public/logo.svg) in black and white for a thermal printer: the dark tile,
 *  the two screwdrivers making the ">" and the wrench making the "_", drawn in white. s = size in dots;
 *  the thin shafts get thicker when it's small so they still print. */
function drawLogo(ctx, x, y, s) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(s / 100, s / 100);
  ctx.fillStyle = '#000';
  ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(0, 0, 100, 100, 22); else ctx.rect(0, 0, 100, 100); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineCap = 'round';
  const line = (w, pts) => { ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(pts[0], pts[1]); ctx.lineTo(pts[2], pts[3]); ctx.stroke(); };
  const thin = s < 60 ? 8 : 5;
  line(thin, [29, 39, 47, 48.5]); line(thin, [29, 61, 47, 51.5]);   // shafts
  line(13, [16, 32, 29, 39]); line(13, [16, 68, 29, 61]);           // handles
  line(9, [56, 74, 77, 74]);                                         // wrench handle
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(84, 74, 9.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#000'; ctx.fillRect(85, 70.5, 10, 7);            // the wrench's open jaw
  ctx.restore();
}

/** Draws the QR with its 4-module quiet zone inside a box of `box` dots; whole dots per module.
 *  Every label has the logo in the middle, so the code uses level H error correction (it still reads
 *  with up to 30% hidden); the logo covers about 6% of it, on a white border one module wide. */
function drawQr(ctx, text, x, y, box) {
  const q = qrMatrix(text, { ec: 'H' });
  const mod = Math.max(1, Math.floor(box / (q.size + 8)));
  const off = Math.floor((box - mod * q.size) / 2);
  ctx.fillStyle = '#000';
  for (let r = 0; r < q.size; r++) for (let c = 0; c < q.size; c++) if (q.get(r, c)) ctx.fillRect(x + off + c * mod, y + off + r * mod, mod, mod);
  // logo: an odd number of modules about 24% of the width, centred on the middle module
  let n = Math.round(q.size * 0.24); if (n % 2 === 0) n += 1;
  const start = (q.size - n) / 2;
  const lx = x + off + start * mod, ly = y + off + start * mod, ls = n * mod;
  ctx.fillStyle = '#fff'; ctx.fillRect(lx, ly, ls, ls);
  drawLogo(ctx, lx + mod, ly + mod, ls - mod * 2);
  ctx.fillStyle = '#000';
}

/** One label as a canvas. lab = {code, link, unit, name}; scale = dots per mm (8 for a label printer). */
export function drawQrLabel(lab, sizeKey, scale = 8, { upright = false } = {}) {
  const sz = QR_LABEL_SIZES[sizeKey] || QR_LABEL_SIZES['40x30'];
  if (sz.turn) {
    const up = drawUpright(lab, sz, scale);
    if (upright) return up; // the preview shows it the way it reads
    const cv = document.createElement('canvas'); cv.width = up.height; cv.height = up.width;
    const ctx = cv.getContext('2d');
    ctx.translate(cv.width, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(up, 0, 0);
    return cv;
  }
  const W = Math.round(sz.w * scale), H = Math.round(sz.h * scale);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic';
  const mm = (n) => Math.round(n * scale);
  const pad = mm(sz.h <= 20 ? 1 : 1.5);
  const title = lab.unit || lab.code;
  const sub = lab.unit ? lab.name : lab.name || 'Scan to link it to a unit';
  if (sz.w > sz.h) {
    // wide (30 x 20, 40 x 30): QR on the left, the words on the right
    const small = sz.h <= 20;
    const box = Math.min(H - pad, mm(23));
    drawQr(ctx, lab.link, 0, Math.floor((H - box) / 2), box);
    const tx = box + mm(0.5), tw = W - tx - pad / 2;
    let y = pad + 2;
    const tpx = fit(ctx, '700', SANS, title, tw, mm(small ? 4.5 : 6), mm(small ? 2.2 : 2.6));
    // a long name (a machine tag) goes on two lines rather than being cut short
    const tl = ctx.measureText(title).width > tw ? wrap2(ctx, title, tw) : [title];
    for (const line of tl) { ctx.fillText(clip(ctx, line, tw), tx, y + tpx); y += tpx + mm(small ? 0.3 : 0.5); }
    y += mm(small ? 0.2 : 0.3);
    const spx = mm(small ? 2.2 : 2.6);
    ctx.font = `400 ${spx}px ${SANS}`;
    const lines = small || tl.length > 1 ? (sub ? [clip(ctx, sub, tw)] : []) : wrap2(ctx, sub, tw).slice(0, 2);
    for (const line of lines) { ctx.fillText(line, tx, y + spx); y += spx + mm(0.6); }
    if (lab.unit) { fit(ctx, '400', MONO, lab.code, tw, mm(small ? 2 : 2.6), mm(1.4)); ctx.fillText(clip(ctx, lab.code, tw), tx, H - pad - (small ? 2 : mm(3))); }
    if (!small) { fit(ctx, '700', MONO, '>_ GARAGE TERMINAL', tw, mm(2.2), mm(1.4)); ctx.fillText(clip(ctx, '>_ GARAGE TERMINAL', tw), tx, H - pad + 2); }
  } else {
    // square or tall (50 x 50, 50 x 80, the 2 in squares): brand line, the QR, then the words under it
    const tall = sz.h > sz.w * 1.2;
    const brandPx = mm(sz.sheet ? 2.6 : 2.4);
    ctx.font = `700 ${brandPx}px ${MONO}`; ctx.textAlign = 'center'; ctx.fillText('>_ GARAGE TERMINAL', W / 2, pad + brandPx);
    // square: the name and the date/code each get their own line, so the date is never cut off
    const minText = mm(tall ? 22 : lab.unit && lab.name && lab.code ? 14 : 11);
    const box = Math.min(W - pad * 2, H - pad * 2 - brandPx - minText);
    const qy = pad + brandPx + mm(0.6);
    drawQr(ctx, lab.link, Math.floor((W - box) / 2), qy, box);
    let y = qy + box + mm(tall ? 2 : 0.5);
    const tw = W - pad * 2;
    const tpx = fit(ctx, '700', SANS, title, tw, mm(tall ? 9 : 5.5), mm(3)); ctx.fillText(clip(ctx, title, tw), W / 2, y + tpx); y += tpx + mm(tall ? 1.2 : 0.6);
    const spx = mm(tall ? 3.6 : 2.8);
    ctx.font = `400 ${spx}px ${SANS}`;
    if (tall) {
      for (const line of wrap2(ctx, sub, tw)) { ctx.fillText(line, W / 2, y + spx); y += spx + mm(0.8); }
      if (lab.unit) { ctx.font = `400 ${mm(3)}px ${MONO}`; ctx.fillText(clip(ctx, lab.code, tw), W / 2, H - pad); }
    } else {
      if (lab.unit && lab.name && lab.code) {
        ctx.fillText(clip(ctx, lab.name, tw), W / 2, y + spx); y += spx + mm(0.8);
        const cpx = fit(ctx, '400', MONO, lab.code, tw, spx, mm(1.8)); ctx.fillText(clip(ctx, lab.code, tw), W / 2, y + cpx);
      } else {
        ctx.fillText(clip(ctx, lab.unit ? lab.name || lab.code : sub, tw), W / 2, y + spx);
      }
    }
    ctx.textAlign = 'left';
  }
  return bw(cv);
}

/** 30 x 20 standing up: 20 mm wide, 30 tall. The QR across the top, then the unit, name and code. */
function drawUpright(lab, sz, scale) {
  const W = Math.round(sz.h * scale), H = Math.round(sz.w * scale);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic';
  const mm = (n) => Math.round(n * scale), pad = mm(0.8);
  drawQr(ctx, lab.link, 0, 0, W);
  const tw = W - pad * 2;
  let y = W - mm(1.2);
  ctx.textAlign = 'center';
  const title = lab.unit || lab.code;
  const tpx = fit(ctx, '700', SANS, title, tw, mm(4.2), mm(2.4)); ctx.fillText(clip(ctx, title, tw), W / 2, y + tpx); y += tpx + mm(0.4);
  const sub = lab.unit ? lab.name : lab.name || 'Scan to link it';
  if (sub) { const spx = fit(ctx, '400', SANS, sub, tw, mm(2.2), mm(1.7)); ctx.fillText(clip(ctx, sub, tw), W / 2, y + spx); y += spx + mm(0.4); }
  if (lab.unit) { fit(ctx, '400', MONO, lab.code, tw, mm(2.1), mm(1.4)); ctx.fillText(clip(ctx, lab.code, tw), W / 2, Math.min(H - pad, y + mm(2.1))); }
  ctx.textAlign = 'left';
  return bw(cv);
}

/** Pure black and white so a thermal printer prints it sharp. */
function bw(cv) {
  const ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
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
