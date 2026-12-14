// expense-backup.js: the Expense Tracker's backup email (scripts/send-expense-backups.mjs;
// tested in tests/expense-backup.test.js). Plain functions, no Firebase.
//
//   backupDue(settings, status, nowMs) -> { due, test, today }
//     settings is expenseBackups/{uid}: { enabled, kind: 'weekly' | 'monthly', hour, weekday, tz,
//     sendNow }. Weekly goes on the chosen weekday, monthly on the 1st, the first run after the
//     chosen hour and at most 4 hours late, once that day. "Send a test now" goes at once.
//   backupCsv({ cats, subs, entries, rate }) -> every expense, all years, one row each (the same
//     columns as the app's Download CSV)
//   renderBackupEmail({ cats, entries, nowMs, tz, kind, test, siteUrl }) -> { subject, html, text }

import { dateKey, isValidTimeZone, zonedParts, zonedToMs } from '../brief/time.js';

export const LATE_HOURS = 4;
export const DEFAULT_HOUR = 7;
export const MANAGE_PATH = '/apps/expenses';
const SCHEDULES = { F: 'Schedule F', C: 'Schedule C', E: 'Schedule E' };

/** When a backup email is due. */
export function backupDue(s, st, nowMs) {
  const tz = isValidTimeZone(s.tz) ? s.tz : 'America/New_York';
  const today = dateKey(nowMs, tz);
  const local = zonedParts(nowMs, tz);
  const hour = Number.isInteger(s.hour) && s.hour >= 0 && s.hour <= 23 ? s.hour : DEFAULT_HOUR;
  const weekday = Number.isInteger(s.weekday) && s.weekday >= 0 && s.weekday <= 6 ? s.weekday : 1;
  const dayOk = s.kind === 'monthly' ? local.d === 1 : s.kind === 'weekly' ? local.dow === weekday : false;
  const dueAt = zonedToMs(local.y, local.m, local.d, hour, 0, 0, tz);
  const due = s.enabled === true && dayOk && (st || {}).lastSentDate !== today && nowMs >= dueAt && nowMs < dueAt + LATE_HOURS * 3600000;
  return { due, test: s.sendNow === true && !due, today };
}

/** "Schedule F line 19" for a subcategory with a tax line ("F-19"), else ''. */
export function taxLabel(sub) {
  if (!sub || typeof sub.taxLine !== 'string' || !sub.taxLine.includes('-')) return '';
  const [sch, line] = sub.taxLine.split('-');
  return `${SCHEDULES[sch] || ''} line ${line}`.trim();
}

const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (a.created || 0) - (b.created || 0);
const num = (v) => (Number.isFinite(+v) ? +v : 0);

