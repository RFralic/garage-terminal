// tags.js: QR tags for the repair shop, printed on the label printer (Shop mode).
//
//   Key tag (a customer job): the job number big, the customer and machine, and the promised date.
//     Its QR is garageterminal.com/shop?job=<project id>, so the phone's camera, or Scan a tag on Home,
//     opens the job in Job_Board. Printed from the job's page (Job_Board → Key tag).
//   Machine tag (a machine in the Logbook, a customer's or your own): the machine's name and whose it
//     is. Its QR is garageterminal.com/shop?m=<machine id> and opens the machine's page (history, jobs,
//     + New job). Printed from the machine's page (Logbook → QR tag).
//
// Job_Board and the Logbook run inside the app (?shop=1) and ask for a tag with
// parent.postMessage({gt: 'tag', kind: 'job' | 'machine', ...}); src/pages/shop.js calls tagLabels()
// and openTags(). The labels are drawn by src/fleet/qrlabel.js (the Fleet unit labels: the same sizes,
// the logo in the QR, Save to phone for the Katasymbol, or Print).
import { QR_LABEL_SIZES, drawQrLabel, saveQrLabels, printQrLabels } from '../fleet/qrlabel.js';

const SIZE_KEY = 'gt-keytag-size';
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const txt = (v, n = 80) => String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const shortDay = (k) => (/^\d{4}-\d{2}-\d{2}$/.test(k) ? new Date(k + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');

/** Where a tag's QR goes. */
export const tagLink = (kind, id, origin = location.origin) => `${origin}/shop?${kind === 'job' ? 'job' : 'm'}=${encodeURIComponent(id)}`;

/**
 * A tag request from Job_Board or the Logbook -> labels for drawQrLabel ({code, link, unit, name}),
 * or [] if it doesn't look right.
 *   {kind: 'job', id, no: 'J-042', cust, machine, due: 'YYYY-MM-DD', drop: 'YYYY-MM-DD'}
 *   {kind: 'machine', id, name, owner}
 */
export function tagLabels(d, origin = location.origin, shop = '') {
  if (!d || !ID.test(String(d.id || ''))) return [];
  if (d.kind === 'job') {
    const no = txt(d.no, 20) || 'Job';
    const due = shortDay(String(d.due || '')), drop = shortDay(String(d.drop || ''));
    return [{ code: due ? `Due ${due}` : drop ? `In ${drop}` : txt(shop, 40), link: tagLink('job', d.id, origin), unit: no, name: [txt(d.cust, 50), txt(d.machine, 60)].filter(Boolean).join(' · ') }];
  }
  if (d.kind === 'machine') {
    return [{ code: txt(shop, 40), link: tagLink('machine', d.id, origin), unit: txt(d.name, 60) || 'Machine', name: txt(d.owner, 50) }];
  }
  return [];
}

/**
 * What a scanned code points to: {kind: 'job' | 'machine', id}, or null if it isn't one of our tags.
 * (A Fleet unit label, ?qr=..., is handled by Fleet.)
 */
export function readTag(text) {
  try {
    const u = new URL(String(text ?? '').trim());
    if (!/(^|\.)garageterminal\.com$|^localhost$|^127\.0\.0\.1$|\.web\.app$/.test(u.hostname) || !/^\/shop\/?$/.test(u.pathname)) return null;
    const j = u.searchParams.get('job'), m = u.searchParams.get('m');
    if (j && ID.test(j)) return { kind: 'job', id: j };
    if (m && ID.test(m)) return { kind: 'machine', id: m };
  } catch { /* not a link */ }
  return null;
}

// ---------- the print pop-up --------------------------------------------------------------------

let box = null, labs = [], back = null, onClose = null;
const sizeNow = () => { try { const v = localStorage.getItem(SIZE_KEY); return QR_LABEL_SIZES[v] ? v : '40x30'; } catch { return '40x30'; } };

function build() {
  box = document.createElement('div');
  box.className = 'sh-paid';
  box.id = 'shTag';
  box.hidden = true;
  box.innerHTML = `<div class="sh-paid-box" role="dialog" aria-modal="true" aria-labelledby="shTagH">
    <h2 id="shTagH"></h2>
    <p id="shTagT"></p>
    <label class="sh-tagsize"><span class="sh-sub">Print on</span><select class="sh-select" data-tagsize>${Object.entries(QR_LABEL_SIZES).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('')}</select></label>
    <div class="fl-qrprev" data-tagprev></div>
    <div class="sh-paid-btns"><button type="button" class="sh-btn" data-tagsave>Save to phone</button><button type="button" class="sh-btn ghost" data-tagprint>Print</button><button type="button" class="sh-linkbtn" data-tagdone>Done</button></div>
    <p class="sh-paid-msg" role="status" data-tagmsg></p>
  </div>`;
  document.body.append(box);
  box.addEventListener('click', async (e) => {
    if (e.target === box || e.target.closest('[data-tagdone]')) { closeTags(); return; }
    const msg = box.querySelector('[data-tagmsg]');
    if (e.target.closest('[data-tagsave]')) {
      msg.textContent = 'Saving…';
      try { await saveQrLabels(labs, sizeNow()); msg.textContent = 'Saved. In the Katasymbol app, start a label of this size, add the saved image, stretch it to fill and print.'; } catch (err) { msg.textContent = "Couldn't save it: " + (err.message || err); }
      return;
    }
    if (e.target.closest('[data-tagprint]')) {
      msg.textContent = printQrLabels(labs, sizeNow()) ? 'The print dialog opened in a new tab.' : 'Allow pop-ups for garageterminal.com to print, or use Save to phone.';
    }
  });
  box.querySelector('[data-tagsize]').addEventListener('change', (e) => {
    try { localStorage.setItem(SIZE_KEY, e.target.value); } catch { /* private window */ }
    draw();
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeTags(); } });
}

function draw() {
  const k = sizeNow(), sz = QR_LABEL_SIZES[k];
  box.querySelector('[data-tagsize]').value = k;
  box.querySelector('[data-tagsave]').hidden = !!sz.sheet;
  box.querySelector('[data-tagprint]').className = 'sh-btn' + (sz.sheet ? '' : ' ghost');
  const prev = box.querySelector('[data-tagprev]');
  const c = drawQrLabel(labs[0], k, 8, { upright: true });
  c.className = 'fl-qrimg'; c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Tag preview: ' + [labs[0].unit, labs[0].name].filter(Boolean).join(', '));
  prev.replaceChildren(c);
  box.querySelector('[data-tagmsg]').textContent = sz.sheet ? 'Prints 2 in squares, 12 to a Letter page with cut lines.' : '';
}

/** Opens the pop-up for these labels. kind: 'job' | 'machine'. */
export function openTags(list, kind, closed) {
  if (!list.length) return;
  if (!box) build();
  labs = list; onClose = closed || null;
  back = document.activeElement;
  box.querySelector('#shTagH').textContent = kind === 'job' ? `Key tag for ${list[0].unit}` : `QR tag for ${list[0].unit}`;
  box.querySelector('#shTagT').textContent = kind === 'job'
    ? 'Hang it on the keys or the machine. Scan it with the phone\'s camera, or Scan a tag on Home, to open this job.'
    : 'Stick it on the machine. Scan it with the phone\'s camera, or Scan a tag on Home, to open its history and start a job.';
  box.hidden = false;
  draw();
  box.querySelector('[data-tagsave]:not([hidden]), [data-tagprint]').focus();
}
export const tagsOpen = () => !!box && !box.hidden;
export function closeTags() {
  if (!box || box.hidden) return;
  box.hidden = true;
  if (back && back.focus) try { back.focus(); } catch { /* gone */ }
  if (onClose) onClose();
}
