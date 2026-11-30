// mod-stats.js: two sysop tabs in /mod.
//
//   Stats   usage totals from the modStats Cloud Function (functions/stats.js): accounts,
//           active users, installs, home garage vs shop, shops with employees, emails on,
//           landing page views and the last 14 days. Totals only, nobody's data.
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
      stat(s.landing.views7, 'views this week', `${s.landing.views30} in the last 30 days`),
      stat(s.landing.signups7, 'sign-ups this week', `${s.landing.signups30} in the last 30 days`),
      stat(pct(s.landing.signups30, s.landing.views30), 'sign-ups per view', 'last 30 days')),
    el('h2', { class: 'mod-h' }, 'Emails switched on'),
    el('div', { class: 'stats mstats' },
      stat(s.emails.shop, 'daily shop emails'),
      stat(s.emails.maintenance, 'maintenance emails'),
      stat(s.emails.morningBrief, 'Morning Briefs')),
    el('h2', { class: 'mod-h' }, 'Last 14 days'),
    el('div', { class: 'sdays', role: 'table', 'aria-label': 'Last 14 days' },
      el('div', { class: 'sday head', role: 'row' }, el('span', { role: 'columnheader' }, 'Day'), el('span', { role: 'columnheader' }, 'Landing views · sign-ups · active')),
      ...s.days.slice().reverse().map((d) => el('div', { class: 'sday', role: 'row' },
        el('span', { role: 'cell' }, md(d.day)),
        el('span', { role: 'cell', class: 'sday-bars' },
          el('span', { class: 'sday-nums' }, `${d.views} · ${d.signups} · ${d.active}`),
          bar(d.views, 'v'), bar(d.signups, 's'), bar(d.active, 'a'))))),
    el('p', { class: 'mutedt small' }, el('span', { class: 'skey v' }), ' landing views  ', el('span', { class: 'skey s' }), ' sign-ups  ', el('span', { class: 'skey a' }), ' opened the app'),
    line('> Totals only: nobody’s email, jobs or machines. Active = opened the shop app (it notes the day, once a day) or signed in. Installed = opened from the home screen at least once. Landing views count each browser once a day. Days are in UTC.', 'mutedt small'),
  );
}

const planLabel = (k) => (PLANS[k] ? (PLANS[k].special ? `${PLANS[k].name} (${ACCESS_NAMES[PLANS[k].access]})` : PLANS[k].name) : k);
const today = () => new Date().toISOString().slice(0, 10);
const NO_END = ['tester']; // memberships that never expire (Tester, for now)

export async function renderAccess(body, refresh) {
  const snap = await getDocs(collection(db, 'access'));
  const grants = snap.docs.map((d) => ({ email: d.id, ...d.data() })).sort((a, b) => a.email.localeCompare(b.email));
  const status = el('p', { class: 'field-status', role: 'status' });

  const email = el('input', { class: 'field', type: 'email', id: 'acc-email', placeholder: 'their Google email', autocomplete: 'off', maxlength: '254' });
  const plan = el('select', { class: 'field', id: 'acc-plan' },
    el('optgroup', { label: 'Memberships (never advertised)' }, el('option', { value: 'founding' }, planLabel('founding')), el('option', { value: 'tester' }, planLabel('tester'))),
    el('optgroup', { label: 'Plans' }, ...['homePlus', 'pro', 'proEmployees'].map((v) => el('option', { value: v }, planLabel(v)))));
  const forever = el('input', { type: 'checkbox', id: 'acc-forever', checked: true });
  const until = el('input', { class: 'field', type: 'date', id: 'acc-until', min: today(), disabled: true });
  forever.addEventListener('change', () => { until.disabled = forever.checked; if (!forever.checked) until.focus(); });
  // Tester never expires (for now): no length to pick
  const lengthLabel = el('span', { class: 'field-label' }, 'For how long');
  const lengthRow = el('div', { class: 'acc-until' }, el('label', { class: 'switch', for: 'acc-forever' }, forever, el('span', {}, 'Forever')), until);
  const noEndNote = el('p', { class: 'mutedt small', hidden: true }, 'Tester has no end date.');
  const lengthShown = () => { const fixed = NO_END.includes(plan.value); lengthLabel.hidden = fixed; lengthRow.hidden = fixed; noEndNote.hidden = !fixed; };
  plan.addEventListener('change', lengthShown);
  lengthShown();
  const note = el('input', { class: 'field', id: 'acc-note', maxlength: '200', placeholder: 'why: founding shop, tester, trade…' });
  const save = async () => {
    const e = email.value.trim().toLowerCase();
    if (!/^[^@/\s]+@[^@/\s]+\.[^@/\s]+$/.test(e)) { status.textContent = 'Type their whole email address.'; return; }
    const noEnd = NO_END.includes(plan.value) || forever.checked;
    if (!noEnd && !until.value) { status.textContent = 'Pick an end date, or tick Forever.'; return; }
    status.textContent = 'saving…';
    try {
      await setDoc(doc(db, 'access', e), { plan: plan.value, until: noEnd ? '' : until.value, note: note.value.trim(), by: auth.currentUser.uid, at: serverTimestamp() });
      await refresh();
    } catch (err) { status.textContent = "Couldn't save: " + (err.code || err.message); }
  };
  const edit = (g) => {
    email.value = g.email; plan.value = g.plan; forever.checked = !g.until; until.disabled = !g.until; until.value = g.until || ''; note.value = g.note || '';
    lengthShown();
    email.focus();
  };
  const remove = async (g, b) => {
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to remove'; return; }
    try { await deleteDoc(doc(db, 'access', g.email)); await refresh(); } catch (err) { b.textContent = "Couldn't remove: " + (err.code || err.message); }
  };
  const ended = (g) => g.until && g.until < today();

  body.replaceChildren(
    line('> Give someone a membership or a paid plan for free. Founding shop and Tester are never advertised; they show on the person’s account. Works before they’ve signed up (by their Google email). Everything is free during the beta anyway; when paid plans start, anyone here never sees a payment screen for that plan.', 'mutedt'),
    el('div', { class: 'setting acc-form' },
      el('label', { class: 'field-label', for: 'acc-email' }, 'Email'), email,
      el('label', { class: 'field-label', for: 'acc-plan' }, 'Plan'), plan,
      lengthLabel, lengthRow, noEndNote,
      el('label', { class: 'field-label', for: 'acc-note' }, 'Note (only you see it)'), note,
      el('button', { class: 'btn primary', type: 'button', onclick: save }, 'Give free plan'),
      status),
    el('h2', { class: 'mod-h' }, `Free plans (${grants.length})`),
    grants.length ? el('ol', { class: 'mod-list' }, ...grants.map((g) => el('li', { class: 'mod-item' },
      el('p', { class: 'mod-meta' }, el('strong', {}, g.email), ' · ', planLabel(g.plan), ' · ',
        g.until ? (ended(g) ? el('span', { class: 'tag tag-hidden' }, `ENDED ${g.until}`) : `until ${g.until}`) : 'forever'),
      g.note ? el('p', { class: 'mod-note' }, g.note) : null,
      el('div', { class: 'post-actions' },
        el('button', { class: 'link-btn', type: 'button', onclick: () => edit(g) }, 'Change'),
        el('button', { class: 'link-btn danger', type: 'button', onclick: (ev) => remove(g, ev.currentTarget) }, 'Remove'))))) : line('> No free plans yet.'),
  );
}
