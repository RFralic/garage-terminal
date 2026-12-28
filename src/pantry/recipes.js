// recipes.js: the Pantry's recipe rules. Splitting "1 1/2 cups flour" into amount,
// unit and name; matching each ingredient to a pantry item; checking what a recipe
// is short of; scaling servings; and working out what "We cooked it" takes off.
// No Firebase and no page here (tests/pantry.recipes.test.js).
//
// A recipe is saved as pantries/{pid}/recipes/{id}:
//   { name, url, serves, time, steps: [string], source: 'link'|'text',
//     ingredients: [{ line, qty, unit, name, match }] }
// match says what in the pantry the ingredient is:
//   { kind: 'item', id }    one pantry item
//   { kind: 'group', id }   a grouped item (any brand counts; id is the groupId)
//   { kind: 'staple' }      always on hand (salt, water…): never missing
//   { kind: 'none' }        not in the pantry
//
// How "have it" works: the pantry counts bags, cans and jars, not cups. So counted
// ingredients ("2 eggs", "1 can black beans") compare amounts, and measured ones
// ("2 cups flour") only check that there's some in the pantry.

import { groupMates, sortLots, totalQty, nextExpiry, expiryStatus, todayKey } from './logic.js';

// ---------- amounts ----------------------------------------------------------------

const VULGAR = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875, '⅕': 0.2, '⅙': 1 / 6 };

/** Measured units: the pantry can't count these, so only "is there some" is checked. */
const MEASURED = {
  cup: ['cup', 'cups', 'c'],
  tbsp: ['tbsp', 'tbs', 'tbl', 'tablespoon', 'tablespoons', 'tbsps', 'T'],
  tsp: ['tsp', 'teaspoon', 'teaspoons', 'tsps', 't'],
  oz: ['oz', 'ounce', 'ounces'],
  'fl oz': ['fl oz', 'fl. oz', 'fluid ounce', 'fluid ounces'],
  lb: ['lb', 'lbs', 'pound', 'pounds'],
  g: ['g', 'gram', 'grams', 'gr'],
  kg: ['kg', 'kilogram', 'kilograms'],
  ml: ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'],
  L: ['l', 'liter', 'liters', 'litre', 'litres'],
  pt: ['pt', 'pint', 'pints'],
  qt: ['qt', 'quart', 'quarts'],
  gal: ['gal', 'gallon', 'gallons'],
  pinch: ['pinch', 'pinches'],
  dash: ['dash', 'dashes'],
  clove: ['clove', 'cloves'],
  stick: ['stick', 'sticks'],
  slice: ['slice', 'slices'],
  sprig: ['sprig', 'sprigs'],
  handful: ['handful', 'handfuls'],
};
/** Container units: counted like the pantry counts them. */
const COUNTED = {
  can: ['can', 'cans', 'tin', 'tins'],
  jar: ['jar', 'jars'],
  package: ['package', 'packages', 'pkg', 'pkgs', 'pack', 'packs', 'packet', 'packets'],
  box: ['box', 'boxes'],
  bag: ['bag', 'bags'],
  bottle: ['bottle', 'bottles'],
  carton: ['carton', 'cartons'],
  head: ['head', 'heads'],
  bunch: ['bunch', 'bunches'],
};
const UNIT_OF = new Map();
for (const [u, names] of Object.entries(MEASURED)) for (const n of names) UNIT_OF.set(n, u);
for (const [u, names] of Object.entries(COUNTED)) for (const n of names) UNIT_OF.set(n, u);
export const isMeasured = (unit) => unit in MEASURED;

