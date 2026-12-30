// Pantry (apps/pantry): counts, expiration dates, barcode matching, homemade
// batch codes and the Code 128 bars printed on labels.
// Pure logic (no emulator needed), but runs with the rest via:  npm test

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  codeKey, findByCode, batchCode, batchFromCode, spacedCode, addMonths, daysBetween, fmtMDY, fmtMY, fmtShort,
  useByFor, sortLots, totalQty, useFromLots, addToLots, nextExpiry, expiryStatus, shortBy, lowItems,
  expiringItems, shoppingText, storesIn, inStore, groupByStore, buyAtOf, NO_STORE, makeInviteCode, normalizeInvite, spacedInvite, parseSize, formatSize, SIZE_UNITS,
  similarName, groupCandidates, groupMates, groupIdFor, planGroup, planUngroup, groupedRows,
} from '../src/pantry/logic.js';
import { code128cValues, code128cModules, code128cWidth, decodeModules, QUIET, _PATTERNS } from '../src/pantry/code128.js';

describe('Pantry: barcodes', () => {
  test('a UPC read as EAN-13 (extra leading 0) still matches', () => {
    assert.equal(codeKey('0041331021551'), '041331021551');
    assert.equal(codeKey(' 041331021551\r'), '041331021551');
    const items = [{ id: 'a', barcodes: ['041331021551'] }, { id: 'b', barcodes: [] }];
    assert.deepEqual(findByCode(items, '0041331021551').map((i) => i.id), ['a']);
  });

  test('other codes ignore spaces, dashes and capitals', () => {
    assert.equal(codeKey('ab-12 3'), 'AB123');
    assert.deepEqual(findByCode([{ id: 'x', barcodes: ['AB123'] }], 'ab-123').map((i) => i.id), ['x']);
    assert.deepEqual(findByCode([{ id: 'x', barcodes: ['AB123'] }], ''), []);
  });

  test('homemade batch codes: 8 digits starting with 2', () => {
    assert.equal(batchCode(42), '20000042');
    assert.equal(batchCode(9999999), '29999999');
    assert.throws(() => batchCode(0));
    assert.equal(batchFromCode('20000042'), 42);
    assert.equal(batchFromCode('041331021551'), null);
    assert.equal(batchFromCode('20000000'), null);
    assert.equal(spacedCode('20000042'), '2000 0042');
  });
});

describe('Pantry: Code 128 labels', () => {
  test('every symbol pattern adds up to 11 modules (Stop: 13)', () => {
    assert.equal(_PATTERNS.length, 107);
    _PATTERNS.forEach((p, i) => assert.equal([...p].reduce((s, d) => s + +d, 0), i === 106 ? 13 : 11, `symbol ${i}`));
  });

  test('20000042 encodes as Start C, 20, 00, 00, 42, check 87, Stop (the label that scanned)', () => {
    assert.deepEqual(code128cValues('20000042'), [105, 20, 0, 0, 42, 87, 106]);
    assert.deepEqual(decodeModules(code128cModules('20000042')), [105, 20, 0, 0, 42, 87, 106]);
  });

  test('fits a 30 mm label (240 dots) with 2-dot bars, quiet zones included', () => {
    assert.equal(code128cModules('20000042').length, 79);
    assert.equal(code128cWidth('20000042', 2), (79 + 2 * QUIET) * 2);
    assert.ok(code128cWidth('29999999', 2) <= 240);
  });

  test('only even-length digit strings', () => {
    assert.throws(() => code128cValues('123'));
    assert.throws(() => code128cValues('12AB'));
  });
});

describe('Pantry: dates', () => {
  test('adding months keeps the day, or the month\'s last day', () => {
    assert.equal(addMonths('2026-06-14', 12), '2027-06-14');
    assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
    assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
  });

  test('formats', () => {
    assert.equal(fmtMDY('2026-06-14'), '06/14/26');
    assert.equal(fmtMY('2027-06-14'), '06/2027');
    assert.equal(fmtShort('2026-11-18', '2026-11-16'), 'Nov 18');
    assert.equal(fmtShort('2027-03-01', '2026-11-16'), 'Mar 1, 2027');
    assert.equal(daysBetween('2026-11-16', '2026-11-18'), 2);
  });

  test('use-by defaults by method, or the pantry\'s own setting', () => {
    assert.equal(useByFor('Water bath', '2026-06-14'), '2027-06-14');
    assert.equal(useByFor('Frozen', '2026-06-14'), '2026-12-14');
    assert.equal(useByFor('Frozen', '2026-06-14', { Frozen: 9 }), '2027-03-14');
    assert.equal(useByFor('Something new', '2026-06-14'), '2026-09-14');
  });
});

