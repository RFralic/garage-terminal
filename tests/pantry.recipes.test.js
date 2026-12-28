// Pantry recipes (apps/pantry, Recipes tab): reading ingredient lines, matching them
// to pantry items, what a recipe is short of, scaling, "We cooked it", and reading
// recipe pages (schema.org Recipe). Pure logic, runs with the rest via:  npm test

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseIngredient, splitPasted, keyWords, matchKey, matchIngredient, rememberedMatches, resolve, matchLabel,
  checkRecipe, rankRecipes, missingNames, planCooked, takenLots, fmtQty, scaledLine, fmtDuration, readYield,
} from '../src/pantry/recipes.js';
import { findRecipe, recipeFromJsonLd, ldBlocks, checkUrl, fetchPage } from '../functions/recipe-page.js';

const TODAY = '2026-12-28';
const items = [
  { id: 'flour', name: 'Flour, all-purpose', lots: [{ qty: 1, expires: '' }] },
  { id: 'chob', name: 'Greek yogurt, plain', brand: 'Chobani', groupId: 'gy', lots: [{ qty: 2, expires: '2026-12-31' }] },
  { id: 'fage', name: 'Greek yogurt, plain', brand: 'Fage', groupId: 'gy', lots: [{ qty: 1, expires: '2027-01-04' }] },
  { id: 'eggs', name: 'Eggs', lots: [{ qty: 1, expires: '2027-01-20' }] },
  { id: 'noodles', name: 'Egg noodles', lots: [{ qty: 2, expires: '' }] },
  { id: 'milk', name: 'Milk, 2%', lots: [{ qty: 1, expires: '2027-01-02' }] },
  { id: 'beans', name: 'Black beans', lots: [{ qty: 3, expires: '2028-01-01' }] },
  { id: 'jam', name: 'Strawberry jam', homemade: { batch: 4 }, lots: [{ qty: 5, expires: '2027-08-01' }] },
  { id: 'sugar', name: 'Sugar', lots: [] },
];

describe('Recipes: reading an ingredient line', () => {
  test('amounts, fractions and units', () => {
    assert.deepEqual(parseIngredient('1 1/2 cups all-purpose flour, sifted'), { line: '1 1/2 cups all-purpose flour, sifted', qty: 1.5, unit: 'cup', name: 'all-purpose flour' });
    assert.equal(parseIngredient('½ tsp salt').qty, 0.5);
    assert.equal(parseIngredient('1½ cups milk').qty, 1.5);
    assert.equal(parseIngredient('3/4 cup milk').qty, 0.75);
    assert.equal(parseIngredient('2-3 large eggs').qty, 2);
    assert.equal(parseIngredient('2 Tbsp. sugar').unit, 'tbsp');
    assert.equal(parseIngredient('8 oz cream cheese').unit, 'oz');
  });
  test('counted things keep no unit, or a container unit', () => {
    const e = parseIngredient('2 large eggs');
    assert.equal(e.qty, 2); assert.equal(e.unit, ''); assert.equal(e.name, 'large eggs');
    const b = parseIngredient('1 (15 oz) can black beans, drained');
    assert.equal(b.qty, 1); assert.equal(b.unit, 'can'); assert.equal(b.name, 'black beans');
  });
  test('no amount', () => {
    const s = parseIngredient('Salt to taste');
    assert.equal(s.qty, null); assert.equal(s.name, 'Salt');
    const n = parseIngredient('- a pinch of nutmeg');
    assert.equal(n.unit, 'pinch'); assert.equal(n.name, 'nutmeg');
  });
  test('a pasted recipe splits into name, ingredients and steps', () => {
    const r = splitPasted('Greek yogurt pancakes\n\nIngredients\n1 cup flour\n2 eggs\n\nDirections:\n1. Mix it.\n2. Cook it.');
    assert.equal(r.name, 'Greek yogurt pancakes');
    assert.deepEqual(r.ingredients, ['1 cup flour', '2 eggs']);
    assert.deepEqual(r.steps, ['Mix it.', 'Cook it.']);
  });
  test('pasted without headings: amount lines are ingredients, the rest are steps', () => {
    const r = splitPasted('Toast\n2 slices bread\n1 tbsp butter\nToast the bread and butter it.');
    assert.equal(r.name, 'Toast');
    assert.deepEqual(r.ingredients, ['2 slices bread', '1 tbsp butter']);
    assert.deepEqual(r.steps, ['Toast the bread and butter it.']);
  });
});