/** "1 1/2" → 1.5, "½" → 0.5, "1½" → 1.5, "2-3" → 2, "3/4" → 0.75; null if none. */
function readQty(s) {
  const V = '[¼½¾⅓⅔⅛⅜⅝⅞⅕⅙]';
  let m, qty = null;
  if ((m = /^\s*(\d+)\s+(\d+)\s*\/\s*(\d+)/.exec(s))) qty = Number(m[1]) + Number(m[2]) / Number(m[3]);
  else if ((m = new RegExp('^\\s*(\\d+)?\\s*(' + V + ')').exec(s))) qty = Number(m[1] || 0) + VULGAR[m[2]];
  else if ((m = /^\s*(\d+)\s*\/\s*(\d+)/.exec(s))) qty = Number(m[1]) / Number(m[2]);
  else if ((m = /^\s*(\d+(?:\.\d+)?)/.exec(s))) qty = Number(m[1]);
  if (!m || !Number.isFinite(qty) || qty <= 0) return { qty: null, rest: s };
  // a range: "2-3 eggs", "2 to 3 cups" → the first number
  const rest = s.slice(m[0].length).replace(/^\s*(?:-|–|to)\s*\d+(?:\.\d+)?(?:\s*\/\s*\d+)?/, '');
  return { qty: Math.round(qty * 1000) / 1000, rest };
}

const FILLER = /^(?:of|a|an)\s+/i;

/**
 * One ingredient line → { line, qty, unit, name }.
 * "1 1/2 cups all-purpose flour, sifted" → { qty: 1.5, unit: 'cup', name: 'all-purpose flour' }
 * "2 large eggs" → { qty: 2, unit: '', name: 'large eggs' }
 * "Salt to taste" → { qty: null, unit: '', name: 'Salt' }
 */
export function parseIngredient(raw) {
  const line = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 200);
  let s = line.replace(/^[-*•·▢□☐]\s*/, '');
  const { qty, rest } = readQty(s);
  s = rest.trim().replace(FILLER, '');
  let unit = '';
  // "1 (15 oz) can beans": drop the size in brackets before the unit
  s = s.replace(/^\(([^)]*)\)\s*/, '');
  const um = /^(fl\.?\s*oz|fluid ounces?|[A-Za-z]+)\.?(?=\s|$)/.exec(s);
  if (um) {
    const word = um[1].replace(/\s+/g, ' ');
    const key = UNIT_OF.has(word) ? word : word.toLowerCase().replace('fl.', 'fl');
    if (UNIT_OF.has(key) && !(qty == null && ['t', 'T', 'c', 'l', 'g'].includes(word))) {
      unit = UNIT_OF.get(key);
      s = s.slice(um[0].length).trim();
    }
  }
  s = s.replace(FILLER, '');
  let name = s
    .replace(/\([^)]*\)/g, ' ')
    .split(/,|;|\bto taste\b|\bfor serving\b|\bfor garnish\b|\bor more\b|\bdivided\b/i)[0]
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) name = line;
  return { line, qty, unit, name: name.slice(0, 120) };
}

/** A whole pasted recipe → { name, ingredients: [lines], steps: [lines] }. */
export function splitPasted(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim());
  let name = '';
  const ingredients = [];
  const steps = [];
  let mode = '';
  for (const l of lines) {
    if (!l) continue;
    const head = l.replace(/[:#*\s]+$/g, '').replace(/^[#*\s]+/, '').toLowerCase();
    if (/^ingredients?$/.test(head)) { mode = 'i'; continue; }
    if (/^(directions|instructions|method|steps|preparation)$/.test(head)) { mode = 's'; continue; }
    if (!mode) {
      // before any heading: the first short line without an amount is the name;
      // lines that start with an amount are ingredients
      if (!name && !/^\d|^[¼½¾⅓⅔⅛]/.test(l) && l.length <= 80 && !ingredients.length) { name = l; continue; }
      if (/^[-*•]?\s*(\d|[¼½¾⅓⅔⅛])/.test(l)) { ingredients.push(l); continue; }
      if (ingredients.length) { mode = 's'; }
      else continue;
    }
    if (mode === 'i') ingredients.push(l);
    else steps.push(l.replace(/^(?:step\s*)?\d+[.)]\s*/i, ''));
  }
  return { name: name.slice(0, 120), ingredients: ingredients.slice(0, 80), steps: steps.slice(0, 60) };
}

// ---------- matching ---------------------------------------------------------------

