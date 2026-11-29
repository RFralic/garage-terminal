// daily.js: the daily shop email (Garage Terminal shop app → Settings → Daily shop email).
//
// buildShopDay() works out the shop's day from the owner's Job_Board jobs and Logbook
// inventory; renderShopDay() turns it into the email (HTML + plain text). Pure functions,
// no Firebase, so scripts/send-shop-emails.mjs, the tests and a preview can all use them.
//
//   Today        what's coming in (drop-offs, pickups from the customer) and going back
//                (customer pickups, deliveries), by time, against the daily job limit
//   Promised     customer jobs promised by today that aren't ready (overdue / today), and
//                jobs promised in the next 3 days whose parts aren't in yet (at risk)
//   Ready        ready for pickup with no pickup booked, or a pickup day already gone by
//   Parts        job parts to order, job parts ordered and late, inventory running low
//
// Only customer jobs (kind 'customer') that aren't Done. Never prices or phone numbers.

import { buildBrief } from '../brief/brief.js';
import { dateKey, fmtLongDate, fmtShortDate } from '../brief/time.js';

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DEFAULT_DAYS = [1, 2, 3, 4, 5, 6]; // Mon–Sat
export const DEFAULT_TIME = { hour: 6, minute: 30 };
const AT_RISK_DAYS = 3;