describe('Recipes: matching to the pantry', () => {
  test('key words ignore sizes, prep words and plurals', () => {
    assert.deepEqual(keyWords('Large Eggs, beaten'), ['egg']);
    assert.equal(matchKey('eggs'), matchKey('2 large Eggs'.replace(/^\d+ /, '')));
  });
  test('picks the closest item; a grouped item matches as the group', () => {
    assert.deepEqual(matchIngredient('large eggs', items), { kind: 'item', id: 'eggs' });
    assert.deepEqual(matchIngredient('plain Greek yogurt', items), { kind: 'group', id: 'gy' });
    assert.deepEqual(matchIngredient('all-purpose flour', items), { kind: 'item', id: 'flour' });
    assert.deepEqual(matchIngredient('egg noodles', items), { kind: 'item', id: 'noodles' });
  });
  test('staples and things not in the pantry', () => {
    assert.deepEqual(matchIngredient('salt', items), { kind: 'staple' });
    assert.deepEqual(matchIngredient('blueberries', items), { kind: 'none' });
  });
  test('a match fixed in an earlier recipe is remembered', () => {
    const remembered = rememberedMatches([{ ingredients: [{ name: 'AP flour', match: { kind: 'item', id: 'flour' } }] }]);
    assert.deepEqual(matchIngredient('AP flour', items, remembered), { kind: 'item', id: 'flour' });
    // …unless that item is gone
    const gone = rememberedMatches([{ ingredients: [{ name: 'AP flour', match: { kind: 'item', id: 'deleted' } }] }]);
    assert.deepEqual(matchIngredient('AP flour', items, gone), { kind: 'none' });
  });
  test('resolve and label', () => {
    assert.deepEqual(resolve({ kind: 'group', id: 'gy' }, items).map((i) => i.id), ['chob', 'fage']);
    assert.equal(matchLabel({ kind: 'group', id: 'gy' }, items), 'Greek yogurt, plain (2 brands)');
    assert.equal(matchLabel({ kind: 'staple' }, items), 'always on hand');
  });
});

const pancakes = {
  name: 'Greek yogurt pancakes', serves: 4,
  ingredients: [
    { ...parseIngredient('1 1/2 cups flour'), match: { kind: 'item', id: 'flour' } },
    { ...parseIngredient('1 cup Greek yogurt'), match: { kind: 'group', id: 'gy' } },
    { ...parseIngredient('2 eggs'), match: { kind: 'item', id: 'eggs' } },
    { ...parseIngredient('3/4 cup milk'), match: { kind: 'item', id: 'milk' } },
    { ...parseIngredient('pinch of salt'), match: { kind: 'staple' } },
    { ...parseIngredient('1/4 cup blueberries'), match: { kind: 'none' } },
  ],
};

describe('Recipes: what are we short of?', () => {
  test('counted things compare amounts, measured ones just need some', () => {
    const c = checkRecipe(pancakes, items, 4, TODAY);
    assert.deepEqual(c.rows.map((r) => r.status), ['have', 'have', 'short', 'have', 'staple', 'missing']);
    assert.equal(c.rows[2].short, 1);
    assert.equal(c.have, 4); assert.equal(c.total, 6); assert.equal(c.ready, false);
    assert.equal(c.usesExpiring, true); // the yogurt expires in 3 days
  });
  test('scaling servings changes what counted things need', () => {
    assert.equal(checkRecipe(pancakes, items, 2, TODAY).rows[2].status, 'have'); // 1 egg
    assert.equal(checkRecipe(pancakes, items, 8, TODAY).rows[2].need, 4);
  });
  test('an item with nothing left is missing', () => {
    const r = { serves: 1, ingredients: [{ ...parseIngredient('1 cup sugar'), match: { kind: 'item', id: 'sugar' } }] };
    assert.equal(checkRecipe(r, items, 1, TODAY).rows[0].status, 'missing');
  });
  test('ranked: ready first, then fewest missing', () => {
    const jamToast = { name: 'Jam toast', serves: 1, ingredients: [{ ...parseIngredient('2 tbsp jam'), match: { kind: 'item', id: 'jam' } }] };
    const ranked = rankRecipes([pancakes, jamToast], items, TODAY);
    assert.deepEqual(ranked.map((x) => x.recipe.name), ['Jam toast', 'Greek yogurt pancakes']);
    assert.equal(ranked[0].check.usesHomemade, true);
  });
  test('missing names use the pantry item name and skip what is already on the list', () => {
    const c = checkRecipe(pancakes, items, 4, TODAY);
    assert.deepEqual(missingNames(c), ['Eggs', 'blueberries']);
    assert.deepEqual(missingNames(c, ['eggs']), ['blueberries']);
  });
});

