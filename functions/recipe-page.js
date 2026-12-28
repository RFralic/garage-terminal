// recipe-page.js: reads a recipe page for the Pantry's "Import recipe" (Recipes tab).
//
// Most recipe sites publish the recipe card as schema.org Recipe JSON-LD
// (name, servings, ingredients, steps) for search engines. A web page can't read
// another site (CORS), so the Pantry asks this callable, which fetches the page and
// returns just the recipe (recipe-link.js is the callable; this file has no
// Firebase in it, so tests/pantry.recipes.test.js runs it directly). Nothing is saved here; the page saves what the person keeps.
//
// Safety: signed-in callers only, public http(s) addresses only (no private or
// cloud-metadata addresses, checked again after every redirect), 10 s and 3 MB at most.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** An error the page can show as is; recipe-link.js turns it into an HttpsError. */
export class RecipeError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const HttpsError = RecipeError;

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 10000;

// ---------- which addresses are allowed --------------------------------------------

function privateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
function privateIp(ip) {
  if (isIP(ip) === 4) return privateV4(ip);
  const v = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return privateV4(mapped[1]);
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('ff');
}

/** A URL that's safe to fetch, or throws. Checks the name; fetchPage also checks its addresses. */
export function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new HttpsError('invalid-argument', 'That isn’t a link.'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new HttpsError('invalid-argument', 'Only http and https links work.');
  if (u.username || u.password) throw new HttpsError('invalid-argument', 'Links with a sign-in in them don’t work.');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')
    || (isIP(host) && privateIp(host))) {
    throw new HttpsError('invalid-argument', 'That address isn’t a public website.');
  }
  if (u.port && !['80', '443'].includes(u.port)) throw new HttpsError('invalid-argument', 'That address isn’t a public website.');
  return u;
}

async function checkHost(u) {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return;
  let addrs;
  try { addrs = await lookup(host, { all: true }); } catch { throw new HttpsError('not-found', 'Couldn’t find that website.'); }
  if (!addrs.length || addrs.some((a) => privateIp(a.address))) throw new HttpsError('invalid-argument', 'That address isn’t a public website.');
}

/** Fetches a page's HTML, following a few redirects, each one checked. */
export async function fetchPage(raw, fetchImpl = fetch) {
  let u = checkUrl(raw);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await checkHost(u);
      const res = await fetchImpl(u.href, {
        redirect: 'manual',
        signal: ctl.signal,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; GarageTerminalPantry/1.0; recipe import)', accept: 'text/html,application/xhtml+xml' },
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        u = checkUrl(new URL(res.headers.get('location'), u).href);
        continue;
      }
      if (!res.ok) throw new HttpsError('unavailable', `The site answered ${res.status}. Try pasting the recipe text instead.`);
      const reader = res.body.getReader();
      const chunks = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) { ctl.abort(); break; }
        chunks.push(value);
      }
      return { html: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'), url: u.href };
    }
    throw new HttpsError('unavailable', 'That link redirects too many times.');
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    throw new HttpsError('unavailable', err && err.name === 'AbortError' ? 'The site took too long to answer.' : 'Couldn’t open that link.');
  } finally {
    clearTimeout(timer);
  }
}

// ---------- reading the recipe ------------------------------------------------------

/** Every JSON-LD block on the page, parsed (bad ones skipped). */
export function ldBlocks(html) {
  const out = [];
  const re = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    try { out.push(JSON.parse(m[1].trim())); } catch { /* skip */ }
  }
  return out;
}

const isRecipe = (n) => n && typeof n === 'object' && [].concat(n['@type'] || []).some((t) => String(t).toLowerCase() === 'recipe');

/** The first schema.org Recipe in the blocks (looks inside lists and @graph). */
export function findRecipe(blocks) {
  const stack = [...blocks];
  let guard = 0;
  while (stack.length && guard++ < 2000) {
    const n = stack.shift();
    if (Array.isArray(n)) { stack.push(...n); continue; }
    if (!n || typeof n !== 'object') continue;
    if (isRecipe(n)) return n;
    if (n['@graph']) stack.push(n['@graph']);
    if (n.mainEntity) stack.push(n.mainEntity);
  }
  return null;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };
function clean(s, max = 400) {
  return String(s == null ? '' : s)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (all, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
      }
      return ENTITIES[e.toLowerCase()] ?? all;
    })
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function steps(ins) {
  const out = [];
  const walk = (n) => {
    if (out.length >= 60 || n == null) return;
    if (typeof n === 'string') {
      for (const part of n.split(/\r?\n|<\/p>|<br\s*\/?>/i)) { const t = clean(part, 1000); if (t) out.push(t); }
      return;
    }
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (typeof n === 'object') {
      if (n.itemListElement) walk(n.itemListElement);
      else if (n.text) walk(String(n.text));
      else if (n.name) walk(String(n.name));
    }
  };
  walk(ins);
  return out.map((s) => s.replace(/^(?:step\s*)?\d+[.)]\s*/i, '')).filter(Boolean).slice(0, 60);
}

function fmtDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+(?:\.\d+)?S)?)?$/i.exec(String(iso || '').trim());
  if (!m) return '';
  const h = Number(m[1] || 0) * 24 + Number(m[2] || 0);
  const min = Number(m[3] || 0);
  return [h ? `${h} hr` : '', min ? `${min} min` : ''].filter(Boolean).join(' ');
}
function readYield(y) {
  const v = Array.isArray(y) ? y.find((x) => /\d/.test(String(x))) : y;
  const m = /(\d+)/.exec(String(v == null ? '' : v));
  const n = m ? Number(m[1]) : 0;
  return n > 0 && n <= 100 ? n : 0;
}

/** A schema.org Recipe → what the Pantry saves: { name, url, serves, time, ingredients, steps }. */
export function recipeFromJsonLd(r, url) {
  const ing = [].concat(r.recipeIngredient || r.ingredients || []).map((x) => clean(x, 200)).filter(Boolean).slice(0, 80);
  return {
    name: clean(r.name, 120) || 'Untitled recipe',
    url: String(url).slice(0, 500),
    serves: readYield(r.recipeYield),
    time: fmtDuration(r.totalTime) || fmtDuration(r.cookTime) || '',
    ingredients: ing,
    steps: steps(r.recipeInstructions),
  };
}