describe('Pantry: counts and lots', () => {
  const beans = { name: 'Black beans', lots: [{ qty: 4, expires: '2028-03-01' }, { qty: 2, expires: '2027-08-01' }] };

  test('total and soonest expiration', () => {
    assert.equal(totalQty(beans), 6);
    assert.equal(nextExpiry(beans), '2027-08-01');
    assert.deepEqual(sortLots([{ qty: 1, expires: '' }, { qty: 2, expires: '2027-01-01' }, { qty: 0, expires: '2026-01-01' }]),
      [{ qty: 2, expires: '2027-01-01' }, { qty: 1, expires: '' }]);
  });

  test('Used 1 takes from the lot that expires first; empty lots go away', () => {
    let r = useFromLots(beans.lots, 1);
    assert.deepEqual(r, { lots: [{ qty: 1, expires: '2027-08-01' }, { qty: 4, expires: '2028-03-01' }], taken: 1 });
    r = useFromLots(beans.lots, 3);
    assert.deepEqual(r.lots, [{ qty: 3, expires: '2028-03-01' }]);
    assert.equal(useFromLots([], 1).taken, 0);
    assert.equal(useFromLots(beans.lots, 10).taken, 6);
  });

  test('Got 1 joins the newest lot, or a lot with the same date', () => {
    assert.deepEqual(addToLots(beans.lots, 1), [{ qty: 2, expires: '2027-08-01' }, { qty: 5, expires: '2028-03-01' }]);
    assert.deepEqual(addToLots(beans.lots, 2, '2027-08-01'), [{ qty: 4, expires: '2027-08-01' }, { qty: 4, expires: '2028-03-01' }]);
    assert.deepEqual(addToLots([], 1), [{ qty: 1, expires: '' }]);
    assert.deepEqual(addToLots([{ qty: 1, expires: '' }], 2, '2026-12-01'), [{ qty: 2, expires: '2026-12-01' }, { qty: 1, expires: '' }]);
  });

  test('expiring soon, expired, low stock and the shopping list', () => {
    const today = '2026-11-16';
    assert.equal(expiryStatus('2026-11-15', today), 'expired');
    assert.equal(expiryStatus('2026-11-23', today), 'soon');
    assert.equal(expiryStatus('2026-11-24', today), 'ok');
    assert.equal(expiryStatus('', today), '');
    const milk = { name: 'Milk', lots: [{ qty: 1, expires: '2026-11-18' }], keepAtLeast: 2 };
    const towels = { name: 'Paper towels', size: '6 pk', lots: [{ qty: 2, expires: '' }], keepAtLeast: 6 };
    const gone = { name: 'Old', lots: [{ qty: 0, expires: '2026-11-01' }] };
    assert.equal(shortBy(milk), 1);
    assert.equal(shortBy(beans), 0);
    assert.deepEqual(lowItems([towels, beans, milk]).map((i) => i.name), ['Milk', 'Paper towels']);
    assert.deepEqual(expiringItems([beans, milk, gone], today).map((i) => i.name), ['Milk']);
    assert.equal(shoppingText([towels], [{ name: 'Bananas', done: false }, { name: 'Done', done: true }]),
      '- Paper towels (6 pk): buy 4\n- Bananas');
  });
});

