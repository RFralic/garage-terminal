// stats-summary.js: the /mod → Stats numbers from plain lists (no Firebase), used by stats.js
// and tested in tests/stats.summary.test.js.

export const DAY = 86400000;
export const key = (ms) => new Date(ms).toISOString().slice(0, 10); // UTC day: close enough for counts
// Where landing visitors came from (pageViews from_<src>, cta_<src>, su_<src>), in the order shown
export const SOURCES = ['facebook', 'search', 'reddit', 'site', 'other', 'direct'];

/** The numbers from plain lists. */
export function summarize({ users = [], seen = {}, modes = {}, shops = [], members = 0, emails = {}, views = {}, interest = [], nowMs = Date.now() }) {
  const since = (d) => nowMs - d * DAY;
  const lastActive = (u) => Math.max(u.lastActive || 0, seen[u.uid] && seen[u.uid].day ? Date.parse(seen[u.uid].day + 'T12:00:00Z') : 0);
  const days = Array.from({ length: 14 }, (_, i) => key(nowMs - (13 - i) * DAY));
  const signups = Object.fromEntries(days.map((d) => [d, 0]));
  const activeOn = Object.fromEntries(days.map((d) => [d, 0]));
  for (const u of users) { const k = key(u.created || 0); if (k in signups) signups[k]++; }
  for (const s of Object.values(seen)) if (s && s.day in activeOn) activeOn[s.day]++;
  // views: {day: {landing, from_*, dev_*, h00…h23, cta, cta_*, su_*}}, or {day: n} (views alone)
  const vd = (d) => { const v = views[d]; return typeof v === 'number' ? { landing: v } : v || {}; };
  const sumIn = (n, f) => Object.keys(views).filter((d) => d >= key(since(n - 1))).reduce((a, d) => a + (Number(vd(d)[f]) || 0), 0);
  const viewsIn = (n) => sumIn(n, 'landing');
  const tracked30 = SOURCES.reduce((a, s) => a + sumIn(30, 'from_' + s), 0);
  const newIn = (n) => users.filter((u) => (u.created || 0) >= since(n)).length;
  return {
    accounts: { total: users.length, new7: newIn(7), new30: newIn(30) },
    active: { d7: users.filter((u) => lastActive(u) >= since(7)).length, d30: users.filter((u) => lastActive(u) >= since(30)).length },
    installed: Object.values(seen).filter((s) => s && s.installed === true).length,
    modes: {
      shop: Object.values(modes).filter((m) => m === 'shop').length,
      home: Object.values(modes).filter((m) => m === 'home').length,
      none: users.filter((u) => !modes[u.uid]).length,
    },
    shops: { withEmployees: shops.length, members },
    emails,
    interest: { homePlus: interest.filter((p) => p === 'homePlus').length, pro: interest.filter((p) => p === 'pro').length, proEmployees: interest.filter((p) => p === 'proEmployees').length },
    landing: { views7: viewsIn(7), views30: viewsIn(30), signups7: newIn(7), signups30: newIn(30) },
    // where they came from, phone or computer, and the hour (Eastern): counted from Dec 1, 2026
    visitors: {
      today: Number(vd(key(nowMs)).landing) || 0,
      taps7: sumIn(7, 'cta'), taps30: sumIn(30, 'cta'),
      sources: SOURCES.map((src) => ({ src, views7: sumIn(7, 'from_' + src), views30: sumIn(30, 'from_' + src), taps30: sumIn(30, 'cta_' + src), signups30: sumIn(30, 'su_' + src) })),
      notTracked30: Math.max(0, viewsIn(30) - tracked30),
      phone30: sumIn(30, 'dev_phone'), computer30: sumIn(30, 'dev_computer'),
      hours7: Array.from({ length: 24 }, (_, h) => sumIn(7, 'h' + String(h).padStart(2, '0'))),
    },
    // every page on the site (src/lib/pageview.js): page views and visitors (browsers, once a day each)
    site: {
      today: Number(vd(key(nowMs)).site) || 0, visitorsToday: Number(vd(key(nowMs)).site_v) || 0,
      views7: sumIn(7, 'site'), views30: sumIn(30, 'site'), visitors7: sumIn(7, 'site_v'), visitors30: sumIn(30, 'site_v'),
    },
    days: days.map((d) => ({ day: d, site: Number(vd(d).site) || 0, siteVisitors: Number(vd(d).site_v) || 0, signups: signups[d], views: Number(vd(d).landing) || 0, facebook: Number(vd(d).from_facebook) || 0, taps: Number(vd(d).cta) || 0, active: activeOn[d] })),
  };
}


/**
 * /mod → Accounts rows, newest first. users: [{uid, name, email, verified, disabled, created, lastActive}],
 * seen: {uid: {day, mode, installed}}, modes: {uid: 'home'|'shop'}, access: {email: {plan, until}},
 * memberOf: {uid: {owner, shop, role}}, interest: {uid: plan}, shops: {owner: {name, on}}.
 */
export function accountRows({ users = [], seen = {}, modes = {}, access = {}, memberOf = {}, interest = {}, shops = {}, today = key(Date.now()) }) {
  return users.map((u) => {
    const s = seen[u.uid] || {};
    const seenMs = s.day ? Date.parse(s.day + 'T12:00:00Z') : 0;
    const g = u.email ? access[u.email.toLowerCase()] : null;
    const grant = g && g.plan && (!g.until || g.until >= today) ? { plan: g.plan, until: g.until || '', ...(g.fleet === true ? { fleet: true } : {}) } : null;
    const mem = memberOf[u.uid] || null;
    return {
      uid: u.uid, name: u.name || '', email: u.email || '', verified: !!u.verified, disabled: !!u.disabled,
      created: u.created || 0, lastActive: Math.max(u.lastActive || 0, seenMs),
      mode: mem ? 'member' : modes[u.uid] || s.mode || '',
      installed: s.installed === true,
      grant, member: mem, interest: interest[u.uid] || '',
      ownsShop: !!(shops[u.uid] && shops[u.uid].on),
    };
  }).sort((a, b) => b.created - a.created);
}
