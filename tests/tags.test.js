// QR tags for the repair shop (src/shop/tags.js): what a tag holds and what a scan finds.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readTag, tagLabels, tagLink } from '../src/shop/tags.js';

const O = 'https://garageterminal.com';

describe('Shop QR tags', () => {
  test('a key tag: job number, customer and machine, the promised date, a link to the job', () => {
    const [l] = tagLabels({ kind: 'job', id: 'p_ab12', no: 'J-042', cust: 'Pat Smith', machine: 'Toro 22" Recycler', due: '2026-12-15', drop: '2026-12-12' }, O, 'Fralic Small Engine');
    assert.equal(l.unit, 'J-042');
    assert.equal(l.name, 'Pat Smith · Toro 22" Recycler');
    assert.equal(l.code, 'Due Dec 15');
    assert.equal(l.link, 'https://garageterminal.com/shop?job=p_ab12');
    // no promised date: the drop-off; neither: the shop's name
    assert.equal(tagLabels({ kind: 'job', id: 'x', no: 'J-1', drop: '2026-12-12' }, O)[0].code, 'In Dec 12');
    assert.equal(tagLabels({ kind: 'job', id: 'x', no: 'J-1' }, O, 'My shop')[0].code, 'My shop');
  });

  test('a machine tag: its name, whose it is, a link to the machine', () => {
    const [l] = tagLabels({ kind: 'machine', id: 'm9', name: 'Cub Cadet XT1', owner: 'Pat Smith' }, O, 'Fralic Small Engine');
    assert.deepEqual(l, { code: 'Fralic Small Engine', link: 'https://garageterminal.com/shop?m=m9', unit: 'Cub Cadet XT1', name: 'Pat Smith' });
  });

  test('bad requests make no tag', () => {
    assert.deepEqual(tagLabels(null, O), []);
    assert.deepEqual(tagLabels({ kind: 'job', id: 'a/b' }, O), []);
    assert.deepEqual(tagLabels({ kind: 'other', id: 'a' }, O), []);
    assert.equal(tagLabels({ kind: 'job', id: 'a', no: 'J-1', cust: 'x\n'.repeat(80) }, O)[0].name.length <= 50, true);
  });

  test('a scan finds the job or machine; anything else is not a tag', () => {
    assert.deepEqual(readTag(tagLink('job', 'p_ab12', O)), { kind: 'job', id: 'p_ab12' });
    assert.deepEqual(readTag('https://garageterminal.com/shop?m=m9'), { kind: 'machine', id: 'm9' });
    assert.deepEqual(readTag('https://www.garageterminal.com/shop/?job=abc'), { kind: 'job', id: 'abc' });
    for (const t of ['GT-U0001', 'https://garageterminal.com/shop?qr=GT-U0001', 'https://evil.example/shop?job=abc', 'https://garageterminal.com/apps?job=abc', 'https://garageterminal.com/shop?job=a%2Fb', '012345678905']) assert.equal(readTag(t), null, t);
  });
});