describe('Recipes: we cooked it', () => {
  test('takes counted things from the brand that expires first; leaves measured ones', () => {
    const r = { serves: 4, ingredients: [
      { ...parseIngredient('2 tubs Greek yogurt'), match: { kind: 'group', id: 'gy' } },
      { ...parseIngredient('1 cup flour'), match: { kind: 'item', id: 'flour' } },
    ] };
    r.ingredients[0].unit = ''; // "tubs" isn't a unit we know: counted
    const plan = planCooked(checkRecipe(r, items, 4, TODAY));
    assert.deepEqual(plan.map((p) => [p.itemId, p.n]), [['chob', 2]]);
  });
  test('a group with not enough in one brand takes the rest from the next', () => {
    const r = { serves: 1, ingredients: [{ qty: 3, unit: '', name: 'yogurt', line: '3 yogurt', match: { kind: 'group', id: 'gy' } }] };
    const plan = planCooked(checkRecipe(r, items, 1, TODAY));
    assert.deepEqual(plan.map((p) => [p.itemId, p.n]), [['chob', 2], ['fage', 1]]);
  });
  test('"used the last of it" empties a measured item', () => {
    const plan = planCooked(checkRecipe(pancakes, items, 4, TODAY), [0]);
    assert.deepEqual(plan.find((p) => p.itemId === 'flour').n, 1);
  });
  test('takenLots says which lots, for undo', () => {
    assert.deepEqual(takenLots([{ qty: 1, expires: '2027-02-01' }, { qty: 2, expires: '2027-01-01' }], 3),
      [{ qty: 2, expires: '2027-01-01' }, { qty: 1, expires: '2027-02-01' }]);
  });
});

describe('Recipes: showing amounts', () => {
  test('quarters and scaled lines', () => {
    assert.equal(fmtQty(1.5), '1½');
    assert.equal(fmtQty(0.25), '¼');
    assert.equal(fmtQty(3), '3');
    assert.equal(scaledLine(parseIngredient('1 1/2 cups flour'), 2), '3 cups flour');
    assert.equal(scaledLine(parseIngredient('salt to taste'), 2), 'salt to taste');
  });
  test('durations and yields from recipe pages', () => {
    assert.equal(fmtDuration('PT1H15M'), '1 hr 15 min');
    assert.equal(fmtDuration('PT25M'), '25 min');
    assert.equal(readYield(['4', '4 servings']), 4);
    assert.equal(readYield('Makes 12 muffins'), 12);
    assert.equal(readYield(''), 0);
  });
});