describe('Pantry: size or count', () => {
  test('reads sizes and counts back into number + unit', () => {
    assert.deepEqual(parseSize('8 oz'), { num: '8', unit: 'oz' });
    assert.deepEqual(parseSize('1.5 lb'), { num: '1.5', unit: 'lb' });
    assert.deepEqual(parseSize('12 pieces'), { num: '12', unit: 'pieces' });
    assert.deepEqual(parseSize('24 ct'), { num: '24', unit: 'count' });
    assert.deepEqual(parseSize('2 Quarts'), { num: '2', unit: 'qt' });
    assert.deepEqual(parseSize('16 fl oz'), { num: '16', unit: 'fl oz' });
    assert.deepEqual(parseSize('1 L'), { num: '1', unit: 'L' });
    assert.deepEqual(parseSize(''), { num: '', unit: '' });
  });

  test('anything else stays as typed', () => {
    assert.deepEqual(parseSize('8 oz (half-pint)'), { other: '8 oz (half-pint)' });
    assert.deepEqual(parseSize('family size'), { other: 'family size' });
    assert.deepEqual(parseSize('12 cookies'), { other: '12 cookies' });
  });

  test('writes them out', () => {
    assert.equal(formatSize('12', 'pieces'), '12 pieces');
    assert.equal(formatSize('8', 'oz'), '8 oz');
    assert.equal(formatSize('', 'oz'), '');
    for (const [, units] of SIZE_UNITS) for (const u of units) assert.deepEqual(parseSize(formatSize('3', u)), { num: '3', unit: u });
  });
});

describe('Pantry: invite codes', () => {
  test('8 easy-to-read characters, typed any way', () => {
    const c = makeInviteCode();
    assert.match(c, /^[A-HJKMNP-Z2-9]{8}$/);
    assert.equal(normalizeInvite('k7q2-mxab'), 'K7Q2MXAB');
    assert.equal(normalizeInvite('short'), '');
    assert.equal(spacedInvite('K7Q2MXAB'), 'K7Q2-MXAB');
  });
});

describe('Pantry: label images', () => {
  test('PNGs are marked 203 dpi (one pHYs chunk, right after the header)', async () => {
    const { withDpi, labelFileName } = await import('../src/pantry/label.js');
    const { readFileSync } = await import('node:fs');
    const png = new Uint8Array(readFileSync(new URL('../public/favicon-32.png', import.meta.url)));
    const out = withDpi(withDpi(png)); // twice: still one chunk
    const v = new DataView(out.buffer);
    const types = [];
    for (let at = 8; at + 12 <= out.length; at += 12 + v.getUint32(at)) types.push(String.fromCharCode(...out.subarray(at + 4, at + 8)));
    assert.deepEqual(types.slice(0, 2), ['IHDR', 'pHYs']);
    assert.equal(types.filter((t) => t === 'pHYs').length, 1);
    const at = 8 + 25;
    assert.equal(v.getUint32(at + 8), 7992); // 203 dpi in pixels per metre
    assert.equal(labelFileName({ name: 'Strawberry Jam!', batch: 42 }, '40x30'), 'label-strawberry-jam-batch42-40x30mm.png');
  });
});

// ---------- moving and bulk scanning ---------------------------------------------------
import { LOCATIONS, takeLots, mergeLots, sameThing, planMove, planBulk } from '../src/pantry/logic.js';

