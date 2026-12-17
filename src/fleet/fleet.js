// fleet.js: Fleet mode's rules (no Firebase, no page), shared by the shop app (src/pages/shop-fleet.js)
// and tested in tests/fleet.test.js.
//
// A fleet unit is an ordinary Logbook machine (logbook/{uid}/records/{id}, kind 'engine' | 'vehicle',
// not a customer's) with a few extra fields the Logbook keeps but doesn't use:
//   unit      "T-04": the unit number painted on it (up to 12 characters)
//   readings  [{at: ISO time, v: hours or miles, by: uid, name}]: newest last, the last 60 kept
//   down      {on: true, note, at}: out of service
//   oilLife   true: it has an oil life monitor (the % on the dash); readings ask for it too, and it's kept
//             as oilPct ("42") and oilPctAt ("YYYY-MM-DD"), shared with the Logbook. A reading's {oil}.
// A reading also sets the machine's own meter (e.hours: engine hours, or miles on a vehicle), so the
// Logbook, its Due tab, the Morning Brief and maintenance emails all see it.
// Settings: logbook/{uid}/trackerSettings/fleet = {days: [0-6], hour: 0-23, estimate: bool, lateDays: n,
//   remind: bool (email people on reading days), lateEmail: bool (email the owner about late readings),
//   tz: the owner's time zone (the reading time is in it), sendNow: true = a test email (the sender clears it)}.

export const DEFAULT_CFG = { days: [1, 4], hour: 7, estimate: true, lateDays: 2, remind: true, lateEmail: true, tz: 'America/New_York' };
export const MAX_READINGS = 60;
const DAY = 86400000;

export const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) ? n : null; };
export const isUnit = (r) => !!r && (r.kind === 'engine' || r.kind === 'vehicle' || !r.kind) && r.kind !== 'part' && !(r.owner && (r.owner.id || r.owner.name)) && !r.example;
export const meterWord = (r) => (r && r.kind === 'vehicle' ? 'mi' : 'hrs');

/** The settings with defaults filled in and bad values dropped. */
export function cfgOf(v) {
  const c = { ...DEFAULT_CFG, ...(v || {}) };
  const days = Array.isArray(c.days) ? [...new Set(c.days.map(Number).filter((d) => d >= 0 && d <= 6))].sort() : DEFAULT_CFG.days;
  return {
    days,
    hour: Number.isInteger(+c.hour) && +c.hour >= 0 && +c.hour <= 23 ? +c.hour : DEFAULT_CFG.hour,
    estimate: c.estimate !== false,
    lateDays: Number.isInteger(+c.lateDays) && +c.lateDays >= 0 && +c.lateDays <= 30 ? +c.lateDays : DEFAULT_CFG.lateDays,
    remind: c.remind !== false,
    lateEmail: c.lateEmail !== false,
    tz: typeof c.tz === 'string' && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(c.tz) ? c.tz : DEFAULT_CFG.tz,
    qrNext: Number.isInteger(+c.qrNext) && +c.qrNext >= 1 ? +c.qrNext : 1,
  };
}

// ---------- QR codes on units ----------------------------------------------------------------
// A unit's QR label: r.qr = the code's key. Weatherproof labels are ordered from a print shop, so
// codes are made ahead and linked by scanning one from the unit's page. Any QR or barcode works;
// ours are links (https://garageterminal.com/shop?qr=GT-U0001) so the phone's own camera opens the
// unit too. The key is the qr= part of our links, or the whole text of anything else.

export const QR_PREFIX = 'GT-U';
const OUR_HOSTS = /(^|\.)garageterminal\.com$|^garage-terminal-15499\.(web|firebaseapp)\.app$|^localhost$/;