describe('Recipes: reading a recipe page', () => {
  const page = `<html><head>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"x"}</script>
    <script type='application/ld+json'>
    {"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":["Recipe","NewsArticle"],
      "name":"Black Bean Soup &amp; Lime","recipeYield":["6","6 servings"],"totalTime":"PT45M",
      "recipeIngredient":["2 cans black beans","1 onion, diced"],
      "recipeInstructions":[{"@type":"HowToSection","name":"Soup","itemListElement":[{"@type":"HowToStep","text":"Cook the onion."},{"@type":"HowToStep","text":"Add beans."}]}]}]}
    </script></head></html>`;
  test('finds the Recipe inside @graph, even with a list of types', () => {
    const r = findRecipe(ldBlocks(page));
    assert.equal(r.name, 'Black Bean Soup &amp; Lime');
    const out = recipeFromJsonLd(r, 'https://example.com/soup');
    assert.equal(out.name, 'Black Bean Soup & Lime');
    assert.equal(out.serves, 6);
    assert.equal(out.time, '45 min');
    assert.deepEqual(out.ingredients, ['2 cans black beans', '1 onion, diced']);
    assert.deepEqual(out.steps, ['Cook the onion.', 'Add beans.']);
  });
  test('instructions as one string or a list of strings', () => {
    assert.deepEqual(recipeFromJsonLd({ name: 'a', recipeInstructions: 'Mix.\nBake.' }, 'https://x.com').steps, ['Mix.', 'Bake.']);
    assert.deepEqual(recipeFromJsonLd({ name: 'a', recipeInstructions: ['<p>Mix.</p>', 'Bake.'] }, 'https://x.com').steps, ['Mix.', 'Bake.']);
  });
  test('no recipe on the page', () => {
    assert.equal(findRecipe(ldBlocks('<html></html>')), null);
    assert.equal(findRecipe(ldBlocks('<script type="application/ld+json">{bad json</script>')), null);
  });
  test('only public http(s) links', () => {
    assert.equal(checkUrl('https://www.example.com/r/1').hostname, 'www.example.com');
    for (const bad of ['ftp://x.com', 'http://localhost/x', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://192.168.1.1/',
      'http://169.254.169.254/latest', 'http://metadata.google.internal/', 'http://[::1]/', 'https://user:pw@x.com/', 'not a url']) {
      assert.throws(() => checkUrl(bad), bad);
    }
  });
  const reply = (status, body, headers = {}) => ({
    status, ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    body: new Response(body).body,
  });
  test('a redirect to a private address is refused', async () => {
    const fake = async () => reply(302, '', { location: 'http://169.254.169.254/latest/meta-data' });
    await assert.rejects(fetchPage('http://93.184.216.34/r', fake), /public website/);
  });
  test('follows a public redirect and reads the page', async () => {
    const seen = [];
    const fake = async (u) => { seen.push(u); return seen.length === 1 ? reply(301, '', { location: '/real' }) : reply(200, '<p>ok</p>'); };
    const page = await fetchPage('http://93.184.216.34/r', fake);
    assert.equal(page.url, 'http://93.184.216.34/real');
    assert.equal(page.html, '<p>ok</p>');
  });
});

import { recipeOcrHandler, checkPhoto, textFromVision, visionRequest, callVision, DAILY_LIMIT } from '../functions/recipe-ocr.js';

describe('Recipes: reading a photo of a recipe card', () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64');
  const roles = { p1: { ann: 'member', val: 'viewer', bob: 'owner' } };
  const fakeStore = () => {
    const used = {};
    return {
      used,
      role: async (pid, uid) => (roles[pid] || {})[uid],
      bump: async (uid, day, limit) => { const k = uid + day; if ((used[k] || 0) >= limit) return false; used[k] = (used[k] || 0) + 1; return true; },
    };
  };
  const vision = async (photos) => `Grandma's biscuits\n2 cups flour\n${photos.length} photo`;
  const req = (uid, data) => ({ auth: uid ? { uid } : null, data });

  test('a member gets the text back', async () => {
    const out = await recipeOcrHandler(req('ann', { pantryId: 'p1', photos: [JPEG] }), { store: fakeStore(), vision, today: TODAY });
    assert.match(out.text, /^Grandma's biscuits\n2 cups flour/);
  });
  test('signed out, viewers and outsiders are refused', async () => {
    const deps = { store: fakeStore(), vision, today: TODAY };
    await assert.rejects(recipeOcrHandler(req(null, { pantryId: 'p1', photos: [JPEG] }), deps), (e) => e.code === 'unauthenticated');
    await assert.rejects(recipeOcrHandler(req('val', { pantryId: 'p1', photos: [JPEG] }), deps), (e) => e.code === 'permission-denied');
    await assert.rejects(recipeOcrHandler(req('carol', { pantryId: 'p1', photos: [JPEG] }), deps), (e) => e.code === 'permission-denied');
  });
  test('only real photos, at most 3', async () => {
    const deps = { store: fakeStore(), vision, today: TODAY };
    await assert.rejects(recipeOcrHandler(req('ann', { pantryId: 'p1', photos: [] }), deps), /Add a photo/);
    await assert.rejects(recipeOcrHandler(req('ann', { pantryId: 'p1', photos: [JPEG, JPEG, JPEG, JPEG] }), deps), /Up to 3/);
    assert.throws(() => checkPhoto(Buffer.from('hello there').toString('base64')), /Only photos/);
    assert.throws(() => checkPhoto('not base64!'), /didn’t come through/);
    assert.ok(checkPhoto(JPEG).length);
  });
  test(`stops at ${DAILY_LIMIT} photos a day per person`, async () => {
    const store = fakeStore();
    const deps = { store, vision, today: TODAY };
    for (let i = 0; i < DAILY_LIMIT; i++) await recipeOcrHandler(req('bob', { pantryId: 'p1', photos: [JPEG] }), deps);
    await assert.rejects(recipeOcrHandler(req('bob', { pantryId: 'p1', photos: [JPEG] }), deps), (e) => e.code === 'resource-exhausted');
    await recipeOcrHandler(req('bob', { pantryId: 'p1', photos: [JPEG] }), { ...deps, today: '2026-12-29' }); // new day
  });
  test('Vision request and answer', () => {
    assert.equal(visionRequest(['abc']).requests[0].features[0].type, 'DOCUMENT_TEXT_DETECTION');
    assert.equal(textFromVision({ responses: [{ fullTextAnnotation: { text: 'Card 1\r\n' } }, {}, { fullTextAnnotation: { text: 'Card 2' } }] }), 'Card 1\n\nCard 2');
    assert.throws(() => textFromVision({ responses: [{ error: { message: 'Bad image' } }] }), /clearer/);
  });
  test('Vision turned off tells the sysop what to do', async () => {
    const fake = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'Cloud Vision API has not been used in project 1 before or it is disabled.' } }) });
    await assert.rejects(callVision(['abc'], { getToken: async () => 't', fetchImpl: fake }), (e) => e.code === 'failed-precondition');
    const ok = async (u, o) => { assert.match(o.headers.authorization, /^Bearer t$/); return { ok: true, status: 200, json: async () => ({ responses: [{ fullTextAnnotation: { text: 'Hi' } }] }) }; };
    assert.equal(await callVision(['abc'], { getToken: async () => 't', fetchImpl: ok }), 'Hi');
  });
  test('a handwritten card read without headings still splits up', () => {
    const r = splitPasted("Grandma's Biscuits\n2 cups flour\n1 tbsp baking powder\n1/2 cup butter\n3/4 cup milk\nCut butter into flour.\nBake at 450 for 12 min.");
    assert.equal(r.name, "Grandma's Biscuits");
    assert.equal(r.ingredients.length, 4);
    assert.equal(r.steps.length, 2);
  });
});