const STAPLES = ['salt', 'pepper', 'black pepper', 'water', 'ice', 'kosher salt', 'sea salt', 'salt and pepper', 'cooking spray', 'hot water', 'cold water', 'warm water'];
const NOISE = new Set(['large', 'small', 'medium', 'fresh', 'freshly', 'chopped', 'diced', 'minced', 'sliced', 'grated', 'shredded',
  'ground', 'whole', 'plain', 'unsalted', 'salted', 'boneless', 'skinless', 'raw', 'cooked', 'canned', 'dried', 'frozen', 'finely',
  'roughly', 'thinly', 'lightly', 'packed', 'softened', 'melted', 'room', 'temperature', 'optional', 'about', 'extra', 'virgin',
  'organic', 'low', 'fat', 'reduced', 'sodium', 'and', 'or', 'the', 'of', 'for', 'with', 'into', 'cut', 'pieces', 'piece', 'oz', 'lb',
  'cup', 'cups', 'beaten', 'peeled', 'rinsed', 'drained', 'halved', 'quartered', 'cubed', 'crushed', 'heaping', 'level', 'good', 'quality',
  'brand', 'store', 'bought', 'homemade', 'jumbo', 'mini', 'pure', 'real']);

function singular(w) {
  if (w.length <= 3) return w;
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(oes|ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
  return w;
}

/** The words that matter in a name: "Large Eggs, beaten" → ['egg']. */
export function keyWords(name) {
  return String(name || '').toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !NOISE.has(w) && !/^\d+$/.test(w))
    .map(singular);
}

/** A stable key for remembering a match: "large eggs" and "Eggs" → "egg". */
export function matchKey(name) {
  return [...new Set(keyWords(name))].sort().join(' ');
}

export function isStaple(name) {
  const n = String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return STAPLES.includes(n);
}

/** How alike an ingredient name and an item are, 0–1 (shared key words). */
function score(words, item) {
  const iw = new Set(keyWords(item.name));
  if (!words.length || !iw.size) return 0;
  let hit = 0;
  for (const w of words) if (iw.has(w)) hit++;
  if (!hit) return 0;
  // all the ingredient's words in the item name beats a partial match;
  // a shorter item name beats a longer one ("Eggs" over "Egg noodles")
  return hit / words.length + hit / iw.size / 2;
}

/**
 * Best pantry match for an ingredient name, as a match object (see top).
 * `remembered` maps matchKey → match, from earlier recipes; it wins when its item still exists.
 */
export function matchIngredient(name, items, remembered = {}) {
  const key = matchKey(name);
  const r = remembered[key];
  if (r && (r.kind === 'staple' || r.kind === 'none' || resolve(r, items).length)) return r;
  if (isStaple(name)) return { kind: 'staple' };
  const words = keyWords(name);
  let best = null;
  let bestScore = 0;
  for (const it of items) {
    const s = score(words, it);
    if (s > bestScore) { best = it; bestScore = s; }
  }
  if (!best || bestScore < 0.75) return { kind: 'none' };
  return best.groupId ? { kind: 'group', id: best.groupId } : { kind: 'item', id: best.id };
}

/** Matches saved in earlier recipes, by matchKey, so the household fixes a match once. */
export function rememberedMatches(recipes) {
  const out = {};
  for (const r of recipes || []) for (const ing of r.ingredients || []) {
    if (ing.match && ing.match.kind && ing.name) out[matchKey(ing.name)] = ing.match;
  }
  return out;
}

/** The pantry items a match points at (a group gives every brand). */
export function resolve(match, items) {
  if (!match) return [];
  if (match.kind === 'item') return items.filter((it) => it.id === match.id);
  if (match.kind === 'group') {
    const anchor = items.find((it) => it.id === match.id || it.groupId === match.id);
    return anchor ? groupMates(items, anchor) : [];
  }
  return [];
}

/** A short label for what an ingredient matched: "Eggs", "Greek yogurt, plain (2 brands)". */
export function matchLabel(match, items) {
  if (!match || match.kind === 'none') return 'not in pantry';
  if (match.kind === 'staple') return 'always on hand';
  const its = resolve(match, items);
  if (!its.length) return 'not in pantry';
  return its.length > 1 ? `${its[0].name} (${its.length} brands)` : its[0].name;
}

// ---------- checking a recipe -------------------------------------------------------

