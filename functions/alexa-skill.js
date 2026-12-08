// alexa-skill.js: what the "Garage Terminal" Alexa skill says and does.
//
//   "Alexa, tell Garage Terminal to add eggs and milk"   → the pantry's shopping list
//   "Alexa, ask Garage Terminal what's on the list"      → running low + added by hand
//   "Alexa, ask Garage Terminal what's expiring"         → within 7 days, or expired
//   "Alexa, tell Garage Terminal to cross off eggs"      → ticks off a hand-added item
//
// The voice model (what people can say) is alexa/interaction-model.en-US.json.
// The rules for "running low" and "expiring" are the Pantry's own
// (pantry-logic.js, an exact copy of src/pantry/logic.js).
//
// Data comes in through `deps`, so the tests can run this without Firebase:
//   skillId                       our skill's id (a request for any other skill is refused)
//   findLink(accessToken)         → { uid, pantryId } | null   (account linking, alexa-link.js)
//   loadPantry(pantryId)          → { id, name, members, memberNames, items, shopping } | null
//   addShopping(pantryId, { uid, who }, names)
//   markDone(pantryId, ids)
//   logActivity(pantryId, { uid, who }, what)
//   todayKey(body)                → "YYYY-MM-DD" in the household's time zone

import { SOON_DAYS, daysBetween, expiringItems, lowItems, shortBy, sortLots } from './pantry-logic.js';

export const SKILL_NAME = 'Garage Terminal';
const HELP = 'You can say: add eggs. What\'s on the list? What\'s expiring? Or: cross off eggs.';
const MAX_SPOKEN = 10;

// ---------- responses ---------------------------------------------------------------

/** An Alexa response. `end` closes the session; `reprompt` keeps the mic open. */
export function say(text, { end = true, reprompt, card, linkAccount = false } = {}) {
  const response = { outputSpeech: { type: 'PlainText', text }, shouldEndSession: end };
  if (reprompt) response.reprompt = { outputSpeech: { type: 'PlainText', text: reprompt } };
  if (linkAccount) response.card = { type: 'LinkAccount' };
  else if (card) response.card = { type: 'Simple', title: card.title, content: card.content };
  return { version: '1.0', response };
}

