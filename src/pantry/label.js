// label.js: homemade-batch labels for a thermal label printer.
//
// Made for the Katasymbol (Supvan) T50M, which has no open way to print to it
// straight from a web page, so the label is saved as an image to print from
// the Katasymbol app (add Image, stretch to fill, print one per jar).
//
// Each image is the label's exact size in printer dots at 203 dpi (8 dots per mm),
// pure black and white (no gray, so bars and text print sharp), with the
// 203 dpi setting stored in the PNG. Tested Nov 16, 2026: the 30 × 20 mm label
// printed on the T50M and scanned in the Logbook.
//
// renderQuickLabel (below) is the barcode-free sibling: a header plus freeform
// body text, for anything that isn't a saved pantry item (a tool label, a bin,
// a one-off note). Opened straight from the Pantry tab ("Quick label"), no item
// or batch needed.

import { code128cModules, code128cWidth, QUIET } from './code128.js';
import { fmtMDY, fmtMY, spacedCode } from './logic.js';

import { qrMatrix } from '../lib/qr.js';

export const DPI = 203;
const DOTS_PER_MM = 8;

export const LABEL_SIZES = {
  '30x20': { w: 30, h: 20, name: '30 × 20 mm', hint: 'Name, date, barcode' },
  '40x30': { w: 40, h: 30, name: '40 × 30 mm', hint: 'Name, method, dates, notes, barcode' },
  '50x80': { w: 50, h: 80, name: '50 × 80 mm', hint: 'Everything, plus notes and directions' },
};
/** The directions on their own (as many labels as they need), in two sizes. */
export const DIRECTIONS = { key: 'directions', w: 50, h: 80, name: 'Directions only', hint: '50 × 80 mm, just the directions' };
export const DIRECTIONS_SMALL = { key: 'directions40', w: 40, h: 30, name: 'Directions only', hint: '40 × 30 mm, just the directions' };
export const DIRECTION_SIZES = { [DIRECTIONS.key]: DIRECTIONS, [DIRECTIONS_SMALL.key]: DIRECTIONS_SMALL };

/** Title only: just the name, big, for jars given away (small sizes only). */
export const TITLE_SIZES = {
  title30: { key: 'title30', w: 30, h: 20, name: 'Title only', hint: '30 × 20 mm, just the name' },
  title40: { key: 'title40', w: 40, h: 30, name: 'Title only', hint: '40 × 30 mm, just the name' },
};

// How each directions label is laid out (dots). body: largest → smallest text; it never
// goes below the smallest, and runs onto more labels instead.
const DIR_LAYOUT = {
  directions: { m: 16, top: 16, name: [40, 22], nameH: 52, rule: 3, gap: 10, head: 18, headH: 26, body: [24, 18], lh: 1.28, pad: 8, foot: 18, footH: 34 },
  directions40: { m: 10, top: 8, name: [26, 16], nameH: 30, rule: 2, gap: 5, head: 13, headH: 18, body: [19, 15], lh: 1.25, pad: 4, foot: 14, footH: 22 },
};

const SANS = 'Inter, "Helvetica Neue", Arial, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';

/** Waits for the label fonts, so the first label isn't drawn in a fallback font. */
export async function fontsReady() {
  if (!document.fonts) return;
  await Promise.all([
    document.fonts.load(`700 24px ${SANS}`), document.fonts.load(`400 18px ${SANS}`), document.fonts.load(`400 18px ${MONO}`),
  ]).catch(() => {});
}

function fitFont(ctx, weight, family, text, maxW, start, min) {
  for (let px = start; px > min; px--) {
    ctx.font = `${weight} ${px}px ${family}`;
    if (ctx.measureText(text).width <= maxW) return px;
  }
  ctx.font = `${weight} ${min}px ${family}`;
  return min;
}

