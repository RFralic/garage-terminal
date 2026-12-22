import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { UPDATES, markUpdatesSeen, unseenUpdate, updateDate } from '../src/pantry/updates.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

describe("Pantry: What's new", () => {
  test('notes are newest first, with unique ids and something to say', () => {
    const ids = UPDATES.map((u) => u.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const u of UPDATES) { assert.match(u.date, /^\d{4}-\d{2}-\d{2}$/); assert.ok(u.title && u.points.length); }
    assert.deepEqual([...UPDATES].sort((a, b) => b.date.localeCompare(a.date)).map((u) => u.id), ids);
  });
  test('the newest shows once per phone', () => {
    const s = mem();
    assert.equal(unseenUpdate(s).id, UPDATES[0].id);
    markUpdatesSeen(s);
    assert.equal(unseenUpdate(s), null);
    s.setItem('gt-pantry-update-seen', 'an-older-one');
    assert.equal(unseenUpdate(s).id, UPDATES[0].id);
  });
  test('dates read like Dec 22, 2026', () => assert.equal(updateDate('2026-12-22'), 'Dec 22, 2026'));
});