/** "a", "a and b", "a, b, and c", "a, b, c, and 4 more". */
export function spokenList(names, max = MAX_SPOKEN) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  const parts = rest > 0 ? [...shown, `${rest} more`] : shown;
  if (parts.length <= 1) return parts.join('');
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`;
}

// ---------- what people say ----------------------------------------------------------

/** "eggs, milk and a loaf of bread" → ["Eggs", "Milk", "Loaf of bread"]. */
export function splitItems(raw) {
  return String(raw || '')
    .split(/\s*(?:,|;|&|\band\b|\bplus\b)\s*/i)
    .map((x) => x.replace(/^(?:some|a|an|the|more)\s+/i, '').replace(/[.!?]+$/, '').trim())
    .filter(Boolean)
    .map((x) => (x.charAt(0).toUpperCase() + x.slice(1)).slice(0, 60))
    .filter((x, i, all) => all.findIndex((y) => norm(y) === norm(x)) === i)
    .slice(0, 10);
}

/** For comparing names: lower case, letters and numbers only, no plural "s". */
export function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/(?:es|s)\b/g, '').replace(/\s+/g, ' ');
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** How an expiration date sounds, relative to today. */
export function spokenWhen(key, today) {
  const n = daysBetween(today, key);
  const [y, m, d] = key.split('-').map(Number);
  if (n < 0) return n === -1 ? 'expired yesterday' : `expired ${MONTHS[m - 1]} ${d}`;
  if (n === 0) return 'expires today';
  if (n === 1) return 'expires tomorrow';
  if (n <= 6) return `expires ${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}`;
  return `expires ${MONTHS[m - 1]} ${d}`;
}

// ---------- the skill -----------------------------------------------------------------

const intentName = (body) => body.request && body.request.intent && body.request.intent.name;
const slot = (body, name) => {
  const s = body.request && body.request.intent && body.request.intent.slots && body.request.intent.slots[name];
  return (s && s.value) || '';
};
const skillIdOf = (body) => (body.context && body.context.System && body.context.System.application && body.context.System.application.applicationId)
  || (body.session && body.session.application && body.session.application.applicationId) || '';
const tokenOf = (body) => (body.context && body.context.System && body.context.System.user && body.context.System.user.accessToken)
  || (body.session && body.session.user && body.session.user.accessToken) || '';

/**
 * Answers one request. Returns { status, json }: 400 for a request that isn't
 * for our skill (or isn't a request at all), else 200 with Alexa's response.
 */
export async function handleAlexa(body, deps) {
  if (!body || !body.request || typeof body.request.type !== 'string') return { status: 400, json: { error: 'not an Alexa request' } };
  if (!deps.skillId || skillIdOf(body) !== deps.skillId) return { status: 400, json: { error: 'wrong skill' } };
  const type = body.request.type;
  if (type === 'SessionEndedRequest') return { status: 200, json: { version: '1.0', response: {} } };

  const intent = intentName(body);
  if (intent === 'AMAZON.StopIntent' || intent === 'AMAZON.CancelIntent' || intent === 'AMAZON.NavigateHomeIntent') {
    return { status: 200, json: say('Okay.') };
  }
  if (intent === 'AMAZON.HelpIntent') return { status: 200, json: say(HELP, { end: false, reprompt: 'What would you like?' }) };

  // Everything else needs a linked Garage Terminal account.
  const link = tokenOf(body) ? await deps.findLink(tokenOf(body)) : null;
  if (!link) {
    return { status: 200, json: say(`To use ${SKILL_NAME}, link your Garage Terminal account. I've sent a card to the Alexa app to do that.`, { linkAccount: true }) };
  }
  const pantry = await deps.loadPantry(link.pantryId);
  if (!pantry || !pantry.members || !pantry.members[link.uid]) {
    return { status: 200, json: say(`You're no longer in that pantry. Link ${SKILL_NAME} again in the Alexa app to pick one.`, { linkAccount: true }) };
  }
  const me = { uid: link.uid, who: `${String((pantry.memberNames || {})[link.uid] || 'Someone').slice(0, 30)} (Alexa)` };

  if (type === 'LaunchRequest') {
    return { status: 200, json: say(`${SKILL_NAME}, for ${pantry.name}. ${HELP}`, { end: false, reprompt: 'What would you like?' }) };
  }
  if (type !== 'IntentRequest') return { status: 200, json: say('Okay.') };

  const open = (pantry.shopping || []).filter((x) => x && !x.done && String(x.name || '').trim());
  const low = lowItems(pantry.items || []);

  if (intent === 'AddItemIntent') {
    const names = splitItems(slot(body, 'item'));
    if (!names.length) return { status: 200, json: say('What should I add?', { end: false, reprompt: 'Say, for example: add eggs.' }) };
    const onList = new Set([...open.map((x) => norm(x.name)), ...low.map((x) => norm(x.name))]);
    const fresh = names.filter((n) => !onList.has(norm(n)));
    const already = names.filter((n) => onList.has(norm(n)));
    if (fresh.length) {
      await deps.addShopping(pantry.id, me, fresh);
      await deps.logActivity(pantry.id, me, `added ${fresh.join(', ')} to the shopping list`);
    }
    const bits = [];
    if (fresh.length) bits.push(`Added ${spokenList(fresh.map((n) => n.toLowerCase()))} to the ${pantry.name} shopping list.`);
    if (already.length) bits.push(`${spokenList(already.map((n) => n.toLowerCase()))} ${already.length === 1 ? 'is' : 'are'} already on it.`);
    return { status: 200, json: say(bits.join(' '), { card: { title: 'Added to the shopping list', content: [...fresh, ...already.map((n) => `${n} (already on it)`)].join('\n') } }) };
  }

  if (intent === 'ReadListIntent') {
    const lines = [
      ...low.map((it) => ({ name: it.name, card: `${it.name}: buy ${shortBy(it)}` })),
      ...open.map((x) => ({ name: x.name, card: `${x.name} (added by ${x.who || 'someone'})` })),
    ];
    if (!lines.length) return { status: 200, json: say(`The ${pantry.name} shopping list is empty.`) };
    return {
      status: 200,
      json: say(`${lines.length === 1 ? 'There\'s one thing' : `There are ${lines.length} things`} on the list: ${spokenList(lines.map((l) => l.name.toLowerCase()))}.`, {
        card: { title: `${pantry.name}: shopping list`, content: lines.map((l) => l.card).join('\n') },
      }),
    };
  }

  if (intent === 'ExpiringIntent') {
    const today = await deps.todayKey(body);
    const list = expiringItems(pantry.items || [], today).map((it) => {
      const first = sortLots(it.lots).find((l) => l.expires).expires;
      return { name: it.name, when: spokenWhen(first, today) };
    });
    if (!list.length) return { status: 200, json: say(`Nothing in ${pantry.name} expires in the next ${SOON_DAYS} days.`) };
    const spoken = list.slice(0, MAX_SPOKEN).map((x) => `${x.name.toLowerCase()} ${x.when}`);
    const more = list.length - spoken.length;
    return {
      status: 200,
      json: say(`${list.length === 1 ? 'One thing is' : `${list.length} things are`} expiring soon. ${spoken.join('. ')}.${more > 0 ? ` And ${more} more; see the Pantry.` : ''}`, {
        card: { title: `${pantry.name}: expiring soon`, content: list.map((x) => `${x.name}: ${x.when}`).join('\n') },
      }),
    };
  }

  if (intent === 'CrossOffIntent') {
    const names = splitItems(slot(body, 'item'));
    if (!names.length) return { status: 200, json: say('What should I cross off?', { end: false, reprompt: 'Say, for example: cross off eggs.' }) };
    const done = [], lowOnes = [], missing = [];
    const ids = [];
    for (const n of names) {
      const hit = open.filter((x) => norm(x.name) === norm(n));
      if (hit.length) { ids.push(...hit.map((x) => x.id)); done.push(n.toLowerCase()); continue; }
      if (low.some((x) => norm(x.name) === norm(n))) lowOnes.push(n.toLowerCase());
      else missing.push(n.toLowerCase());
    }
    if (ids.length) {
      await deps.markDone(pantry.id, ids);
      await deps.logActivity(pantry.id, me, `crossed off ${done.join(', ')}`);
    }
    const bits = [];
    if (done.length) bits.push(`Crossed off ${spokenList(done)}.`);
    if (lowOnes.length) bits.push(`${spokenList(lowOnes)} ${lowOnes.length === 1 ? 'is' : 'are'} on the list because the pantry is running low. ${lowOnes.length === 1 ? 'It comes' : 'They come'} off when you scan ${lowOnes.length === 1 ? 'it' : 'them'} in.`);
    if (missing.length) bits.push(`I didn't find ${spokenList(missing, 3)} on the list.`);
    return { status: 200, json: say(bits.join(' ')) };
  }

  // AMAZON.FallbackIntent and anything new
  return { status: 200, json: say(`Sorry, I didn't catch that. ${HELP}`, { end: false, reprompt: 'What would you like?' }) };
}