import { recipeLink, recipeIdFrom } from '../src/pantry/recipes.js';
import { versionFor } from '../src/lib/qr.js';

describe('Recipes: QR codes for recipe cards', () => {
  test('the link carries the recipe id and reads back', () => {
    const id = 'aB3dE5gH7jK9mN1pQ3sT';
    assert.equal(recipeLink(id), 'https://garageterminal.com/apps/pantry?r=aB3dE5gH7jK9mN1pQ3sT');
    assert.equal(recipeIdFrom(recipeLink(id)), id);
    assert.equal(recipeIdFrom('https://garage-terminal-15499.web.app/apps/pantry/?r=' + id), id);
  });
  test('other links and codes are not recipes', () => {
    for (const t of ['https://evil.example/apps/pantry?r=abc', 'https://garageterminal.com/shop?qr=GT-U0001',
      'https://garageterminal.com/apps/pantry?join=ABCD2345', 'https://garageterminal.com/apps/pantry?r=a/b', '041331021551', '']) {
      assert.equal(recipeIdFrom(t), '', t);
    }
  });
  test('short enough for a version 4 QR (big dots on a 20 mm label)', () => {
    assert.equal(versionFor(recipeLink('aB3dE5gH7jK9mN1pQ3sT').length), 4);
  });
});

import { lineAmount, itemSize, fmtAmount } from '../src/pantry/recipes.js';