const addDays = (key, n) => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const day10 = (v) => (v ? String(v).slice(0, 10) : '');
const jobNo = (p) => (p.jobNo ? 'J-' + String(p.jobNo).padStart(3, '0') : '');
const allParts = (p) => [
  ...(Array.isArray(p.parts) ? p.parts : []),
  ...(Array.isArray(p.tasks) ? p.tasks : []).flatMap((t) => (t && Array.isArray(t.parts) ? t.parts : [])),
].filter(Boolean);
const who = (p) => String((p.customer && p.customer.name) || '').trim();
const jobLabel = (p) => [jobNo(p), who(p)].filter(Boolean).join(' · ') || String(p.title || '').trim() || 'Customer job';
const machineOf = (p) => String(p.machine || p.title || '').trim();
/** "6:30 AM" from "06:30"; '' when not a time. */
export function fmtHm(t) {
  if (!/^\d{1,2}:\d{2}/.test(t || '')) return '';
  const [h, mi] = String(t).split(':').map(Number);
  return `${(h % 12) || 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const partsNotIn = (p, by) => allParts(p).filter((x) => x.status === 'To order' || (x.status === 'Ordered' && (!x.expected || day10(x.expected) > by)));

/**
 * The shop's day. projects = the owner's Job_Board projects, records = their Logbook records,
 * shop = trackerSettings/shop ({ name, dayLimit, delivery }).
 */
export function buildShopDay({ projects = [], records = [], shop = {}, nowMs = Date.now(), tz = 'America/New_York' }) {
  const today = dateKey(nowMs, tz);
  const delivery = shop.delivery === true;
  const jobs = projects.filter((p) => p && p.kind === 'customer' && p.status !== 'Done');
  const c = (p) => p.customer || {};

  const comingIn = jobs.filter((p) => c(p).dropOff === today).map((p) => ({
    time: c(p).dropTime || '',
    title: delivery && c(p).inBy === 'collect' ? `Pick up from ${who(p) || 'customer'}` : `${who(p) || 'Customer'} drops off`,
    detail: [jobNo(p), machineOf(p), delivery && c(p).inBy === 'collect' && c(p).address ? c(p).address : ''].filter(Boolean).join(' · '),
    collect: delivery && c(p).inBy === 'collect',
  }));
  const goingBack = jobs.filter((p) => c(p).pickup === today).map((p) => ({
    time: c(p).pickupTime || '',
    title: delivery && c(p).ret === 'deliver' ? `Deliver to ${who(p) || 'customer'}` : `${who(p) || 'Customer'} picks up`,
    detail: [jobNo(p), machineOf(p), p.status === 'Ready for pickup' ? 'ready' : (p.status || 'not started').toLowerCase(), delivery && c(p).ret === 'deliver' && c(p).address ? c(p).address : ''].filter(Boolean).join(' · '),
    notReady: p.status !== 'Ready for pickup',
  }));
  const byTime = (a, b) => (a.time || '99:99').localeCompare(b.time || '99:99');
  comingIn.sort(byTime); goingBack.sort(byTime);

  const notReady = jobs.filter((p) => p.status !== 'Ready for pickup');
  const promised = [];
  for (const p of notReady) {
    const k = day10(c(p).promised);
    if (!k) continue;
    if (k < today) promised.push({ state: 'over', key: k, title: jobLabel(p), detail: [machineOf(p), `promised ${fmtShortDate(k)}`, p.status].filter(Boolean).join(' · ') });
    else if (k === today) promised.push({ state: 'today', key: k, title: jobLabel(p), detail: [machineOf(p), 'promised today', p.status].filter(Boolean).join(' · ') });
    else if (k <= addDays(today, AT_RISK_DAYS)) {
      const missing = partsNotIn(p, k);
      if (missing.length) promised.push({ state: 'risk', key: k, title: jobLabel(p), detail: [machineOf(p), `promised ${fmtShortDate(k)}`, `${missing.length} part${missing.length === 1 ? '' : 's'} not in yet`].filter(Boolean).join(' · ') });
    }
  }
  const rank = { over: 0, today: 1, risk: 2 };
  promised.sort((a, b) => rank[a.state] - rank[b.state] || a.key.localeCompare(b.key));

  const ready = jobs.filter((p) => p.status === 'Ready for pickup' && (!c(p).pickup || c(p).pickup < today)).map((p) => ({
    title: jobLabel(p),
    detail: [machineOf(p), c(p).pickup ? `${delivery && c(p).ret === 'deliver' ? 'delivery' : 'pickup'} was ${fmtShortDate(c(p).pickup)}` : `no ${delivery && c(p).ret === 'deliver' ? 'delivery' : 'pickup'} booked`].filter(Boolean).join(' · '),
  }));

  const jobParts = jobs.flatMap((p) => allParts(p).map((x) => ({ x, p })));
  const toOrder = jobParts.filter(({ x }) => x.status === 'To order').map(({ x, p }) => ({
    title: String(x.name || 'Part').trim() || 'Part',
    detail: [x.number && '#' + x.number, (+x.qty > 1 ? `${x.qty} × ` : '') + jobLabel(p)].filter(Boolean).join(' · '),
  }));
  const late = jobParts.filter(({ x }) => x.status === 'Ordered' && x.expected && day10(x.expected) < today).map(({ x, p }) => ({
    title: String(x.name || 'Part').trim() || 'Part',
    detail: [x.number && '#' + x.number, jobLabel(p), `expected ${fmtShortDate(day10(x.expected))}`].filter(Boolean).join(' · '),
  }));
  const low = (buildBrief({ records, projects: [], nowMs, tz, sections: { today: false, upcoming: false, lowStock: true, maintenance: false, projects: false, pantryExpiring: false, pantryShopping: false } }).sections.lowStock || [])
    .filter((x) => !x.ordered || x.late);

  const limit = +shop.dayLimit > 0 ? Math.round(+shop.dayLimit) : 0;
  const bits = [];
  if (comingIn.length) bits.push(`${comingIn.length} coming in`);
  if (goingBack.length) bits.push(`${goingBack.length} going back`);
  const overN = promised.filter((x) => x.state === 'over').length;
  if (overN) bits.push(`${overN} overdue`);
  const riskN = promised.filter((x) => x.state === 'risk').length;
  if (riskN) bits.push(`${riskN} at risk`);
  if (toOrder.length) bits.push(`${toOrder.length} part${toOrder.length === 1 ? '' : 's'} to order`);

  return {
    today, tz,
    shopName: String(shop.name || '').trim() || 'Your shop',
    dateLabel: fmtLongDate(today),
    delivery, limit,
    comingIn, goingBack, promised, ready,
    parts: { toOrder, late, low },
    openJobs: jobs.length,
    summary: bits.join(' · ') || 'A quiet day: nothing booked, nothing overdue',
  };
}

// ---------- the email ----------------------------------------------------------------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
// Garage Terminal's shop colours, in an email-safe light layout
const C = { bg: '#eef0ec', card: '#ffffff', ink: '#15191c', muted: '#5a6360', line: '#e2e5e1', head: '#15191c', accent: '#17703d', warn: '#92400e', warnBg: '#fef3c7', over: '#991b1b', overBg: '#fee2e2', ok: '#17703d', okBg: '#e5f4e4', steelBg: '#eef0f3' };
const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";
function pill(text, kind) {
  const [fg, bg] = kind === 'over' ? [C.over, C.overBg] : kind === 'ok' ? [C.ok, C.okBg] : kind === 'steel' ? [C.ink, C.steelBg] : [C.warn, C.warnBg];
  return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:${bg};color:${fg};font-size:12px;font-weight:600">${esc(text)}</span>`;
}
const row = (left, main, sub, right = '') => `<tr><td style="padding:10px 0;border-top:1px solid ${C.line};${FONT}vertical-align:top">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
${left !== null ? `<td width="76" style="${FONT}font-size:14px;font-weight:600;color:${C.accent};vertical-align:top">${esc(left)}</td>` : ''}
<td style="${FONT}vertical-align:top"><div style="font-size:15px;font-weight:600;color:${C.ink}">${esc(main)}</div>${sub ? `<div style="font-size:13px;color:${C.muted};margin-top:2px">${esc(sub)}</div>` : ''}</td>
${right ? `<td align="right" style="${FONT}vertical-align:top;white-space:nowrap;padding-left:8px">${right}</td>` : ''}
</tr></table></td></tr>`;
const table = (rowsHtml) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${rowsHtml}</table>`;
function section(title, note, inner, empty) {
  return `<tr><td style="padding:22px 28px 4px">
