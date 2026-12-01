// sw.js (served at /sw.js, scope /): lets the website's home page (the app list at garageterminal.com)
// open with no signal, and shows the current page rather than whatever old copy the phone's browser kept.
// Registered by index.html.
//
// Only the home page is handled here. Everything else passes straight through, and the more specific
// workers win where they're registered: /shop-sw.js (the Garage Terminal app at /shop) and /apps/sw.js
// (the Logbook, Job_Board, Pantry and the tools under /apps/).
//   - / (the home page): network first, saved copy when offline.
//   - /assets/* (the site's built code, named by content so never stale): saved copy first.
//   - the home page's pictures and icons (/img/*, /logo.svg, favicons): network first, saved copy when offline
//     (pictures can be retaken under the same name).
//
// Bump CACHE whenever this file changes so old copies are cleared.
const CACHE = 'gt-home-v1';
const HOME = '/';

/** Saves a fresh copy of the home page (a Response) and the code and pictures it uses, and drops
 *  code files an older version used, so the saved copy always matches. */
async function keep(cache, res) {
  const html = await res.clone().text();
  await cache.put(HOME, res);
  const files = [...new Set(html.match(/\/(?:assets\/[A-Za-z0-9._-]+\.(?:js|css)|img\/[A-Za-z0-9._\/-]+\.(?:svg|png|jpg|webp)|(?:logo|favicon)\.(?:svg|ico))/g) || [])];
  const have = new Set((await cache.keys()).map((q) => new URL(q.url).pathname));
  await Promise.all(files.filter((f) => !f.startsWith('/assets/') || !have.has(f)).map((f) => cache.add(f).catch(() => {})));
  const used = new Set(files);
  await Promise.all([...have].filter((p) => p.startsWith('/assets/') && !used.has(p)).map((p) => cache.delete(p)));
}
async function saveHome(cache) {
  const res = await fetch(HOME, { cache: 'no-cache' });
  if (res.ok && !res.redirected) await keep(cache, res);
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => saveHome(c).catch(() => {})).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('gt-home-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const offlinePage = () => new Response(
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Garage Terminal</title>'
  + '<body style="margin:0;padding:24px;background:#0E1116;color:#E6EDF3;font:16px/1.5 system-ui,sans-serif">'
  + '<h1 style="font-size:22px">You\'re offline</h1><p>Garage Terminal\'s home page hasn\'t been saved on this phone yet. Open it once with a signal.</p>'
  + '<p><a href="/shop" style="color:#3fd17a">Open the Garage Terminal app</a> (works offline once you\'ve opened it with a signal).</p></body>',
  { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) return;

  if (r.mode === 'navigate') {
    if (u.pathname !== HOME && u.pathname !== '/index.html') return; // any other page: straight to the network
    e.respondWith(fetch(r).then((res) => {
      if (res.ok && !res.redirected) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => keep(c, copy)).catch(() => {})); }
      return res;
    }).catch(() => caches.match(HOME).then((hit) => hit || offlinePage())));
    return;
  }
  // (only when this worker controls the page asking: the home page, or a page with no worker of its own;
  // only the home page's files are saved, by keep())
  if (u.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(r).then((hit) => hit || fetch(r)));
    return;
  }
  if (u.pathname.startsWith('/img/') || /^\/(logo\.svg|favicon\.(svg|ico))$/.test(u.pathname)) {
    e.respondWith(fetch(r).catch(() => caches.match(r).then((hit) => hit || Response.error())));
  }
});
