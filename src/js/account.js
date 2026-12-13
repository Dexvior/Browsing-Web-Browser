/*
 * Browsing account screens (internal.html?type=account).
 * Everything that touches the network goes through window.browsingAccount (see account.js in the app folder).
 * All text from other people is put on the page with textContent, never as HTML.
 *
 * Sections, in order:
 *   - helpers
 *   - profile card (shared by the editor preview and friends' profiles)
 *   - sign in / create account / reset password
 *   - profile editor
 *   - friends
 *   - account tab, page shell and start-up
 */
(() => {
  'use strict';
  const api = window.browsingAccount;
  const root = document.getElementById('root');

  /* ---------- helpers ---------- */
  const PATH_RX = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,80}$/;
  const SHAPES = [['none', 'Original'], ['rounded', 'Rounded'], ['circle', 'Circle'], ['square', 'Square'], ['triangle', 'Triangle'], ['diamond', 'Diamond'], ['hexagon', 'Hexagon'], ['star', 'Star'], ['heart', 'Heart']];
  const CROP = new Set(['circle', 'square', 'triangle', 'diamond', 'hexagon', 'star', 'heart']);
  const LIMIT_MB = { avatar: 2, banner: 6, sticker: 1.5 };
  const X_ICON = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const uid = () => Math.random().toString(36).slice(2, 10);
  const safeUrl = (u) => { try { const x = new URL(String(u || '').trim()); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch { return ''; } };
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  const withScheme = (v) => { v = String(v || '').trim(); return v && !/^[a-z][a-z0-9+.-]*:/i.test(v) ? 'https://' + v : v; };

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled') e[k] = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach((c) => { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c)); });
    return e;
  }

  // the heart cut-out used for sticker shapes
  document.body.insertAdjacentHTML('beforeend', '<svg width="0" height="0" style="position:absolute;width:0;height:0" aria-hidden="true" focusable="false"><clipPath id="pclip-heart" clipPathUnits="objectBoundingBox"><path style="fill:#000;stroke:none" d="M0.5,0.95 C0.1,0.62 0.02,0.4 0.02,0.28 C0.02,0.12 0.14,0.03 0.27,0.03 C0.37,0.03 0.45,0.09 0.5,0.18 C0.55,0.09 0.63,0.03 0.73,0.03 C0.86,0.03 0.98,0.12 0.98,0.28 C0.98,0.4 0.9,0.62 0.5,0.95 Z"/></clipPath></svg>');

  let toastEl = null, toastT = 0;
  function toast(msg, err) {
    toastEl && toastEl.remove();
    toastEl = el('div', { class: 'a-toast' + (err ? ' err' : ''), role: 'status', text: msg });
    document.body.appendChild(toastEl);
    clearTimeout(toastT); toastT = setTimeout(() => toastEl && toastEl.remove(), err ? 5000 : 2600);
  }
  async function run(promise, okMsg) {                       // every call answers { ok, ... } and never throws
    let r;
    try { r = await promise; } catch { r = null; }
    if (!r || !r.ok) { toast((r && r.error) || 'Something went wrong. Try again.', true); return null; }
    if (okMsg) toast(okMsg);
    return r;
  }
  function pickFile(accept, multiple) {
    return new Promise((resolve) => { const i = el('input', { type: 'file', accept, multiple: multiple || null }); i.onchange = () => resolve([...i.files]); i.click(); });
  }
  // read a chosen picture; it is only uploaded when you press Save
  async function readPicture(file, kind) {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { toast('Use a PNG, JPG, GIF or WebP picture.', true); return null; }
    if (file.size > LIMIT_MB[kind] * 1048576) { toast('That picture is too large (max ' + LIMIT_MB[kind] + ' MB).', true); return null; }
    const data = await file.arrayBuffer();
    return { id: uid(), pend: { name: file.name, data, url: URL.createObjectURL(new Blob([data], { type: file.type })) } };
  }

  const S = { configured: false, signedIn: false, user: null, base: '', tab: 'profile', me: null, draft: null, baseSig: '', friends: null, viewing: null, auth: { mode: 'signin', email: '' }, results: [], query: '' };
  const imgUrl = (p) => (S.base && PATH_RX.test(p || '') ? S.base + p : '');
  const slotUrl = (x) => (!x ? '' : x.pend ? x.pend.url : imgUrl(x.path));
  const ref = (x) => (x ? (x.pend ? 'p:' + x.id : x.path) : null);

  function avatarEl(url, name, size) {
    const a = el('span', { class: 'ava', style: size ? '--s:' + size + 'px' : null });
    if (url) a.append(el('img', { src: url, alt: '', draggable: 'false' }));
    else a.textContent = (String(name || '?').trim().charAt(0) || '?').toUpperCase();
    return a;
  }

  /* ---------- profile card ---------- */
  function makeCard() {
    const bimg = el('img', { alt: '', draggable: 'false' });
    const banner = el('div', { class: 'pc-banner empty' });
    const ava = el('div', { class: 'pc-ava' });
    const name = el('div', { class: 'pc-name' }), user = el('div', { class: 'pc-user' }), bio = el('p', { class: 'pc-bio' }), favs = el('div', { class: 'pc-favs' });
    const layer = el('div', { class: 'pc-stk' });
    const card = el('div', { class: 'pcard' }, banner, el('div', { class: 'pc-body' }, ava, name, user, bio, favs), layer);
    const nodes = new Map();
    let opts = {}, lastAva = null;

    function makeSticker(id) {
      const img = el('img', { alt: '', draggable: 'false' });
      const node = { el: el('div', { class: 'pstk' }, el('div', { class: 'pi' }, img)), img, s: null };
      node.el.addEventListener('pointerdown', (e) => {
        if (!opts.editable || e.button !== 0) return;
        e.preventDefault();
        opts.onSelect && opts.onSelect(id);
        const box = layer.getBoundingClientRect(), x0 = node.s.x, y0 = node.s.y, px = e.clientX, py = e.clientY;
        let pos = null;
        node.el.setPointerCapture(e.pointerId); node.el.classList.add('lift');
        const move = (ev) => {
          pos = { x: clamp(x0 + ((ev.clientX - px) / box.width) * 100, 0, 100), y: clamp(y0 + ((ev.clientY - py) / box.height) * 100, 0, 100) };
          node.el.style.left = pos.x + '%'; node.el.style.top = pos.y + '%';
        };
        const up = () => {
          node.el.removeEventListener('pointermove', move); node.el.removeEventListener('pointerup', up); node.el.removeEventListener('pointercancel', up);
          node.el.classList.remove('lift');
          if (pos && opts.onMove) opts.onMove(id, pos.x, pos.y);
        };
        node.el.addEventListener('pointermove', move); node.el.addEventListener('pointerup', up); node.el.addEventListener('pointercancel', up);
      });
      return node;
    }

    function update(vm, o) {
      opts = o || {};
      card.classList.toggle('edit', !!opts.editable);
      card.style.setProperty('--accent', vm.accent || 'var(--fg)');
      if (vm.bannerUrl) { if (bimg.getAttribute('src') !== vm.bannerUrl) bimg.src = vm.bannerUrl; if (!bimg.isConnected) banner.append(bimg); } else bimg.remove();
      banner.classList.toggle('empty', !vm.bannerUrl);
      const key = (vm.avatarUrl || '') + '|' + (vm.display_name || vm.username || '');
      if (key !== lastAva) { lastAva = key; ava.replaceChildren(avatarEl(vm.avatarUrl, vm.display_name || vm.username)); }
      name.textContent = vm.display_name || vm.username || '';
      user.textContent = vm.username ? '@' + vm.username : '';
      bio.textContent = vm.bio || ''; bio.hidden = !vm.bio;
      favs.replaceChildren(...vm.favourites.map((f) => el('a', { class: 'pc-fav', href: f.url, target: '_blank', rel: 'noopener noreferrer', title: f.url, text: f.title || hostOf(f.url) })));
      favs.hidden = !vm.favourites.length;
      const seen = new Set();
      vm.stickers.forEach((s, i) => {
        seen.add(s.id);
        let n = nodes.get(s.id);
        if (!n) { n = makeSticker(s.id); nodes.set(s.id, n); layer.append(n.el); }
        n.s = s;
        if (n.img.getAttribute('src') !== s.url) n.img.src = s.url;
        n.el.dataset.shape = s.shape || 'none';
        n.el.classList.toggle('crop', CROP.has(s.shape));
        n.el.classList.toggle('sel', !!opts.editable && opts.selected === s.id);
        const st = n.el.style;
        st.left = s.x + '%'; st.top = s.y + '%'; st.width = s.w + 'cqw'; st.zIndex = i;
        st.transform = 'translate(-50%, -50%) rotate(' + s.r + 'deg)';
      });
      nodes.forEach((n, id) => { if (!seen.has(id)) { n.el.remove(); nodes.delete(id); } });
    }
    return { el: card, update };
  }
  const vmOfProfile = (p) => ({
    display_name: p.display_name, username: p.username, bio: p.bio, accent: p.accent,
    avatarUrl: imgUrl(p.avatar_path), bannerUrl: imgUrl(p.banner_path),
    favourites: p.favourites.map((f) => ({ title: f.title, url: safeUrl(f.url) })).filter((f) => f.url),
    stickers: p.stickers.map((s, i) => ({ id: 's' + i, url: imgUrl(s.path), x: s.x, y: s.y, w: s.w, r: s.r, shape: s.shape })).filter((s) => s.url),
  });

  /* ---------- sign in / create account / reset password ---------- */
  async function afterSignIn() {
    const st = await api.state();
    S.signedIn = !!(st && st.signedIn); S.user = st && st.user; S.base = (st && st.base) || '';
    if (S.signedIn) { await loadMe(); loadFriends(); }
    render();
  }
  function field(label, props) { const input = el('input', props); return [el('label', { class: 'fld' }, el('span', { text: label }), input), input]; }

  function renderAuth() {
    const m = S.auth.mode, go = (mode) => { S.auth.mode = mode; render(); };
    let title, sub, body;
    const form = (fields, submitText, onSubmit, extra) => {
      const btn = el('button', { class: 'btn solid', type: 'submit', text: submitText });
      const f = el('form', { novalidate: true, onsubmit: async (e) => { e.preventDefault(); btn.disabled = true; try { await onSubmit(); } finally { btn.disabled = false; } } }, ...fields.map((x) => x[0]), btn, extra);
      return f;
    };
    if (m === 'signup') {
      title = 'Create your account'; sub = 'Optional. Browsing works the same without one.';
      const [e1, email] = field('Email', { type: 'email', autocomplete: 'email', value: S.auth.email });
      const [e2, uname] = field('Username', { type: 'text', autocomplete: 'username', maxlength: '20', placeholder: 'letters, numbers, _' });
      const [e3, pass] = field('Password', { type: 'password', autocomplete: 'new-password', placeholder: '8 or more characters' });
      body = form([[e1], [e2], [e3]], 'Create account', async () => {
        S.auth.email = email.value.trim();
        const r = await run(api.signUp({ email: email.value, username: uname.value, password: pass.value }));
        if (!r) return;
        if (r.signedIn) return afterSignIn();
        S.auth.email = r.email; go('code');
      }, el('div', { class: 'a-links' }, el('button', { type: 'button', text: 'I already have an account', onclick: () => go('signin') })));
    } else if (m === 'code') {
      title = 'Check your email'; sub = 'We sent a message to ' + S.auth.email + '. If it contains a code, type it below.';
      const [e1, code] = field('Code', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '10' });
      body = form([[e1]], 'Confirm', async () => { if (await run(api.confirm({ email: S.auth.email, code: code.value }))) return afterSignIn(); },
        el('div', { class: 'a-links' }, el('button', { type: 'button', text: 'I opened the link in the email: go to Sign in', onclick: () => go('signin') })));
      body.append(el('p', { class: 'hint', text: 'Got a link instead of a code? Open it. A "page unavailable" screen afterwards is normal and your email is still confirmed. Then come back here and sign in.' }));
    } else if (m === 'recover') {
      title = 'Reset your password'; sub = 'We will email you a code.';
      const [e1, email] = field('Email', { type: 'email', autocomplete: 'email', value: S.auth.email });
      body = form([[e1]], 'Send code', async () => { S.auth.email = email.value.trim(); if (await run(api.recover({ email: email.value }), 'Code sent.')) go('reset'); },
        el('div', { class: 'a-links' }, el('button', { type: 'button', text: 'Back', onclick: () => go('signin') })));
    } else if (m === 'reset') {
      title = 'Choose a new password'; sub = 'Enter the code from the email and a new password.';
      const [e1, code] = field('Code', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '10' });
      const [e2, pass] = field('New password', { type: 'password', autocomplete: 'new-password', placeholder: '8 or more characters' });
      body = form([[e1], [e2]], 'Save password', async () => { if (await run(api.recoverFinish({ email: S.auth.email, code: code.value, password: pass.value }), 'Password changed.')) return afterSignIn(); },
        el('div', { class: 'a-links' }, el('button', { type: 'button', text: 'Back', onclick: () => go('signin') })));
    } else {
      title = 'Sign in'; sub = 'Use your Browsing account for your profile and friends.';
      const [e1, email] = field('Email', { type: 'email', autocomplete: 'email', value: S.auth.email });
      const [e2, pass] = field('Password', { type: 'password', autocomplete: 'current-password' });
      body = form([[e1], [e2]], 'Sign in', async () => { S.auth.email = email.value.trim(); if (await run(api.signIn({ email: email.value, password: pass.value }))) return afterSignIn(); },
        el('div', { class: 'a-links' }, el('button', { type: 'button', text: 'Create an account', onclick: () => go('signup') }), el('button', { type: 'button', text: 'Forgot password?', onclick: () => go('recover') })));
    }
    root.replaceChildren(el('div', { class: 'a-auth' }, el('h2', { text: title }), el('p', { class: 'muted', text: sub }), body));
    const first = root.querySelector('input'); if (first) first.focus();
  }

  /* ---------- profile editor ---------- */
  async function loadMe() {
    const r = await run(api.profileGet({ me: true }));
    if (!r || !r.profile) return;
    S.me = r.profile; S.draft = toDraft(r.profile); S.baseSig = sigOf(S.draft);
  }
  const toDraft = (p) => ({
    display_name: p.display_name, bio: p.bio, accent: p.accent, visibility: p.visibility, discoverable: p.discoverable,
    favourites: p.favourites.map((f) => ({ ...f })),
    avatar: p.avatar_path ? { id: uid(), path: p.avatar_path } : null,
    banner: p.banner_path ? { id: uid(), path: p.banner_path } : null,
    stickers: p.stickers.map((s) => ({ ...s, id: uid() })),
  });
  const sigOf = (d) => JSON.stringify([d.display_name, d.bio, d.accent, d.visibility, d.discoverable, d.favourites, ref(d.avatar), ref(d.banner), d.stickers.map((s) => [ref(s), s.x, s.y, s.w, s.r, s.shape])]);
  const dirty = () => !!S.draft && sigOf(S.draft) !== S.baseSig;
  function freePending(d) { [d.avatar, d.banner, ...d.stickers].forEach((x) => { if (x && x.pend) URL.revokeObjectURL(x.pend.url); }); }

  function renderProfile() {
    const D = S.draft;
    if (!D) return el('div', { class: 'empty-note', text: 'Could not load your profile.' }, ' ', el('button', { class: 'linkbtn', text: 'Try again', onclick: async () => { await loadMe(); render(); } }));
    let selId = null;
    const card = makeCard();
    const bar = el('div', { class: 'savebar', hidden: true });
    const stkPanel = el('div', { class: 'stkpanel', hidden: true });
    const vm = () => ({
      display_name: D.display_name, username: S.me.username, bio: D.bio, accent: D.accent, avatarUrl: slotUrl(D.avatar), bannerUrl: slotUrl(D.banner),
      favourites: D.favourites.map((f) => ({ title: f.title, url: safeUrl(f.url) })).filter((f) => f.url),
      stickers: D.stickers.map((s) => ({ id: s.id, url: slotUrl(s), x: s.x, y: s.y, w: s.w, r: s.r, shape: s.shape })),
    });
    const cardOpts = { editable: true, get selected() { return selId; }, onSelect(id) { if (selId !== id) { selId = id; drawStickerPanel(); } changed(); }, onMove(id, x, y) { const s = D.stickers.find((t) => t.id === id); if (s) { s.x = x; s.y = y; changed(); } } };
    function changed() {
      card.update(vm(), cardOpts);
      bar.hidden = !dirty();
    }

    // save bar
    const saveBtn = el('button', { class: 'btn solid sm', text: 'Save changes' });
    const discardBtn = el('button', { class: 'btn sm', text: 'Discard', onclick: () => { freePending(D); S.draft = toDraft(S.me); S.baseSig = sigOf(S.draft); render(); } });
    bar.append(el('span', { text: 'You have unsaved changes' }), discardBtn, saveBtn);
    saveBtn.onclick = async () => {
      saveBtn.disabled = discardBtn.disabled = true;
      try {
        for (const [slot, kind] of [[D.avatar, 'avatar'], [D.banner, 'banner'], ...D.stickers.map((s) => [s, 'sticker'])]) {
          if (slot && slot.pend) {
            const r = await run(api.upload({ kind, name: slot.pend.name, data: slot.pend.data }));
            if (!r) return;
            URL.revokeObjectURL(slot.pend.url); delete slot.pend; slot.path = r.path;
          }
        }
        const r = await run(api.profileSave({
          display_name: D.display_name, bio: D.bio, accent: D.accent, visibility: D.visibility, discoverable: D.discoverable,
          favourites: D.favourites.map((f) => ({ title: f.title, url: safeUrl(f.url) })).filter((f) => f.url),
          avatar_path: D.avatar ? D.avatar.path : null, banner_path: D.banner ? D.banner.path : null,
          stickers: D.stickers.map((s) => ({ path: s.path, x: s.x, y: s.y, w: s.w, r: s.r, shape: s.shape })),
        }), 'Profile saved.');
        if (r) { S.me = r.profile; S.draft = toDraft(r.profile); S.baseSig = sigOf(S.draft); render(); }
      } finally { saveBtn.disabled = discardBtn.disabled = false; changed(); }
    };

    // pictures
    const pic = (label, kind, getSlot, setSlot, accept, hint) => {
      const rm = el('button', { class: 'btn sm', text: 'Remove', onclick: () => { const old = getSlot(); if (old && old.pend) URL.revokeObjectURL(old.pend.url); setSlot(null); rm.hidden = true; changed(); } });
      rm.hidden = !getSlot();
      const choose = el('button', { class: 'btn sm', text: 'Choose picture', onclick: async () => {
        const [f] = await pickFile(accept); if (!f) return;
        const slot = await readPicture(f, kind); if (!slot) return;
        const old = getSlot(); if (old && old.pend) URL.revokeObjectURL(old.pend.url);
        setSlot(slot); rm.hidden = false; changed();
      } });
      return el('div', { class: 'fld' }, el('span', { text: label }), el('div', { class: 'btns' }, choose, rm), el('div', { class: 'hint', text: hint }));
    };
    const pics = el('div', { class: 'a-card' },
      el('h2', { text: 'Pictures' }),
      el('div', { class: 'fld', style: 'margin-top:12px;gap:16px' },
        pic('Profile picture', 'avatar', () => D.avatar, (v) => { D.avatar = v; }, 'image/png,image/jpeg,image/gif,image/webp', 'PNG, JPG, GIF or WebP, up to 2 MB.'),
        pic('Banner (GIFs move!)', 'banner', () => D.banner, (v) => { D.banner = v; }, 'image/png,image/jpeg,image/gif,image/webp', 'Wide pictures work best (3 to 1). Up to 6 MB.')));

    // about you
    const nameIn = el('input', { type: 'text', maxlength: '40', value: D.display_name, oninput: () => { D.display_name = nameIn.value; changed(); } });
    const counter = el('div', { class: 'hint count', text: D.bio.length + ' / 300' });
    const bioIn = el('textarea', { maxlength: '300', oninput: () => { D.bio = bioIn.value; counter.textContent = D.bio.length + ' / 300'; changed(); } }); bioIn.value = D.bio;
    const accentIn = el('input', { type: 'color', value: D.accent || '#888888', oninput: () => { D.accent = accentIn.value; changed(); } });
    const about = el('div', { class: 'a-card' }, el('h2', { text: 'About you' }),
      el('div', { class: 'fld', style: 'margin-top:12px;gap:14px' },
        el('label', { class: 'fld' }, el('span', { text: 'Display name' }), nameIn),
        el('label', { class: 'fld' }, el('span', { text: 'Bio' }), bioIn, counter),
        el('div', { class: 'line' }, el('span', { class: 'muted', text: 'Accent colour' }), el('div', { class: 'btns' }, accentIn, el('button', { class: 'btn sm', text: 'Reset', onclick: () => { D.accent = null; accentIn.value = '#888888'; changed(); } })))));

    // favourite websites
    const favList = el('div', { style: 'margin-top:12px' });
    const addFav = el('button', { class: 'btn sm', text: 'Add a website', onclick: () => { if (D.favourites.length < 12) { D.favourites.push({ title: '', url: '' }); drawFavs(); changed(); } } });
    function drawFavs() {
      favList.replaceChildren(...D.favourites.map((f, i) => {
        const t = el('input', { type: 'text', maxlength: '40', placeholder: 'Name', value: f.title, oninput: () => { f.title = t.value; changed(); } });
        const u = el('input', { type: 'url', placeholder: 'example.com', value: f.url, oninput: () => { f.url = u.value; u.classList.toggle('bad', !!u.value && !safeUrl(withScheme(u.value))); changed(); },
          onchange: () => { f.url = withScheme(u.value); u.value = f.url; u.classList.toggle('bad', !!f.url && !safeUrl(f.url)); changed(); } });
        const rm = el('button', { class: 'iconbtn', 'aria-label': 'Remove website', onclick: () => { D.favourites.splice(i, 1); drawFavs(); changed(); } }); rm.innerHTML = X_ICON;
        return el('div', { class: 'favrow' }, t, u, rm);
      }));
      addFav.disabled = D.favourites.length >= 12;
    }
    drawFavs();
    const favs = el('div', { class: 'a-card' }, el('h2', { text: 'Favourite websites' }), el('p', { class: 'muted', text: 'Shown as buttons on your profile (up to 12).' }), favList, addFav);

    // stickers
    const addStk = el('button', { class: 'btn sm', text: 'Add stickers', onclick: async () => {
      const files = await pickFile('image/png,image/jpeg,image/gif,image/webp', true);
      for (const f of files) {
        if (D.stickers.length >= 12) { toast('You can have up to 12 stickers.', true); break; }
        const slot = await readPicture(f, 'sticker'); if (!slot) continue;
        Object.assign(slot, { x: 20 + ((D.stickers.length * 17) % 60), y: 55 + ((D.stickers.length * 9) % 30), w: 18, r: 0, shape: 'none' });
        D.stickers.push(slot); selId = slot.id;
      }
      drawStickerPanel(); changed();
    } });
    function drawStickerPanel() {
      addStk.disabled = D.stickers.length >= 12;
      const s = D.stickers.find((t) => t.id === selId);
      stkPanel.hidden = !s;
      if (!s) { stkPanel.replaceChildren(); return; }
      const size = el('input', { type: 'range', min: '4', max: '60', value: String(s.w), oninput: () => { s.w = +size.value; changed(); } });
      const rot = el('input', { type: 'range', min: '-180', max: '180', value: String(s.r), oninput: () => { s.r = +rot.value; changed(); } });
      const shape = el('select', { onchange: () => { s.shape = shape.value; changed(); } }, SHAPES.map(([k, n]) => el('option', { value: k, text: n })));
      shape.value = s.shape;
      stkPanel.replaceChildren(
        el('label', { class: 'fld' }, el('span', { text: 'Size' }), size), el('label', { class: 'fld' }, el('span', { text: 'Rotation' }), rot),
        el('label', { class: 'fld' }, el('span', { text: 'Shape' }), shape),
        el('div', { class: 'btns' }, el('button', { class: 'btn sm danger', text: 'Delete sticker', onclick: () => { if (s.pend) URL.revokeObjectURL(s.pend.url); D.stickers = D.stickers.filter((t) => t !== s); selId = null; drawStickerPanel(); changed(); } }), el('button', { class: 'btn sm', text: 'Done', onclick: () => { selId = null; drawStickerPanel(); changed(); } })));
    }
    const stks = el('div', { class: 'a-card' }, el('h2', { text: 'Stickers' }), el('p', { class: 'muted', text: 'Add pictures, then drag them around your card on the right. Click one to resize, rotate or cut it into a shape.' }),
      el('div', { style: 'margin-top:12px' }, addStk), stkPanel);
    drawStickerPanel();

    // privacy
    const vis = el('select', { onchange: () => { D.visibility = vis.value; changed(); } },
      el('option', { value: 'public', text: 'Everyone signed in to Browsing' }), el('option', { value: 'friends', text: 'Friends only' }), el('option', { value: 'private', text: 'Only me' }));
    vis.value = D.visibility;
    const disc = el('input', { type: 'checkbox', checked: D.discoverable, onchange: () => { D.discoverable = disc.checked; changed(); } });
    const priv = el('div', { class: 'a-card' }, el('h2', { text: 'Privacy' }),
      el('div', { class: 'fld', style: 'margin-top:12px;gap:14px' },
        el('label', { class: 'fld' }, el('span', { text: 'Who can see your profile' }), vis),
        el('label', { class: 'chk' }, disc, 'Let people find me by searching my username')));

    changed();
    return el('div', { class: 'a-grid' }, el('div', {}, pics, about, favs, stks, priv), el('div', { class: 'sticky' }, card.el, el('p', { class: 'hint', text: 'This is how your profile looks to people who can see it.' })), bar);
  }

  /* ---------- friends ---------- */
  async function loadFriends() {
    const r = await api.friends();
    if (r && r.ok) { S.friends = r; paintBadge(); if (S.tab === 'friends' && !document.querySelector('.a-auth')) refreshFriendLists(); }
  }
  const pending = () => (S.friends ? S.friends.incoming.length : 0);
  function paintBadge() {
    const b = document.getElementById('navBadge');
    if (b) { b.textContent = pending(); b.hidden = !pending(); }
  }
  async function openProfile(arg) {
    const r = await run(api.profileGet(arg));
    if (!r) return;
    if (!r.profile) { toast('That profile is private.', true); return; }
    S.viewing = { profile: r.profile }; S.tab = 'user'; render();
  }
  const personRow = (p, ...actions) => el('div', { class: 'prow' + (p.clickable ? ' click' : ''), onclick: p.clickable ? () => openProfile({ id: p.id }) : null },
    avatarEl(imgUrl(p.avatar_path), p.display_name || p.username), el('div', { class: 'who' }, el('b', { text: p.display_name || p.username }), el('span', { text: '@' + p.username })),
    el('div', { class: 'btns', onclick: (e) => e.stopPropagation() }, actions));
  const act = (text, fn, cls) => el('button', { class: 'btn sm ' + (cls || ''), text, onclick: async (e) => { e.currentTarget.disabled = true; await fn(); } });

  let friendsBox = null;
  function refreshFriendLists() {
    if (!friendsBox) return;
    const F = S.friends || { friends: [], incoming: [], outgoing: [] };
    const list = (arr, empty, mk) => (arr.length ? el('div', { class: 'plist' }, arr.map(mk)) : el('div', { class: 'empty-note', text: empty }));
    friendsBox.replaceChildren(
      ...(F.incoming.length ? [el('h3', { text: 'Friend requests' }), list(F.incoming, '', (p) => personRow(p,
        act('Accept', async () => { if (await run(api.friendRespond({ id: p.requestId, accept: true }), 'You are now friends.')) await loadFriends(); else loadFriends(); }, 'solid'),
        act('Decline', async () => { await run(api.friendRespond({ id: p.requestId, accept: false })); await loadFriends(); })))] : []),
      el('h3', { text: 'Your friends (' + F.friends.length + ')' }),
      list(F.friends, 'No friends yet. Search for a username above to send a request.', (p) => personRow({ ...p, clickable: true },
        act('Remove', async () => { if (confirm('Remove ' + (p.display_name || p.username) + ' from your friends?')) { await run(api.friendRemove({ id: p.requestId })); await loadFriends(); } else loadFriends(); }))),
      ...(F.outgoing.length ? [el('h3', { text: 'Sent requests' }), list(F.outgoing, '', (p) => personRow(p, act('Cancel', async () => { await run(api.friendRespond({ id: p.requestId, accept: false })); await loadFriends(); })))] : []));
    paintBadge();
  }

  function renderFriends() {
    let timer = 0;
    const results = el('div', { class: 'plist' });
    const input = el('input', { type: 'text', placeholder: 'Search by username', maxlength: '30', autocomplete: 'off', value: S.query });
    const drawResults = () => {
      const q = S.query.trim();
      results.replaceChildren(...(S.results.length ? S.results.map((p) => personRow(p,
        el('button', { class: 'btn sm', text: 'View', onclick: () => openProfile({ id: p.id }) }),
        p.relation === 'friend' ? el('span', { class: 'hint', text: 'Friends' })
          : p.relation === 'sent' ? el('span', { class: 'hint', text: 'Request sent' })
            : act(p.relation === 'received' ? 'Accept' : 'Add friend', async () => { const r = await run(api.friendAdd({ username: p.username }), 'Done.'); await search(); await loadFriends(); }, 'solid')))
        : q.length >= 2 ? [el('div', { class: 'empty-note', text: 'No one found. People can hide from search, so you can also type an exact username and press Enter.' })] : []));
    };
    const search = async () => {
      const q = S.query.trim();
      if (q.length < 2) { S.results = []; drawResults(); return; }
      const r = await api.find({ q });
      if (S.query.trim() === q) { S.results = r && r.ok ? r.results : []; drawResults(); }
    };
    input.oninput = () => { S.query = input.value; clearTimeout(timer); timer = setTimeout(search, 300); };
    input.onkeydown = async (e) => {
      if (e.key !== 'Enter') return;
      const name = input.value.trim().toLowerCase();
      if (!/^[a-z0-9_]{3,20}$/.test(name)) return;
      clearTimeout(timer);
      const r = await api.friendAdd({ username: name });
      toast(r && (r.message || r.error) || 'Could not send the request.', !(r && r.ok));
      await search(); await loadFriends();
    };
    friendsBox = el('div');
    refreshFriendLists();
    if (!S.friends) loadFriends();
    drawResults();
    return el('div', { class: 'a-card' }, el('h2', { text: 'Add a friend' }), el('p', { class: 'muted', text: 'Type a username. They get a request and you become friends when they accept.' }),
      el('div', { style: 'margin-top:12px' }, input), results, friendsBox);
  }

  function renderUser() {
    const p = S.viewing && S.viewing.profile;
    if (!p) { S.tab = 'friends'; return renderFriends(); }
    const card = makeCard();
    card.update(vmOfProfile(p), { editable: false });
    const mine = S.me && p.id === S.me.id;
    const rel = S.friends && S.friends.friends.find((f) => f.id === p.id);
    return el('div', { style: 'max-width:560px;margin:0 auto' },
      el('button', { class: 'btn sm back', text: 'Back', onclick: () => { S.tab = mine ? 'profile' : 'friends'; render(); } }), card.el,
      !mine && rel ? el('div', { class: 'btns', style: 'margin-top:14px' }, act('Remove friend', async () => { if (confirm('Remove ' + (p.display_name || p.username) + ' from your friends?')) { await run(api.friendRemove({ id: rel.requestId })); await loadFriends(); S.tab = 'friends'; render(); } })) : null);
  }

  /* ---------- account tab, page shell and start-up ---------- */
  function renderAccount() {
    const typed = el('input', { type: 'text', placeholder: 'Type your username (' + S.me.username + ') to confirm', autocomplete: 'off' });
    const del = el('button', { class: 'btn sm danger', text: 'Delete my account forever', disabled: true, onclick: async () => {
      if (await run(api.deleteAccount(), 'Your account was deleted.')) { S.signedIn = false; S.me = S.draft = S.friends = null; S.auth.mode = 'signin'; render(); }
    } });
    typed.oninput = () => { del.disabled = typed.value.trim().toLowerCase() !== S.me.username; };
    return el('div', { style: 'max-width:560px' },
      el('div', { class: 'a-card' }, el('h2', { text: 'Account' }), el('p', { class: 'muted', text: 'Signed in as ' + (S.user ? S.user.email : '') + (S.me ? ' (@' + S.me.username + ')' : '') }),
        el('div', { class: 'btns', style: 'margin-top:14px' }, el('button', { class: 'btn sm', text: 'Sign out', onclick: async () => { await api.signOut(); S.signedIn = false; S.me = S.draft = S.friends = null; S.auth.mode = 'signin'; render(); } }))),
      el('div', { class: 'a-card' }, el('h2', { text: 'Delete account' }), el('p', { class: 'muted', text: 'Removes your profile, pictures and friend links for good.' }), el('div', { class: 'fld', style: 'margin-top:14px;gap:10px' }, typed, el('div', { class: 'btns' }, del))));
  }

  function renderShell() {
    const tab = (id, label, extra) => el('button', { class: S.tab === id || (id === 'friends' && S.tab === 'user' && !(S.viewing && S.viewing.profile.id === (S.me && S.me.id))) ? 'on' : '', text: label, onclick: () => {
      if (S.tab === 'profile' && dirty() && !confirm('Leave without saving your profile changes?')) return;
      if (S.tab === 'profile' && S.draft) { freePending(S.draft); S.draft = toDraft(S.me); S.baseSig = sigOf(S.draft); }
      S.tab = id; render();
    } }, extra);
    const badge = el('span', { class: 'dot', id: 'navBadge', hidden: !pending(), text: pending() });
    const top = el('div', { class: 'a-top' }, el('div', { class: 'a-brand' }, avatarEl(S.me ? imgUrl(S.me.avatar_path) : '', S.me && (S.me.display_name || S.me.username), 34), 'Browsing account'),
      el('nav', { class: 'a-nav' }, tab('profile', 'Profile'), tab('friends', 'Friends', badge), tab('account', 'Account')));
    friendsBox = null;
    const view = S.tab === 'friends' ? renderFriends() : S.tab === 'user' ? renderUser() : S.tab === 'account' ? renderAccount() : renderProfile();
    root.replaceChildren(top, view);
  }

  function render() {
    if (!api) { root.replaceChildren(el('div', { class: 'a-auth' }, el('h2', { text: 'Not available' }), el('p', { class: 'muted', text: 'The account screens only work inside the Browsing app.' }))); return; }
    if (!S.configured) {
      root.replaceChildren(el('div', { class: 'a-auth' }, el('h2', { text: 'Accounts are not set up yet' }),
        el('p', { class: 'muted', text: 'Add your Supabase project URL and public key to supabase.json, then build the app again. SUPABASE-SETUP.md in the project folder explains each step.' })));
      return;
    }
    if (!S.signedIn) { renderAuth(); return; }
    renderShell();
  }

  async function start() {
    root.replaceChildren(el('p', { class: 'muted', text: 'Loading...' }));
    if (!api) return render();
    const st = await api.state();
    S.configured = !!(st && st.configured); S.signedIn = !!(st && st.signedIn); S.user = st && st.user; S.base = (st && st.base) || '';
    if (S.signedIn) {
      await loadMe();
      if (!S.me) {                                   // the saved session no longer works
        const again = await api.state();
        if (!again || !again.signedIn) S.signedIn = false;
      }
      loadFriends();
    }
    render();
    setInterval(() => { if (S.signedIn && !document.hidden) loadFriends(); }, 45000);
  }
  start();
})();