describe('Pantry: moving things', () => {
  const beans = (extra = {}) => ({ id: 'a', name: 'Green beans', brand: 'Del Monte', size: '14.5 oz', location: 'Supplies', barcodes: ['024000163084'],
    keepAtLeast: null, lots: [{ qty: 2, expires: '2027-03-01' }, { qty: 4, expires: '2027-06-01' }], ...extra });

  test('Basement is one of the places', () => {
    assert.deepEqual(LOCATIONS, ['Pantry', 'Fridge', 'Freezer', 'Supplies', 'Basement']);
  });
  test('takeLots takes the soonest-expiring first and keeps the dates', () => {
    assert.deepEqual(takeLots(beans().lots, 3), { taken: [{ qty: 2, expires: '2027-03-01' }, { qty: 1, expires: '2027-06-01' }], left: [{ qty: 3, expires: '2027-06-01' }] });
    assert.deepEqual(mergeLots([{ qty: 1, expires: '2027-06-01' }], [{ qty: 2, expires: '2027-06-01' }, { qty: 1, expires: '' }]),
      [{ qty: 3, expires: '2027-06-01' }, { qty: 1, expires: '' }]);
  });
  test('the same thing: a shared barcode, or the same name, brand and size', () => {
    assert.ok(sameThing(beans(), { name: 'Beans', barcodes: ['0024000163084'] }));
    assert.ok(sameThing(beans({ barcodes: [] }), { name: 'green beans ', brand: 'del monte', size: '14.5 OZ', barcodes: [] }));
    assert.ok(!sameThing(beans({ barcodes: [] }), { name: 'Green beans', brand: 'Libby', size: '14.5 oz', barcodes: [] }));
  });
  test('move some to a place that doesn’t have it: a new entry there, with the oldest ones', () => {
    const it = beans();
    const p = planMove([it], it, 3, 'Pantry');
    assert.deepEqual(p.update, [{ id: 'a', lots: [{ qty: 3, expires: '2027-06-01' }] }]);
    assert.equal(p.create.length, 1);
    assert.equal(p.create[0].location, 'Pantry');
    assert.equal(p.create[0].name, 'Green beans');
    assert.deepEqual(p.create[0].barcodes, ['024000163084']);
    assert.deepEqual(p.create[0].lots, [{ qty: 2, expires: '2027-03-01' }, { qty: 1, expires: '2027-06-01' }]);
  });
  test('move all of it to a place that doesn’t have it: the item just changes place', () => {
    const it = beans();
    const p = planMove([it], it, 6, 'Basement');
    assert.deepEqual(p.update, [{ id: 'a', lots: it.lots.map((l) => ({ ...l })), location: 'Basement' }]);
    assert.deepEqual(p.create, []);
  });
  test('move into a place that already has it: they join up', () => {
    const it = beans();
    const there = { id: 'b', name: 'Green beans', brand: 'Del Monte', size: '14.5 oz', location: 'Pantry', barcodes: ['024000163084'], lots: [{ qty: 1, expires: '2027-06-01' }] };
    const some = planMove([it, there], it, 3, 'Pantry');
    assert.equal(some.into, 'Green beans');
    assert.deepEqual(some.update, [{ id: 'b', lots: [{ qty: 2, expires: '2027-03-01' }, { qty: 2, expires: '2027-06-01' }] }, { id: 'a', lots: [{ qty: 3, expires: '2027-06-01' }] }]);
    const all = planMove([it, there], it, 6, 'Pantry');
    assert.deepEqual(all.remove, ['a'], 'all of it joined: the old entry goes');
    const kept = planMove([beans({ keepAtLeast: 4 }), there], beans({ keepAtLeast: 4 }), 6, 'Pantry');
    assert.deepEqual(kept.remove, []);
    assert.deepEqual(kept.update[1], { id: 'a', lots: [] }, 'unless it has a "keep at least": then it stays at 0');
  });
  test('nothing to move, or the same place: no changes', () => {
    const empty = beans({ lots: [] });
    assert.deepEqual(planMove([empty], empty, 1, 'Pantry'), { update: [], create: [], remove: [], into: '' });
    const it = beans();
    assert.deepEqual(planMove([it], it, 1, 'Supplies').update, []);
  });
});

describe('Pantry: bulk scanning', () => {
  const items = [
    { id: 'milk', name: 'Milk', location: 'Fridge', barcodes: ['111'], lots: [{ qty: 1, expires: '' }] },
    { id: 'beans', name: 'Green beans', location: 'Supplies', barcodes: ['222'], keepAtLeast: 6, lots: [{ qty: 6, expires: '' }] },
  ];
  test('known, already here: +n there (with the date)', () => {
    assert.deepEqual(planBulk(items, [{ code: '111', n: 2, itemId: 'milk', expires: '2026-12-01' }], 'Fridge'),
      { add: [{ id: 'milk', n: 2, expires: '2026-12-01' }], create: [] });
  });
  test('known, but it lives somewhere else: a new entry in this place (or +n on the one there)', () => {
    const p = planBulk(items, [{ code: '222', n: 3, itemId: 'beans' }], 'Pantry');
    assert.equal(p.create.length, 1);
    assert.equal(p.create[0].location, 'Pantry');
    assert.equal(p.create[0].name, 'Green beans');
    assert.equal(p.create[0].keepAtLeast, null);
    assert.deepEqual(p.create[0].lots, [{ qty: 3, expires: '' }]);
    const withPantryOne = [...items, { id: 'beans2', name: 'Green beans', location: 'Pantry', barcodes: ['222'], lots: [] }];
    assert.deepEqual(planBulk(withPantryOne, [{ code: '222', n: 3, itemId: 'beans' }], 'Pantry'), { add: [{ id: 'beans2', n: 3, expires: '' }], create: [] });
  });
  test('unknown codes become new items; zero lines are skipped', () => {
    const p = planBulk(items, [{ code: '333', n: 4, name: 'Butter', brand: 'Land O Lakes', size: '1 lb' }, { code: '444', n: 0, name: 'x' }], 'Fridge');
    assert.deepEqual(p.add, []);
    assert.equal(p.create.length, 1);
    assert.deepEqual({ ...p.create[0] }, { name: 'Butter', brand: 'Land O Lakes', size: '1 lb', photo: '', notes: '', homemade: null, keepAtLeast: null, barcodes: ['333'], location: 'Fridge', lots: [{ qty: 4, expires: '' }] });
  });
});

