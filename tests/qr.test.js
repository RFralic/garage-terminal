// QR codes (src/lib/qr.js): Reed-Solomon, format bits and the code's structure. The output was also
// checked by decoding it with a real QR reader (OpenCV) for versions 1, 4, 8 and 10.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, rsEncode, formatBits, versionFor } from '../src/lib/qr.js';

describe('QR codes', () => {
  test('Reed-Solomon matches the textbook example (1-M, HELLO WORLD)', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    assert.deepEqual(rsEncode(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });
  test('format bits for level M', () => {
    assert.equal(formatBits(0).toString(2).padStart(15, '0'), '101010000010010');
    assert.equal(formatBits(5).toString(2).padStart(15, '0'), '100000011001110');
  });
  test('the smallest version that fits', () => {
    assert.equal(versionFor(14), 1);
    assert.equal(versionFor('https://garageterminal.com/shop?qr=GT-U0001'.length), 4);
    assert.equal(versionFor(300), 0);
  });
  test('finder patterns in three corners', () => {
    const q = qrMatrix('https://garageterminal.com/shop?qr=GT-U0001');
    assert.equal(q.size, 33);
    for (const [r, c] of [[0, 0], [0, q.size - 7], [q.size - 7, 0]]) {
      assert.ok(q.get(r, c) && q.get(r + 6, c + 6) && q.get(r + 3, c + 3) && !q.get(r + 1, c + 1));
    }
    assert.ok(q.get(q.size - 8, 8)); // the dark module
    assert.throws(() => qrMatrix('x'.repeat(300)));
  });
});

describe('QR codes at level H (logo in the middle)', () => {
  test('format bits and version', () => {
    assert.equal(formatBits(0, 'H').toString(2).padStart(15, '0'), '001011010001001');
    assert.equal(versionFor('https://garageterminal.com/shop?qr=GT-U0001'.length, 'H'), 5);
    assert.equal(qrMatrix('https://garageterminal.com/shop?qr=GT-U0001', { ec: 'H' }).size, 37);
  });
});
