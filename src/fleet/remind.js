// remind.js: Fleet's reading-day reminders and late alerts (sent by scripts/send-fleet-emails.mjs,
// tested in tests/fleet.remind.test.js). No Firebase here.
//
//   Reminder (on a reading day, at the reading time, settings remind on): to each person who runs a unit
//   whose reading isn't in yet: "Readings due today: T-04, C-02". Units nobody runs go to the owner.
//   Late alert (any day at the reading time, settings lateEmail on): to the owner when readings are late
//   or missing, or a unit has a "Don't run it" issue. Nothing late = no email.

import { fmt, hasMeter, isUnit, lastReading, meterWord, openIssues, readingState, unitCompare } from './fleet.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";
const label = (r) => String(r.name || '').trim() || [r.kind === 'vehicle' ? r.year : '', r.make, r.model].filter(Boolean).join(' ') || r.equipment || 'Machine';
const unitOf = (r) => r.unit || label(r);
const DAY = 86400000;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { const [, m, d] = String(iso).slice(0, 10).split('-').map(Number); return m && d ? `${MON[m - 1]} ${d}` : ''; };
const ageDays = (iso, today) => Math.round((new Date(today + 'T12:00:00').getTime() - new Date(String(iso).slice(0, 10) + 'T12:00:00').getTime()) / DAY);

/**
 * Who gets a reminder today: [{ id, units: [record] }], id = 'owner' or a member id.
 * people: the ids that can be emailed (joined members + 'owner'). A unit assigned only to people who
 * can't be emailed falls to the owner, so every unit still gets asked for.
 */
export function remindersFor({ records, cfg, today, people }) {
  const can = new Set(people);
  const out = new Map();
  const add = (id, r) => { if (!out.has(id)) out.set(id, []); out.get(id).push(r); };
  for (const r of records.filter(isUnit)) {
    if (r.down && r.down.on) continue; // out of service: no reading wanted
    if (!hasMeter(r)) continue; // no hour meter / odometer: nothing to read
    if (readingState(r, cfg, today) === 'in') continue;
    const who = (Array.isArray(r.assigned) ? r.assigned : []).filter((id) => can.has(id));
    if (who.length) who.forEach((id) => add(id, r)); else add('owner', r);
  }
  return [...out].map(([id, units]) => ({ id, units: units.sort((a, b) => unitCompare(a.unit, b.unit)) }));
}

/** What's late for the owner's alert: { late, missing, stop }; empty lists = nothing to send. */
export function lateFor({ records, cfg, today, names = {} }) {
  const units = records.filter(isUnit);
  const who = (r) => (Array.isArray(r.assigned) ? r.assigned : []).map((id) => names[id]).filter(Boolean).join(', ');
  const late = [], missing = [];
  for (const r of units) {
    if (r.down && r.down.on) continue;
    const s = readingState(r, cfg, today);
    if (s === 'late') late.push({ r, days: ageDays(lastReading(r).at, today), who: who(r) });
    if (s === 'never') missing.push({ r, who: who(r) });
  }
  const stop = units.flatMap((r) => openIssues(r).filter((i) => i.sev === 'stop').map((i) => ({ r, i })));
  const by = (a, b) => unitCompare(a.r.unit, b.r.unit);
  return { late: late.sort(by), missing: missing.sort(by), stop: stop.sort(by) };
}
export const hasLate = (x) => !!(x.late.length || x.missing.length || x.stop.length);
/** A fingerprint of what's late, so the same list isn't emailed every day (see the sender). */
export const lateKey = (x) => [...x.late.map((y) => 'l' + y.r.id), ...x.missing.map((y) => 'm' + y.r.id), ...x.stop.map((y) => 's' + y.i.id)].sort().join(',');