/** The key a scanned code is saved and looked up by. */
export function qrKey(text) {
  const t = String(text ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  try {
    const u = new URL(t);
    const q = u.searchParams.get('qr');
    if (q && OUR_HOSTS.test(u.hostname)) return q.trim().slice(0, 120);
  } catch { /* not a link */ }
  return t.slice(0, 300);
}
/** The link printed in one of our codes. */
export const qrLink = (code, origin = 'https://garageterminal.com') => `${origin}/shop?qr=${encodeURIComponent(code)}`;
/** GT-U0001 … : `count` codes from number `start`. */
export function qrRun(start, count) {
  const a = Math.max(1, Math.floor(+start) || 1), n = Math.min(500, Math.max(1, Math.floor(+count) || 1));
  return Array.from({ length: n }, (_, i) => QR_PREFIX + String(a + i).padStart(4, '0'));
}
/** The next number after every GT-U code already used (on units or handed out before). */
export function nextQrNumber(keys, floor = 1) {
  let max = 0;
  for (const k of keys) { const m = /^GT-U(\d+)$/.exec(String(k || '')); if (m) max = Math.max(max, +m[1]); }
  return Math.max(floor, max + 1);
}
/** The print shop's list: one row per code, the text printed under it and the link inside it. */
export function qrCsv(codes, origin) {
  return 'Code,QR link\r\n' + codes.map((c) => `${c},${qrLink(c, origin)}`).join('\r\n') + '\r\n';
}
/** The unit a key belongs to (or undefined). */
export const unitByQr = (list, key) => (key ? list.find((r) => r && r.qr && r.qr === key) : undefined);

const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayMs = (key) => new Date(key + 'T12:00:00').getTime();

/** The most recent reading day on or before `today` ("YYYY-MM-DD"); '' when no days are picked. */
export function lastAskDay(cfg, today) {
  if (!cfg.days.length) return '';
  for (let i = 0; i < 7; i++) { const k = ymd(dayMs(today) - i * DAY); if (cfg.days.includes(new Date(k + 'T12:00:00').getDay())) return k; }
  return '';
}
/** The next reading day after `today`. */
export function nextAskDay(cfg, today) {
  if (!cfg.days.length) return '';
  for (let i = 1; i <= 7; i++) { const k = ymd(dayMs(today) + i * DAY); if (cfg.days.includes(new Date(k + 'T12:00:00').getDay())) return k; }
  return '';
}
/** Longest gap in days between two reading days in a week (7 when there's one day a week). */
export function askGap(cfg) {
  const d = cfg.days; if (!d.length) return 7; if (d.length === 1) return 7;
  let g = 0; for (let i = 0; i < d.length; i++) g = Math.max(g, ((d[(i + 1) % d.length] - d[i] + 7) % 7) || 7);
  return g;
}

/** Readings oldest first, only good ones. */
export function readingsOf(r) {
  return (Array.isArray(r && r.readings) ? r.readings : [])
    .filter((x) => x && num(x.v) != null && !Number.isNaN(Date.parse(x.at)))
    .map((x) => ({ ...x, v: num(x.v) }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
export const lastReading = (r) => { const l = readingsOf(r); return l.length ? l[l.length - 1] : null; };

/** Average use per day from the last 90 days of readings (null when there isn't enough to tell). */
export function perDay(r, nowMs = Date.now()) {
  const l = readingsOf(r).filter((x) => Date.parse(x.at) >= nowMs - 90 * DAY);
  if (l.length < 2) return null;
  const a = l[0], b = l[l.length - 1];
  const days = (Date.parse(b.at) - Date.parse(a.at)) / DAY;
  if (days < 3 || b.v < a.v) return null;
  return (b.v - a.v) / days;
}

/** False for a machine set to No hour meter / No odometer in the Logbook (e.noMeter): it's never asked for readings. */
export const hasMeter = (r) => !(r && r.noMeter);
/** True for a unit set to track oil life % with its readings (and that has a meter to read). */
export const hasOilLife = (r) => !!(r && r.oilLife) && hasMeter(r);
/** Oil life % now (0-100), or null. */
export const oilPctOf = (r) => { const n = num(r && r.oilPct); return n == null ? null : Math.max(0, Math.min(100, n)); };
/** 'now' (5% or less: change it), 'soon' (15% or less), or ''. */
export const oilState = (p) => (p == null ? '' : p <= 5 ? 'now' : p <= 15 ? 'soon' : '');
/** An oil life reading's problem: '' when fine (blank is fine: it's optional). */
export const oilProblem = (o) => (o == null ? '' : o < 0 || o > 100 ? 'Oil life is 0 to 100%.' : '');

/** The meter now: {v, est, since}. Estimated from average use when on and a day or more has passed. */
export function meterNow(r, cfg, nowMs = Date.now()) {
  const cur = num(r && r.hours);
  const last = lastReading(r);
  if (cur == null && !last) return { v: null, est: false, since: null };
  const base = last && (cur == null || last.v >= cur) ? last.v : cur;
  const since = last ? (nowMs - Date.parse(last.at)) / DAY : null;
  const pd = perDay(r, nowMs);
  if (cfg.estimate && last && pd && since >= 1) return { v: Math.round((base + pd * since) * 10) / 10, est: true, since };
  return { v: base, est: false, since };
}

/**
 * Reading status: 'in' (read since the last reading day), 'due' (not yet since then), 'late' (missed
 * more than the gap between reading days plus lateDays), 'never'.
 */
export function readingState(r, cfg, today) {
  if (!hasMeter(r)) return 'nometer';
  const last = lastReading(r);
  if (!last) return 'never';
  const lastDay = ymd(Date.parse(last.at));
  const ask = lastAskDay(cfg, today);
  if (!ask || lastDay >= ask) return 'in';
  const age = Math.round((dayMs(today) - dayMs(lastDay)) / DAY);
  return age > askGap(cfg) + cfg.lateDays ? 'late' : 'due';
}

/** A reading's problems: '' when fine. */
export function readingProblem(r, v) {
  if (v == null || v < 0) return 'Type the number on the meter.';
  if (v > 9999999) return 'That number is too big.';
  const cur = num(r && r.hours), last = lastReading(r);
  const before = Math.max(cur ?? -1, last ? last.v : -1);
  if (before >= 0 && v < before) return `Lower than the last reading (${fmt(before)} ${meterWord(r)}).`;
  return '';
}
/** The record changes for a new reading (merge into the record). */
export function addReading(r, v, { by = '', name = '', at = new Date().toISOString(), oil = null } = {}) {
  const entry = { at, v, by, name };
  if (oil != null) entry.oil = oil;
  const list = [...(Array.isArray(r.readings) ? r.readings.filter(Boolean) : []), entry].slice(-MAX_READINGS);
  const out = { hours: String(v), readings: list };
  if (oil != null) { out.oilPct = String(oil); out.oilPctAt = at.slice(0, 10); }
  return out;
}

export const fmt = (n) => (n == null ? '—' : (Math.round(n * 10) / 10).toLocaleString('en-US'));

/** Unit numbers sort like people read them: T-2 before T-10. */
export function unitCompare(a, b) {
  const x = String(a || ''), y = String(b || '');
  if (!x && y) return 1; if (x && !y) return -1;
  return x.localeCompare(y, 'en', { numeric: true, sensitivity: 'base' });
}
export const cleanUnit = (s) => String(s || '').trim().toUpperCase().slice(0, 12);

/** A suggested next unit number: the most used prefix + one more than its highest number ("U-01" to start). */
export function nextUnit(units) {
  const parts = units.map((u) => /^(.*?)(\d+)$/.exec(cleanUnit(u))).filter(Boolean);
  if (!parts.length) return 'U-01';
  const count = {}; for (const [, p] of parts) count[p] = (count[p] || 0) + 1;
  const prefix = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
  const mine = parts.filter(([, p]) => p === prefix);
  const width = Math.max(...mine.map(([, , n]) => n.length));
  const top = Math.max(...mine.map(([, , n]) => +n));
  return prefix + String(top + 1).padStart(width, '0');
}

// ---------- issues ----------------------------------------------------------------------------
// A problem someone noticed on a unit ("PTO slipping", "cracked windshield"):
//   issues  [{id, text, sev: 'stop' | 'soon' | 'note', at, by, name, fixed?: {at, by, name, note}}]
// Open ones show on the Maintenance tab and the unit's page until marked fixed. Every open issue is
// kept; fixed ones are trimmed to the newest 30.
export const SEV = { stop: "Don't run it", soon: 'Fix soon', note: 'Can still run' };
const SEV_RANK = { stop: 0, soon: 1, note: 2 };
export const MAX_FIXED = 30;
const issuesOf = (r) => (Array.isArray(r && r.issues) ? r.issues.filter((x) => x && x.id && String(x.text || '').trim()) : []);
export const openIssues = (r) => issuesOf(r).filter((x) => !x.fixed)
  .sort((a, b) => (SEV_RANK[a.sev] ?? 2) - (SEV_RANK[b.sev] ?? 2) || String(b.at).localeCompare(String(a.at)));
export const fixedIssues = (r) => issuesOf(r).filter((x) => x.fixed).sort((a, b) => String(b.fixed.at).localeCompare(String(a.fixed.at)));
const trim = (list) => { const open = list.filter((x) => !x.fixed); const fixed = list.filter((x) => x.fixed).sort((a, b) => String(b.fixed.at).localeCompare(String(a.fixed.at))).slice(0, MAX_FIXED); return [...open, ...fixed]; };
/** The record change for a new issue; '' text is refused (returns null). */
export function addIssue(r, { text, sev = 'soon', by = '', name = '', at = new Date().toISOString(), id = Math.random().toString(36).slice(2, 10) } = {}) {
  const t = String(text || '').trim().slice(0, 300);
  if (!t) return null;
  return { issues: trim([...issuesOf(r), { id, text: t, sev: SEV[sev] ? sev : 'soon', at, by, name }]) };
}
/** The record change for marking an issue fixed. */
export function fixIssue(r, id, { note = '', by = '', name = '', at = new Date().toISOString() } = {}) {
  return { issues: trim(issuesOf(r).map((x) => (x.id === id ? { ...x, fixed: { at, by, name, note: String(note || '').trim().slice(0, 300) } } : x))) };
}