describe('Pantry: grouping by name (different brands)', () => {
  const chobani = (extra = {}) => ({ id: 'a', name: 'Greek yogurt, plain', brand: 'Chobani', size: '32 oz', location: 'Fridge', barcodes: ['111'], lots: [{ qty: 2, expires: '2026-12-11' }], ...extra });
  const fage = (extra = {}) => ({ id: 'b', name: 'greek yogurt,  PLAIN ', brand: 'Fage', size: '32 oz', location: 'Fridge', barcodes: ['222'], lots: [{ qty: 1, expires: '2026-12-15' }], ...extra });

  test('same name (ignoring case and extra spaces), same place, different brand: a match', () => {
    assert.ok(similarName(chobani(), fage()));
    assert.deepEqual(groupCandidates([chobani(), fage()], chobani()).map((i) => i.id), ['b']);
  });
  test('not a match: a different place, no name, or actually the same thing', () => {
    assert.ok(!similarName(chobani(), fage({ location: 'Pantry' })), 'different place');
    assert.ok(!similarName(chobani({ name: '' }), fage({ name: '' })), 'no name');
    assert.ok(!similarName(chobani(), chobani({ id: 'a' })), 'itself');
    assert.ok(!similarName(chobani(), { id: 'c', name: 'Greek yogurt, plain', brand: 'Chobani', size: '32 oz', location: 'Fridge', barcodes: [] }), 'sameThing: merge, don\'t group');
    assert.ok(!similarName(chobani(), { id: 'd', name: 'Greek yogurt, plain', barcodes: ['111'], location: 'Fridge' }), 'sameThing: shared barcode');
  });
  test('groupMates: itself and anything sharing its groupId', () => {
    const items = [chobani({ groupId: 'a' }), fage({ groupId: 'a' }), { id: 'c', name: 'Milk', location: 'Fridge' }];
    assert.deepEqual(groupMates(items, items[0]).map((i) => i.id), ['a', 'b']);
    assert.deepEqual(groupMates(items, items[2]).map((i) => i.id), ['c'], 'not grouped: just itself');
  });
  test('groupIdFor and planGroup: the anchor\'s id starts the group; joining a group reuses it', () => {
    assert.equal(groupIdFor(chobani()), 'a');
    assert.equal(groupIdFor(chobani({ groupId: 'x' })), 'x');
    assert.deepEqual(planGroup(chobani(), 'new1'), [{ id: 'new1', groupId: 'a' }, { id: 'a', groupId: 'a' }]);
    assert.deepEqual(planGroup(chobani({ groupId: 'x' }), 'new1'), [{ id: 'new1', groupId: 'x' }], 'already grouped: just the new one');
  });
  test('planUngroup: clears groupId on every member of the group, nothing else', () => {
    const items = [chobani({ groupId: 'a' }), fage({ groupId: 'a' }), { id: 'c', name: 'Milk', location: 'Fridge' }];
    assert.deepEqual(planUngroup(items, 'a'), [{ id: 'a', groupId: null }, { id: 'b', groupId: null }]);
    assert.deepEqual(planUngroup(items, 'nope'), []);
  });
  test('groupedRows: grouped items collapse into one row with the combined count and soonest expiry', () => {
    const items = [chobani({ groupId: 'a' }), fage({ groupId: 'a' }), { id: 'c', name: 'Milk', location: 'Fridge', lots: [{ qty: 1, expires: '' }] }];
    const rows = groupedRows(items);
    assert.equal(rows.length, 2);
    const group = rows.find((r) => r.kind === 'group');
    assert.equal(group.name, 'Greek yogurt, plain');
    assert.equal(group.qty, 3);
    assert.equal(group.nextExpiry, '2026-12-11');
    assert.deepEqual(group.members.map((m) => m.id).sort(), ['a', 'b']);
    assert.deepEqual(rows.find((r) => r.kind === 'item').item.id, 'c');
  });
  test('groupedRows: nothing grouped stays one row per item, even with a similar name', () => {
    const rows = groupedRows([chobani(), fage()]);
    assert.ok(rows.every((r) => r.kind === 'item'), 'not grouped until a groupId says so');
  });
});

