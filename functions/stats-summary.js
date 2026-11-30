// stats-summary.js: the /mod → Stats numbers from plain lists (no Firebase), used by stats.js
// and tested in tests/stats.summary.test.js.

export const DAY = 86400000;
export const key = (ms) => new Date(ms).toISOString().slice(0, 10); // UTC day: close enough for counts

/** The numbers from plain lists. */
export function summarize({ users = [], seen = {}, modes = {}, shops = [], members = 0, emails = {}, views = {}, interest = [], nowMs = Date.now() }) {
  const since = (d) => nowMs - d * DAY;
  const lastActive = (u) => Math.max(u.lastActive || 0, seen[u.uid] && seen[u.uid].day ? Date.parse(seen[u.uid].day + 'T12:00:00Z') : 0);
  const days = Array.from({ length: 14 }, (_, i) => key(nowMs - (13 - i) * DAY));
  const signups = Object.fromEntries(days.map((d) => [d, 0]));
  const activeOn = Object.fromEntries(days.map((d) => [d, 0]));
  for (const u of users) { const k = key(u.created || 0); if (k in signups) signups[k]++; }
  for (const s of Object.values(seen)) if (s && s.day in activeOn) activeOn[s.day]++;
  const viewsIn = (n) => Object.entries(views).filter(([d]) => d >= key(since(n - 1))).reduce((a, [, v]) => a + v, 0);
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
    days: days.map((d) => ({ day: d, signups: signups[d], views: views[d] || 0, active: activeOn[d] })),
  };
}

