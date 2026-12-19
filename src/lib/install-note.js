// install-note.js: a one-time pop-up telling people an app on the site can now be installed as its
// own app, with short steps for their phone. Shows once per app on each phone or computer (the first
// open after the update), never inside the installed app. Used by Pantry and the Expense Tracker.
//
//   installNote({ key: 'pantry', app: 'Pantry', url: 'garageterminal.com/apps/pantry', icon: '/img/pantry-192.png' })

const seenKey = (key) => `gt-install-note-${key}`;

export function isInstalled() {
  try { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch { return false; }
}

/** Which steps to show: 'android' | 'iphone' | 'computer'. */
export function platformOf(ua = navigator.userAgent, touch = navigator.maxTouchPoints || 0) {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touch > 1)) return 'iphone';
  return 'computer';
}

export function stepsFor(platform, app) {
  if (platform === 'android') return ['Tap the ⋮ menu at the top right of Chrome.', 'Tap Install app (or Add to home screen), then Install.', `Open ${app} from its new icon on your home screen.`];
  if (platform === 'iphone') return ['Tap Share (the square with an arrow; on newer iPhones it\'s in the ••• menu).', 'Tap Add to Home Screen, then Add.', `Open ${app} from its new icon on your home screen.`];
  return ['Click the install icon at the right end of the address bar (Chrome or Edge).', `Click Install. ${app} opens in its own window.`];
}

/** The "already installed?" warning: an installed copy of the whole site (garageterminal.com, the
 *  home page's app list) makes Chrome say every app on the site is already installed. Not on iPhone,
 *  where Add to Home Screen always adds its own icon. */
export const SITE_APP_WARNING = 'If Chrome says "This app is already installed", you have the whole garageterminal.com site installed (an icon that opens the home page). Uninstall that one first (long-press its icon → Uninstall), then install again. GT Shop can stay.';
export const showsSiteWarning = (platform) => platform !== 'iphone';

/** The full install steps for a settings page (every platform, the warning), as HTML. */
export function installStepsHtml(app, url) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const list = (p) => `<ol style="margin:4px 0 10px;padding-left:22px">${stepsFor(p, app).map((s) => `<li style="margin:3px 0">${esc(s)}</li>`).join('')}</ol>`;
  return `${isInstalled() ? `<p style="margin:0 0 8px"><b>You're using the installed app now.</b> Nothing more to do on this device.</p>` : ''}
    <p style="margin:0 0 8px">${esc(app)} installs straight from the browser as its own app: no app store, nothing to pay. Open <b>${esc(url)}</b>, then:</p>
    <p style="margin:0"><b>Android (Chrome)</b></p>${list('android')}
    <p style="margin:0"><b>iPhone or iPad (Safari)</b></p>${list('iphone')}
    <p style="margin:0"><b>Computer (Chrome or Edge)</b></p>${list('computer')}
    <p role="note" style="margin:0;padding:10px 12px;border:1px solid #F2B45A;border-radius:10px;background:rgba(242,180,90,.12);color:#F7D9A6;font-size:14px"><b style="color:#F2B45A">⚠ Says "already installed"?</b> ${esc(SITE_APP_WARNING.replace(/^If Chrome says "This app is already installed", /, 'Then '))}</p>`;
}

export function installNote({ key, app, url, icon, delay = 1200 }) {
  try { if (localStorage.getItem(seenKey(key))) return; } catch { return; }
  if (isInstalled()) return;
  setTimeout(() => show({ key, app, url, icon }), delay);
}

function show({ key, app, url, icon }) {
  if (document.getElementById('gtInstallNote')) return;
  const done = () => { try { localStorage.setItem(seenKey(key), new Date().toISOString()); } catch { /* private mode */ } };
  const wrap = document.createElement('div');
  wrap.id = 'gtInstallNote';
  wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:flex-end;justify-content:center;padding:16px;background:rgba(0,0,0,.55)';
  const box = document.createElement('div');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'gtInstallNoteH');
  box.style.cssText = 'width:100%;max-width:440px;max-height:calc(100dvh - 32px);overflow:auto;background:#161B22;color:#E6EDF3;border:1px solid #3A4352;border-radius:16px;padding:20px 20px 16px;font:16px/1.45 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.5);margin-bottom:max(0px,env(safe-area-inset-bottom))';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  box.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:10px">
      <img src="${esc(icon)}" alt="" width="48" height="48" style="border-radius:12px;flex:none">
      <h2 id="gtInstallNoteH" style="margin:0;font-size:19px;line-height:1.25">New: ${esc(app)} is its own app</h2>
    </div>
    <p style="margin:0 0 10px;color:#C9D1D9">Put ${esc(app)} on your home screen and it opens full screen, straight to ${esc(app)}. It installs from the browser: no app store, nothing to pay.</p>
    <ol style="margin:0 0 12px;padding-left:22px">${stepsFor(platformOf(), app).map((s) => `<li style="margin:4px 0">${esc(s)}</li>`).join('')}</ol>
    ${showsSiteWarning(platformOf()) ? `<p role="note" style="margin:0 0 12px;padding:10px 12px;border:1px solid #F2B45A;border-radius:10px;background:rgba(242,180,90,.12);color:#F7D9A6;font-size:14px"><b style="color:#F2B45A">⚠ Says "already installed"?</b> ${esc(SITE_APP_WARNING.replace(/^If Chrome says "This app is already installed", /, 'Then '))}</p>` : ''}
    <p style="margin:0 0 14px;font-size:13px;color:#9AA4B2">Do it from ${esc(url)}. Sign in once in the app and your data is all there.</p>
    <button type="button" data-ok style="width:100%;min-height:48px;border:0;border-radius:10px;background:#5BE49B;color:#0E1116;font:700 16px Inter,system-ui,sans-serif;cursor:pointer">Got it</button>`;
  wrap.append(box);
  const close = () => { done(); wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-ok]')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(wrap);
  done(); // shown once: it won't come back even if the page is closed without tapping Got it
  box.querySelector('[data-ok]').focus();
}