<h2 style="margin:0 0 8px;${FONT}font-size:18px;color:${C.ink}">${esc(title)}${note ? ` <span style="font-size:13px;font-weight:400;color:${C.muted}">${esc(note)}</span>` : ''}</h2>
${inner || `<p style="margin:0;${FONT}font-size:14px;color:${C.muted}">${esc(empty)}</p>`}
</td></tr>`;
}
const sub = (t) => `<tr><td style="padding:10px 0 2px;${FONT}font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${C.muted}">${esc(t)}</td></tr>`;
const MAX = 12;
const cap = (list) => list.slice(0, MAX);
const more = (list, where) => (list.length > MAX ? `<p style="margin:6px 0 0;${FONT}font-size:13px;color:${C.muted}">and ${list.length - MAX} more in ${esc(where)}</p>` : '');

/** { subject, html, text } for a shop day. test = mark it as a test. */
export function renderShopDay(day, { siteUrl = 'https://garageterminal.com', test = false } = {}) {
  const link = (path, label) => `<a href="${esc(siteUrl)}${path}" style="color:${C.accent}">${esc(label)}</a>`;
  const parts = [];

  const limitNote = day.limit ? `${day.comingIn.length} of ${day.limit} coming in` : '';
  const todayInner = (day.comingIn.length ? sub('Coming in') + day.comingIn.map((x) => row(fmtHm(x.time) || '—', x.title, x.detail)).join('') : '')
    + (day.goingBack.length ? sub('Going back') + day.goingBack.map((x) => row(fmtHm(x.time) || '—', x.title, x.detail, x.notReady ? pill('Not ready', 'warn') : pill('Ready', 'ok'))).join('') : '');
  parts.push(section('Today', limitNote, todayInner ? table(todayInner) : '', 'Nothing booked in or out today.'));

  const promisedPill = (x) => (x.state === 'over' ? pill('Overdue', 'over') : x.state === 'today' ? pill('Due today', 'warn') : pill('At risk', 'warn'));
  parts.push(section('Promised', '', day.promised.length ? table(cap(day.promised).map((x) => row(null, x.title, x.detail, promisedPill(x))).join('')) + more(day.promised, 'Job_Board') : '', 'Nothing overdue, due today or at risk.'));

  if (day.ready.length) parts.push(section('Ready, not picked up', '', table(cap(day.ready).map((x) => row(null, x.title, x.detail, pill('Ready', 'ok'))).join('')) + more(day.ready, 'Job_Board'), ''));

  const pt = day.parts;
  const partsInner = (pt.late.length ? sub('Late') + cap(pt.late).map((x) => row(null, x.title, x.detail, pill('Late', 'over'))).join('') : '')
    + (pt.toOrder.length ? sub('To order for jobs') + cap(pt.toOrder).map((x) => row(null, x.title, x.detail, pill('Order', 'warn'))).join('') : '')
    + (pt.low.length ? sub('Running low on the shelf') + cap(pt.low).map((p) => row(null, p.name, [p.number && '#' + p.number, `${p.qty}${p.unit ? ' ' + p.unit : ''} on hand · reorder at ${p.reorderAt}`].filter(Boolean).join(' · '), p.late ? pill('Late', 'over') : pill(p.out ? 'Out' : 'Low', p.out ? 'over' : 'warn'))).join('') : '');
  parts.push(section('Parts', '', partsInner ? table(partsInner) : '', 'Nothing to order. Everything is above its reorder level.'));

  const subject = `${test ? '[Test] ' : ''}${day.shopName} · ${fmtShortDate(day.today)} · ${day.summary}`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${C.card};border-radius:12px;overflow:hidden">
<tr><td style="background:${C.head};padding:26px 28px 22px;${FONT}">
<div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#9fd8b4">${test ? 'Test · ' : ''}Daily shop email · ${esc(day.dateLabel)}</div>
<div style="margin-top:6px;font-size:28px;font-weight:700;color:#ffffff">${esc(day.shopName)}</div>
<div style="margin-top:8px;font-size:15px;color:#d6dce5">${esc(day.summary)}</div>
</td></tr>
${parts.join('\n')}
<tr><td style="padding:22px 28px 26px;${FONT}font-size:12px;color:${C.muted};line-height:1.6">
From ${esc(day.shopName)}'s Job_Board and parts in Garage Terminal. ${day.openJobs} open customer job${day.openJobs === 1 ? '' : 's'}.<br>
${link('/shop?tab=schedule', 'Open the schedule')} · ${link('/shop?tab=jobs', 'Open jobs')} · ${link('/shop?tab=settings', 'Change or stop this email')}
</td></tr>
</table></td></tr></table></body></html>`;

  const lines = [`${test ? '[TEST] ' : ''}${day.shopName.toUpperCase()} · ${day.dateLabel}`, day.summary, ''];
  const add = (title, items, fmt, empty) => {
    if (!items.length && empty === null) return;
    lines.push(title.toUpperCase());
    if (items.length) cap(items).forEach((x) => lines.push(`- ${fmt(x)}`)); else lines.push(empty);
    if (items.length > MAX) lines.push(`- and ${items.length - MAX} more`);
    lines.push('');
  };
  add(`Today${limitNote ? ` (${limitNote})` : ''}`, [...day.comingIn.map((x) => ({ ...x, dir: 'in' })), ...day.goingBack.map((x) => ({ ...x, dir: 'out' }))],
    (x) => `${fmtHm(x.time) || '--'}  ${x.title}${x.detail ? ` (${x.detail})` : ''}${x.dir === 'out' && x.notReady ? ' NOT READY' : ''}`, 'Nothing booked in or out today.');
  add('Promised', day.promised, (x) => `${x.state === 'over' ? 'OVERDUE' : x.state === 'today' ? 'DUE TODAY' : 'AT RISK'}: ${x.title} (${x.detail})`, 'Nothing overdue, due today or at risk.');
  add('Ready, not picked up', day.ready, (x) => `${x.title} (${x.detail})`, null);
  add('Parts', [...pt.late.map((x) => ({ ...x, k: 'LATE' })), ...pt.toOrder.map((x) => ({ ...x, k: 'TO ORDER' })), ...pt.low.map((p) => ({ title: p.name, detail: `${p.qty}${p.unit ? ' ' + p.unit : ''} on hand, reorder at ${p.reorderAt}`, k: p.out ? 'OUT' : 'LOW' }))],
    (x) => `${x.k}: ${x.title} (${x.detail})`, 'Nothing to order.');
  lines.push(`Open the schedule: ${siteUrl}/shop?tab=schedule`, `Change or stop this email: ${siteUrl}/shop?tab=settings`);
  return { subject, html, text: lines.join('\n') };
}

