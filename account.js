'use strict';
/*
 * Browsing account: sign in, profile and friends, through Supabase.
 *
 * Why this lives in the main process: the login tokens never reach a web page, and they are stored
 * encrypted with the operating system (safeStorage). The window only gets small, checked answers.
 *
 * Sections, in order:
 *   - settings and small helpers
 *   - talking to Supabase (http, session, token refresh)
 *   - cleaning profile data (everything that comes back from the server is treated as untrusted)
 *   - the IPC handlers (sign in / profile / pictures / friends)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { pathToFileURL } = require('url');

function setup({ app, ipcMain, net, safeStorage, shrink, appDir }) {
  /* ---------- settings and small helpers ---------- */
  const cfg = { url: '', anonKey: '' };
  try {
    const c = JSON.parse(fs.readFileSync(path.join(appDir, 'supabase.json'), 'utf8'));
    cfg.url = String(c.url || '').trim().replace(/\/+$/, '');
    cfg.anonKey = String(c.anonKey || '').trim();
  } catch {}
  const configured = () => /^https:\/\/[^\s/]+$/i.test(cfg.url) && cfg.anonKey.length > 20;
  const APP_URL = pathToFileURL(path.join(appDir, 'src')).href + '/';    // only the app's own pages may call these handlers
  const A = (p) => cfg.url + '/auth/v1' + p;
  const R = (p) => cfg.url + '/rest/v1' + p;
  const S = (p) => cfg.url + '/storage/v1' + p;

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const PATH_RX = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,80}$/;
  const SHAPES = ['none', 'rounded', 'circle', 'square', 'triangle', 'diamond', 'hexagon', 'star', 'heart'];
  const cleanEmail = (v) => { const e = String(v || '').trim().toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254 ? e : ''; };
  const cleanName = (v) => { const n = String(v || '').trim().toLowerCase(); return /^[a-z0-9_]{3,20}$/.test(n) ? n : ''; };
  const num = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);
  const webUrl = (u) => { try { const x = new URL(String(u || '').trim()); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href.slice(0, 300) : ''; } catch { return ''; } };
  const bad = (error) => ({ ok: false, error });

  const FRIENDLY = [
    [/invalid login credentials/i, 'Wrong email or password.'],
    [/already registered|already been registered/i, 'That email already has an account.'],
    [/email not confirmed/i, 'Confirm your email first: enter the code we sent you.'],
    [/password should be at least|weak password/i, 'Use a longer password (8 or more characters).'],
    [/rate limit|too many|over_email_send_rate_limit|security purposes/i, 'Too many tries. Wait a minute and try again.'],
    [/expired or is invalid|otp.*expired|invalid.*(token|otp)/i, 'That code is wrong or has expired.'],
    [/duplicate key|23505/i, 'That name is already taken.'],
    [/jwt expired|invalid jwt/i, 'Your session expired. Sign in again.'],
    [/failed to fetch|fetch failed|network|enotfound|econn|etimedout/i, 'Could not reach the server. Check your connection.'],
  ];
  function niceError(e) {
    const raw = typeof e === 'string' ? e : e && (e.msg || e.message || e.error_description || e.error);
    const m = String(raw || 'Something went wrong.');
    const hit = FRIENDLY.find(([rx]) => rx.test(m));
    return hit ? hit[1] : m.slice(0, 200);
  }

  /* ---------- talking to Supabase ---------- */
  async function http(method, url, { body, headers = {}, token, raw } = {}) {
    const h = { apikey: cfg.anonKey, ...headers };
    if (token) h.Authorization = 'Bearer ' + token;
    else if (!cfg.anonKey.startsWith('sb_')) h.Authorization = 'Bearer ' + cfg.anonKey;   // new-style publishable keys are not JWTs
    let payload;
    if (raw) payload = raw;
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
    const res = await net.fetch(url, { method, headers: h, body: payload });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const err = new Error(niceError(data && typeof data === 'object' ? data : String(data || res.status)));
      err.status = res.status;
      throw err;
    }
    return data;
  }

  let sess = null;                               // { access_token, refresh_token, expires_at, user: { id, email }, url }
  const sessFile = () => path.join(app.getPath('userData'), 'account.bin');
  function persist() {
    try {
      if (!sess) { fs.rmSync(sessFile(), { force: true }); return; }
      if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(sessFile(), safeStorage.encryptString(JSON.stringify(sess)));
    } catch {}                                   // without OS encryption the session simply lasts until the app closes
  }
  function restore() {
    try {
      if (!safeStorage.isEncryptionAvailable() || !fs.existsSync(sessFile())) return;
      const s = JSON.parse(safeStorage.decryptString(fs.readFileSync(sessFile())));
      if (s && s.url === cfg.url && s.refresh_token && s.user && UUID.test(s.user.id)) sess = s;
    } catch { sess = null; }
  }
  const clear = () => { sess = null; persist(); };
  function setSession(s) {
    if (!s || !s.access_token || !s.user) throw new Error('Sign-in did not return a session.');
    sess = {
      access_token: s.access_token, refresh_token: s.refresh_token,
      expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600),
      user: { id: s.user.id, email: s.user.email }, url: cfg.url,
    };
    persist();
  }
  let refreshing = null;                         // refresh tokens are single use, so only one refresh may run at a time
  async function token() {
    if (!sess) throw new Error('Sign in first.');
    if (sess.expires_at - 60 > Date.now() / 1000) return sess.access_token;
    if (!refreshing) {
      refreshing = (async () => {
        try { setSession(await http('POST', A('/token?grant_type=refresh_token'), { body: { refresh_token: sess.refresh_token } })); }
        catch (e) { if (e.status >= 400 && e.status < 500) clear(); throw e; }
        finally { refreshing = null; }
      })();
    }
    await refreshing;
    if (!sess) throw new Error('Your session expired. Sign in again.');
    return sess.access_token;
  }
  const authed = async (method, url, opts = {}) => http(method, url, { ...opts, token: await token() });
  const storageBase = () => cfg.url + '/storage/v1/object/public/profiles/';

  /* ---------- cleaning profile data ---------- */
  function cleanProfile(r) {
    const own = (p) => (typeof p === 'string' && PATH_RX.test(p) && p.startsWith(r.id + '/') ? p : null);
    return {
      id: r.id,
      username: String(r.username || ''),
      display_name: String(r.display_name || r.username || '').slice(0, 40),
      bio: String(r.bio || '').slice(0, 300),
      avatar_path: own(r.avatar_path),
      banner_path: own(r.banner_path),
      accent: /^#[0-9a-f]{6}$/i.test(r.accent || '') ? r.accent : null,
      favourites: (Array.isArray(r.favourites) ? r.favourites : []).slice(0, 12)
        .map((f) => ({ title: String((f && f.title) || '').slice(0, 40), url: webUrl(f && f.url) })).filter((f) => f.url),
      stickers: (Array.isArray(r.stickers) ? r.stickers : []).slice(0, 12)
        .filter((s) => s && own(s.path))
        .map((s) => ({ path: s.path, x: num(s.x, 0, 100, 50), y: num(s.y, 0, 100, 50), w: num(s.w, 4, 60, 20), r: num(s.r, -180, 180, 0), shape: SHAPES.includes(s.shape) ? s.shape : 'none' })),
      visibility: ['public', 'friends', 'private'].includes(r.visibility) ? r.visibility : 'friends',
      discoverable: r.discoverable !== false,
    };
  }
  const person = (r) => ({
    id: r.user_id || r.id, username: String(r.username || ''), display_name: String(r.display_name || r.username || '').slice(0, 40),
    avatar_path: typeof r.avatar_path === 'string' && PATH_RX.test(r.avatar_path) ? r.avatar_path : null,
  });
  const filesOf = (p) => (p ? [p.avatar_path, p.banner_path, ...(p.stickers || []).map((s) => s.path)].filter(Boolean) : []);

  /* ---------- sniffing uploaded pictures (the file contents decide, not the name) ---------- */
  function sniff(b) {
    if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return ['image/png', 'png'];
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['image/jpeg', 'jpg'];
    if (b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8') return ['image/gif', 'gif'];
    if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return ['image/webp', 'webp'];
    return null;
  }
  const LIMITS = { avatar: [2, 512], banner: [6, 1600], sticker: [1.5, 512] };     // [max MB, max pixels]

  /* ---------- IPC handlers ---------- */
  const fromApp = (e) => !!(e.senderFrame && e.senderFrame.url && e.senderFrame.url.startsWith(APP_URL));
  const handle = (channel, fn, { needsConfig = true } = {}) => ipcMain.handle('acct-' + channel, async (e, ...a) => {
    if (!fromApp(e)) return bad('Not allowed.');
    if (needsConfig && !configured()) return bad('Accounts are not set up yet.');
    try { return await fn(...a); } catch (err) { return bad(niceError(err)); }
  });

  restore();
  if (sess && !configured()) clear();

  handle('state', async () => ({ ok: true, configured: configured(), signedIn: !!sess, user: sess ? sess.user : null, base: configured() ? storageBase() : '' }), { needsConfig: false });

  handle('signup', async (o) => {
    const email = cleanEmail(o && o.email), username = cleanName(o && o.username), password = String((o && o.password) || '');
    if (!email) return bad('Enter a valid email address.');
    if (!username) return bad('Choose a username: 3 to 20 letters, numbers or underscores.');
    if (password.length < 8 || password.length > 72) return bad('Use a password of 8 to 72 characters.');
    if ((await http('POST', R('/rpc/username_available'), { body: { name: username } })) !== true) return bad('That username is taken.');
    const r = await http('POST', A('/signup'), { body: { email, password, data: { username } } });
    if (r && r.access_token) { setSession(r); return { ok: true, signedIn: true }; }
    return { ok: true, signedIn: false, needsCode: true, email };
  });

  handle('confirm', async (o) => {
    const email = cleanEmail(o && o.email), code = String((o && o.code) || '').replace(/\s/g, '');
    if (!email || !/^\d{4,10}$/.test(code)) return bad('Enter the code from the email.');
    setSession(await http('POST', A('/verify'), { body: { type: 'signup', email, token: code } }));
    return { ok: true };
  });

  handle('signin', async (o) => {
    const email = cleanEmail(o && o.email), password = String((o && o.password) || '');
    if (!email || !password) return bad('Enter your email and password.');
    setSession(await http('POST', A('/token?grant_type=password'), { body: { email, password } }));
    return { ok: true };
  });

  handle('signout', async () => {
    const t = sess && sess.access_token;
    clear();
    if (t) { try { await http('POST', A('/logout'), { token: t }); } catch {} }
    return { ok: true };
  }, { needsConfig: false });

  handle('recover', async (o) => {
    const email = cleanEmail(o && o.email);
    if (!email) return bad('Enter a valid email address.');
    await http('POST', A('/recover'), { body: { email } });
    return { ok: true };
  });

  handle('recover-finish', async (o) => {
    const email = cleanEmail(o && o.email), code = String((o && o.code) || '').replace(/\s/g, ''), password = String((o && o.password) || '');
    if (!email || !/^\d{4,10}$/.test(code)) return bad('Enter the code from the email.');
    if (password.length < 8 || password.length > 72) return bad('Use a password of 8 to 72 characters.');
    setSession(await http('POST', A('/verify'), { body: { type: 'recovery', email, token: code } }));
    await authed('PUT', A('/user'), { body: { password } });
    return { ok: true };
  });

  handle('profile-get', async (o) => {
    let filter;
    if (o && o.me) { if (!sess) return bad('Sign in first.'); filter = 'id=eq.' + sess.user.id; }
    else if (o && UUID.test(o.id || '')) filter = 'id=eq.' + o.id;
    else if (o && cleanName(o.username)) filter = 'username=eq.' + cleanName(o.username);
    else return bad('Unknown profile.');
    const rows = await authed('GET', R('/profiles?select=*&' + filter));
    return { ok: true, profile: rows && rows[0] ? cleanProfile(rows[0]) : null };
  });

  handle('profile-save', async (o) => {
    if (!sess) return bad('Sign in first.');
    o = o || {};
    const me = sess.user.id;
    const rows = await authed('GET', R('/profiles?select=*&id=eq.' + me));
    if (!rows || !rows[0]) return bad('Profile not found.');
    const cur = cleanProfile(rows[0]);
    const slot = (k) => (o[k] === undefined ? cur[k] : o[k]);
    const next = cleanProfile({
      id: me, username: cur.username,
      display_name: String(o.display_name == null ? cur.display_name : o.display_name).trim() || cur.username,
      bio: String(o.bio == null ? cur.bio : o.bio),
      avatar_path: slot('avatar_path'), banner_path: slot('banner_path'),
      accent: o.accent === undefined ? cur.accent : o.accent,
      favourites: o.favourites === undefined ? cur.favourites : o.favourites,
      stickers: o.stickers === undefined ? cur.stickers : o.stickers,
      visibility: o.visibility === undefined ? cur.visibility : o.visibility,
      discoverable: o.discoverable === undefined ? cur.discoverable : !!o.discoverable,
    });
    const patch = {
      display_name: next.display_name, bio: next.bio, avatar_path: next.avatar_path, banner_path: next.banner_path, accent: next.accent,
      favourites: next.favourites, stickers: next.stickers, visibility: next.visibility, discoverable: next.discoverable,
    };
    const saved = await authed('PATCH', R('/profiles?id=eq.' + me), { body: patch, headers: { Prefer: 'return=representation' } });
    if (!saved || !saved[0]) return bad('Could not save your profile.');
    const keep = new Set(filesOf(next));                                  // pictures you no longer use are deleted
    const gone = filesOf(cur).filter((f) => !keep.has(f));
    if (gone.length) { try { await authed('DELETE', S('/object/profiles'), { body: { prefixes: gone } }); } catch {} }
    return { ok: true, profile: cleanProfile(saved[0]) };
  });

  handle('upload', async (o) => {
    if (!sess) return bad('Sign in first.');
    const lim = LIMITS[o && o.kind];
    if (!lim) return bad('Unknown picture type.');
    let buf = Buffer.from((o && o.data) || []);
    if (!buf.length) return bad('That file is empty.');
    if (buf.length > lim[0] * 1048576) return bad('That picture is too large (max ' + lim[0] + ' MB).');
    const type = sniff(buf);
    if (!type) return bad('Use a PNG, JPG, GIF or WebP picture.');
    if (type[1] === 'png' || type[1] === 'jpg') buf = shrink(buf, '.' + type[1], lim[1]);
    const objPath = sess.user.id + '/' + o.kind + '-' + crypto.randomUUID() + '.' + type[1];
    await authed('POST', S('/object/profiles/' + objPath), { raw: buf, headers: { 'Content-Type': type[0], 'x-upsert': 'false', 'cache-control': 'max-age=31536000' } });
    return { ok: true, path: objPath };
  });

  handle('find', async (o) => {
    const q = String((o && o.q) || '').trim().slice(0, 30);
    if (q.length < 2) return { ok: true, results: [] };
    const rows = await authed('POST', R('/rpc/find_user'), { body: { q } });
    return { ok: true, results: (rows || []).map((r) => ({ ...person(r), relation: ['none', 'friend', 'sent', 'received'].includes(r.relation) ? r.relation : 'none' })) };
  });

  handle('friends', async () => {
    const rows = (await authed('POST', R('/rpc/my_friends'), { body: {} })) || [];
    const row = (r) => ({ ...person(r), requestId: Number(r.id) });
    return {
      ok: true,
      friends: rows.filter((r) => r.status === 'accepted').map(row),
      incoming: rows.filter((r) => r.status === 'pending' && r.direction === 'in').map(row),
      outgoing: rows.filter((r) => r.status === 'pending' && r.direction === 'out').map(row),
    };
  });

  handle('friend-add', async (o) => {
    const name = cleanName(o && o.username);
    if (!name) return bad('Type their exact username.');
    const r = await authed('POST', R('/rpc/send_friend_request'), { body: { target: name } });
    const msg = {
      sent: 'Friend request sent.', accepted: 'You are now friends.', already_sent: 'You already sent a request.', already_friends: 'You are already friends.',
      not_found: 'No one has that username.', self: 'That is you.', too_many: 'You have too many pending requests. Wait for some to be answered.',
    }[r];
    return msg ? { ok: r === 'sent' || r === 'accepted', result: r, message: msg, error: r === 'sent' || r === 'accepted' ? undefined : msg } : bad('Could not send the request.');
  });

  handle('friend-respond', async (o) => {
    const id = Number(o && o.id);
    if (!Number.isInteger(id) || id < 1) return bad('Unknown request.');
    if (o.accept) {
      const rows = await authed('PATCH', R('/friendships?id=eq.' + id), { body: { status: 'accepted' }, headers: { Prefer: 'return=representation' } });
      if (!rows || !rows.length) return bad('That request is no longer there.');
    } else {
      await authed('DELETE', R('/friendships?id=eq.' + id));
    }
    return { ok: true };
  });

  handle('friend-remove', async (o) => {
    const id = Number(o && o.id);
    if (!Number.isInteger(id) || id < 1) return bad('Unknown friend.');
    await authed('DELETE', R('/friendships?id=eq.' + id));
    return { ok: true };
  });

  /* ---------- sync: bookmarks, settings and open tabs (the sync_data table, your own rows only) ---------- */
  const SYNC_KINDS = ['bookmarks', 'settings', 'tabs'];
  const SYNC_ID = /^[a-z0-9]{6,24}$/;
  const SYNC_MAX = 1000000;
  const SYNC_ENUM = {
    theme: ['dark', 'light', 'custom'], style: ['solid', 'gradient'], engine: ['duckduckgo', 'google', 'bing', 'brave'],
    density: ['compact', 'normal'], motion: ['full', 'lite', 'off'], startup: ['new', 'restore'], sleep: ['0', '5', '15', '30'], live: ['0', '6', '10', '16'],
    tabW: ['narrow', 'normal', 'wide'], tabShape: ['default', 'soft', 'pill'], urlW: ['narrow', 'normal', 'wide'], urlShape: ['pill', 'soft', 'square'],
  };
  const SYNC_BOOL = ['saveTabs', 'saveHist', 'saveDl', 'adblock'];
  const SYNC_HIDE = ['adBtn', 'dlBtn', 'vpnBtn', 'acctBtn', 'penBtn', 'theme'];
  const hex6 = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const syncUrl = (u) => { const s = String(u || '').trim(); if (s.length > 1500 || !/^https?:\/\//i.test(s)) return ''; try { new URL(s); return s; } catch { return ''; } };   // kept exactly as typed so both devices agree
  const arr = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
  const stamp = (v) => num(v, 0, 4102444800000, 0);
  function cleanSync(kind, d) {                                    // everything from the server is treated as untrusted
    d = d && typeof d === 'object' ? d : {};
    if (kind === 'bookmarks') {
      return {
        items: arr(d.items, 500).map((b) => ({ u: syncUrl(b && b.u), t: String((b && b.t) || '').slice(0, 200), ts: stamp(b && b.ts) })).filter((b) => b.u),
        gone: arr(d.gone, 300).map((g) => ({ u: syncUrl(g && g.u), ts: stamp(g && g.ts) })).filter((g) => g.u),
      };
    }
    if (kind === 'settings') {
      const p = d.prefs && typeof d.prefs === 'object' ? d.prefs : {}, out = {};
      Object.keys(SYNC_ENUM).forEach((k) => { if (p[k] !== undefined && SYNC_ENUM[k].includes(String(p[k]))) out[k] = String(p[k]); });
      SYNC_BOOL.forEach((k) => { if (typeof p[k] === 'boolean') out[k] = p[k]; });
      ['color', 'color2'].forEach((k) => { if (hex6(p[k])) out[k] = p[k]; });
      if (p.accent === '' || hex6(p.accent)) out.accent = p.accent;
      if (typeof p.font === 'string' && p.font.length <= 60 && !/["'\\<>{};]/.test(p.font)) out.font = p.font;
      if (Array.isArray(p.hide)) out.hide = [...new Set(p.hide.filter((x) => SYNC_HIDE.includes(x)))];
      return { ts: stamp(d.ts), prefs: out, dock: ['top', 'bottom', 'left', 'right'].includes(d.dock) ? d.dock : 'top' };
    }
    const src = d.devices && typeof d.devices === 'object' ? d.devices : {}, devices = {};
    Object.keys(src).filter((k) => SYNC_ID.test(k)).slice(0, 10).forEach((k) => {
      const v = src[k] || {};
      devices[k] = { name: String(v.name || 'Device').slice(0, 40), ts: stamp(v.ts), tabs: arr(v.tabs, 40).map((x) => ({ u: syncUrl(x && x.u), t: String((x && x.t) || '').slice(0, 200) })).filter((x) => x.u) };
    });
    return { devices };
  }

  handle('sync-pull', async () => {
    if (!sess) return bad('Sign in first.');
    const rows = (await authed('GET', R('/sync_data?select=kind,data'))) || [];
    const out = {};
    rows.forEach((r) => { if (r && SYNC_KINDS.includes(r.kind)) out[r.kind] = { data: cleanSync(r.kind, r.data) }; });
    return { ok: true, rows: out, host: String(os.hostname() || 'This device').slice(0, 40) };
  });

  handle('sync-push', async (o) => {
    if (!sess) return bad('Sign in first.');
    o = o || {};
    const kind = o.kind;
    if (!SYNC_KINDS.includes(kind)) return bad('Unknown sync type.');
    let data;
    if (kind === 'tabs') {                                         // all devices share one row: only this device's part is changed
      const dev = String(o.device || '');
      if (!SYNC_ID.test(dev)) return bad('Unknown device.');
      const rows = await authed('GET', R('/sync_data?select=data&kind=eq.tabs'));
      const devices = cleanSync('tabs', rows && rows[0] && rows[0].data).devices;
      if (o.remove) delete devices[dev];
      else devices[dev] = { name: String(o.name || os.hostname() || 'This device').slice(0, 40), ts: Date.now(), tabs: o.tabs };
      const keep = Object.entries(devices).filter(([id, v]) => id === dev || !v.ts || Date.now() - v.ts < 60 * 864e5).sort((a, b) => b[1].ts - a[1].ts).slice(0, 10);
      data = cleanSync('tabs', { devices: Object.fromEntries(keep) });
    } else data = cleanSync(kind, o.data);
    if (JSON.stringify(data).length > SYNC_MAX) return bad('That is too much data to sync.');
    await authed('POST', R('/sync_data?on_conflict=user_id,kind'), { body: { user_id: sess.user.id, kind, data }, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' } });
    return { ok: true };
  });

  handle('counts', async () => {
    if (!sess) return { ok: true, signedIn: false, pending: 0 };
    const n = await authed('POST', R('/rpc/pending_count'), { body: {} });
    return { ok: true, signedIn: true, pending: Number(n) || 0 };
  });

  handle('delete', async () => {
    if (!sess) return bad('Sign in first.');
    const me = sess.user.id;
    try {
      const list = await authed('POST', S('/object/list/profiles'), { body: { prefix: me, limit: 100, offset: 0 } });
      const names = (list || []).map((f) => me + '/' + f.name);
      if (names.length) await authed('DELETE', S('/object/profiles'), { body: { prefixes: names } });
    } catch {}
    await authed('POST', R('/rpc/delete_my_account'), { body: {} });
    clear();
    return { ok: true };
  });
}

module.exports = { setup };
