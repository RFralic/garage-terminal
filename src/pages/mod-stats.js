// mod-stats.js: two sysop tabs in /mod.
//
//   Stats   usage totals from the modStats Cloud Function (functions/stats.js): accounts,
//           active users, installs, home garage vs shop, shops with employees, emails on,
//           landing page views and the last 14 days. Totals only, nobody's data.
//   Accounts  every account (modAccounts Cloud Function): name, email, signed up, last active,
//           home garage / shop, installed, membership, interest; search and sort; Give free plan;
//           Delete account (modDeleteAccount, functions/account-delete.js).
//   Access  free plans: a Founding shop (= Pro + Employees) or Tester (= Home Garage Plus) membership,
//           or Home Garage Plus, Pro Shop or Pro + Employees, forever
//           or until a date, by email (works before they've signed up). Saved at
//           access/{email}; the paywall will check it first once paid plans start.

import { httpsCallable } from 'firebase/functions';
import { collection, deleteDoc, doc, getDocs, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, functions } from '../lib/firebase.js';
import { el } from '../lib/ui.js';
import { ACCESS_NAMES, PLANS } from '../lib/plans.js';

const line = (text, cls = 'mutedt') => el('p', { class: cls }, text);
const stat = (n, label, sub) => el('div', { class: 'stat' },
  el('span', { class: 'stat-num' }, String(n)), el('span', { class: 'stat-label' }, label), sub ? el('span', { class: 'stat-sub' }, sub) : null);
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const md = (k) => { const [, m, d] = k.split('-'); return `${+m}/${+d}`; };
const SRC_NAMES = { facebook: 'Facebook / Messenger / Instagram', search: 'Google and other search', reddit: 'Reddit', site: 'garageterminal.com (home page, guide)', other: 'Other websites', direct: 'Direct (typed, bookmark, text or email app)' };
const hourName = (h) => (h === 0 ? '12a' : h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`);

// Landing visitors: where they came from, phone or computer, and the hour (counted from Dec 1, 2026)
function visitorsBlock(v) {
  if (!v) return null;
  const top = Math.max(1, ...v.sources.map((x) => x.views30), v.notTracked30);
  const srcRow = (name, x, cls = '') => el('div', { class: `ssrc ${cls}`, role: 'row' },
    el('span', { role: 'cell', class: 'ssrc-name' }, name),
    el('span', { role: 'cell', class: 'ssrc-n' }, String(x.views30)),
    el('span', { role: 'cell', class: 'ssrc-n' }, x.taps30 == null ? '' : String(x.taps30)),
    el('span', { role: 'cell', class: 'ssrc-n' }, x.signups30 == null ? '' : String(x.signups30)),
    el('span', { role: 'cell', class: 'ssrc-bar' }, el('span', { class: 'sbar v', style: `width:${Math.round((x.views30 / top) * 100)}%` })));
  const rows = v.sources.filter((x) => x.views30 || x.taps30 || x.signups30);
  const hmax = Math.max(1, ...v.hours7);
  const dev = v.phone30 + v.computer30;
  return [
    el('h3', { class: 'mod-h3' }, 'Where visitors came from', el('span', { class: 'mutedt' }, ' · last 30 days')),
    el('div', { class: 'ssrcs', role: 'table', 'aria-label': 'Where landing visitors came from, last 30 days' },
      el('div', { class: 'ssrc head', role: 'row' }, el('span', { role: 'columnheader' }, 'From'), el('span', { role: 'columnheader', class: 'ssrc-n' }, 'Views'),
        el('span', { role: 'columnheader', class: 'ssrc-n' }, 'Tapped sign in'), el('span', { role: 'columnheader', class: 'ssrc-n' }, 'New accounts'), el('span', { role: 'columnheader' }, '')),
      ...(rows.length ? rows.map((x) => srcRow(SRC_NAMES[x.src] || x.src, x, x.src === 'facebook' ? 'fb' : '')) : [el('p', { class: 'mutedt small' }, 'No visitors counted by source yet.')]),
      v.notTracked30 ? srcRow('Before Dec 1 (not sorted by source)', { views30: v.notTracked30 }, 'old') : null),
    el('h3', { class: 'mod-h3' }, 'Phone or computer', el('span', { class: 'mutedt' }, ' · last 30 days')),
    el('p', { class: 'mutedt' }, dev ? `${v.phone30} on a phone (${pct(v.phone30, dev)}) · ${v.computer30} on a computer (${pct(v.computer30, dev)})` : 'Nothing counted yet.'),
    el('h3', { class: 'mod-h3' }, 'Time of day', el('span', { class: 'mutedt' }, ' · last 7 days, Eastern')),
    el('div', { class: 'shours', role: 'img', 'aria-label': 'Landing views by hour, last 7 days: ' + v.hours7.map((n, h) => `${hourName(h)} ${n}`).join(', ') },
      ...v.hours7.map((n, h) => el('span', { class: 'shour', title: `${hourName(h)}: ${n}` },
        el('span', { class: 'shour-n' }, n ? String(n) : ''),
        el('span', { class: 'shour-bar', style: `height:${n ? Math.max(6, Math.round((n / hmax) * 80)) : 0}%` }),
        el('span', { class: 'shour-h' }, h % 3 === 0 ? hourName(h) : '')))),
  ];
}

// /mod → garageterminal.com → Visitors: page views and visitors for every page on the site, each day
// (src/lib/pageview.js; the sysop's own browsers aren't counted). Same modStats call as Stats.
export async function renderVisits(body) {
  const { data: s } = await httpsCallable(functions, 'modStats')();
  // the whole site: page views and visitors each day (src/lib/pageview.js, counted from Dec 4, 2026)
  const site = s.site || null;
  const smax = Math.max(1, ...s.days.map((d) => d.site || 0));
  const siteBlock = site ? [
    el('h2', { class: 'mod-h' }, 'Visitors to garageterminal.com', el('span', { class: 'mutedt' }, ' · every page on the site')),
    el('div', { class: 'stats mstats' },
      stat(site.today, 'page views today', `${site.visitorsToday} visitor${site.visitorsToday === 1 ? '' : 's'}`),
      stat(site.views7, 'page views this week', `${site.visitors7} visitors`),
      stat(site.views30, 'page views, last 30 days', `${site.visitors30} visitors`)),
    el('div', { class: 'sdays', role: 'table', 'aria-label': 'Whole site, each day' },
      el('div', { class: 'sday head', role: 'row' }, el('span', { role: 'columnheader' }, 'Day'), el('span', { role: 'columnheader' }, 'Page views · visitors')),
      ...s.days.slice().reverse().map((d) => el('div', { class: 'sday', role: 'row' },
        el('span', { role: 'cell' }, md(d.day)),
        el('span', { role: 'cell', class: 'sday-bars' },
          el('span', { class: 'sday-nums' }, `${d.site || 0} · ${d.siteVisitors || 0}`),
          el('span', { class: 'sbar v', style: `width:${Math.round(((d.site || 0) / smax) * 100)}%` }))))),
    el('p', { class: 'mutedt small' }, 'Page views = every page opened (pages inside the app count once, as the app). Visitors = browsers, once a day each. Not counted: /mod. Counted from Dec 4, 2026.'),
  ] : [el('p', { class: 'mutedt' }, 'No visitor counts yet.')];
  body.replaceChildren(...siteBlock,
    el('p', { class: 'mutedt small' }, 'Landing page visitors (garageterminal.com/shop, where they came from, sign-ups) are under Garage Terminal app → Stats.'));
}

export async function renderStats(body) {
  const { data: s } = await httpsCallable(functions, 'modStats')();
  const max = Math.max(1, ...s.days.map((d) => Math.max(d.views, d.signups, d.active)));
  const bar = (n, cls) => el('span', { class: `sbar ${cls}`, style: `width:${Math.round((n / max) * 100)}%` });
  body.replaceChildren(
    el('h2', { class: 'mod-h' }, 'People'),
    el('div', { class: 'stats mstats' },
      stat(s.accounts.total, 'accounts', `${s.accounts.new7} new this week · ${s.accounts.new30} this month`),
      stat(s.active.d7, 'active this week', `${s.active.d30} in the last 30 days`),
      stat(s.installed, 'installed the app', `${pct(s.installed, s.accounts.total)} of accounts`)),
    el('h2', { class: 'mod-h' }, 'Using it as'),
    el('div', { class: 'stats mstats' },
      stat(s.modes.shop, 'repair shops'),
      stat(s.modes.home, 'home garages'),
      stat(s.modes.none, 'not answered yet'),
      stat(s.shops.withEmployees, 'shops with employees', `${s.shops.members} employee${s.shops.members === 1 ? '' : 's'} joined`)),
    el('h2', { class: 'mod-h' }, 'Landing page'),
    el('div', { class: 'stats mstats' },
      s.visitors ? stat(s.visitors.today, 'views today', 'garageterminal.com/shop, signed out') : null,
      stat(s.landing.views7, 'views this week', `${s.landing.views30} in the last 30 days`),
      s.visitors ? stat(s.visitors.taps7, 'tapped Sign in / Start free', `this week · ${s.visitors.taps30} in 30 days (${pct(s.visitors.taps30, s.landing.views30)} of views)`) : null,
      stat(s.landing.signups7, 'sign-ups this week', `${s.landing.signups30} in the last 30 days`),
      stat(pct(s.landing.signups30, s.landing.views30), 'sign-ups per view', 'last 30 days')),
    ...(visitorsBlock(s.visitors) || []),
    el('h2', { class: 'mod-h' }, 'Want to upgrade ("Notify me")'),
    el('div', { class: 'stats mstats' },
      stat((s.interest || {}).homePlus || 0, 'Home Garage Plus'),
      stat((s.interest || {}).pro || 0, 'Pro Shop'),
      stat((s.interest || {}).proEmployees || 0, 'Pro + Employees')),
    el('h2', { class: 'mod-h' }, 'Emails switched on'),
    el('div', { class: 'stats mstats' },
      stat(s.emails.shop, 'daily shop emails'),
      stat(s.emails.maintenance, 'maintenance emails'),
      stat(s.emails.morningBrief, 'Morning Briefs')),
    el('h2', { class: 'mod-h' }, 'Last 14 days'),
    el('div', { class: 'sdays', role: 'table', 'aria-label': 'Last 14 days' },
      el('div', { class: 'sday head', role: 'row' }, el('span', { role: 'columnheader' }, 'Day'), el('span', { role: 'columnheader' }, 'Landing views (from Facebook) · tapped sign in · sign-ups · active')),
      ...s.days.slice().reverse().map((d) => el('div', { class: 'sday', role: 'row' },
        el('span', { role: 'cell' }, md(d.day)),
        el('span', { role: 'cell', class: 'sday-bars' },
          el('span', { class: 'sday-nums' }, `${d.views}${d.facebook ? ` (${d.facebook} FB)` : ''} · ${d.taps || 0} · ${d.signups} · ${d.active}`),
          bar(d.views, 'v'), bar(d.signups, 's'), bar(d.active, 'a'))))),
    el('p', { class: 'mutedt small' }, el('span', { class: 'skey v' }), ' landing views  ', el('span', { class: 'skey s' }), ' sign-ups  ', el('span', { class: 'skey a' }), ' opened the app'),
    line('> Totals only: nobody’s email, jobs or machines. Active = opened the shop app (it notes the day, once a day) or signed in. Installed = opened from the home screen at least once. Landing views count each browser once a day; where it came from is the link it was opened from (Facebook’s app often hides that, so its in-app browser counts as Facebook too). New accounts by source = a new account made on a browser that came through the landing page in the last 3 days (one that signs in from an email link on another browser isn’t matched). Sources, devices and hours are counted from Dec 1, 2026. Days are in UTC.', 'mutedt small'),
  );
}

// ---------- Accounts ----------
// Every account (modAccounts Cloud Function): account details only, never anyone's jobs or machines.
let accRows = null;
let accQuery = '';
let accSort = 'new';
let accessPrefill = '';
/** Open Access with an email filled in (from Accounts → Give free plan). */
export function prefillAccess(email) { accessPrefill = email || ''; }
const ago = (ms) => {
  if (!ms) return 'never';
  const d = Math.floor((Date.now() - ms) / 86400000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};
const ROLE_NAMES = { tech: 'Tech', counter: 'Front counter', manager: 'Manager' };
export async function renderAccounts(body, goAccess) {
  if (!accRows) { const { data } = await httpsCallable(functions, 'modAccounts')(); accRows = data.accounts || []; }
  const search = el('input', { class: 'field', type: 'search', placeholder: 'Search name or email', 'aria-label': 'Search accounts', value: accQuery });
  const sort = el('select', { class: 'field', 'aria-label': 'Sort' },
    ...[['new', 'Newest first'], ['active', 'Most recently active'], ['name', 'Name']].map(([v, l]) => el('option', { value: v, selected: v === accSort }, l)));
  const list = el('ol', { class: 'mod-list acc-list' });
  const count = el('p', { class: 'mutedt small' });
  const draw = () => {
    const q = accQuery.trim().toLowerCase();
    const rows = accRows.filter((r) => !q || (r.name + ' ' + r.email).toLowerCase().includes(q))
      .sort(accSort === 'active' ? (a, b) => b.lastActive - a.lastActive : accSort === 'name' ? (a, b) => (a.name || a.email).localeCompare(b.name || b.email) : (a, b) => b.created - a.created);
    count.textContent = `${rows.length} of ${accRows.length} account${accRows.length === 1 ? '' : 's'}`;
    list.replaceChildren(...rows.map((r) => {
      const tags = [];
      if (r.grant) tags.push(el('span', { class: 'tag tag-ok' }, grantLabel(r.grant) + (r.grant.until ? ` · until ${r.grant.until}` : '')));
      if (r.member) tags.push(el('span', { class: 'tag' }, `${ROLE_NAMES[r.member.role] || 'Employee'} at ${r.member.shop || 'a shop'}`));
      if (r.mode === 'shop') tags.push(el('span', { class: 'tag' }, r.ownsShop ? 'Shop · employees on' : 'Repair shop'));
      if (r.mode === 'home') tags.push(el('span', { class: 'tag' }, 'Home garage'));
      if (!r.mode) tags.push(el('span', { class: 'tag tag-hidden' }, 'Not set up'));
      if (r.installed) tags.push(el('span', { class: 'tag' }, 'Installed'));
      if (r.interest) tags.push(el('span', { class: 'tag tag-warn' }, `Interested: ${planLabel(r.interest)}`));
      if (r.disabled) tags.push(el('span', { class: 'tag tag-hidden' }, 'Disabled'));
      return el('li', { class: 'mod-item' },
        el('p', { class: 'mod-meta' }, el('strong', {}, r.name || '(no name)'), ' · ', r.email || '(no email)', r.email && !r.verified ? ' (not verified)' : ''),
        el('p', { class: 'mod-meta' }, `Signed up ${ago(r.created)} · last active ${ago(r.lastActive)}`),
        tags.length ? el('p', { class: 'acc-tags' }, ...tags) : null,
        r.email ? el('div', { class: 'post-actions' },
          el('button', { class: 'link-btn', type: 'button', onclick: () => { prefillAccess(r.email); goAccess(); } }, r.grant ? 'Change free plan' : 'Give free plan'),
          el('button', { class: 'link-btn danger', type: 'button', onclick: (e) => askDelete(e.currentTarget.closest('li'), r) }, 'Delete account')) : null);
    }));
  };
  // Delete account: type their email to confirm; modDeleteAccount (functions/account-delete.js)
  // removes the sign-in and everything stored for it. The next sign-in with that email is a new user.
  const askDelete = (li, r) => {
    if (li.querySelector('.acc-del')) return;
    const input = el('input', { class: 'field', type: 'email', autocomplete: 'off', placeholder: r.email, 'aria-label': 'Type their email to confirm' });
    const plan = el('input', { type: 'checkbox' });
    const msg = el('p', { class: 'mod-meta', role: 'status' });
    const go = el('button', { class: 'btn danger', type: 'button' }, 'Delete for good');
    const box = el('div', { class: 'acc-del' },
      el('p', { class: 'mod-meta' }, el('strong', {}, 'Delete this account?'), ' Their sign-in, machines, jobs, customers, parts, shop, settings, emails and photos are all removed. It can’t be undone. Their forum and BBS posts stay. Next time ', r.email, ' signs in, it’s a brand-new user.'),
      el('label', { class: 'field-label' }, 'Type their email to confirm'), input,
      r.grant ? el('label', { class: 'check' }, plan, ' Also remove their free plan') : null,
      el('div', { class: 'post-actions' }, go, el('button', { class: 'link-btn', type: 'button', onclick: () => box.remove() }, 'Cancel')),
      msg);
    go.onclick = async () => {
      if (input.value.trim().toLowerCase() !== r.email.toLowerCase()) { msg.textContent = 'Type their email exactly to confirm.'; input.focus(); return; }
      go.disabled = true; msg.textContent = 'Deleting…';
      try {
        await httpsCallable(functions, 'modDeleteAccount')({ uid: r.uid, confirm: input.value.trim(), removeAccess: plan.checked });
        accRows = accRows.filter((x) => x.uid !== r.uid);
        draw();
      } catch (err) { go.disabled = false; msg.textContent = "Couldn't delete: " + (err.message || err.code); }
    };
    li.append(box);
    input.focus();
  };
  search.addEventListener('input', () => { accQuery = search.value; draw(); });
  sort.addEventListener('change', () => { accSort = sort.value; draw(); });
  const refresh = el('button', { class: 'link-btn', type: 'button', onclick: async () => { accRows = null; await renderAccounts(body, goAccess); } }, 'Refresh');
  body.replaceChildren(
    line('> Everyone who has signed in to Garage Terminal. Account details only: nobody’s jobs, machines or customers.', 'mutedt'),
    el('div', { class: 'acc-bar' }, search, sort),
    el('div', { class: 'acc-bar' }, count, refresh),
    list);
  draw();
}

const planLabel = (k) => (k === 'none' ? 'No free plan' : PLANS[k] ? (PLANS[k].special ? `${PLANS[k].name} (${ACCESS_NAMES[PLANS[k].access]})` : PLANS[k].name) : k);
// A grant's label: its plan, plus Fleet (private beta) when given; Fleet only when the plan is 'none'
const grantLabel = (g) => (g.plan === 'none' ? (g.fleet ? 'Fleet (private beta)' : 'No free plan') : planLabel(g.plan) + (g.fleet ? ' + Fleet' : ''));
const today = () => new Date().toISOString().slice(0, 10);

export async function renderAccess(body, refresh) {
  const snap = await getDocs(collection(db, 'access'));
  const grants = snap.docs.map((d) => ({ email: d.id, ...d.data() })).sort((a, b) => a.email.localeCompare(b.email));
  const status = el('p', { class: 'field-status', role: 'status' });

  const email = el('input', { class: 'field', type: 'email', id: 'acc-email', placeholder: 'their email address', autocomplete: 'off', maxlength: '254' });
  const pre = accessPrefill; accessPrefill = '';
  const plan = el('select', { class: 'field', id: 'acc-plan' },
    el('optgroup', { label: 'Memberships (never advertised)' }, el('option', { value: 'founding' }, planLabel('founding')), el('option', { value: 'tester' }, planLabel('tester'))),
    el('optgroup', { label: 'Plans' }, ...['homePlus', 'pro', 'proEmployees'].map((v) => el('option', { value: v }, planLabel(v)))),
    el('option', { value: 'none' }, 'No free plan (Fleet only)'));
  // Fleet mode is a private beta: only accounts given it here (and the sysop) can turn it on
  const fleet = el('input', { type: 'checkbox', id: 'acc-fleet' });
  const forever = el('input', { type: 'checkbox', id: 'acc-forever', checked: true });
  const until = el('input', { class: 'field', type: 'date', id: 'acc-until', min: today(), disabled: true });
  forever.addEventListener('change', () => { until.disabled = forever.checked; if (!forever.checked) until.focus(); });
  const note = el('input', { class: 'field', id: 'acc-note', maxlength: '200', placeholder: 'why: founding shop, tester, trade…' });
  const save = async () => {
    const e = email.value.trim().toLowerCase();
    if (!/^[^@/\s]+@[^@/\s]+\.[^@/\s]+$/.test(e)) { status.textContent = 'Type their whole email address.'; return; }
    if (!forever.checked && !until.value) { status.textContent = 'Pick an end date, or tick Forever.'; return; }
    if (plan.value === 'none' && !fleet.checked) { status.textContent = 'Pick a plan, or tick Fleet.'; return; }
    status.textContent = 'saving…';
    try {
      await setDoc(doc(db, 'access', e), { plan: plan.value, fleet: fleet.checked, until: forever.checked ? '' : until.value, note: note.value.trim(), by: auth.currentUser.uid, at: serverTimestamp() });
      await refresh();
    } catch (err) { status.textContent = "Couldn't save: " + (err.code || err.message); }
  };
  const edit = (g) => {
    email.value = g.email; plan.value = g.plan; fleet.checked = g.fleet === true; forever.checked = !g.until; until.disabled = !g.until; until.value = g.until || ''; note.value = g.note || '';
    email.focus();
  };
  const remove = async (g, b) => {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to remove'; return; }
    try { await deleteDoc(doc(db, 'access', g.email)); await refresh(); } catch (err) { b.textContent = "Couldn't remove: " + (err.code || err.message); }
  };
  const ended = (g) => g.until && g.until < today();

  setTimeout(() => { if (!pre) return; const g = grants.find((x) => x.email === pre.toLowerCase()); if (g) edit(g); else { email.value = pre.toLowerCase(); plan.focus(); } }, 0);
  body.replaceChildren(
    line('> Give someone a membership or a paid plan for free. Founding shop and Tester are never advertised; they show on the person’s account. Works before they’ve signed up (by the email they sign in with). Fleet mode (private beta) only shows for accounts given it here. Everything is free during the beta anyway; when paid plans start, anyone here never sees a payment screen for that plan.', 'mutedt'),
    el('div', { class: 'setting acc-form' },
      el('label', { class: 'field-label', for: 'acc-email' }, 'Email'), email,
      el('label', { class: 'field-label', for: 'acc-plan' }, 'Plan'), plan,
      el('span', { class: 'field-label' }, 'Fleet mode'),
      el('label', { class: 'switch', for: 'acc-fleet' }, fleet, el('span', {}, 'Give Fleet mode (private beta)')),
      el('span', { class: 'field-label' }, 'For how long'),
      el('div', { class: 'acc-until' }, el('label', { class: 'switch', for: 'acc-forever' }, forever, el('span', {}, 'Forever')), until),
      el('label', { class: 'field-label', for: 'acc-note' }, 'Note (only you see it)'), note,
      el('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save'),
      status),
    el('h2', { class: 'mod-h' }, `Free plans (${grants.length})`),
    grants.length ? el('ol', { class: 'mod-list' }, ...grants.map((g) => el('li', { class: 'mod-item' },
      el('p', { class: 'mod-meta' }, el('strong', {}, g.email), ' · ', grantLabel(g), ' · ',
        g.until ? (ended(g) ? el('span', { class: 'tag tag-hidden' }, `ENDED ${g.until}`) : `until ${g.until}`) : 'forever'),
      g.note ? el('p', { class: 'mod-note' }, g.note) : null,
      el('div', { class: 'post-actions' },
        el('button', { class: 'link-btn', type: 'button', onclick: () => edit(g) }, 'Change'),
        el('button', { class: 'link-btn danger', type: 'button', onclick: (ev) => remove(g, ev.currentTarget) }, 'Remove'))))) : line('> No free plans yet.'),
  );
}