describe('Pantry: where it is bought', () => {
  const milk = { name: 'Milk', keepAtLeast: 2, lots: [{ qty: 1 }], buyAt: 'Aldi' };
  const tp = { name: 'Toilet paper', size: '12 rolls', keepAtLeast: 2, lots: [{ qty: 0 }], buyAt: ' costco ' };
  const eggs = { name: 'Eggs', keepAtLeast: 1, lots: [{ qty: 0 }] };
  const bananas = { name: 'Bananas', done: false, buyAt: 'aldi' };
  const foil = { name: 'Foil', done: false };
  test('store names are tidied and listed once, A–Z', () => {
    assert.equal(buyAtOf(tp), 'costco');
    assert.deepEqual(storesIn([milk, tp, eggs], [bananas, foil]), ['Aldi', 'costco']);
  });
  test('filters: All, a store (any case), No store set', () => {
    assert.equal(inStore(milk, 'All'), true);
    assert.equal(inStore(bananas, 'Aldi'), true);
    assert.equal(inStore(tp, 'Costco'), true);
    assert.equal(inStore(milk, 'Costco'), false);
    assert.equal(inStore(eggs, NO_STORE), true);
    assert.equal(inStore(milk, NO_STORE), false);
  });
  test('grouped by store, no-store last, empty stores left out', () => {
    const g = groupByStore([milk, tp, eggs], [bananas, foil]);
    assert.deepEqual(g.map((x) => [x.store, x.low.map((i) => i.name), x.extra.map((i) => i.name)]),
      [['Aldi', ['Milk'], ['Bananas']], ['costco', ['Toilet paper'], []], ['', ['Eggs'], ['Foil']]]);
    assert.deepEqual(groupByStore([milk], []).map((x) => x.store), ['Aldi']);
  });
  test('copied list has a heading per store', () => {
    assert.equal(shoppingText([milk, eggs], [bananas, foil]),
      'Aldi:\n- Milk: buy 1\n- Bananas\n\nNo store set:\n- Eggs: buy 1\n- Foil');
  });
});

describe('Pantry: homemade things to make again (Shopping tab)', () => {
  const hm = (id, name, batch, qty, keep = 0) => ({ id, name, homemade: { batch, made: '2026-10-10' }, keepAtLeast: keep, lots: qty ? [{ qty, expires: '' }] : [] });
  test('used up across every batch of it, listed once with the latest batch', async () => {
    const { homemadeToMake } = await import('../src/pantry/logic.js');
    const out = homemadeToMake([hm('a', 'Apple sauce', 7, 0), hm('b', 'apple sauce', 9, 0), hm('c', 'Salsa', 3, 0), { id: 'x', name: 'Rice', lots: [] }]);
    assert.deepEqual(out.map((e) => [e.name, e.item.id, e.have]), [['apple sauce', 'b', 0], ['Salsa', 'c', 0]]);
  });
  test('not while another batch still has some; yes when below keep at least', async () => {
    const { homemadeToMake } = await import('../src/pantry/logic.js');
    assert.deepEqual(homemadeToMake([hm('a', 'Jam', 1, 0), hm('b', 'Jam', 2, 3)]), []);
    assert.deepEqual(homemadeToMake([hm('a', 'Jam', 1, 1, 4)]).map((e) => [e.have, e.keep]), [[1, 4]]);
  });
});