describe('Recipes: can sizes add up', () => {
  const pizza = (line) => ({ name: 'Pizza sauce', serves: 4, ingredients: [{ ...parseIngredient(line), match: { kind: 'group', id: 'ts' } }] });
  const sauce = (cans) => cans.map(([id, size, qty, expires = '']) => ({ id, name: 'Tomato sauce', groupId: 'ts', size, lots: [{ qty, expires }] }));

  test('reads the size of each can', () => {
    assert.deepEqual(parseIngredient('1 (29 oz) can tomato sauce').each, { qty: 29, unit: 'oz' });
    assert.deepEqual(parseIngredient('2 15-ounce cans black beans').each, { qty: 15, unit: 'oz' });
    assert.deepEqual(parseIngredient('1 (15.5-ounce) can corn').each, { qty: 15.5, unit: 'oz' });
    assert.equal(parseIngredient('1 can corn').each, undefined);
    assert.equal(Math.round(lineAmount({ line: '2 15-ounce cans black beans' }).base), 850);
    assert.equal(itemSize({ size: '15 oz' }).dim, 'w');
    assert.equal(itemSize({ size: '12 pieces' }), null);
    assert.equal(fmtAmount(14 * 28.3495, 'oz'), '14 oz');
  });
  test('two 15 oz cans cover a 29 oz can; one 8 oz can does not', () => {
    const two = checkRecipe(pizza('1 (29 oz) can tomato sauce'), sauce([['a', '15 oz', 2]]), 4, TODAY).rows[0];
    assert.equal(two.status, 'have'); assert.equal(two.haveText, '30 oz'); assert.equal(two.wantText, '29 oz');
    const one = checkRecipe(pizza('1 (29 oz) can tomato sauce'), sauce([['a', '8 oz', 1]]), 4, TODAY).rows[0];
    assert.equal(one.status, 'short'); assert.equal(one.shortText, '21 oz');
  });
  test('different can sizes in a group add up', () => {
    const r = checkRecipe(pizza('29 oz tomato sauce'), sauce([['a', '15 oz', 1], ['b', '8 oz', 2]]), 4, TODAY).rows[0];
    assert.equal(r.status, 'have'); assert.equal(r.haveText, '31 oz');
  });
  test('servings scale the amount', () => {
    assert.equal(checkRecipe(pizza('1 (29 oz) can tomato sauce'), sauce([['a', '15 oz', 2]]), 8, TODAY).rows[0].shortText, '28 oz');
  });
  test('no size on the item: counts cans like before', () => {
    const r = checkRecipe(pizza('1 (29 oz) can tomato sauce'), sauce([['a', '', 1]]), 4, TODAY).rows[0];
    assert.equal(r.status, 'have'); assert.equal(r.size, undefined);
  });
  test('ounces compare with cups the kitchen way: 8 oz = 1 cup', () => {
    const short = checkRecipe(pizza('2 cups tomato sauce'), sauce([['a', '15 oz', 1]]), 4, TODAY).rows[0];
    assert.equal(short.status, 'short'); assert.equal(short.haveText, '≈ 1.9 cups'); assert.equal(short.wantText, '2 cups');
    const have = checkRecipe(pizza('2 cups tomato sauce'), sauce([['a', '8 oz', 2]]), 4, TODAY).rows[0];
    assert.equal(have.status, 'have'); assert.equal(have.haveText, '≈ 2 cups');
    const qt = checkRecipe(pizza('24 oz tomato sauce'), sauce([['a', '1 qt', 1]]), 4, TODAY).rows[0];
    assert.equal(qt.status, 'have'); assert.equal(qt.haveText, '≈ 32 oz');
  });
  test('pounds and grams never compare with cups', () => {
    const r = checkRecipe(pizza('2 cups tomato sauce'), sauce([['a', '1 lb', 1]]), 4, TODAY).rows[0];
    assert.equal(r.size, undefined); assert.equal(r.status, 'have');
  });
  test('we cooked it with cups: 2 cups opens two 8 oz cans', () => {
    const plan = planCooked(checkRecipe(pizza('2 cups tomato sauce'), sauce([['a', '8 oz', 3]]), 4, TODAY));
    assert.deepEqual(plan.map((p) => [p.itemId, p.n]), [['a', 2]]);
  });
  test('we cooked it opens enough cans, soonest-expiring first', () => {
    const items = sauce([['late', '15 oz', 2, '2028-01-01'], ['soon', '15 oz', 1, '2027-01-05']]);
    const plan = planCooked(checkRecipe(pizza('1 (29 oz) can tomato sauce'), items, 4, TODAY));
    assert.deepEqual(plan.map((p) => [p.itemId, p.n]), [['soon', 1], ['late', 1]]);
  });
  test('a little from a big container is not a whole container used', () => {
    const oil = [{ id: 'oil', name: 'Olive oil', size: '16.9 fl oz', lots: [{ qty: 1, expires: '' }] }];
    const r = { serves: 1, ingredients: [{ ...parseIngredient('2 tbsp olive oil'), match: { kind: 'item', id: 'oil' } }] };
    const c = checkRecipe(r, oil, 1, TODAY);
    assert.equal(c.rows[0].status, 'have');
    assert.deepEqual(planCooked(c), []);
  });
});
