// receipts-zip.js: Expense Tracker receipts out of Storage (expenseReceipts, an HTTPS function).
//
//   POST { files: [{ id, name }], index?: "csv text", indexName? } -> a .zip, streamed
//   POST { files: [{ id, name }], single: true }                   -> that one receipt file
//   Authorization: Bearer <the member's Firebase ID token>
//
// Only the signed-in member's own receipts: expenses/{uid}/receipts/{id}, uid from the token,
// never from the request. `name` is where the file goes in the zip (e.g. "Farm/Fuel - Schedule F
// line 19/2026-03-02 Diesel $120.50.jpg"); it's cleaned up here and kept unique. A receipt that's
// gone is listed in "missing receipts.txt" instead. `index` (the page's list of expenses and file
// names) goes in as "receipts.csv".
//
// Why a function: the Storage bucket has no CORS set up, so the browser can't fetch the files to
// zip them itself, and a whole year of photos is a lot to pull onto a phone. The zip is "stored"
// (photos and PDFs are already compressed) and streamed file by file, so memory stays at one
// receipt (up to 15 MB) at a time. Called directly at its cloudfunctions.net address (not through
// Hosting, which cuts requests off at 60 s), so it answers CORS for the site's own addresses.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_FILES = 2000;
const MAX_TOTAL = 1.8 * 1024 * 1024 * 1024; // stay under the 4 GB limit of a plain zip
const ORIGIN = /^https:\/\/((www\.)?garageterminal\.com|garage-terminal-15499(--[a-z0-9-]+)?\.web\.app|garage-terminal-15499\.firebaseapp\.com)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

// ---------- names ----------------------------------------------------------------------------

/** One folder or file name: no slashes, control or reserved characters, not too long. */
export function cleanPart(s, max = 80) {
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f<>:"\\|?*/]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, max).trim();
  return t || 'receipt';
}

/** A path inside the zip from a requested name: up to 3 folders, each part cleaned. */
export function cleanPath(name) {
  const parts = String(name ?? '').split('/').map((p) => p.trim()).filter((p) => p && p !== '.' && p !== '..');
  if (!parts.length) return 'receipt';
  const file = parts.pop();
  const dirs = parts.slice(0, 3).map((p) => cleanPart(p, 60));
  return [...dirs, cleanPart(file, 120)].join('/');
}

/** Keeps names unique: "a.jpg", then "a (2).jpg". */
export function uniquer() {
  const used = new Set();
  return (path) => {
    let p = path, i = 2;
    const dot = path.lastIndexOf('.'), slash = path.lastIndexOf('/');
    const [stem, ext] = dot > slash + 1 ? [path.slice(0, dot), path.slice(dot)] : [path, ''];
    while (used.has(p.toLowerCase())) p = `${stem} (${i++})${ext}`;
    used.add(p.toLowerCase());
    return p;
  };
}

// ---------- zip (stored, streamed) ----------------------------------------------------------

let CRC;
export function crc32(b) {
  if (!CRC) { CRC = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** Writes a zip through write(Buffer): add(name, Buffer) for each file, then end(). */
export function zipWriter(write) {
  const central = [];
  let off = 0, count = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
  const put = (b) => { write(b); off += b.length; };
  return {
    async add(name, data) {
      const nb = Buffer.from(name, 'utf8'), crc = crc32(data);
      const h = Buffer.alloc(30);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8);
      h.writeUInt16LE(dosTime, 10); h.writeUInt16LE(dosDate, 12); h.writeUInt32LE(crc, 14);
      h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nb.length, 26); h.writeUInt16LE(0, 28);
      const at = off;
      await put(h); await put(nb); await put(data);
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(0, 10);
      c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16);
      c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nb.length, 28);
      c.writeUInt32LE(at, 42);
      central.push(c, nb);
      count++;
    },
    async end() {
      const start = off;
      for (const b of central) await put(b);
      const e = Buffer.alloc(22);
      e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(count, 8); e.writeUInt16LE(count, 10);
      e.writeUInt32LE(off - start, 12); e.writeUInt32LE(start, 16);
      await put(e);
    },
    get size() { return off; },
  };
}

// ---------- the request ----------------------------------------------------------------------

/** Checks the request body: { files: [{id, path}], index, single } or an error message. */
export function readRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const files = Array.isArray(b.files) ? b.files : [];
  if (!files.length) return { error: 'No receipts asked for.' };
  if (files.length > MAX_FILES) return { error: `At most ${MAX_FILES} receipts at a time.` };
  const out = [];
  for (const f of files) {
    if (!f || !ID.test(String(f.id || ''))) return { error: 'A receipt id is wrong.' };
    out.push({ id: String(f.id), path: cleanPath(f.name) });
  }
  if (b.single && out.length !== 1) return { error: 'One receipt at a time.' };
  const index = typeof b.index === 'string' ? b.index.slice(0, 2_000_000) : '';
  // indexName: what the CSV is called in the zip ("expenses.csv" for a full backup)
  const indexName = typeof b.indexName === 'string' && /^[A-Za-z0-9 ._-]{1,60}\.csv$/.test(b.indexName) ? b.indexName : 'receipts.csv';
  return { files: out, index, indexName, single: !!b.single };
}

const typeOf = (path) => ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', pdf: 'application/pdf' })[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
const disposition = (name) => `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/** The HTTPS function. getAuth / getStorage come from firebase-admin (passed in for testing). */
export function receiptsHttp({ auth, bucket, logger }) {
  return async (req, res) => {
    const origin = req.get('origin') || '';
    if (ORIGIN.test(origin)) { res.set('Access-Control-Allow-Origin', origin); res.set('Vary', 'Origin'); }
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'POST');
    res.set('Access-Control-Expose-Headers', 'Content-Disposition, X-Missing');
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') { res.status(405).send('POST only'); return; }

    let uid;
    try {
      const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
      uid = (await auth().verifyIdToken(m ? m[1] : '')).uid;
    } catch { res.status(401).send('Sign in first.'); return; }

    const r = readRequest(req.body);
    if (r.error) { res.status(400).send(r.error); return; }
    const file = (id) => bucket().file(`expenses/${uid}/receipts/${id}`);

    if (r.single) {
      const { id, path } = r.files[0];
      let data;
      try { [data] = await file(id).download(); } catch (err) {
        if (err && err.code === 404) { res.status(404).send('That receipt is gone.'); return; }
        throw err;
      }
      const name = path.split('/').pop();
      res.set('Content-Type', typeOf(name)); res.set('Content-Disposition', disposition(name));
      res.status(200).send(data);
      return;
    }

    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', disposition('receipts.zip'));
    res.status(200);
    const zip = zipWriter((b) => new Promise((ok) => { if (res.write(b)) ok(); else res.once('drain', ok); }));
    const unique = uniquer();
    const missing = [];
    for (const { id, path } of r.files) {
      let data;
      try { [data] = await file(id).download(); } catch (err) {
        if (err && err.code === 404) { missing.push(path); continue; }
        logger.error('receipts zip: download failed', { id, err: String(err && err.message) });
        missing.push(path); continue;
      }
      if (zip.size + data.length > MAX_TOTAL) { missing.push(`${path} (the zip was full)`); continue; }
      await zip.add(unique(path), data);
    }
    if (r.index) await zip.add(unique(r.indexName), Buffer.from('\ufeff' + r.index, 'utf8'));
    if (missing.length) await zip.add(unique('missing receipts.txt'), Buffer.from(`These receipts couldn't be found:\n\n${missing.join('\n')}\n`, 'utf8'));
    await zip.end();
    res.end();
  };
}
