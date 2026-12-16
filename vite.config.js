// Vite build settings.
// Each page is its own HTML file. Add new pages to `input` below as phases add them
// (for example forum/thread.html, forum/new.html, join/index.html, mod/index.html).
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const page = (p) => resolve(import.meta.dirname, p);

// Firebase Hosting serves /forum from forum/index.html ("clean URLs").
// This makes the local dev server do the same, so links behave identically.
const cleanUrls = {
  name: 'clean-urls',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const [path, query = ''] = req.url.split('?');
      const q = query ? '?' + query : '';
      if (/^\/(forum|wiki|join|mod|bbs|shop|shop\/guide|alexa-link|alexa-setup)$/.test(path)) req.url = `${path}/${q}`;
      else if (path === '/forum/new') req.url = `/forum/new.html${q}`;
      else if (path.startsWith('/forum/t/')) req.url = `/forum/thread.html${q}`; // same as firebase.json rewrite
      else if (['/apps/tap-drill-chart', '/apps/rivnut-chart', '/apps/torque-chart', '/apps/fuel-mix', '/apps/oil-additive', '/apps/cut-list', '/apps/compression', '/apps/spark-plugs', '/apps/repclock', '/apps/home-projects', '/apps/expenses', '/apps/logbook', '/apps/job-board', '/apps/morning-brief', '/apps/pantry'].includes(path)) req.url = `${path}/${q}`;
      else if (path === '/wiki/add') req.url = `/wiki/add.html${q}`;
      else if (path.startsWith('/wiki/') && path !== '/wiki/' && !path.includes('.')) req.url = `/wiki/doc.html${q}`; // same as firebase.json rewrite
      next();
    });
  },
};

export default defineConfig({
  plugins: [cleanUrls],
  build: {
    // es2022: lets src/lib/firebase.js wait for the config at the top level.
    target: 'es2022',
    outDir: 'dist',
    // The Firebase SDK (auth + firestore) is ~170 KB gzipped; it's shared and cached across pages.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        home: page('index.html'),
        forum: page('forum/index.html'),
        forumThread: page('forum/thread.html'),
        forumNew: page('forum/new.html'),
        wiki: page('wiki/index.html'),
        wikiDoc: page('wiki/doc.html'),
        wikiAdd: page('wiki/add.html'),
        join: page('join/index.html'),
        mod: page('mod/index.html'),
        bbs: page('bbs/index.html'),
        tapDrillChart: page('apps/tap-drill-chart/index.html'),
        rivnutChart: page('apps/rivnut-chart/index.html'),
        torqueChart: page('apps/torque-chart/index.html'),
        shop: page('shop/index.html'),
        shopGuide: page('shop/guide/index.html'),
        fuelMix: page('apps/fuel-mix/index.html'),
        oilAdditive: page('apps/oil-additive/index.html'),
        cutList: page('apps/cut-list/index.html'),
        compression: page('apps/compression/index.html'),
        sparkPlugs: page('apps/spark-plugs/index.html'),
        repclock: page('apps/repclock/index.html'),
        homeProjects: page('apps/home-projects/index.html'),
        expenses: page('apps/expenses/index.html'),
        logbook: page('apps/logbook/index.html'),
        jobBoard: page('apps/job-board/index.html'),
        morningBrief: page('apps/morning-brief/index.html'),
        pantry: page('apps/pantry/index.html'),
        alexaLink: page('alexa-link/index.html'),
        alexaSetup: page('alexa-setup/index.html'),
        notFound: page('404.html'),
      },
    },
  },
});