/** Rounds a scaled amount to quarters: 1.4999 → 1.5. */
const quarter = (n) => Math.round(n * 4) / 4;

/** 1.5 → "1½", 0.25 → "¼", 3 → "3". */
export function fmtQty(n) {
  if (n == null) return '';
  const r = quarter(n);
  const w = Math.floor(r);
  const f = { 0: '', 0.25: '¼', 0.5: '½', 0.75: '¾' }[Math.round((r - w) * 100) / 100];
  if (f === undefined) return String(Math.round(n * 100) / 100);
  return (w ? String(w) : '') + f || '0';
}

/** "1 ½ cups flour" for display, scaled. */
export function scaledLine(ing, factor = 1) {
  if (ing.qty == null) return ing.line;
  const q = fmtQty(ing.qty * factor);
  const unit = ing.unit ? ' ' + ing.unit + (ing.qty * factor > 1 && !/s$/.test(ing.unit) && !isMeasuredAbbrev(ing.unit) ? 's' : '') : '';
  return `${q}${unit} ${ing.name}`;
}
const isMeasuredAbbrev = (u) => ['tbsp', 'tsp', 'oz', 'fl oz', 'lb', 'g', 'kg', 'ml', 'L', 'pt', 'qt', 'gal'].includes(u);

/**
 * What a recipe is short of, at `serves` servings, against the pantry's items.
 * Returns { rows: [{ ing, match, items, have, need, onHand, short, status }], have, total,
 *           missing: rows, ready, usesExpiring, usesHomemade }.
 * status: 'have' | 'short' (counted, not enough) | 'missing' | 'staple'
 */
export function checkRecipe(recipe, items, serves, today = todayKey()) {
  const base = Number(recipe.serves) || 0;
  const factor = base && serves ? serves / base : 1;
  const rows = (recipe.ingredients || []).map((ing) => {
    const match = ing.match || { kind: 'none' };
    if (match.kind === 'staple') return { ing, match, items: [], onHand: 0, need: 0, short: 0, status: 'staple' };
    const its = resolve(match, items);
    const onHand = its.reduce((s, it) => s + totalQty(it), 0);
    const counted = ing.qty != null && !isMeasured(ing.unit);
    const need = counted ? Math.max(1, Math.ceil(quarter(ing.qty * factor) - 1e-9)) : (its.length ? 1 : 0);
    let status;
    if (!its.length || onHand <= 0) status = 'missing';
    else if (counted && onHand < need) status = 'short';
    else status = 'have';
    return { ing, match, items: its, onHand, need, short: status === 'short' ? need - onHand : status === 'missing' ? need : 0, status };
  });
  const missing = rows.filter((r) => r.status === 'missing' || r.status === 'short');
  const usedItems = rows.filter((r) => r.status === 'have' || r.status === 'short').flatMap((r) => r.items).filter((it) => totalQty(it) > 0);
  return {
    rows,
    factor,
    total: rows.length,
    have: rows.length - missing.length,
    missing,
    ready: rows.length > 0 && missing.length === 0,
    usesExpiring: usedItems.some((it) => ['soon', 'expired'].includes(expiryStatus(nextExpiry(it), today))),
    usesHomemade: usedItems.some((it) => !!it.homemade),
  };
}

/**
 * Every recipe checked and sorted: ready first, then by fewest missing, then name.
 * Returns [{ recipe, check }].
 */
export function rankRecipes(recipes, items, today = todayKey()) {
  return (recipes || [])
    .map((recipe) => ({ recipe, check: checkRecipe(recipe, items, Number(recipe.serves) || 0, today) }))
    .sort((a, b) => a.check.missing.length - b.check.missing.length
      || (b.check.usesExpiring ? 1 : 0) - (a.check.usesExpiring ? 1 : 0)
      || String(a.recipe.name || '').localeCompare(String(b.recipe.name || '')));
}

/** The shopping list names for what's missing: the pantry item's name when there is one. */
export function missingNames(check, already = []) {
  const have = new Set(already.map((n) => String(n || '').trim().toLowerCase()));
  const out = [];
  for (const r of check.missing) {
    const name = r.items.length ? r.items[0].name : r.ing.name;
    const k = name.trim().toLowerCase();
    if (!k || have.has(k)) continue;
    have.add(k);
    out.push(name);
  }
  return out;
}

