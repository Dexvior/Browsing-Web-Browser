// Runs inside every web page. Fills in standard Chrome objects and, when the ad blocker is on,
// hides leftover ad containers and trims ad data from YouTube's player response.
const { webFrame, ipcRenderer, contextBridge } = require('electron');

let flags = { adblock: false };
try { flags = ipcRenderer.sendSync('flags') || flags; } catch {}

const AD_CSS = [
  '.adsbygoogle', 'ins.adsbygoogle', '[id^="google_ads_iframe"]', '[id^="div-gpt-ad"]', '[data-google-container-id]',
  'iframe[src*="doubleclick.net"]', 'iframe[src*="googlesyndication.com"]', 'iframe[src*="adservice.google"]',
  '#masthead-ad', '#player-ads', 'ytd-ad-slot-renderer', 'ytd-in-feed-ad-layout-renderer', 'ytd-banner-promo-renderer',
  'ytd-promoted-sparkles-web-renderer', 'ytd-display-ad-renderer', 'ytd-companion-slot-renderer', '.ytp-ad-overlay-container',
  'ytd-enforcement-message-view-model',
].join(',') + '{display:none!important}';

// Random name for the message the page-side script sends to this (isolated) side; a web page cannot guess it.
const EVT = '__bw' + Math.random().toString(36).slice(2, 10);

// YouTube, part 1 (runs inside the page): remove ad data from the player's data before the player reads it,
// and make our own changes look like the browser's untouched built-in functions.
const YT_SCRIPT = `(() => {
  if (window.__browsingAd) return; window.__browsingAd = true;
  const ping = (() => { let last = 0; return () => { const n = Date.now(); if (n - last > 3000) { last = n; document.dispatchEvent(new Event('${EVT}')); } }; })();
  const ts = Function.prototype.toString, native = new WeakMap();
  const fakeTs = function toString() { return native.has(this) ? native.get(this) : ts.call(this); };
  native.set(fakeTs, ts.call(ts)); Function.prototype.toString = fakeTs;
  const mask = (fn, orig, name, len) => { try { Object.defineProperty(fn, 'name', { value: name }); Object.defineProperty(fn, 'length', { value: len }); } catch (e) {} native.set(fn, ts.call(orig)); return fn; };
  const KEYS = ['adPlacements', 'playerAds', 'adSlots'];
  const prune = (o) => {
    if (!o || typeof o !== 'object') return o;
    if (Array.isArray(o)) { for (let i = 0; i < o.length && i < 8; i++) prune(o[i]); return o; }
    let hit = false;
    for (const k of KEYS) if (k in o) { try { delete o[k]; hit = true; } catch (e) {} }
    if (o.playerResponse) prune(o.playerResponse);
    if (hit) ping();
    return o;
  };
  let v;
  try { Object.defineProperty(window, 'ytInitialPlayerResponse', { configurable: true, get: () => v, set: (x) => { v = prune(x); } }); } catch (e) {}
  const pj = JSON.parse; JSON.parse = mask(function parse() { return prune(pj.apply(this, arguments)); }, pj, 'parse', 2);
  const rj = Response.prototype.json; Response.prototype.json = mask(function json() { return rj.apply(this, arguments).then(prune); }, rj, 'json', 0);
})();`;

// YouTube, part 2 (runs inside the page): the "ad blockers are not allowed" notice and any ad that still gets through.
const YT_UI = `(() => {
  if (window.__browsingAdUi) return; window.__browsingAdUi = true;
  setInterval(() => {
    const notice = document.querySelector('ytd-enforcement-message-view-model');
    if (notice) {                                        // remove the notice and its dimmed backdrop, then carry on playing
      const box = notice.closest('tp-yt-paper-dialog') || notice;
      box.remove();
      document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach((b) => b.remove());
      document.documentElement.style.overflow = ''; document.body.style.overflow = '';
      const vid = document.querySelector('video'); if (vid && vid.paused) vid.play().catch(() => {});
    }
    const player = document.querySelector('.html5-video-player');
    const vid = player && player.querySelector('video');
    if (player && player.classList.contains('ad-showing')) {
      const skip = player.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
      if (skip) skip.click();
      if (vid && Number.isFinite(vid.duration) && vid.duration > 0 && vid.duration < 180) { vid.__bwMuted = true; vid.muted = true; try { vid.currentTime = vid.duration; } catch (e) {} }
    } else if (vid && vid.__bwMuted) { vid.__bwMuted = false; vid.muted = false; }
  }, 600);
})();`;

if (location.protocol === 'https:' || location.protocol === 'http:') {
  if (flags.adblock) {
    try { webFrame.insertCSS(AD_CSS); } catch {}
    if (/(^|\.)youtube\.com$/.test(location.hostname)) {
      webFrame.executeJavaScript(YT_SCRIPT);
      webFrame.executeJavaScript(YT_UI);
      document.addEventListener(EVT, () => ipcRenderer.send('ad-pruned', location.hostname));
    }
  }
  webFrame.executeJavaScript(`(() => {
    const c = window.chrome || (window.chrome = {});
    if (c.app && c.loadTimes) return;
    const n = () => {};
    c.app = { isInstalled: false, getDetails: n, getIsInstalled: n, installState: n, runningState: n,
      InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
      RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' } };
    c.runtime = c.runtime || { connect: n, sendMessage: n,
      OnInstalledReason: { INSTALL: 'install', UPDATE: 'update' }, PlatformOs: { WIN: 'win', LINUX: 'linux', MAC: 'mac' } };
    c.csi = () => ({ onloadT: Date.now(), startE: Math.round(performance.timeOrigin), pageT: performance.now(), tran: 15 });
    c.loadTimes = () => { const t = performance.timing;
      return { requestTime: t.navigationStart / 1000, startLoadTime: t.navigationStart / 1000, commitLoadTime: t.responseStart / 1000,
        finishDocumentLoadTime: t.domContentLoadedEventEnd / 1000, finishLoadTime: t.loadEventEnd / 1000,
        firstPaintTime: 0, firstPaintAfterLoadTime: 0, navigationType: 'Other', wasFetchedViaSpdy: true,
        wasNpnNegotiated: true, npnNegotiatedProtocol: 'h2', wasAlternateProtocolAvailable: false, connectionInfo: 'h2' }; };
  })();`);
}

// Only the app's own home screen (src/internal.html) can read or arrange stickers, wallpaper and the chosen font.
if (location.protocol === 'file:' && /\/src\/internal\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld('browsingHome', {
    get: () => ipcRenderer.invoke('home-get'),
    saveStickers: (list) => ipcRenderer.invoke('home-save-stickers', list),
    add: (file) => ipcRenderer.invoke('sticker-add', file),
    remove: (id) => ipcRenderer.invoke('sticker-remove', id),
  });
  // The Browsing account screens live in the same page (internal.html?type=account).
  const ACCT = { state: 'state', signUp: 'signup', confirm: 'confirm', signIn: 'signin', signOut: 'signout', recover: 'recover', recoverFinish: 'recover-finish',
    profileGet: 'profile-get', profileSave: 'profile-save', upload: 'upload', find: 'find', friends: 'friends', friendAdd: 'friend-add',
    friendRespond: 'friend-respond', friendRemove: 'friend-remove', counts: 'counts', deleteAccount: 'delete' };
  contextBridge.exposeInMainWorld('browsingAccount', Object.fromEntries(Object.entries(ACCT).map(([name, ch]) => [name, (arg) => ipcRenderer.invoke('acct-' + ch, arg)])));
}