/** The email that confirms a different "send to" address. */
export function renderConfirm({ shopName, token, siteUrl = 'https://garageterminal.com' }) {
  const url = `${siteUrl}/shop?confirmemail=${encodeURIComponent(token)}`;
  const subject = `Confirm this address for ${shopName || 'your shop'}'s daily email`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:${C.bg}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${C.card};border-radius:12px"><tr><td style="padding:26px 28px;${FONT}color:${C.ink}">
<div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:${C.accent}">Garage Terminal</div>
<h1 style="margin:8px 0 12px;font-size:22px">Send the daily shop email here?</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:${C.muted}">Someone signed in to ${esc(shopName || 'a shop')} on Garage Terminal asked for its daily shop email to go to this address. Open the link below while signed in to Garage Terminal to confirm. If that wasn't you, ignore this email and nothing will be sent.</p>
<p style="margin:0 0 16px"><a href="${esc(url)}" style="display:inline-block;background:${C.accent};color:#ffffff;padding:12px 18px;border-radius:8px;font-weight:700;text-decoration:none">Confirm this address</a></p>
<p style="margin:0;font-size:12px;color:${C.muted}">Or paste this into your browser: ${esc(url)}</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = `SEND THE DAILY SHOP EMAIL HERE?\n\nSomeone signed in to ${shopName || 'a shop'} on Garage Terminal asked for its daily shop email to go to this address. Open this link while signed in to Garage Terminal to confirm:\n${url}\n\nIf that wasn't you, ignore this email and nothing will be sent.`;
  return { subject, html, text };
}