function wrap(ctx, text, maxW) {
  const lines = [];
  let cur = '';
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    const t = cur ? cur + ' ' + w : w;
    if (ctx.measureText(t).width <= maxW || !cur) cur = t;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Wraps text that may have line breaks (numbered steps): each line wrapped on its own, blank lines kept. */
function wrapText(ctx, text, maxW) {
  const out = [];
  for (const para of String(text || '').replace(/\r/g, '').split('\n')) {
    if (!para.trim()) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    out.push(...wrap(ctx, para, maxW));
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

/**
 * Directions as lines to draw: [{ t, x }] (x = indent in dots). Plain keeps the text as
 * written; 'bullet' and 'number' make each line an item with a hanging indent (any
 * 1. / - / • already typed at the start is dropped so it isn't doubled).
 */
function listLines(ctx, text, maxW, style) {
  if (style !== 'bullet' && style !== 'number') return wrapText(ctx, text, maxW).map((t) => ({ t, x: 0 }));
  const items = String(text || '').replace(/\r/g, '').split('\n')
    .map((t) => t.trim().replace(/^(?:\d+\s*[.)]|[-*•·])\s+/, '').trim()).filter(Boolean);
  const out = [];
  items.forEach((item, i) => {
    const prefix = style === 'bullet' ? '\u2022  ' : `${i + 1}.  `;
    const pw = Math.ceil(ctx.measureText(prefix).width);
    wrap(ctx, item, Math.max(10, maxW - pw)).forEach((ln, li) => out.push(li === 0 ? { t: prefix + ln, x: 0 } : { t: ln, x: pw }));
  });
  return out;
}

/** Draws up to `max` lines; if there are more, the last one ends with a pointer to the app. */
function drawLines(ctx, lines, x, y, lineH, max, maxW) {
  const shown = lines.slice(0, max);
  if (lines.length > max && max > 0) {
    let last = shown[max - 1];
    const more = ' …more in the Pantry app';
    while (last && ctx.measureText(last + more).width > maxW) last = last.slice(0, -1);
    shown[max - 1] = (last || '').trimEnd() + more;
  }
  for (const line of shown) { ctx.fillText(line, x, y); y += lineH; }
  return y;
}

function bars(ctx, digits, x, y, module, height) {
  let cx = x + QUIET * module;
  for (const m of code128cModules(digits)) {
    if (m) ctx.fillRect(cx, y, module, height);
    cx += module;
  }
}

/**
 * Draws a label. `d` = { name, method, size, made, useBy, notes, household, code, batch }
 * (dates as "YYYY-MM-DD", code = the 8-digit batch code). Returns a canvas.
 */
export function renderLabel(d, sizeKey) {
  const s = LABEL_SIZES[sizeKey];
  const W = s.w * DOTS_PER_MM, H = s.h * DOTS_PER_MM;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000'; ctx.textBaseline = 'top';
  const made = d.made ? `Made ${fmtMDY(d.made)}` : '';
  const useBy = d.useBy ? `Use by ${fmtMY(d.useBy)}` : '';
  const center = (t, y) => { ctx.textAlign = 'center'; ctx.fillText(t, W / 2, y); ctx.textAlign = 'left'; };
  const barsCentered = (module, y, h) => bars(ctx, d.code, Math.floor((W - code128cWidth(d.code, module)) / 2), y, module, h);

  if (sizeKey === '30x20') {
    fitFont(ctx, 700, SANS, d.name, W - 16, 24, 14);
    center(d.name, 4);
    if (made) { fitFont(ctx, 700, SANS, made, W - 16, 18, 12); center(made, 32); }
    barsCentered(2, made ? 56 : 40, made ? 72 : 88);
    ctx.font = `400 18px ${MONO}`;
    center(spacedCode(d.code), 133);
  } else if (sizeKey === '40x30') {
    const m = 10;
    fitFont(ctx, 700, SANS, d.name, W - 2 * m, 30, 16);
    ctx.fillText(d.name, m, 8);
    const l1 = [d.method, d.size].filter(Boolean).join(' · ');
    const l2 = [made, useBy].filter(Boolean).join(' · ');
    if (l1) { fitFont(ctx, 400, SANS, l1, W - 2 * m, 18, 12); ctx.fillText(l1, m, 46); }
    if (l2) { fitFont(ctx, 400, SANS, l2, W - 2 * m, 18, 12); ctx.fillText(l2, m, 70); }
    // Notes: up to two short lines above the barcode, which gets shorter to make room.
    let barTop = 102;
    if (d.notes) {
      ctx.font = `400 16px ${SANS}`;
      const lines = wrapText(ctx, d.notes, W - 2 * m).filter(Boolean);
      const shown = lines.slice(0, 2);
      if (lines.length > 2) { let t = shown[1]; while (t && ctx.measureText(t + '…').width > W - 2 * m) t = t.slice(0, -1); shown[1] = t + '…'; }
      let y = 94;
      for (const line of shown) { ctx.fillText(line, m, y); y += 18; }
      barTop = y + 4;
    }
    barsCentered(3, barTop, 206 - barTop);
    ctx.font = `400 19px ${MONO}`;
    center(spacedCode(d.code), 213);
  } else {
    const m = 16;
    let y = 16;
    if (d.household) {
      fitFont(ctx, 700, SANS, d.household.toUpperCase(), W - 2 * m, 18, 12);
      ctx.fillText(d.household.toUpperCase(), m, y);
      y += 32;
      ctx.fillRect(m, y, W - 2 * m, 3);
      y += 16;
    }
    ctx.font = `700 44px ${SANS}`;
    for (const line of wrap(ctx, d.name, W - 2 * m).slice(0, 3)) {
      fitFont(ctx, 700, SANS, line, W - 2 * m, 44, 24);
      ctx.fillText(line, m, y);
      y += 52;
    }
    y += 6;
    // With directions, the rows and the barcode get shorter to leave room for them.
    const dense = !!d.directions;
    const barH = dense ? 80 : 150;
    const rowPx = dense ? 21 : 25, rowH = dense ? 28 : 36;
    const isCount = /\b(count|pieces|servings)$/.test(d.size || '');
    const rows = [['Method', d.method], [isCount ? 'Count' : 'Size', d.size], ['Made', d.made && fmtMDY(d.made)], ['Use by', d.useBy && fmtMY(d.useBy)]].filter((r) => r[1]);
    for (const [k, v] of rows) {
      ctx.font = `400 ${rowPx}px ${SANS}`;
      ctx.fillText(k, m, y);
      fitFont(ctx, 700, SANS, v, W - 2 * m - 110, rowPx, 14);
      ctx.textAlign = 'right'; ctx.fillText(v, W - m, y); ctx.textAlign = 'left';
      y += rowH;
    }
    const bottom = H - 16 - 32 - 8 - barH - 12; // above the barcode
    if (d.notes) {
      y += 4;
      ctx.fillRect(m, y, W - 2 * m, 2);
      y += 14;
      ctx.font = `400 21px ${SANS}`;
      const lines = wrapText(ctx, d.notes, W - 2 * m);
      const room = Math.max(0, Math.floor((bottom - y) / 27));
      y = drawLines(ctx, lines, m, y, 27, d.directions ? Math.min(room, 2) : room, W - 2 * m);
    }
    if (d.directions && bottom - y >= 60) {
      y += 6;
      ctx.fillRect(m, y, W - 2 * m, 2);
      y += 12;
      ctx.font = `700 18px ${SANS}`;
      ctx.fillText('DIRECTIONS', m, y);
      y += 26;
      ctx.font = `400 17px ${SANS}`;
      y = drawLines(ctx, wrapText(ctx, d.directions, W - 2 * m), m, y, 21, Math.max(0, Math.floor((bottom - y) / 21)), W - 2 * m);
    }
    const module = code128cWidth(d.code, 4) <= W ? 4 : 3;
    barsCentered(module, H - 16 - 30 - 8 - barH, barH);
    ctx.font = `400 23px ${MONO}`;
    center(`${spacedCode(d.code)}  ·  Batch ${d.batch}`, H - 16 - 28);
  }

  toBlackAndWhite(ctx, W, H);
  return c;
}

/**
 * The directions on their own: the name, then the directions, on as many labels as they
 * need (50 × 80 mm, or 40 × 30 mm with sizeKey 'directions40'). Text never shrinks below a
 * readable size. d.listStyle: 'plain' (as written), 'bullet' or 'number' (one item per
 * line, like Quick labels). Returns an array of canvases.
 */
export function renderDirections(d, sizeKey = 'directions') {
  const S = DIRECTION_SIZES[sizeKey] || DIRECTIONS;
  const Lo = DIR_LAYOUT[S.key];
  const W = S.w * DOTS_PER_MM, H = S.h * DOTS_PER_MM, m = Lo.m;
  const scratch = document.createElement('canvas').getContext('2d');
  // Largest text that fits on one label; otherwise the smallest, over several.
  let px = Lo.body[0], lines, lineH, perPage;
  const headH = Lo.top + Lo.nameH + Lo.rule + Lo.gap + Lo.headH; // name, rule, "DIRECTIONS"
  const footH = Lo.footH;
  for (; px >= Lo.body[1]; px -= 1) {
    scratch.font = `400 ${px}px ${SANS}`;
    lines = listLines(scratch, d.directions, W - 2 * m, d.listStyle);
    lineH = Math.round(px * Lo.lh);
    perPage = Math.max(1, Math.floor((H - headH - footH - Lo.pad) / lineH));
    if (lines.length <= perPage) break;
  }
  if (px < Lo.body[1]) px = Lo.body[1];
  const pages = [];
  for (let i = 0; i < Math.max(1, lines.length); i += perPage) pages.push(lines.slice(i, i + perPage));
  return pages.map((pageLines, n) => {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#000'; ctx.textBaseline = 'top';
    let y = Lo.top;
    fitFont(ctx, 700, SANS, d.name, W - 2 * m, Lo.name[0], Lo.name[1]);
    let name = d.name;
    while (name.length > 1 && ctx.measureText(name).width > W - 2 * m) name = name.slice(0, -2) + '…';
    ctx.fillText(name, m, y); y += Lo.nameH;
    ctx.fillRect(m, y, W - 2 * m, Lo.rule); y += Lo.rule + Lo.gap;
    ctx.font = `700 ${Lo.head}px ${SANS}`;
    ctx.fillText(pages.length > 1 ? `DIRECTIONS  ${n + 1} of ${pages.length}` : 'DIRECTIONS', m, y); y += Lo.headH;
    ctx.font = `400 ${px}px ${SANS}`;
    for (const line of pageLines) { ctx.fillText(line.t, m + line.x, y); y += lineH; }
    ctx.font = `400 ${Lo.foot}px ${MONO}`;
    ctx.textAlign = 'center';
    // The footer: batch number and made date (either can be turned off in the label window).
    ctx.fillText([d.batch ? `Batch ${d.batch}` : '', d.made ? (d.batch ? 'made ' : 'Made ') + fmtMDY(d.made) : ''].filter(Boolean).join('  ·  '), W / 2, H - footH + (S.key === 'directions' ? 6 : 4));
    ctx.textAlign = 'left';
    toBlackAndWhite(ctx, W, H);
    return c;
  });
}

/**
 * Title only: the name, as big as fits (bold, centered, up to 3 lines), nothing else:
 * no barcode, batch or dates. For a jar that's a gift rather than for the pantry.
 */
export function renderTitle(d, sizeKey = 'title40') {
  const S = TITLE_SIZES[sizeKey] || TITLE_SIZES.title40;
  const W = S.w * DOTS_PER_MM, H = S.h * DOTS_PER_MM, m = S.key === 'title30' ? 10 : 14;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
  const text = String(d.name || 'Homemade').trim();
  const maxW = W - 2 * m, maxH = H - 2 * m;
  let px = S.key === 'title30' ? 56 : 80, lines = [text], lh = px;
  for (; px >= 14; px -= 2) {
    ctx.font = `700 ${px}px ${SANS}`;
    lines = wrap(ctx, text, maxW);
    lh = Math.round(px * 1.12);
    if (lines.length <= 3 && !lines.some((l) => ctx.measureText(l).width > maxW) && lines.length * lh - (lh - px) <= maxH) break;
  }
  ctx.font = `700 ${px}px ${SANS}`;
  lines = lines.slice(0, 3);
  const block = lines.length * lh - (lh - px);
  let y = Math.round((H - block) / 2 + px * 0.86);
  for (let ln of lines) {
    while (ln.length > 1 && ctx.measureText(ln).width > maxW) ln = ln.slice(0, -2) + '…';
    ctx.fillText(ln, W / 2, y); y += lh;
  }
  toBlackAndWhite(ctx, W, H);
  return c;
}

// ---------- quick labels: freeform header + body, no pantry item or barcode needed -----

/**
 * A freeform label with no pantry item behind it: a header, an optional small
 * section heading (e.g. "Directions" or "Ingredients"), free body text (plain,
 * bulleted or numbered), and an optional small footer line. No barcode, so it
 * never needs a saved item or a batch number.
 *
 * `d` = { header, section, body (one item per line), listStyle: 'plain' | 'bullet' | 'number',
 *         headerStyle: 'rule' | 'band' | 'plain', align: 'left' | 'center' | 'right', footer }
 */
export function renderQuickLabel(d, sizeKey) {
  const s = LABEL_SIZES[sizeKey];
  const W = s.w * DOTS_PER_MM, H = s.h * DOTS_PER_MM;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';

  const m = Math.round(W * 0.05);
  const align = d.align === 'center' || d.align === 'right' ? d.align : 'left';
  const ax = (left, right) => (align === 'center' ? (left + right) / 2 : align === 'right' ? right : left);
  const setAlign = () => { ctx.textAlign = align; };
  const scale = W / (40 * DOTS_PER_MM); // 40mm wide is the baseline the font sizes below are tuned for
  const headerPx = Math.max(14, Math.round(26 * scale));
  const sectionPx = Math.max(9, Math.round(13 * scale));
  const bodyPx = Math.max(10, Math.round(15 * scale));
  const footerPx = Math.max(8, Math.round(11 * scale));
  const headerStyle = d.headerStyle === 'band' || d.headerStyle === 'plain' ? d.headerStyle : 'rule';

  // header
  ctx.font = `700 ${headerPx}px ${SANS}`;
  const headerLines = wrap(ctx, d.header || 'Label', W - 2 * m).slice(0, 2);
  const headerLineH = Math.round(headerPx * 1.18);
  const headerPad = headerStyle === 'band' ? Math.round(m * 0.6) : Math.round(m * 0.35);
  const headerBoxH = headerLines.length * headerLineH + headerPad * 2;
  if (headerStyle === 'band') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, headerBoxH); ctx.fillStyle = '#fff'; }
  else ctx.fillStyle = '#000';
  setAlign();
  let hy = headerPad + headerPx;
  for (const line of headerLines) { ctx.fillText(line, ax(m, W - m), hy); hy += headerLineH; }
  ctx.fillStyle = '#000';
  let y = headerBoxH;
  if (headerStyle === 'rule') {
    y += Math.round(m * 0.25);
    ctx.fillRect(m, y, W - 2 * m, Math.max(2, Math.round(2 * scale)));
    y += Math.round(m * 0.55);
  } else {
    y += Math.round(m * 0.3);
  }

  // section heading
  if (d.section) {
    ctx.font = `700 ${sectionPx}px ${SANS}`;
    setAlign();
    y += sectionPx;
    ctx.fillText(String(d.section).toUpperCase(), ax(m, W - m), y);
    y += Math.round(sectionPx * 0.45);
  }

  // footer: measured first so the body knows where to stop
  const footerText = (d.footer || '').trim();
  const footerH = footerText ? Math.round(footerPx * 1.7) + Math.round(m * 0.3) : 0;
  const bottomLimit = H - footerH - Math.round(m * 0.3);

  // body
  ctx.font = `400 ${bodyPx}px ${SANS}`;
  setAlign();
  const lineH = Math.round(bodyPx * 1.32);
  const maxW = W - 2 * m;
  const items = String(d.body || '').split('\n').map((t) => t.trim()).filter(Boolean);
  y += bodyPx;
  if (!items.length) {
    ctx.globalAlpha = 0.4;
    for (const ln of wrap(ctx, 'Your text goes here', maxW)) { if (y > bottomLimit) break; ctx.fillText(ln, ax(m, W - m), y); y += lineH; }
    ctx.globalAlpha = 1;
  } else if (d.listStyle === 'bullet' || d.listStyle === 'number') {
    ctx.textAlign = 'left';
    items.forEach((item, i) => {
      const prefix = d.listStyle === 'bullet' ? '\u2022  ' : `${i + 1}.  `;
      const pw = ctx.measureText(prefix).width;
      wrap(ctx, item, Math.max(10, maxW - pw)).forEach((ln, li) => {
        if (y > bottomLimit) return;
        ctx.fillText(li === 0 ? prefix + ln : ln, li === 0 ? m : m + pw, y);
        y += lineH;
      });
    });
  } else {
    for (const item of items) {
      for (const ln of wrap(ctx, item, maxW)) { if (y > bottomLimit) break; ctx.fillText(ln, ax(m, W - m), y); y += lineH; }
      y += Math.round(lineH * 0.15);
    }
  }

  if (footerText) {
    ctx.font = `400 ${footerPx}px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.globalAlpha = 0.75;
    ctx.fillText(footerText, W / 2, H - Math.round(m * 0.5));
    ctx.globalAlpha = 1;
  }

  toBlackAndWhite(ctx, W, H);
  return c;
}

/** The Pantry icon (public/img/pantry-icon.svg) in black and white for a thermal printer:
 *  the dark tile, the jar lid, the jar, and its barcode label. s = size in dots. */
function drawPantryLogo(ctx, x, y, s) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(s / 100, s / 100);
  const rr = (x0, y0, w, h, r) => { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x0, y0, w, h, r); else ctx.rect(x0, y0, w, h); };
  ctx.fillStyle = '#000'; rr(0, 0, 100, 100, 22); ctx.fill();
  ctx.fillStyle = '#fff'; rr(31, 14, 38, 12, 3); ctx.fill();          // lid
  rr(28, 30, 44, 57, 7); ctx.fill();                                   // jar
  ctx.fillStyle = '#000'; rr(35, 45, 30, 24, 2); ctx.fill();           // label
  ctx.fillStyle = '#fff'; rr(38, 48, 24, 18, 1); ctx.fill();
  ctx.fillStyle = '#000';
  for (const bx of [40, 48, 55]) ctx.fillRect(bx, 50, 5, 14); // bars: three thick ones, so they print apart when small
  ctx.restore();
}

/**
 * A recipe card label, 30 × 20 mm only (240 × 160 dots): the recipe's QR on the left at the
 * full label height (whole dots per module, 2-module quiet zone; the label edge adds more),
 * the Pantry logo, the recipe name and "SCAN ME" on the right. d = { name, link }.
 */
export function renderRecipeLabel(d) {
  const W = 30 * DOTS_PER_MM, H = 20 * DOTS_PER_MM;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  const q = qrMatrix(d.link, { ec: 'M' });
  const quiet = 2;
  const mod = Math.max(1, Math.floor(H / (q.size + quiet * 2)));
  const box = mod * (q.size + quiet * 2);
  const ox = mod * quiet, oy = Math.floor((H - box) / 2) + mod * quiet;
  ctx.fillStyle = '#000';
  for (let r = 0; r < q.size; r++) for (let col = 0; col < q.size; col++) if (q.get(r, col)) ctx.fillRect(ox + col * mod, oy + r * mod, mod, mod);

  // right side: the Pantry logo and PANTRY, the name (bold, as big as fits), then SCAN ME
  const tx = box + 2, tw = W - tx - 6;
  const logo = 40;
  drawPantryLogo(ctx, tx, 6, logo);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `700 11px ${MONO}`;
  const brand = ctx.measureText('PANTRY').width <= tw - logo - 4 ? 'PANTRY' : 'GT';
  ctx.fillText(brand, tx + logo + 4, 6 + logo / 2 + 4);

  const footPx = 12;
  const footY = H - 10;
  const top = 6 + logo + 6;
  const maxBottom = footY - footPx - 2;
  let px = 20, lines = [];
  for (; px >= 11; px--) {
    ctx.font = `700 ${px}px ${SANS}`;
    lines = wrap(ctx, d.name || 'Recipe', tw);
    const lh = Math.round(px * 1.12);
    if (!lines.some((ln) => ctx.measureText(ln).width > tw) && top + px + (lines.length - 1) * lh <= maxBottom) break;
  }
  ctx.font = `700 ${px}px ${SANS}`;
  const lh = Math.round(px * 1.12);
  let y = top + px;
  for (const ln of wrap(ctx, d.name || 'Recipe', tw)) {
    if (y > maxBottom) break;
    let t = ln;
    while (t.length > 1 && ctx.measureText(t).width > tw) t = t.slice(0, -2) + '…';
    // last line that fits but more words follow: end it with …
    if (y + lh > maxBottom && ln !== wrap(ctx, d.name || 'Recipe', tw).slice(-1)[0]) {
      while (t.length > 1 && ctx.measureText(t + '…').width > tw) t = t.slice(0, -1);
      t += '…';
    }
    ctx.fillText(t, tx, y); y += lh;
  }
  ctx.font = `700 ${footPx}px ${MONO}`;
  ctx.fillText('SCAN ME', tx, footY);
  toBlackAndWhite(ctx, W, H);
  return c;
}

/** "recipe-grandmas-biscuits-30x20mm.png" */
export function recipeLabelFileName(name) {
  const slug = String(name || 'recipe').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'recipe';
  return `recipe-${slug}-30x20mm.png`;
}

/** "quicklabel-taco-seasoning.png" */
export function quickLabelFileName(d) {
  const slug = String(d.header || 'label').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'label';
  return `quicklabel-${slug}.png`;
}

function toBlackAndWhite(ctx, W, H) {
  // Pure black and white: no gray edges on the text.
  const img = ctx.getImageData(0, 0, W, H);
  const p = img.data;
  for (let i = 0; i < p.length; i += 4) {
    const v = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000 < 140 ? 0 : 255;
    p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

// ---------- PNG with the 203 dpi setting stored in it ------------------------------

let crcTable;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Sets a PNG's pixels-per-metre (pHYs) chunk: added after the header, replacing any old one. */
export function withDpi(png, dpi = DPI) {
  const ppm = Math.round(dpi / 0.0254);
  const phys = new Uint8Array(21);
  const v = new DataView(phys.buffer);
  v.setUint32(0, 9);
  phys.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  v.setUint32(8, ppm); v.setUint32(12, ppm); phys[16] = 1; // unit: metre
  v.setUint32(17, crc32(phys.subarray(4, 17)));
  const src = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts = [png.subarray(0, 8)]; // signature
  for (let at = 8; at + 12 <= png.length;) {
    const len = src.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const end = at + 12 + len;
    if (type !== 'pHYs') parts.push(png.subarray(at, end));
    if (type === 'IHDR') parts.push(phys);
    at = end;
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** The canvas as a PNG Blob marked 203 dpi. */
export async function labelBlob(canvas) {
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return new Blob([withDpi(bytes)], { type: 'image/png' });
}

/** "label-strawberry-jam-batch42-40x30mm.png" */
export function labelFileName(d, sizeKey, page = 0, pages = 1) {
  const slug = String(d.name || 'label').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'label';
  if (TITLE_SIZES[sizeKey]) return `title-${slug}-${TITLE_SIZES[sizeKey].w}x${TITLE_SIZES[sizeKey].h}mm.png`;
  if (DIRECTION_SIZES[sizeKey]) {
    const S = DIRECTION_SIZES[sizeKey];
    return `directions-${slug}-batch${d.batch}${pages > 1 ? `-${page + 1}of${pages}` : ''}-${S.w}x${S.h}mm.png`;
  }
  return `label-${slug}-batch${d.batch}-${sizeKey}mm.png`;
}

/**
 * Saves the image to the device: on Android it lands in Downloads (and shows in
 * the Gallery's Download album), on a computer in the downloads folder.
 *
 * This is the reliable path for the Katasymbol app: sharing an image straight
 * into it opens it as a full-page picture print, not a label. Starting a label
 * in Katasymbol and adding the saved image to it prints at the label's size.
 */
export function saveToPhone(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fileName;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** True where the phone's share sheet can take an image file. */
export function canShareImages() {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'x.png', { type: 'image/png' })] }));
  } catch { return false; }
}

/** Opens the phone's share sheet with the image. Returns "shared" or "cancelled". */
export async function shareImage(blob, fileName) {
  try {
    await navigator.share({ files: [new File([blob], fileName, { type: 'image/png' })], title: fileName });
    return 'shared';
  } catch (e) {
    if (e && e.name === 'AbortError') return 'cancelled';
    throw e;
  }
}
