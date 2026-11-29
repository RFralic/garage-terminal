// shop-sw.js (served at /shop-sw.js, scope /shop): lets Garage Terminal (the shop app at /shop) open
// with no signal, out in the shop or the back lot. Registered by src/pages/shop.js.
//
// The app's Jobs, Machines, Parts and Tools tabs are the pages under /apps/ shown inside it; those are kept
// by /apps/sw.js (which shop.js registers too, so they're saved on the app's first open even before a tab is
// opened). This one keeps the app itself:
//   - /shop (the page): network first, saved copy when offline.
//   - /assets/* (the site's built code, named by content so never stale): saved copy first.
//   - /__/firebase/init.json (the site's Firebase settings): network first, saved copy when offline.
// The records themselves are kept offline by Firestore (window.__gtOfflineCache on /shop).
//
// Bump CACHE whenever this file changes so old copies are cleared.
const CACHE = 'gt-shop-v1';
const SHELL = '/shop';
const FILES = ['/__/firebase/init.json', '/apps/scanner.js'];

/** Saves a page and the /assets/ files it uses. */
async function savePage(cache, path) {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok || res.redirected) return;
  const html = await res.clone().text();
  await cache.put(path, res);
  const assets = [...new Set(html.match(/\/assets\/[A-Za-z0-9._-]+\.(?:js|css)/g) || [])];
  await Promise.all(assets.map((a) => cache.add(a).catch(() => {})));
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all([
        savePage(c, SHELL).catch(() => {}),
        ...FILES.map((f) => c.add(f).catch(() => {})),
      ]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('gt-shop-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function networkFirst(request, key) {
  return fetch(request)
    .then((res) => {
      if (res.ok && !res.redirected) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(key, copy));
      }
      return res;
    })
    .catch(() => caches.match(key).then((hit) => hit || new Response("You're offline, and Garage Terminal hasn't been saved on this phone yet. Open it once with a signal.", {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })));
}

self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin) return;

  if (r.mode === 'navigate') {
    // only the app page itself; /shop/guide and anything else go straight to the network
    if (u.pathname === SHELL || u.pathname === SHELL + '/' || u.pathname === SHELL + '/index.html') e.respondWith(networkFirst(r, SHELL));
    return;
  }
  if (FILES.includes(u.pathname)) {
    e.respondWith(networkFirst(r, u.pathname));
    return;
  }
  if (u.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(r).then((hit) => hit || fetch(r).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(r, copy)); }
      return res;
    })));
  }
});
