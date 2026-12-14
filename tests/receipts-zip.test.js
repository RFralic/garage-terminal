// Expense Tracker receipts out of Storage (functions/receipts-zip.js): names, the request, the
// zip, and the HTTPS handler with stand-ins for Firebase Auth and Storage.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanPath, uniquer, readRequest, zipWriter, crc32, receiptsHttp } from '../functions/receipts-zip.js';

/** Reads a stored zip back: [{name, data}] (and checks every CRC). */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'end record');
  const n = buf.readUInt16LE(end + 10); let p = buf.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), at = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString('utf8');
    assert.equal(buf.readUInt32LE(at), 0x04034b50);
    const ln = buf.readUInt16LE(at + 26), le = buf.readUInt16LE(at + 28);
    const data = buf.slice(at + 30 + ln + le, at + 30 + ln + le + size);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out.push({ name, data });
    p += 46 + nl;
  }
  return out;
}

describe('Expense receipts zip', () => {
  test('file names are cleaned and kept unique', () => {
    assert.equal(cleanPath('Farm/Fuel - Schedule F line 19/2026-03-02 Diesel $120.50.jpg'), 'Farm/Fuel - Schedule F line 19/2026-03-02 Diesel $120.50.jpg');
    assert.equal(cleanPath('../../etc/passwd'), 'etc/passwd');
    assert.equal(cleanPath('a:b*c?.pdf'), 'a b c .pdf');
    assert.equal(cleanPath(''), 'receipt');
    assert.equal(cleanPath('a/b/c/d/e/f.jpg'), 'a/b/c/f.jpg');
    const u = uniquer();
    assert.deepEqual(['x/a.jpg', 'x/A.jpg', 'x/a.jpg', 'x/b'].map(u), ['x/a.jpg', 'x/A (2).jpg', 'x/a (3).jpg', 'x/b']);
  });

  test('requests are checked', () => {
    assert.ok(readRequest({}).error);
    assert.ok(readRequest({ files: [{ id: 'a/b' }] }).error);
    assert.ok(readRequest({ files: [{ id: 'a' }, { id: 'b' }], single: true }).error);
    assert.deepEqual(readRequest({ files: [{ id: 'r1', name: 'F/x.jpg' }] }).files, [{ id: 'r1', path: 'F/x.jpg' }]);
    assert.equal(readRequest({ files: [{ id: 'r1' }] }).indexName, 'receipts.csv');
    assert.equal(readRequest({ files: [{ id: 'r1' }], indexName: 'expenses.csv' }).indexName, 'expenses.csv');
    assert.equal(readRequest({ files: [{ id: 'r1' }], indexName: '../x.sh' }).indexName, 'receipts.csv');
  });

  test('the zip opens and holds the files', async () => {
    const parts = [];
    const z = zipWriter((b) => { parts.push(Buffer.from(b)); });
    await z.add('Farm/a.jpg', Buffer.from('photo'));
    await z.add('Rentals/b é.pdf', Buffer.from('pdf'));
    await z.end();
    const files = unzip(Buffer.concat(parts));
    assert.deepEqual(files.map((f) => [f.name, f.data.toString()]), [['Farm/a.jpg', 'photo'], ['Rentals/b é.pdf', 'pdf']]);
  });

  // a tiny stand-in for Express's req / res
  function call(handler, { method = 'POST', token = 'good', body, origin = 'https://garageterminal.com' }) {
    return new Promise((resolve) => {
      const headers = {}, chunks = [];
      const res = {
        statusCode: 200,
        set(k, v) { headers[k.toLowerCase()] = v; return res; },
        status(c) { res.statusCode = c; return res; },
        send(d) { if (d) chunks.push(Buffer.from(d)); resolve({ status: res.statusCode, headers, body: Buffer.concat(chunks) }); },
        write(d) { chunks.push(Buffer.from(d)); return true; },
        once() {},
        end() { resolve({ status: res.statusCode, headers, body: Buffer.concat(chunks) }); },
      };
      const req = { method, body, get: (h) => ({ origin, authorization: token ? `Bearer ${token}` : '' })[h.toLowerCase()] };
      handler(req, res);
    });
  }
  const store = { 'expenses/u1/receipts/r1': Buffer.from('jpeg!'), 'expenses/u2/receipts/r9': Buffer.from('not yours') };
  const handler = receiptsHttp({
    auth: () => ({ verifyIdToken: async (t) => { if (t !== 'good') throw new Error('bad'); return { uid: 'u1' }; } }),
    bucket: () => ({ file: (p) => ({ download: async () => { if (!store[p]) throw Object.assign(new Error('nf'), { code: 404 }); return [store[p]]; } }) }),
    logger: { error() {} },
  });

  test('needs a signed-in member', async () => {
    assert.equal((await call(handler, { token: '', body: { files: [{ id: 'r1' }] } })).status, 401);
    assert.equal((await call(handler, { token: 'bad', body: { files: [{ id: 'r1' }] } })).status, 401);
  });

  test('only their own receipts; missing ones listed', async () => {
    const r = await call(handler, { body: { files: [{ id: 'r1', name: 'Farm/Fuel/diesel.jpg' }, { id: 'r9', name: 'Farm/x.jpg' }], index: 'Date,Title\n' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers['access-control-allow-origin'], 'https://garageterminal.com');
    const files = unzip(r.body);
    assert.deepEqual(files.map((f) => f.name), ['Farm/Fuel/diesel.jpg', 'receipts.csv', 'missing receipts.txt']);
    assert.equal(files[0].data.toString(), 'jpeg!');
    assert.ok(files[2].data.toString().includes('Farm/x.jpg')); // u2's receipt was never read
  });

  test('one receipt by itself', async () => {
    const r = await call(handler, { body: { files: [{ id: 'r1', name: 'Farm/2026-03-02 Diesel $120.50.jpg' }], single: true } });
    assert.equal(r.status, 200);
    assert.equal(r.body.toString(), 'jpeg!');
    assert.equal(r.headers['content-type'], 'image/jpeg');
    assert.match(r.headers['content-disposition'], /2026-03-02 Diesel \$120\.50\.jpg/);
    assert.equal((await call(handler, { body: { files: [{ id: 'nope', name: 'x.jpg' }], single: true } })).status, 404);
  });

  test('other sites get no CORS', async () => {
    const r = await call(handler, { method: 'OPTIONS', origin: 'https://evil.example' });
    assert.equal(r.status, 204);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  });
});
