// pageview.js: counts page views for /mod → Stats → Whole site. Loaded by every page of the site
// except /mod (the sysop's own visits) and the Logbook / Job_Board pages (they only run inside the
// Garage Terminal app, which is counted as /shop). Pages opened inside the app's frames (?shop=1)
// aren't counted again.
//
// pageViews/{YYYY-MM-DD} (local day, like the landing counts): site +1 on every page view,
// site_v +1 the first page view of the day on this browser (visitors). Totals only: no address,
// no page name, nothing about who. Firebase loads after the page is up, so it never slows a page.
const framed = (() => { try { return window.top !== window; } catch { return true; } })();
// The sysop's own browsers never count: session.js sets gt-nocount once the sysop signs in there.
const sysopDevice = (() => { try { return localStorage.getItem('gt-nocount') === '1'; } catch { return false; } })();
if (!framed && !sysopDevice && !/[?&]shop=1(&|$)/.test(location.search) && !/^\/mod(\/|$)/.test(location.pathname)) {
  const go = async () => {
    try {
      const d = new Date();
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      let first = false;
      try { first = localStorage.getItem('gt-sv') !== day; if (first) localStorage.setItem('gt-sv', day); } catch { /* count the view only */ }
      const [{ doc, setDoc, increment }, { db }] = await Promise.all([import('firebase/firestore'), import('./firebase.js')]);
      await setDoc(doc(db, 'pageViews', day), first ? { site: increment(1), site_v: increment(1) } : { site: increment(1) }, { merge: true });
    } catch { /* not counted */ }
  };
  if (document.readyState === 'complete') setTimeout(go, 1200);
  else addEventListener('load', () => setTimeout(go, 1200), { once: true });
}
