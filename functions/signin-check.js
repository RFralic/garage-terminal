// signin-check.js: the rules for sending a sign-in link (no Firebase imports, so they're tested on
// their own in tests/signin.check.test.js). Used by signin.js.

export const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
// Where a sign-in link may send people back to: the live site and this project's own addresses
// (including pull request previews). Firebase also checks this against its authorized domains.
const HOSTS = [/^garageterminal\.com$/, /^www\.garageterminal\.com$/, /^garage-terminal-15499(--[a-z0-9-]+)?\.web\.app$/, /^garage-terminal-15499\.firebaseapp\.com$/];

/** The cleaned-up return address, or '' if it isn't one of ours. */
export function returnUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return ''; }
  if (u.protocol !== 'https:' || !HOSTS.some((h) => h.test(u.hostname))) return '';
  for (const k of ['apiKey', 'oobCode', 'mode', 'lang', 'continueUrl', 'tenantId']) u.searchParams.delete(k);
  u.hash = '';
  return u.toString().slice(0, 1000);
}

// At most this many links per window, per address and per network address (so the form can't be
// used to fill someone's inbox).
export const LIMITS = { email: { max: 5, windowMs: 60 * 60 * 1000 }, ip: { max: 20, windowMs: 60 * 60 * 1000 } };

/** Next counter state, and whether this request is allowed. c = { count, start } or undefined. */
export function bump(c, nowMs, { max, windowMs }) {
  if (!c || !c.start || nowMs - c.start >= windowMs) return { ok: true, next: { count: 1, start: nowMs } };
  if (c.count >= max) return { ok: false, next: c };
  return { ok: true, next: { count: c.count + 1, start: c.start } };
}