function shell({ title, preheader, body, siteUrl, button, manage }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#eef0ec"><div style="display:none;max-height:0;overflow:hidden">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0ec"><tr><td align="center" style="padding:20px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#15191c;padding:22px 28px 20px;${FONT}"><div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#9fd8b4">&gt;_ Garage Terminal · Fleet</div>
<div style="margin-top:8px;font-size:24px;font-weight:700;color:#ffffff">${esc(title)}</div></td></tr>
<tr><td style="padding:20px 28px 8px;${FONT}color:#15191c">${body}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:18px"><tr><td style="border-radius:10px;background:#e07a3c"><a href="${esc(siteUrl + button.path)}" style="display:inline-block;padding:14px 26px;${FONT}font-size:16px;font-weight:700;color:#1a0f06;text-decoration:none;border-radius:10px">${esc(button.text)}</a></td></tr></table></td></tr>
<tr><td style="padding:18px 28px 24px;${FONT}font-size:12px;line-height:1.6;color:#5a6360"><div style="border-top:1px solid #e2e5e1;padding-top:14px">${esc(manage)}<br>Questions? Write to <a href="mailto:support@garageterminal.com" style="color:#17703d">support@garageterminal.com</a>.</div></td></tr>
</table></td></tr></table></body></html>`;
}
const row = (unit, main, sub) => `<tr><td style="padding:9px 0;border-top:1px solid #e2e5e1;vertical-align:top;width:76px"><span style="display:inline-block;font:600 13px ui-monospace,Menlo,Consolas,monospace;background:#eef0ec;border:1px solid #cfd5d0;border-radius:6px;padding:2px 7px">${esc(unit)}</span></td><td style="padding:9px 0;border-top:1px solid #e2e5e1;${FONT}font-size:15px"><b>${esc(main)}</b>${sub ? `<div style="font-size:13px;color:#5a6360">${esc(sub)}</div>` : ''}</td></tr>`;
const table = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px">${rows.join('')}</table>`;

/** { subject, html, text } for one person's reading reminder. */
export function renderReminder({ fleetName, units, firstName = '', siteUrl = 'https://garageterminal.com' }) {
  const n = units.length;
  const subject = `Readings due today: ${units.map(unitOf).slice(0, 4).join(', ')}${n > 4 ? ` +${n - 4}` : ''}`;
  const last = (r) => { const l = lastReading(r); return l ? `Last: ${fmt(l.v)} ${meterWord(r)} on ${day(l.at)}` : 'No reading yet'; };
  const body = `<p style="margin:0 0 6px;font-size:16px;line-height:1.5">${firstName ? esc(firstName) + ', it' : 'It'}'s a reading day at <b>${esc(fleetName)}</b>. Check the ${n === 1 ? 'meter' : 'meters'} and log ${n === 1 ? 'it' : 'them'}:</p>
    ${table(units.map((r) => row(unitOf(r), label(r), `${r.kind === 'vehicle' ? 'Odometer' : 'Hour meter'} · ${last(r)}`)))}`;
  const html = shell({ title: 'Readings due today', preheader: subject, body, siteUrl, button: { text: 'Log readings', path: '/shop?tab=readings' }, manage: `Your fleet manager at ${fleetName} sets the reading days in Garage Terminal.` });
  const text = `READINGS DUE TODAY · ${fleetName}\n\n${units.map((r) => `${unitOf(r)}  ${label(r)} (${last(r)})`).join('\n')}\n\nLog them: ${siteUrl}/shop?tab=readings\n\nQuestions? support@garageterminal.com`;
  return { subject, html, text };
}

/** { subject, html, text } for the owner's late alert. */
export function renderLate({ fleetName, late, missing, stop, siteUrl = 'https://garageterminal.com' }) {
  const parts = [late.length && `${late.length} late`, missing.length && `${missing.length} missing`, stop.length && `${stop.length} don't run`].filter(Boolean);
  const subject = `Fleet: ${parts.join(', ')}`;
  const sec = (h, rows) => (rows.length ? `<h2 style="margin:16px 0 0;font-size:13px;letter-spacing:1.5px;text-transform:uppercase;color:#5a6360">${esc(h)}</h2>${table(rows)}` : '');
  const body = `<p style="margin:0;font-size:16px;line-height:1.5">What needs a look at <b>${esc(fleetName)}</b> today:</p>
    ${sec("Don't run it", stop.map(({ r, i }) => row(unitOf(r), i.text, `${label(r)} · logged ${day(i.at)}${i.name ? ' by ' + i.name : ''}`)))}
    ${sec('Readings late', late.map(({ r, days, who }) => row(unitOf(r), `${days} days since the last reading`, [label(r), who].filter(Boolean).join(' · '))))}
    ${sec('No reading yet', missing.map(({ r, who }) => row(unitOf(r), label(r), who || 'Nobody runs it yet')))}`;
  const html = shell({ title: 'Fleet: needs a look', preheader: subject, body, siteUrl, button: { text: 'Open Garage Terminal', path: '/shop?tab=maint' }, manage: 'You get this when readings are late or missing, or a unit shouldn\'t be run. Change it in Garage Terminal: Settings → Fleet.' });
  const text = `FLEET: NEEDS A LOOK · ${fleetName}\n\n${[
    ...stop.map(({ r, i }) => `DON'T RUN ${unitOf(r)}: ${i.text}`),
    ...late.map(({ r, days }) => `LATE ${unitOf(r)}: ${days} days since the last reading`),
    ...missing.map(({ r }) => `NO READING ${unitOf(r)}: ${label(r)}`)].join('\n')}\n\n${siteUrl}/shop?tab=maint`;
  return { subject, html, text };
}