// ---------- "We cooked it" ------------------------------------------------------------

/** Which lots `n` comes out of, soonest-expiring first: [{ qty, expires }]. */
export function takenLots(lots, n) {
  const out = [];
  let left = n;
  for (const l of sortLots(lots)) {
    if (left <= 0) break;
    const t = Math.min(l.qty, left);
    out.push({ qty: t, expires: l.expires });
    left -= t;
  }
  return out;
}

/**
 * What to take out of the pantry for a cooked recipe.
 * Counted ingredients take what the recipe needs (or what's there), from the brand
 * that expires first. Measured ingredients take nothing unless their row index is
 * in `usedUp`, which empties them ("used the last of it").
 * Returns [{ row: index, itemId, name, n, lots: [{qty, expires}] }], one per item touched.
 */
export function planCooked(check, usedUp = []) {
  const plan = [];
  check.rows.forEach((r, i) => {
    if (r.status === 'staple' || r.status === 'missing' || !r.items.length) return;
    const counted = r.ing.qty != null && !isMeasured(r.ing.unit);
    const emptyIt = usedUp.includes(i);
    if (!counted && !emptyIt) return;
    // soonest-expiring brand first; no date goes last
    const its = r.items.filter((it) => totalQty(it) > 0).sort((a, b) => {
      const ea = nextExpiry(a), eb = nextExpiry(b);
      return ea === eb ? 0 : !ea ? 1 : !eb ? -1 : ea < eb ? -1 : 1;
    });
    let left = emptyIt ? Infinity : r.need;
    for (const it of its) {
      if (left <= 0) break;
      const n = Math.min(totalQty(it), left);
      if (n <= 0) continue;
      plan.push({ row: i, itemId: it.id, name: it.name, n, lots: takenLots(it.lots, n) });
      left -= n;
    }
  });
  return plan;
}

// ---------- reading recipe pages (schema.org) ------------------------------------------

/** "PT1H15M" → "1 hr 15 min"; "" if not a duration. */
export function fmtDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+(?:\.\d+)?S)?)?$/i.exec(String(iso || '').trim());
  if (!m) return '';
  const h = Number(m[1] || 0) * 24 + Number(m[2] || 0);
  const min = Number(m[3] || 0);
  const parts = [];
  if (h) parts.push(`${h} hr`);
  if (min) parts.push(`${min} min`);
  return parts.join(' ');
}

/** "4 servings", ["4", "4 servings"], 6 → 4 / 6; 0 if none. */
export function readYield(y) {
  const v = Array.isArray(y) ? y.find((x) => /\d/.test(String(x))) : y;
  const m = /(\d+)/.exec(String(v == null ? '' : v));
  const n = m ? Number(m[1]) : 0;
  return n > 0 && n <= 100 ? n : 0;
}

// ---------- recipe card QR codes -------------------------------------------------------
// A small label (30 × 20 mm) with a QR for a recipe, to stick on the paper recipe card.
// The QR is a link, so the phone's own camera opens the recipe too; Pantry's Scan button
// knows it as well. The link carries only the recipe's id (short = bigger QR dots); the
// page finds which of your pantries has it.

const OUR_HOSTS = /(^|\.)garageterminal\.com$|^garage-terminal-15499\.(web|firebaseapp)\.app$|^localhost$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** https://garageterminal.com/apps/pantry?r=<recipe id> */
export const recipeLink = (id, origin = 'https://garageterminal.com') => `${origin}/apps/pantry?r=${encodeURIComponent(id)}`;

/** The recipe id in one of our recipe links (scanned or opened), or ''. */
export function recipeIdFrom(text) {
  try {
    const u = new URL(String(text || '').trim());
    if (!OUR_HOSTS.test(u.hostname) || !/^\/apps\/pantry\/?$/.test(u.pathname)) return '';
    const id = u.searchParams.get('r') || '';
    return ID.test(id) ? id : '';
  } catch { return ''; }
}