/** Every expense as CSV, oldest first. cats / subs: Map or array of { id, name, ... }. */
export function backupCsv({ cats, subs, entries, rate = 0 }) {
  const C = toMap(cats), S = toMap(subs);
  const q = (v) => { v = String(v ?? ''); return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const head = ['Date', 'Title', 'Bought for', 'Category', 'Subcategory', 'Tax line', 'Vendor', 'Amount', 'Miles', 'Mileage value', 'From', 'To', 'Note', 'Receipt'];
  const rows = [...entries].sort(byDate).map((e) => {
    const sub = S.get(e.subId);
    const miles = num(e.miles);
    return [e.date, e.title, e.purpose, C.get(e.catId)?.name, sub?.name, taxLabel(sub), e.vendor, num(e.amount).toFixed(2),
      miles || '', miles ? (miles * num(rate)).toFixed(2) : '', e.from, e.to, e.note, e.receiptId ? 'yes' : ''];
  });
  return [head, ...rows].map((r) => r.map(q).join(',')).join('\n');
}

function toMap(x) {
  if (x instanceof Map) return x;
  return new Map((x || []).map((v) => [v.id, v]));
}

const money = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n || 0);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Totals for the email: all time, this year, and each category this year. */
export function backupSummary({ cats, entries, nowMs, tz }) {
  const C = toMap(cats);
  const year = String(zonedParts(nowMs, isValidTimeZone(tz) ? tz : 'America/New_York').y);
  const thisYear = entries.filter((e) => String(e.date || '').startsWith(year));
  const per = new Map();
  for (const e of thisYear) {
    const name = C.get(e.catId)?.name || 'No category';
    const p = per.get(name) || { name, n: 0, total: 0 };
    p.n++; p.total += num(e.amount);
    per.set(name, p);
  }
  return {
    year,
    count: entries.length,
    total: entries.reduce((a, e) => a + num(e.amount), 0),
    receipts: entries.filter((e) => e.receiptId).length,
    yearCount: thisYear.length,
    yearTotal: thisYear.reduce((a, e) => a + num(e.amount), 0),
    byCat: [...per.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
  };
}

export function backupFilename(nowMs, tz) {
  return `expenses-backup-${dateKey(nowMs, isValidTimeZone(tz) ? tz : 'America/New_York')}.csv`;
}

const COL = { bg: '#eef0f3', card: '#ffffff', ink: '#1a1d23', muted: '#5b6472', line: '#e3e6ea', head: '#16202e', accent: '#1d4ed8' };
const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";

/** The email: a short summary, the CSV attached (by the sender), a link to download receipts. */
export function renderBackupEmail({ cats, entries, nowMs, tz, kind, test = false, siteUrl = 'https://garageterminal.com' }) {
  const s = backupSummary({ cats, entries, nowMs, tz });
  const when = kind === 'monthly' ? 'Monthly' : 'Weekly';
  const subject = `${test ? '[Test] ' : ''}${when} expense backup · ${s.count} expense${s.count === 1 ? '' : 's'} · ${money(s.total)}`;
  const app = `${siteUrl}${MANAGE_PATH}`;
  const rowsHtml = s.byCat.map((c) => `<tr><td style="padding:6px 0;border-bottom:1px solid ${COL.line};${FONT}font-size:14px;color:${COL.ink}">${esc(c.name)}</td><td style="padding:6px 0;border-bottom:1px solid ${COL.line};${FONT}font-size:13px;color:${COL.muted};text-align:right">${c.n}</td><td style="padding:6px 0 6px 12px;border-bottom:1px solid ${COL.line};${FONT}font-size:14px;color:${COL.ink};text-align:right;font-weight:600">${money(c.total)}</td></tr>`).join('');
  const lead = s.count
    ? `Attached is a spreadsheet file (CSV) of all ${s.count} of your expenses, from every year. Keep it somewhere safe, like your email, a computer or a cloud drive.`
    : 'You have no expenses saved yet, so there is nothing to attach this time.';
  const photos = s.receipts
    ? `Your ${s.receipts} receipt photo${s.receipts === 1 ? ' is' : 's are'} not attached (email can't carry that much). To save ${s.receipts === 1 ? 'it' : 'them'}, open the Expense Tracker, go to Settings and press <b>Download my backup</b>.`
    : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${COL.bg}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COL.bg}"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:${COL.card};border-radius:12px;overflow:hidden">
<tr><td style="background:${COL.head};padding:28px 28px 24px;${FONT}">
<div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#b9c3d1">Expense Tracker</div>
<div style="margin-top:6px;font-size:28px;font-weight:700;color:#ffffff">${when} backup</div>
<div style="margin-top:8px;font-size:15px;color:#d6dce5">${s.count} expense${s.count === 1 ? '' : 's'} · ${money(s.total)} all time · ${money(s.yearTotal)} in ${s.year}</div>
</td></tr>
<tr><td style="padding:24px 28px 8px;${FONT}font-size:15px;line-height:1.55;color:${COL.ink}">${esc(lead)}${photos ? `<p style="margin:12px 0 0">${photos}</p>` : ''}</td></tr>
${s.byCat.length ? `<tr><td style="padding:12px 28px 8px"><div style="${FONT}font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${COL.muted};margin-bottom:6px">${s.year} by category</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowsHtml}</table></td></tr>` : ''}
<tr><td style="padding:16px 28px 8px"><a href="${esc(app)}" style="display:inline-block;background:${COL.accent};color:#ffffff;text-decoration:none;border-radius:8px;padding:10px 18px;${FONT}font-size:15px;font-weight:600">Open the Expense Tracker</a></td></tr>
<tr><td style="padding:16px 28px 28px;${FONT}font-size:12px;color:${COL.muted};line-height:1.6">You get this because backup emails are on in your Expense Tracker settings. <a href="${esc(app)}" style="color:${COL.accent}">Change or stop this email</a></td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `EXPENSE TRACKER · ${when.toUpperCase()} BACKUP`,
    `${s.count} expense${s.count === 1 ? '' : 's'} · ${money(s.total)} all time · ${money(s.yearTotal)} in ${s.year}`,
    '',
    lead,
    ...(s.receipts ? ['', `Your ${s.receipts} receipt photo${s.receipts === 1 ? ' is' : 's are'} not attached. To save them, open the Expense Tracker, go to Settings and press Download my backup.`] : []),
    ...(s.byCat.length ? ['', `${s.year} BY CATEGORY`, ...s.byCat.map((c) => `- ${c.name}: ${money(c.total)} (${c.n})`)] : []),
    '',
    `Open the Expense Tracker: ${app}`,
    `Change or stop this email: ${app} (Settings)`,
  ].join('\n');
  return { subject, html, text };
}
