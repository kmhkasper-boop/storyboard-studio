/* Storyboard Studio – app. Plain JS, no build step. */
(function () {
  'use strict';
  const S = window.SB;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) e.style.setProperty(sk, sv); else e.style[sk] = sv; } }
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(e.dataset, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
    return e;
  }

  const IMG_EXT = /\.(jpe?g|png|webp|gif|avif|bmp)$/i;
  const VID_EXT = /\.(mp4|m4v|mov|webm)$/i;
  const AUD_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|flac)$/i;
  const SB_FILE = /(^|\/)([^/]*\.storyboard\.json|storyboard\.json)$/i;
  const LS_AUTOSAVE = 'sbs.autosave.v1';
  const LS_PREFS = 'sbs.prefs.v1';
  const HAS_FSA = typeof window.showDirectoryPicker === 'function';

  // ---------- state ----------
  let doc = null;
  let selected = null;
  let view = 'board';
  let undoStack = [], redoStack = [], lastKey = null, lastKeyTime = 0;
  let dirty = false;
  const APP_VERSION = 'v5.7.2';
  let prefs = Object.assign({ name: 'Lucas', autosave: true, zoom: 240, showText: true, cardClips: 'hover', driveEmbed: false }, safeJson(localStorage.getItem(LS_PREFS)) || {});
  const local = { kind: null, root: null, name: '', files: new Map(), lower: new Map(), base: '', jsonPath: '', jsonHandle: null, jsonMtime: 0, jsonRev: undefined, jsonText: undefined, jsonName: '', single: false };
  let remoteBase = null; // URL the doc was fetched from (media paths resolve relative to it)
  const urlCache = new Map();
  const sortables = [];

  function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }
  function savePrefs() { localStorage.setItem(LS_PREFS, JSON.stringify(prefs)); }

  // ---------- toast / modal ----------
  let toastT = 0;
  function toast(msg, ms = 2600) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms);
  }
  function modal(contentEl, { wide } = {}) {
    const m = $('#modal'), b = $('#modalBody');
    b.innerHTML = ''; b.append(contentEl); m.hidden = false;
    $('.modal-card', m).style.maxWidth = wide ? '980px' : '760px';
    const f = b.querySelector('input,textarea,select'); if (f) setTimeout(() => f.focus(), 30);
  }
  function closeModal() { $('#modal').hidden = true; $('#modalBody').innerHTML = ''; }
  function ask(title, text, buttons) {
    return new Promise(res => {
      const box = el('div', null, el('h2', null, title), el('p', { html: text }),
        el('div', { class: 'modal-actions' }, buttons.map(b => el('button', { class: b.cls || '', onclick: () => { closeModal(); res(b.value); } }, b.label))));
      modal(box);
    });
  }
  function promptModal(title, fields, okLabel = 'OK') {
    return new Promise(res => {
      const inputs = {};
      const form = el('form', { onsubmit: (e) => { e.preventDefault(); const r = {}; for (const k in inputs) r[k] = inputs[k].value; closeModal(); res(r); } },
        el('h2', null, title),
        fields.map(f => el('div', { class: 'fld' }, el('label', null, f.label),
          inputs[f.key] = f.multiline ? el('textarea', { rows: f.rows || 10, placeholder: f.placeholder || '' }) : el('input', { placeholder: f.placeholder || '', value: f.value || '', list: f.list || null, 'data-key': f.key }),
          f.help ? el('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' } }, f.help) : null)),
        el('div', { class: 'modal-actions' }, el('button', { type: 'button', onclick: () => { closeModal(); res(null); } }, 'Cancel'), el('button', { class: 'primary', type: 'submit' }, okLabel)));
      fields.forEach(f => { if (f.value && f.multiline) inputs[f.key].value = f.value; });
      modal(form);
    });
  }

  // ---------- doc helpers ----------
  const allPages = () => S.allPages(doc);
  function findPage(id) {
    for (const s of doc.scenes) { const i = s.pages.findIndex(p => p.id === id); if (i >= 0) return { scene: s, page: s.pages[i], index: i }; }
    return null;
  }
  const activePages = () => S.activePages(doc);
  /** Page label: active pages 1…N, inactive alternatives "5·alt" / "alt" */
  function pageNumber(id) { return S.pageLabels(doc).get(id) || '?'; }
  const sceneOf = (id) => doc.scenes.find(x => x.id === id);
  const fmtDiff = (x) => (Math.abs(x) < 0.05 ? '±0:00' : (x > 0 ? '+' : '−') + S.fmtTime(Math.abs(x)));
  const peek = new Set(); // inactive scene alternatives the user expanded
  const dur = (p) => S.pageDuration(p, doc);
  /** Attaching media moves a page up the ladder: image -> rendered, video -> picked (never down). */
  function bumpStatus(pg, type) { const rank = (x) => S.STATUS_IDS.indexOf(x); const want = type === 'video' ? 'picked' : 'rendered'; if (pg.status !== 'cut' && rank(pg.status) < rank(want)) pg.status = want; }
  const lyr = (p) => S.lyricsFor(p, doc);
  const charById = (id) => doc.characters.find(c => c.id === id) || { id, name: id, color: '#888' };

  // ---------- undo / mutate ----------
  function mutate(fn, key, opts = {}) {
    const now = Date.now();
    if (!(key && key === lastKey && now - lastKeyTime < 1500)) {
      undoStack.push(JSON.stringify(doc)); if (undoStack.length > 200) undoStack.shift();
      redoStack = [];
    }
    lastKey = key || null; lastKeyTime = now;
    fn(doc);
    S.regroup(doc);
    markDirty();
    if (opts.render !== false) render();
  }
  function undo() {
    if (!undoStack.length) return toast('Nothing to undo');
    redoStack.push(JSON.stringify(doc)); doc = JSON.parse(undoStack.pop()); lastKey = null;
    if (selected && !findPage(selected)) selected = null;
    markDirty(); render(); toast('Undone', 1000);
  }
  function redo() {
    if (!redoStack.length) return toast('Nothing to redo');
    undoStack.push(JSON.stringify(doc)); doc = JSON.parse(redoStack.pop()); lastKey = null;
    markDirty(); render(); toast('Redone', 1000);
  }
  let autosaveT = 0;
  let docGen = 0; let usageMemo = { doc: null, gen: -1, u: {} };
  /** v4.5: pageId → how the page is used in the edit (derived, never stored on the page). */
  function editUsage() { if (usageMemo.doc !== doc || usageMemo.gen !== docGen) usageMemo = { doc, gen: docGen, u: doc ? S.editUsageByPage(doc) : {} }; return usageMemo.u; }
  function markDirty() {
    docGen++;
    dirty = true; updateSaveState();
    try { localStorage.setItem(LS_AUTOSAVE, JSON.stringify({ at: Date.now(), source: local.kind ? local.name + '/' + local.jsonPath : 'browser', doc })); } catch { /* quota */ }
    if ((local.kind === 'fsa' || local.single) && local.jsonHandle && prefs.autosave) {
      clearTimeout(autosaveT); autosaveT = setTimeout(() => save({ auto: true }), 1500);
    }
  }
  function updateSaveState() {
    const s = $('#saveState');
    if (!doc) { s.textContent = ''; return; }
    const live = (local.kind === 'fsa' || local.single) && local.jsonHandle;
    s.textContent = dirty ? (live && prefs.autosave ? 'Saving…' : 'Unsaved changes') : (live ? 'Saved' : 'Saved (download)');
    s.classList.toggle('dirty', dirty);
    $('#btnUndo').disabled = !undoStack.length; $('#btnRedo').disabled = !redoStack.length;
  }

  // ---------- media resolving ----------
  function normPath(p) { return String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').normalize('NFC'); }
  function joinPath(base, rel) {
    const parts = (base ? base.split('/') : []).concat(normPath(rel).split('/'));
    const out = [];
    for (const x of parts) { if (!x || x === '.') continue; if (x === '..') out.pop(); else out.push(x); }
    return out.join('/');
  }
  function relFromBase(full) {
    if (!local.base) return full;
    return full.startsWith(local.base + '/') ? full.slice(local.base.length + 1) : '../'.repeat(local.base.split('/').length) + full;
  }
  /** v5.7.2: a board can name a folder that was later renamed or moved on disk.
   *  When the exact path is missing, use the file with the same name if exactly one such file exists in the project folder.
   *  Ambiguous names (the same file name in two folders) are left unresolved, as before. Nothing in the board file is changed. */
  let nameIdx = null, nameIdxSrc = null, nameIdxN = -1;
  function byNameEntry(rel) {
    const want = normPath(rel).split('/').pop().toLowerCase(); if (!want) return null;
    if (nameIdxSrc !== local.files || nameIdxN !== local.files.size) {
      nameIdx = new Map(); nameIdxSrc = local.files; nameIdxN = local.files.size;
      const base = local.base ? local.base + '/' : '';
      for (const [k, e] of local.files) {
        if (base && !k.startsWith(base)) continue; // only files inside the storyboard's own folder
        if (e.type === 'json' || e.session) continue;
        const n = k.split('/').pop().toLowerCase();
        const list = nameIdx.get(n); if (list) list.push(e); else nameIdx.set(n, [e]);
      }
    }
    const hits = nameIdx.get(want);
    return hits && hits.length === 1 ? hits[0] : null;
  }
  function localEntry(rel) {
    if (!local.kind || !rel) return null;
    const full = joinPath(local.base, rel);
    return local.files.get(full) || local.lower.get(full.toLowerCase()) || byNameEntry(rel);
  }
  async function entryUrl(entry) {
    if (urlCache.has(entry.path)) return urlCache.get(entry.path);
    const p = (async () => { const f = entry.file || await entry.handle.getFile(); return URL.createObjectURL(f); })();
    urlCache.set(entry.path, p);
    try { return await p; } catch (e) { urlCache.delete(entry.path); throw e; }
  }
  const driveThumb = (id, w = 1280) => 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w' + w;
  const driveView = (id) => 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view';
  const drivePreview = (id) => 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/preview';

  /** Returns {src, kind:'local'|'remote'|'url'|'drive', playable} or null. */
  async function resolveMedia(m) {
    if (!m) return null;
    const e = localEntry(m.path);
    if (e) return { src: await entryUrl(e), kind: 'local', playable: true };
    if (m.url) return { src: m.url, kind: 'url', playable: true };
    if (m.path && remoteBase) return { src: new URL(m.path.split('/').map(encodeURIComponent).join('/'), remoteBase).href, kind: 'remote', playable: true };
    if (m.driveId) return { src: driveThumb(m.driveId), kind: 'drive', playable: false };
    return null;
  }
  /** v3: a media object with a Drive ID but no relative path is valid: "online only" (Drive thumbnail + ↗ Drive). */
  const onlineOnly = (m) => !!(m && m.driveId && !m.path && !m.url);
  function mediaLabel(m) {
    if (!m) return 'none';
    if (onlineOnly(m)) return '☁ online only · Drive ' + m.driveId.slice(0, 10) + '…';
    const bits = [];
    if (m.path) bits.push((local.kind ? (localEntry(m.path) ? '✓ ' : '✗ not in folder: ') : '') + m.path);
    if (m.driveId) bits.push('Drive ' + m.driveId.slice(0, 10) + '…');
    if (m.url) bits.push(m.url.startsWith('data:') ? 'embedded image' : m.url.slice(0, 60));
    return bits.join(' · ');
  }
  /** v3.4: alternate Drive image URL (some browsers/accounts load one form and not the other). */
  const driveLh3 = (id, w = 1600) => 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(id) + '=w' + w;
  const isVidMedia = (m) => !!m && (VID_EXT.test(m.path || m.name || '') || /^data:video\//i.test(m.url || '') || (!!m.url && VID_EXT.test(m.url.split(/[?#]/)[0])));
  /** The clip a page plays: its video, else the picked take. */
  const pageClip = (p) => p.video || (p.takes || []).find(t => t.pick && isVidMedia(t)) || null; // v5.7: a picked STILL take is not a clip (it was played as a broken video)
  /** Ordered still-image URLs for one media item: the file itself (local / embedded / URL / relative), then Drive thumbnails in two URL forms. */
  async function mediaStills(m, w, out = []) {
    const add = (u) => { if (u && !out.includes(u)) out.push(u); };
    if (!m) return out;
    const r = await resolveMedia(m).catch(() => null);
    if (r && r.kind !== 'drive' && !isVidMedia(m)) add(r.src);
    if (m.driveId) { add(driveThumb(m.driveId, w)); add(driveLh3(m.driveId, w)); }
    return out;
  }
  // ---------- v4.1: media memory (no flicker) ----------
  // A picture URL that failed (e.g. a Drive thumbnail that needs sign-in) is skipped for 2 minutes instead of being
  // retried on every re-render / page loop (each retry used to blank the picture until it failed again).
  const goodUrls = new Set(), badUrls = new Map(); const BAD_TTL = 120000;
  const isBad = (u) => { const t = badUrls.get(u); if (t === undefined) return false; if (Date.now() - t > BAD_TTL) { badUrls.delete(u); return false; } return true; };
  const markGood = (u) => { goodUrls.add(u); badUrls.delete(u); };
  const markBad = (u) => { goodUrls.delete(u); badUrls.set(u, Date.now()); };
  const usable = (list) => list.filter(u => u && !isBad(u));
  /** Probe an image URL off-screen; resolves true when it decodes. The visible <img> only switches once a URL is known to work. */
  function probeImg(u) {
    return new Promise(res => { const im = new Image(); im.onload = () => { markGood(u); res(im); }; im.onerror = () => { markBad(u); res(null); }; im.src = u; });
  }
  /** v4.1: low-res preview clips made by make-previews.command live next to each clip: <clip folder>/_previews/<name>.preview.mp4 */
  const proxyPathFor = (full) => { const i = full.lastIndexOf('/'); return full.slice(0, i + 1) + '_previews/' + full.slice(i + 1).replace(/\.[^./]+$/, '') + '.preview.mp4'; };
  const PROXY_DIR = /(^|\/)_previews\//i;
  function proxyEntry(m) {
    if (!local.kind || !m || !m.path || !local.proxies) return null;
    const pp = proxyPathFor(joinPath(local.base, m.path));
    const hit = local.proxies.get(pp) || local.proxies.get(pp.toLowerCase()); if (hit) return hit;
    const e = localEntry(m.path); // v5.7.2: the clip may have been found by file name in a renamed folder; its _previews copy sits next to it
    if (!e || e.path === pp) return null;
    const pp2 = proxyPathFor(e.path);
    return local.proxies.get(pp2) || local.proxies.get(pp2.toLowerCase()) || null;
  }
  async function proxyUrl(m) { const e = proxyEntry(m); return e ? entryUrl(e).catch(() => null) : null; }
  /** v3.4: THE visual resolver shared by board cards and the big preview.
   *  stills: the page image (file, then Drive thumbnail); video: a playable clip; proxy: its small preview clip (v4.1);
   *  vstills: Drive thumbnails of the clip (poster). */
  async function visualPlan(p, w) {
    const im = p.image, vi = pageClip(p);
    const stills = await mediaStills(im, w);
    const vr = await resolveMedia(vi).catch(() => null);
    const video = vr && vr.playable ? vr.src : null;
    const proxy = vi ? await proxyUrl(vi) : null;
    const vstills = []; if (vi && vi.driveId) { vstills.push(driveThumb(vi.driveId, w), driveLh3(vi.driveId, w)); }
    return { im, vi, stills, video, proxy, vstills };
  }
  /** v4.1: board cards keep their loaded picture across re-renders (outside-change poll, edits, autosave): the media node
   *  is moved into the new card instead of being rebuilt and reloaded. */
  const thumbCache = new Map();
  const mkey = (m) => m ? [m.path, m.driveId, m.url ? m.url.length + ':' + m.url.slice(-48) : '', m.in, m.out].join('¦') : '';
  const thumbKey = (p) => [mkey(p.image), mkey(pageClip(p)), local.kind, local.name, local.base, remoteBase, prefs.cardClips].join('|');
  /** Fills a container with the best visual for a page (image, else video frame, else the clip's Drive thumbnail, else placeholder). */
  function fillThumb(box, p, { w = 640 } = {}) {
    const key = thumbKey(p); const c = thumbCache.get(p.id);
    if (c && c.key === key && c.ok) {
      const owner = c.node.isConnected && c.node.closest('.card');
      if (!c.node.isConnected || (owner && owner.dataset.id === p.id)) { box.prepend(c.node); wireMotion(box, c); return; }
    }
    const wrap = el('div', { class: 'tmedia' }); box.prepend(wrap);
    const entry = { key, node: wrap, ok: false, clip: null, vd: null }; thumbCache.set(p.id, entry);
    const ph = (txt) => { wrap.querySelectorAll('img,video').forEach(n => n.remove()); if (!wrap.querySelector('.ph')) wrap.prepend(el('div', { class: 'ph' }, txt)); };
    const tryList = (list, fb) => {
      const l = usable(list); if (!l.length) return fb();
      probeImg(l[0]).then(okImg => {
        if (!okImg) return tryList(l.slice(1), fb);
        const img = el('img', { alt: '', draggable: 'false' }); img.src = l[0]; wrap.prepend(img); entry.ok = true;
      });
    };
    (async () => {
      const v = await visualPlan(p, w); const { im, vi } = v;
      entry.clip = v.proxy || v.video; wireMotion(box, entry);
      const final = () => {
        const m = (im && im.driveId) ? im : (vi && vi.driveId) ? vi : (im || vi);
        if (!m) return ph('No image yet. Drop one here');
        if (m.driveId) return ph('Drive file not visible here. Sign in to Google in this browser, or open the folder locally.');
        ph(local.kind ? 'Missing: ' + (m.path || '?') : 'Open the project folder to see this file');
      };
      const tryVideo = (fb) => {
        const src = v.proxy || v.video; if (!src || isBad(src)) return fb();
        const vd = el('video', { preload: 'metadata', playsinline: true, class: 'tframe' });
        vd.muted = true; vd.src = src + '#t=0.1';
        vd.onloadeddata = () => { entry.ok = true; };
        vd.onerror = () => { markBad(src); vd.remove(); fb(); };
        wrap.prepend(vd);
      };
      tryList(v.stills, () => tryVideo(() => tryList(v.vstills, final)));
    })();
  }
  /** v4.1: clips move on the cards. Hover a card (default) or, with "Clips on cards: loop", every visible card plays its clip
   *  muted (the small _previews proxy when there is one). Only when the clip can play here (local folder / online sample). */
  let motionIO = null;
  function wireMotion(box, entry) {
    if (box._motion || !entry.clip || (prefs.cardClips || 'hover') === 'off') return; box._motion = true;
    const start = () => {
      if (!entry.clip || isBad(entry.clip)) return;
      if (!entry.vd) {
        const vd = entry.vd = el('video', { class: 'tclip', playsinline: true, preload: 'auto' }); vd.muted = true; vd.loop = true; vd.src = entry.clip;
        vd.addEventListener('playing', () => vd.classList.add('on'));
        vd.onerror = () => { markBad(entry.clip); vd.remove(); entry.vd = null; };
        entry.node.append(vd);
      }
      entry.vd.play().catch(() => {});
    };
    const stop = () => { if (entry.vd) { entry.vd.pause(); entry.vd.classList.remove('on'); } };
    box._mstart = start; box._mstop = stop;
    if (prefs.cardClips === 'loop' && 'IntersectionObserver' in window) {
      if (!motionIO) motionIO = new IntersectionObserver(es => es.forEach(e => e.target._mstart && (e.isIntersecting ? e.target._mstart() : e.target._mstop())), { rootMargin: '100px' });
      motionIO.observe(box);
    } else { box.addEventListener('mouseenter', start); box.addEventListener('mouseleave', stop); }
  }
  /** What the board card for a page is showing right now (a loaded image URL), so the preview can always show at least that. */
  function cardVisual(id) {
    const c = document.querySelector('.card[data-id="' + CSS.escape(id) + '"] .thumb');
    const i = c && c.querySelector('img'); if (i && i.complete && i.naturalWidth > 0) return i.currentSrc || i.src;
    return null;
  }

  // ---------- rendering ----------
  function render() {
    const has = !!doc;
    $('#empty').hidden = has; $('#toolbar').style.display = has ? '' : 'none'; $('#sidebar').style.display = has ? '' : 'none';
    $('#board').hidden = !has || view !== 'board'; $('#script').hidden = !has || view !== 'script';
    $('#storyView').hidden = !has || view !== 'story'; $('#editView').hidden = !has || view !== 'edit';
    $$('#topbar > button, #topbar .seg, #docTitle, #runtime').forEach(n => { if (n.id !== 'btnMenu') n.style.visibility = has ? '' : 'hidden'; });
    renderModeBadge();
    if (!has) { $('#editor').hidden = true; updateSaveState(); return; }
    document.documentElement.style.setProperty('--card', prefs.zoom + 'px');
    const [aw, ah] = doc.aspect.split(':'); document.documentElement.style.setProperty('--aspect', aw + '/' + ah);
    if (document.activeElement !== $('#docTitle')) $('#docTitle').value = doc.title;
    renderFilters(); renderHeader(); renderSidebar(); renderVariantBar();
    if (view !== 'board') { sortables.splice(0).forEach(x => x.destroy()); $('#board').innerHTML = ''; } // one view in the DOM at a time (same page objects)
    if (view !== 'story' && storySortable) { storySortable.destroy(); storySortable = null; $('#storyView').innerHTML = ''; }
    if (view !== 'edit') { if (ep.playing) epPause(); $('#editView').innerHTML = ''; }
    if (view === 'board') renderBoard(); else if (view === 'story') renderStory(); else if (view === 'edit') renderEdit(); else renderScript();
    renderEditor(); updateSaveState();
  }
  function renderModeBadge() {
    const b = $('#modeBadge'); fileOnlyNotice();
    if (local.kind === 'fsa') b.textContent = '📂 ' + local.name + (local.jsonPath ? ' / ' + local.jsonPath : '') + ' · live save';
    else if (local.kind === 'files') b.textContent = '📂 ' + local.name + ' · read-only (Save downloads)';
    else if (local.single) b.textContent = '📄 ' + local.jsonName + ' · live save';
    else if (doc) b.textContent = remoteBase ? '🌐 online sample' : '🌐 online · Drive thumbnails';
    else b.textContent = '';
    b.title = local.kind === 'files' ? 'This browser cannot write into folders. Save downloads the storyboard file; put it back in the folder.' : '';
  }
  function renderHeader() {
    const tl = S.timeline(doc); const ap = activePages(); const n = ap.filter(p => p.status !== 'cut' && !p.pool).length; const nc = ap.length - n; const na = allPages().length - ap.length;
    $('#runtime').textContent = n + ' pages · ' + S.fmtTime(tl.screen);
    $('#runtime').title = 'Total screen time of the active cut' + (nc ? '. ' + nc + ' page(s) with status "cut" are not counted (their song time shows as a gap)' : '') + (na ? '. ' + na + ' page(s) in inactive alternatives are not counted' : '');
    const sp = $('#songSpan');
    sp.textContent = tl.songSpan !== null ? '♪ song ' + S.fmtTime(tl.songStart) + '–' + S.fmtTime(tl.songEnd) + ' (' + S.fmtTime(tl.songSpan) + ')' : '';
    sp.title = 'Song span covered by page timecodes';
    const g = $('#gapPill'); const bad = tl.gaps.length + tl.overlaps.length;
    g.textContent = bad ? '⚠ ' + (tl.gaps.length ? tl.gaps.length + ' gap' + (tl.gaps.length > 1 ? 's' : '') : '') + (tl.gaps.length && tl.overlaps.length ? ', ' : '') + (tl.overlaps.length ? tl.overlaps.length + ' overlap' + (tl.overlaps.length > 1 ? 's' : '') : '') : '';
    g.title = tl.gaps.map(x => 'gap ' + S.fmtTime(x.from, true) + ' → ' + S.fmtTime(x.to, true) + ' before page ' + pageNumber(x.pageId)).concat(tl.overlaps.map(x => 'overlap ' + S.fmtTime(x.from, true) + '–' + S.fmtTime(x.to, true) + ' at page ' + pageNumber(x.pageId))).join('\n') + (bad ? '\nClick to jump to the first one.' : '');
    g.onclick = () => { const f = tl.gaps[0] || tl.overlaps[0]; if (f) { select(f.pageId); const c = document.querySelector('.card[data-id="' + f.pageId + '"]'); if (c) c.scrollIntoView({ block: 'center' }); } };
    timelineCache = tl;
  }
  let timelineCache = null;
  function gapFor(id) { const tl = timelineCache || S.timeline(doc); return { gap: tl.gaps.find(x => x.pageId === id), overlap: tl.overlaps.find(x => x.pageId === id) }; }
  function renderFilters() {
    const fs = $('#fStatus'), fc = $('#fChar');
    if (fs.options.length === 1) S.STATUSES.forEach(s => fs.append(el('option', { value: s.id }, s.label)));
    const cur = fc.value; fc.innerHTML = '<option value="">All characters</option>';
    doc.characters.forEach(c => fc.append(el('option', { value: c.id }, c.name))); fc.value = cur;
    const fl = $('#fStory'); const curS = fl.value; fl.innerHTML = '<option value="*">All storylines</option>';
    S.storylineList(doc).forEach(x => fl.append(el('option', { value: x.id }, x.name))); fl.value = [...fl.options].some(o => o.value === curS) ? curS : '*'; fl.hidden = !doc.storylines.length;
  }
  function pageMatches(p) {
    const q = $('#search').value.trim().toLowerCase(), st = $('#fStatus').value, ch = $('#fChar').value;
    if (st && p.status !== st) return false;
    if (ch && !p.characters.some(r => r.charId === ch)) return false;
    const sl = $('#fStory').value; if (doc.storylines.length && sl !== '*' && S.storylineOf(doc, p) !== sl) return false;
    if (q) { const hay = [p.title, p.code, p.lyrics, p.description, p.camera, p.mood, p.notes, p.imagePrompt, p.videoPrompt, p.negativePrompt, p.flag].join(' ').toLowerCase(); if (!hay.includes(q)) return false; }
    return true;
  }
  function renderSidebar() {
    const ol = $('#sceneList'); ol.innerHTML = '';
    for (const it of S.sceneItems(doc)) {
      const act = it.scenes.find(x => x.active !== false) || it.scenes[0];
      const t = act.pages.reduce((a, p) => a + (p.status === 'cut' || p.pool || p.active === false ? 0 : dur(p)), 0);
      const alt = it.scenes.length > 1;
      ol.append(el('li', { dataset: { id: act.id, ids: it.scenes.map(x => x.id).join(',') }, class: alt ? 'slot' : '', title: alt ? 'Alternatives: ' + it.scenes.map(x => (x.altLabel || x.title) + (x.active !== false ? ' (active)' : '')).join(' / ') : '', onclick: () => { const n = document.getElementById('scene-' + act.id); if (n) n.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
        el('span', { class: 'sw', style: { background: act.color } }), el('span', { class: 'nm' }, (alt ? '⇄ ' : '') + act.title), el('span', { class: 'ct' }, (alt ? it.scenes.length + ' alts · ' : '') + act.pages.filter(p => p.active !== false).length + ' · ' + S.fmtTime(t))));
    }
  }
  function cardEl(p, num) {
    const thumb = el('div', { class: 'thumb' }, el('span', { class: 'num' }, String(num) + (p.code && p.code !== S.pad2(num) && p.code !== String(num) ? ' · ' + p.code : '')));
    if (p.video) thumb.append(el('span', { class: 'badge-vid', title: 'Has video: ' + mediaLabel(p.video) }, '🎞'));
    if ([p.image, p.video].some(onlineOnly) && ![p.image, p.video].some(m => m && !onlineOnly(m))) thumb.append(el('span', { class: 'badge-online', title: 'Online only: linked by Drive ID, no file path. Shows the Drive thumbnail; use ↗ Drive to open it.' }, '☁ online'));
    const open = p.comments.filter(c => !c.done).length;
    if (open) thumb.append(el('span', { class: 'badge-cm', title: open + ' open comment(s)' }, '💬 ' + open));
    if (p.flag) thumb.append(el('span', { class: 'flag', title: p.flag }, '⚑ ' + p.flag.slice(0, 18)));
    if (p.role && p.role !== 'linear') thumb.append(el('span', { class: 'role role-' + p.role, title: S.ROLES.find(r => r.id === p.role).label }, { insert: 'INSERT', flashForward: '⏩ FLASH-FWD', flashBack: '⏪ FLASHBACK' }[p.role]));
    fillThumb(thumb, p);
    thumb.append(el('button', { class: 'card-ql', title: 'Big preview (Space)', 'aria-label': 'Big preview', onclick: (e) => { e.stopPropagation(); qlOpen(p.id); } }, '👁'));
    const sp = S.speedOf(p); const warn = S.durationWarning(p, doc); const gi = gapFor(p.id);
    const chips2 = [
      sp !== 1 ? el('span', { class: 'chip spd', title: 'Playback speed' + (p.retime ? ' · ' + p.retime : '') }, (sp < 0 ? '◀◀ ' + Math.abs(sp) + '×' : Math.round(sp * 100) + '%') + (p.retime ? ' · ' + ({ frame: 'frame', blend: 'blend', opticalFlow: 'opt. flow', speedWarp: 'warp' }[p.retime]) : '')) : null,
      p.effect ? el('span', { class: 'chip spd', title: 'Effect' }, '✦ ' + p.effect) : null,
      p.cuts.length ? el('span', { class: 'chip', title: 'Cut sequence' }, '✂ ' + p.cuts.length + ' cuts') : null,
      p.video && (p.video.in !== undefined || p.video.out !== undefined) ? el('span', { class: 'chip', title: 'Source in/out' }, '⇤⇥ ' + (p.video.in ?? 0) + '–' + (p.video.out ?? 'end') + 's') : null,
      warn ? el('span', { class: 'chip warn', title: warn }, p.cuts.length ? '⏱ cut source' : '⏱ gen ' + p.genSeconds + 's too short') : null,
      (() => { const o = S.cutsOverrun(p, doc); return o ? el('span', { class: 'chip warn overrun', title: 'The cuts add up to ' + o.total + ' s on a ' + (Math.round(o.page * 1000) / 1000) + ' s page. Open the page to trim the last cut or stretch the page.' }, '✂ +' + o.over + 's over') : null; })(),
      (() => { const u = editUsage()[p.id]; return u ? el('span', { class: 'chip inedit' + (u.trimmed ? ' trimmed' : ''), title: 'In the edit: ' + u.count + ' clip' + (u.count > 1 ? 's' : '') + ', first at ' + S.fmtTime(u.firstStart, true) + ', ' + u.totalDuration + ' s on screen' + (u.trimmed ? ' (trimmed on the timeline)' : '') }, 'In edit · ' + S.fmtTime(u.firstStart) + ' · ' + (Math.round(u.totalDuration * 10) / 10) + 's' + (u.count > 1 ? ' · ×' + u.count : '') + (u.trimmed ? ' · trimmed' : '')) : null; })(),
      p.status === 'cut' && p.bridged ? el('span', { class: 'chip bridged', title: 'Cut, but the edit bridges its song time: no gap' }, '⇢ bridged') : null,
      gi.gap ? el('span', { class: 'gapchip', title: 'Song-time gap before this page' }, '⚠ gap ' + S.fmtTime(gi.gap.from, true) + '→' + S.fmtTime(gi.gap.to, true)) : null,
      gi.overlap ? el('span', { class: 'gapchip', title: 'Overlaps the previous linear page' }, '⚠ overlap ' + (Math.round(gi.overlap.seconds * 10) / 10) + 's') : null
    ].filter(Boolean);
    const tc = [p.start, p.end].filter(Boolean).join('–');
    const slx = doc.storylines.length ? S.storylineById(doc, S.storylineOf(doc, p)) : null;
    const card = el('div', { class: 'card' + (p.id === selected ? ' sel' : '') + (pageMatches(p) ? '' : ' filtered-out') + (p.role ? ' r-' + p.role : '') + (p.active === false ? ' alt-off' : ''), dataset: { id: p.id, storyline: slx ? slx.id : '' }, tabindex: 0, style: slx ? { '--sl': slx.color } : null },
      thumb,
      el('div', { class: 'body' },
        el('div', { class: 'row1' }, el('span', { class: 'st st-' + p.status, title: p.status }), slx ? el('span', { class: 'sl-chip', title: 'Storyline: ' + slx.name + (p.storyOrder ? ' · story position ' + p.storyOrder : '') }, slx.name + (p.storyOrder ? ' ' + p.storyOrder : '')) : null, p.pool ? el('span', { class: 'chip pool', title: 'In the pool: not meant for the edit (yet)' }, 'pool') : null, tc ? el('span', { class: 'tc' }, tc) : null, el('span', { class: 'dur' }, (Math.round(dur(p) * 10) / 10) + 's')),
        p.title ? el('div', { class: 'ttl' }, p.title) : null,
        lyr(p) ? el('div', { class: 'lyr' + (p.lyrics ? '' : ' auto'), title: p.lyrics ? '' : 'From the song lyrics' }, lyr(p)) : null,
        p.description ? el('div', { class: 'desc' }, p.description) : null,
        p.characters.length ? el('div', { class: 'chars' }, p.characters.map(r => castChip(p, r))) : null,
        chips2.length ? el('div', { class: 'chips2' }, chips2) : null));
    card.addEventListener('click', () => select(p.id));
    card.addEventListener('dblclick', () => { drawer = true; select(p.id); renderEditor(); });
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter') select(p.id); });
    addMediaDrop(card, p.id, null);
    return card;
  }
  function updateCard(id) {
    const old = document.querySelector('.card[data-id="' + CSS.escape(id) + '"]');
    if (!old) return;
    const nc = cardEl(findPage(id).page, pageNumber(id)); const tabs = old.querySelector('.alt-tabs'); if (tabs) nc.prepend(tabs); old.replaceWith(nc);
  }
  /** v5.4: scene palette controls (scene.palette {base, accent}; only written when set). */
  function paletteCtl(s) {
    const pal = s.palette || {};
    const setPal = (k, v) => { const sc0 = doc.scenes.find(x => x.id === s.id); if (((sc0 && sc0.palette) || {})[k] === (v || undefined)) return;
      mutate(d => { const sc = d.scenes.find(x => x.id === s.id); if (!sc) return; const o = Object.assign({}, sc.palette || {}); if (v) o[k] = v; else delete o[k]; const n = S.normPalette(o); if (n) sc.palette = n; else delete sc.palette; }); };
    const one = (k, lbl, def) => {
      const pick = el('input', { type: 'color', class: 'pal-pick pal-' + k + (pal[k] ? '' : ' unset'), 'data-field': 'palette-' + k, value: pal[k] || def, title: lbl + ' colour' + (pal[k] ? ' ' + pal[k] : ' (not set)') });
      pick.addEventListener('change', () => setPal(k, pick.value));
      const hex = el('input', { class: 'pal-hex', 'data-field': 'palette-' + k + '-hex', value: pal[k] || '', placeholder: lbl, title: lbl + ' hex (#rrggbb)' });
      hex.addEventListener('change', () => { const h = S.normHex(hex.value); if (hex.value.trim() && !h) { toast(lbl + ' must be a hex colour like #1a2b3c'); hex.value = pal[k] || ''; return; } setPal(k, h); });
      return el('span', { class: 'pal-one' }, pick, hex);
    };
    return el('span', { class: 'pal-ctl' + (s.palette ? ' set' : ''), title: 'Scene palette (colour script) — read by the C++ relight / post-fix scripts as scene.palette' },
      el('span', { class: 'pal-lbl muted' }, 'Palette'), one('base', 'Base', '#202838'), one('accent', 'Accent', '#ff6b35'),
      s.palette ? el('button', { class: 'pal-clear', 'data-field': 'palette-clear', title: 'Clear the scene palette', onclick: (e) => { e.stopPropagation(); mutate(d => { const sc = d.scenes.find(x => x.id === s.id); if (sc) delete sc.palette; }); } }, '✕') : null);
  }
  function colorScriptStrip() {
    const sc = S.activeDoc(doc).scenes.filter(s => s.active !== false); if (!sc.some(s => s.palette)) return null;
    return el('div', { class: 'color-script', title: 'Colour script: scene palettes across the song' }, el('span', { class: 'muted cs-lbl' }, 'Colour script'),
      sc.map(s => el('button', { class: 'cs-sw' + (s.palette ? '' : ' none'), dataset: { id: s.id }, title: s.title + (s.palette ? ' · ' + [s.palette.base, s.palette.accent].filter(Boolean).join(' / ') : ' · no palette'), onclick: () => { const t = document.getElementById('scene-' + s.id); if (t) t.scrollIntoView({ block: 'start', behavior: 'smooth' }); },
        style: s.palette ? { background: 'linear-gradient(90deg,' + (s.palette.base || s.palette.accent) + ' 0 65%,' + (s.palette.accent || s.palette.base) + ' 65% 100%)' } : {} })));
  }
  function renderBoard() {
    sortables.splice(0).forEach(x => x.destroy());
    const board = $('#board'); const scrollTop = $('#main').scrollTop;
    board.innerHTML = ''; board.classList.toggle('hide-text', !prefs.showText);
    { const cs = colorScriptStrip(); if (cs) board.append(cs); }
    const labels = S.pageLabels(doc); const items = S.sceneItems(doc); const baseScreen = S.timeline(doc).screen;
    const sceneSection = (s, si, inGroup) => {
      const grid = el('div', { class: 'grid', dataset: { scene: s.id } });
      for (const it of S.pageItems(s)) {
        if (it.pages.length === 1) { grid.append(cardEl(it.root, labels.get(it.root.id))); continue; }
        // page alternatives: one stacked item with tabs; the active card first, inactive ones dimmed after it
        const act = it.pages.find(p => p.active !== false) || it.root;
        const tabs = el('div', { class: 'alt-tabs', title: 'Alternative shots: click to make one active' }, it.pages.map((p, k) => {
          const diff = s.active !== false ? S.timeline(S.setActivePage(JSON.parse(JSON.stringify(doc)), p.id)).screen - baseScreen : 0;
          return el('button', { class: 'alt-tab' + (p.active !== false ? ' on' : ''), dataset: { id: p.id }, title: (p.title || '') + (p.active !== false ? ' (active)' : ' · ' + fmtDiff(diff) + ' runtime'), onclick: (e) => { e.stopPropagation(); if (p.active === false) setActivePageUI(p.id); } }, (p.altLabel || String.fromCharCode(65 + k)) + (p.active === false && Math.abs(diff) >= 0.05 ? ' ' + fmtDiff(diff) : ''));
        }));
        const g = el('div', { class: 'pgroup', dataset: { root: it.root.id } }, tabs, cardEl(act, labels.get(act.id)), it.pages.filter(p => p !== act).map(p => cardEl(p, labels.get(p.id))));
        grid.append(g);
      }
      grid.append(el('button', { class: 'add-card', title: 'Add a page to this scene', onclick: () => addPage(s.id) }, '+ Page'));
      const t = s.pages.reduce((a, p) => a + (p.status === 'cut' || p.pool || p.active === false ? 0 : dur(p)), 0);
      const title = el('input', { class: 'sc-title', value: s.title, 'aria-label': 'Scene title' });
      title.addEventListener('input', () => mutate(d => { d.scenes.find(x => x.id === s.id).title = title.value; }, 'scene-title:' + s.id, { render: false }));
      title.addEventListener('change', () => renderSidebar());
      const color = el('input', { type: 'color', value: s.color, title: 'Scene colour', style: { width: '28px', height: '24px', padding: '0', border: '0', background: 'none' } });
      color.addEventListener('change', () => mutate(d => { d.scenes.find(x => x.id === s.id).color = color.value; }));
      const off = s.active === false; const hideBody = s.collapsed || (off && !peek.has(s.id));
      const sec = el('section', { class: 'scene' + (hideBody ? ' collapsed' : '') + (off ? ' alt-off' : '') + (inGroup ? ' in-slot' : ' bitem'), id: 'scene-' + s.id, dataset: { id: s.id, ids: s.id }, style: { '--sc': s.color } },
        el('div', { class: 'scene-head' },
          inGroup ? null : el('span', { class: 'grip', title: 'Drag to reorder scenes' }, '⠿'), color, title, paletteCtl(s),
          el('span', { class: 'meta' }, s.pages.length + ' pages · ' + S.fmtTime(t) + (off ? ' · inactive alternative' : '')),
          el('div', { class: 'tools' },
            off ? el('button', { class: 'sc-peek', title: 'Show or hide this alternative', onclick: () => { peek.has(s.id) ? peek.delete(s.id) : peek.add(s.id); renderBoard(); } }, peek.has(s.id) ? 'hide' : 'show') : el('button', { title: 'Collapse/expand', onclick: () => mutate(d => { const x = d.scenes.find(x => x.id === s.id); x.collapsed = !x.collapsed; }) }, s.collapsed ? '▸' : '▾'),
            el('button', { title: 'Move scene up (with its alternatives)', class: 'sc-up', disabled: si === 0, onclick: () => moveScene(s.id, -1) }, '↑'),
            el('button', { title: 'Move scene down (with its alternatives)', class: 'sc-down', disabled: si === items.length - 1, onclick: () => moveScene(s.id, 1) }, '↓'),
            el('button', { title: 'Scene notes', onclick: () => editSceneNotes(s.id) }, '✎ notes'),
            el('button', { title: 'Add an alternative of this scene (duplicate as an inactive alternative)', class: 'sc-alt', onclick: () => addSceneAltUI(s.id) }, '⇄ Alt'),
            el('button', { title: 'Duplicate scene', onclick: () => duplicateScene(s.id) }, '⧉'),
            el('button', { title: 'Delete scene', class: 'danger', onclick: () => deleteScene(s.id) }, '🗑'))),
        s.palette ? el('div', { class: 'pal-strip', title: 'Scene palette' + (s.palette.base ? ' · base ' + s.palette.base : '') + (s.palette.accent ? ' · accent ' + s.palette.accent : ''), style: { background: 'linear-gradient(90deg,' + (s.palette.base || s.palette.accent) + ' 0 70%,' + (s.palette.accent || s.palette.base) + ' 70% 100%)' } }) : null,
        s.notes ? el('div', { class: 'muted', style: { margin: '-2px 0 8px 30px', fontSize: '12.5px', whiteSpace: 'pre-wrap' } }, s.notes) : null,
        grid);
      sec.querySelector('.scene-head').addEventListener('click', (e) => { if (e.target.closest('input,button,select,textarea,.grip')) return; selectScene(s.id); });
      sortables.push(Sortable.create(grid, {
        group: 'pages', draggable: '.grid > .card, .grid > .pgroup', filter: '.add-card, .alt-tab', preventOnFilter: false, animation: 150, delayOnTouchOnly: true, delay: 180,
        ghostClass: 'sortable-ghost', chosenClass: 'sortable-chosen', onEnd: syncPagesFromDom
      }));
      return sec;
    };
    items.forEach((it, si) => {
      if (it.scenes.length === 1) { board.append(sceneSection(it.scenes[0], si, false)); return; }
      const act = it.scenes.find(x => x.active !== false) || it.scenes[0];
      const tabs = it.scenes.map(x => {
        const diff = S.timeline(S.setActiveScene(JSON.parse(JSON.stringify(doc)), x.id)).screen - baseScreen;
        return el('button', { class: 'slot-tab' + (x.active !== false ? ' on' : ''), dataset: { id: x.id }, title: x.title + (x.active !== false ? ' (active)' : ' · makes the runtime ' + fmtDiff(diff)), onclick: () => { if (x.active === false) setActiveSceneUI(x.id); } },
          x.altLabel || x.title, x.active === false ? el('span', { class: 'diff' }, ' ' + fmtDiff(diff)) : el('span', { class: 'diff' }, ' ●'));
      });
      const grp = el('div', { class: 'slot-group bitem', dataset: { id: act.id, ids: it.scenes.map(x => x.id).join(','), slot: it.slot }, style: { '--sc': act.color } },
        el('div', { class: 'slot-head' }, el('span', { class: 'grip', title: 'Drag to move this slot with all its alternatives' }, '⠿'), el('span', { class: 'slot-name', title: 'Alternatives for one spot in the video. Only the active one plays and counts.' }, '⇄ Slot'), tabs,
          el('button', { class: 'slot-rename', title: 'Rename the alternative labels', onclick: () => renameSlotLabels(it.slot) }, '✎')),
        it.scenes.map(x => sceneSection(x, si, true)));
      grp.querySelector('.slot-head').addEventListener('click', (e) => { if (e.target.closest('input,button,select,textarea,.grip')) return; selectScene(act.id); });
      board.append(grp);
    });
    if (selScene) { const n = document.getElementById('scene-' + selScene); if (n) n.classList.add('sel-scene'); }
    sortables.push(Sortable.create(board, { handle: '.grip', draggable: '.bitem', animation: 150, onEnd: () => syncScenesFromDom($$('#board > .bitem').flatMap(n => n.dataset.ids.split(','))) }));
    sortables.push(Sortable.create($('#sceneList'), { animation: 150, delayOnTouchOnly: true, delay: 180, onEnd: () => syncScenesFromDom($$('#sceneList li').flatMap(n => n.dataset.ids.split(','))) }));
    $('#main').scrollTop = scrollTop;
  }
  function setActiveSceneUI(id) {
    const before = S.timeline(doc).screen; mutate(d => { S.setActiveScene(d, id); });
    const after = S.timeline(doc).screen; const s = sceneOf(id);
    toast('Active: ' + (s.altLabel || s.title) + ' · runtime ' + S.fmtTime(after) + ' (' + fmtDiff(after - before) + ')', 2600);
  }
  function setActivePageUI(id) {
    const before = S.timeline(doc).screen; mutate(d => { S.setActivePage(d, id); });
    const after = S.timeline(doc).screen; const f = findPage(id);
    toast('Active shot: ' + (f.page.altLabel || f.page.title || id) + ' · runtime ' + S.fmtTime(after) + ' (' + fmtDiff(after - before) + ')', 2600);
  }
  function addSceneAltUI(id) { let nid = null; mutate(d => { nid = S.addSceneAlternative(d, id); }); peek.add(nid); renderBoard(); toast('Added an inactive alternative. Click its tab to make it active.', 3500); }
  function addPageAltUI(id) { let nid = null; mutate(d => { nid = S.addPageAlternative(d, id); }); select(nid); toast('Added an inactive alternative shot. Its tab on the card makes it active.', 3500); }
  async function renameSlotLabels(slot) {
    const sc = doc.scenes.filter(x => x.slot === slot);
    const r = await promptModal('Alternative labels', sc.map(x => ({ key: x.id, label: x.title, value: x.altLabel || x.title })), 'Save');
    if (r) mutate(d => { for (const x of d.scenes) if (x.slot === slot && r[x.id] !== undefined) x.altLabel = r[x.id].trim(); });
  }
  function syncPagesFromDom() {
    const map = new Map(allPages().map(p => [p.id, p]));
    const order = $$('#board .grid').map(g => ({ scene: g.dataset.scene, ids: $$('.card', g).map(c => c.dataset.id) }));
    const before = doc.scenes.map(s => s.pages.map(p => p.id).join(',')).join('|');
    const after = order.map(o => o.ids.join(',')).join('|');
    if (before === after) return render();
    mutate(d => { for (const o of order) d.scenes.find(s => s.id === o.scene).pages = o.ids.map(id => map.get(id)); });
  }
  function syncScenesFromDom(ids) {
    if (ids.join() === doc.scenes.map(s => s.id).join()) return render();
    mutate(d => { const m = new Map(d.scenes.map(s => [s.id, s])); d.scenes = ids.map(id => m.get(id)).filter(Boolean); for (const x of d.scenes) m.delete(x.id); d.scenes.push(...m.values()); });
  }
  function renderScript() {
    const box = $('#script'); box.innerHTML = '';
    box.append(el('h1', null, doc.title), doc.project ? el('p', { class: 'muted' }, doc.project) : '', doc.notes ? el('p', { class: 'notes' }, doc.notes) : '');
    let n = 0, t = 0; const ad = S.activeDoc(doc); const hiddenAlts = allPages().length - S.allPages(ad).length;
    ad.scenes.forEach((s, si) => {
      box.append(el('h2', null, (si + 1) + '. ' + s.title + (s.slot && s.altLabel ? ' [' + s.altLabel + ']' : '')), s.notes ? el('p', { class: 'notes' }, s.notes) : '');
      s.pages.forEach(p => {
        n++;
        const d = dur(p); const at = t; if (p.status !== 'cut') t += d;
        const head = ['PAGE ' + S.pad2(n), p.start ? [p.start, p.end].filter(Boolean).join('–') : '@' + S.fmtTime(at), (Math.round(d * 10) / 10) + 's', p.camera, p.role && p.role !== 'linear' ? p.role.toUpperCase() : '', S.speedOf(p) !== 1 ? S.speedOf(p) + '×' + (p.retime ? ' ' + p.retime : '') : '', p.effect, p.cuts.length ? p.cuts.length + ' cuts' : '', p.status.toUpperCase()].filter(Boolean).join(' · ');
        const chars = p.characters.map(r => charById(r.charId).name).join(', ');
        const sp = el('div', { class: 'sp' + (pageMatches(p) ? '' : ' filtered-out'), dataset: { id: p.id }, onclick: () => select(p.id) },
          el('div', { class: 'h' }, head + (p.title ? ' — ' + p.title : '')),
          lyr(p) ? el('div', { class: 'l' }, '♪ ' + lyr(p)) : null,
          p.description ? el('div', null, (chars ? chars.toUpperCase() + ' — ' : '') + p.description) : (chars ? el('div', null, chars) : null),
          p.notes ? el('div', { class: 'c' }, 'Note: ' + p.notes) : null,
          p.status === 'cut' ? el('div', { class: 'c' }, '(cut)') : null);
        if (p.status === 'cut') sp.style.opacity = '.5';
        box.append(sp);
      });
    });
    box.append(el('p', { class: 'muted' }, n + ' pages · ' + S.fmtTime(t) + (hiddenAlts ? ' · ' + hiddenAlts + ' page(s) in inactive alternatives not shown' : '')));
  }

  // ---------- editor ----------

  // ---------- v4: storylines ----------
  let storyTab = null, storySortable = null;
  function storylineRow(p) {
    const sel = el('select', { 'data-field': 'storyline', title: 'Which storyline this page belongs to' }, S.storylineList(doc).filter(x => !x.implicit || !doc.storylines.length || x.id === '').map(x => el('option', { value: x.id }, x.implicit && doc.storylines.length ? '— none —' : x.name)));
    sel.value = S.storylineOf(doc, p);
    sel.addEventListener('change', () => mutate(d => { S.setPageStoryline(d, p.id, sel.value); }));
    const pool = el('input', { type: 'checkbox', class: 'f-pool' }); pool.checked = !!p.pool;
    pool.onchange = () => mutate(() => { findPage(p.id).page.pool = pool.checked; });
    const u = S.usageOf(doc, p.id);
    return el('div', { class: 'row sl-row' },
      el('div', { class: 'fld' }, el('label', null, 'Storyline ', el('button', { class: 'copy-btn', title: 'Add, rename or recolour storylines', onclick: (e) => { e.preventDefault(); storylineManager(); } }, '✎ storylines')), sel),
      el('div', { class: 'fld' }, el('label', null, 'Story position'), el('div', { class: 'muted', style: { padding: '6px 0' } }, (p.storyOrder || '—') + (doc.storylines.length || p.storyOrder ? '' : ''))),
      el('label', { class: 'pool-row', title: 'Pool: keep this page on the board but out of the edit (runtime, Play, edit view)' }, pool, ' Pool (not in the edit)'),
      el('div', { class: 'muted use-state', style: { fontSize: '12px', alignSelf: 'center' } }, u.used ? '✓ used in the edit' : '○ not in the edit: ' + u.reason));
  }
  function storylineManager() {
    const box = el('div', null, el('h2', null, 'Storylines'),
      el('p', { class: 'muted' }, 'A video can weave several storylines (e.g. Comic and Real world). Each page belongs to one; the Story tab orders a storyline as a story, the Edit tab shows them woven on the song timeline.'));
    const list = el('div', { class: 'slm-list' });
    const draw = () => {
      list.innerHTML = '';
      doc.storylines.forEach((x, i) => {
        const nm = el('input', { value: x.name, 'aria-label': 'Storyline name', class: 'slm-name' });
        nm.addEventListener('change', () => mutate(d => { d.storylines[i].name = nm.value || d.storylines[i].id; }));
        const co = el('input', { type: 'color', value: x.color, title: 'Colour' }); co.addEventListener('change', () => mutate(d => { d.storylines[i].color = co.value; }));
        const n = S.storyPages(doc, x.id).length;
        list.append(el('div', { class: 'slm-row' }, co, nm, el('code', { class: 'muted' }, x.id), el('span', { class: 'muted' }, n + ' pages'),
          el('button', { class: 'danger', title: 'Delete the storyline (its pages stay, unassigned)', onclick: () => { mutate(d => { S.removeStoryline(d, x.id); }); draw(); } }, '🗑')));
      });
      if (!doc.storylines.length) list.append(el('p', { class: 'muted' }, 'No storylines yet: every page is in one implicit story.'));
    };
    draw();
    const add = el('input', { placeholder: 'New storyline name, e.g. Real world', class: 'slm-new' });
    const addBtn = el('button', { class: 'primary slm-add', onclick: () => { const v = add.value.trim(); if (!v) return; let id; mutate(d => { id = S.addStoryline(d, v); }); add.value = ''; storyTab = id; draw(); } }, '+ Add');
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') addBtn.click(); });
    box.append(list, el('div', { class: 'row' }, add, addBtn), el('div', { class: 'modal-actions' }, el('button', { onclick: closeModal }, 'Done')));
    modal(box);
  }
  /** Story view: one tab per storyline, its pages in story order (drag to reorder), then its pages not used in the edit. */
  function renderStory() {
    const box = $('#storyView'); if (storySortable) { storySortable.destroy(); storySortable = null; } box.innerHTML = '';
    const sls = S.storylineList(doc); if (!sls.some(x => x.id === storyTab)) storyTab = sls[0].id;
    const tabs = el('div', { class: 'sv-tabs', role: 'tablist' }, sls.map(x => el('button', { class: 'sv-tab' + (x.id === storyTab ? ' on' : ''), dataset: { id: x.id }, style: { '--sl': x.color }, onclick: () => { storyTab = x.id; renderStory(); } },
      el('span', { class: 'sw' }), x.name, el('span', { class: 'ct' }, ' ' + S.storyPages(doc, x.id).length))),
      el('button', { class: 'sv-manage', title: 'Add, rename or recolour storylines', onclick: storylineManager }, '✎ Storylines'));
    const pages = S.storyPages(doc, storyTab); const labels = S.pageLabels(doc); const cur = S.storylineById(doc, storyTab);
    const grid = el('div', { class: 'grid sv-grid', style: { '--sl': cur.color } });
    pages.forEach((p, i) => { const c = cardEl(p, labels.get(p.id)); c.prepend(el('span', { class: 'sv-pos', title: 'Story position' }, String(i + 1))); const u = S.usageOf(doc, p.id); if (!u.used) c.classList.add('sv-unused'); grid.append(c); });
    if (!pages.length) grid.append(el('p', { class: 'muted' }, 'No pages in this storyline yet. Pick the storyline in a page\u2019s drawer (Page tab).'));
    const unused = S.unusedPages(doc, storyTab);
    const cov = el('div', { class: 'sv-unused-list' }, el('h3', null, 'Not in the edit yet (' + unused.length + ')'),
      unused.length ? el('ul', null, unused.map(x => el('li', { dataset: { id: x.page.id } },
        el('a', { href: '#', onclick: (e) => { e.preventDefault(); select(x.page.id); } }, (labels.get(x.page.id) || '?') + (x.page.title ? ' · ' + x.page.title : '') + (x.page.code ? ' (' + x.page.code + ')' : '')),
        el('span', { class: 'chip' }, x.reason),
        x.reason === 'pool' ? el('button', { class: 'copy-btn', title: 'Take it out of the pool so it counts in the edit', onclick: () => mutate(() => { findPage(x.page.id).page.pool = false; }) }, 'use in edit') : null))) : el('p', { class: 'muted' }, 'Every page of this storyline is in the edit.'));
    box.append(el('div', { class: 'sv-head' }, tabs),
      el('p', { class: 'muted sv-help' }, 'Story order of “' + cur.name + '”: drag to reorder the story. This does not change the edit (board order and song times).'),
      grid, cov);
    storySortable = Sortable.create(grid, { draggable: '.card', animation: 150, delayOnTouchOnly: true, delay: 180, onEnd: () => {
      const ids = $$('.sv-grid > .card').map(n => n.dataset.id); mutate(d => { S.setStoryOrder(d, storyTab, ids); }); } });
  }
  /** Edit view: multi-layer video tracks (V3, V2, V1) by default, or Storylines view; Captions on top, Song below, optional Shot Bin. */
  function renderEdit() {
    const box = $('#editView');
    // v5.7: an edit (trim, take, speed, duplicate, undo…) re-renders the Edit tab; keep the view on the same song time and the page scroll
    // where they were (the rebuilt timeline used to come back scrolled to 0:00, so the playhead seemed to jump to the start)
    const oldSc = box.querySelector('.ev-scroll'); const mainEl = $('#main');
    if (oldSc && oldSc.isConnected && ep.geo) ep.viewT = ep.geo.t0 + oldSc.scrollLeft / ep.geo.pps;
    const keepMainTop = mainEl ? mainEl.scrollTop : 0, keepBoxTop = box.scrollTop, keepDocTop = document.scrollingElement ? document.scrollingElement.scrollTop : 0;
    box.innerHTML = '';
    const tl = S.editTimeline(doc); const hidden = new Set(prefs.hiddenLanes || []); const hiddenTr = evHiddenTracks(); const labels = S.pageLabels(doc);
    const group = evGroup(); const trackCount = S.editTrackCount(doc);
    const avail = Math.max(300, (box.clientWidth || $('#main').clientWidth || 900) - (prefs.evBin ? 410 : 160));
    const pps = prefs.evZoom || Math.max(6, Math.min(80, Math.floor(avail / Math.max(10, tl.end - Math.floor(tl.start / 5) * 5 + 2))));
    const t0 = Math.floor(tl.start / 5) * 5; const t1 = Math.max(t0 + 10, Math.ceil(Math.max(tl.end, ep.song.seconds || 0) / 5) * 5); const W = (t1 - t0) * pps;
    const x = (t) => (t - t0) * pps;
    const vsel = el('select', { id: 'evVariant', title: 'Variant: the edit view follows it' });
    const cur = doc.variants.find(v => v.id === doc.activeVariant); const match = cur && S.variantMatches(doc, cur);
    vsel.append(el('option', { value: '' }, cur && !match ? '✎ ' + cur.name + ' (changed)' : '— current choices —')); doc.variants.forEach(v => vsel.append(el('option', { value: v.id }, v.name))); vsel.value = match ? cur.id : '';
    vsel.onchange = () => { if (vsel.value) applyVariantUI(vsel.value); };
    const zoom = el('input', { type: 'range', min: 4, max: 80, step: 1, value: pps, id: 'evZoom', title: 'Zoom (pixels per second · Shift+Z = fit · Cmd/Ctrl+wheel)' });
    zoom.oninput = () => { prefs.evZoom = +zoom.value; savePrefs(); renderEdit(); };
    const grpBtn = el('button', { id: 'evGroupToggle', class: 'ev-tog on', title: 'Switch between NLE video layers (V1/V2/V3…) and Storyline lanes', onclick: () => { prefs.evGroup = group === 'layers' ? 'storylines' : 'layers'; savePrefs(); renderEdit(); } }, group === 'layers' ? '▤ Layers (V1–V' + trackCount + ')' : '▤ Storylines');
    const toggles = tl.lanes.filter(l => l.count || !l.implicit).map(l => el('button', { class: 'ev-toggle' + (hidden.has(l.id) ? ' off' : ''), dataset: { id: l.id }, style: { '--sl': l.color }, title: (hidden.has(l.id) ? 'Show' : 'Hide') + ' this storyline', onclick: () => { hidden.has(l.id) ? hidden.delete(l.id) : hidden.add(l.id); prefs.hiddenLanes = [...hidden]; savePrefs(); renderEdit(); } },
      el('span', { class: 'sw' }), l.name + ' · ' + l.count + ' · ' + S.fmtTime(l.seconds)));
    const head = el('div', { class: 'ev-head' }, el('span', { class: 'muted' }, 'Variant'), vsel, grpBtn, el('span', { class: 'ev-toggles' }, toggles), el('div', { class: 'spacer' }), el('label', { class: 'zoom' }, '🔍', zoom),
      el('span', { class: 'muted ev-sum' }, tl.blocks.length + ' shots · ' + tl.switches.length + ' storyline switches · ' + (tl.gaps.length ? '⚠ ' + tl.gaps.length + ' song gap' + (tl.gaps.length > 1 ? 's' : '') : 'no song gaps')));
    const ruler = el('div', { class: 'ev-ruler', style: { width: W + 'px' } });
    for (let t = t0; t <= t1; t += (pps < 12 ? 10 : 5)) ruler.append(el('span', { class: 'tick', style: { left: x(t) + 'px' } }, S.fmtTime(t)));
    if (ep.inT !== null || ep.outT !== null) {
      const ia = ep.inT !== null ? ep.inT : 0, ib = ep.outT !== null ? ep.outT : epEnd();
      if (ib > ia) ruler.append(el('div', { class: 'ev-io', style: { left: x(ia) + 'px', width: Math.max(2, (ib - ia) * pps) + 'px' }, title: 'In/Out: ' + S.fmtTime(ia, true) + '–' + S.fmtTime(ib, true) }));
    }
    const E = epBuild(tl, W, t0, pps, x);
    const wireLaneDrop = (lane, trNum) => {
      lane.addEventListener('dragover', (e) => { if (e.dataTransfer && e.dataTransfer.types.includes('text/x-sb-page')) { e.preventDefault(); lane.classList.add('drop-target'); } });
      lane.addEventListener('dragleave', () => lane.classList.remove('drop-target'));
      lane.addEventListener('drop', (e) => {
        const pid = e.dataTransfer && e.dataTransfer.getData('text/x-sb-page'); if (!pid) return;
        e.preventDefault(); e.stopPropagation(); lane.classList.remove('drop-target');
        const r = lane.getBoundingClientRect(); const dropT = Math.max(0, t0 + (e.clientX - r.left) / pps);
        evAddShotAt(pid, trNum || 1, dropT);
      });
    };
    const mkBlock = (b, lane) => {
      const p = b.page; const w = Math.max(3, (b.end - b.start) * pps);
      const sl = S.storylineById(doc, b.storyline);
      const isSel = selEid ? b.eid === selEid : p.id === selected;
      const isMulti = selEids.size > 1 && selEids.has(b.eid);
      const blk = el('div', { class: 'ev-block' + (isSel ? ' sel' : '') + (isMulti ? ' multi-sel' : '') + (b.timed ? '' : ' untimed') + (p.role && p.role !== 'linear' ? ' r-' + p.role : '') + (b.locked ? ' locked' : '') + (b.sourceIn > 0 ? ' trim-in' : ''), dataset: { id: p.id, eid: b.eid, track: b.track || 1, storyline: b.storyline }, tabindex: 0, style: { left: x(b.start) + 'px', width: w + 'px', '--sl': sl ? sl.color : '#4dabf7' },
        title: 'V' + (b.track || 1) + ' · Page ' + labels.get(p.id) + (p.title ? ' · ' + p.title : '') + (sl ? ' · ' + sl.name : '') + '\n' + S.fmtTime(b.start, true) + '–' + S.fmtTime(b.end, true) + (b.sourceIn ? ' · from ' + (Math.round(b.sourceIn * 100) / 100) + ' s into the shot' : '') + (b.locked ? '\n🔒 locked' : '\nDrag = move (across layers too) · edges = trim · Alt+drag = slip · Shift/Cmd+click = multi-select') + '\nClick = select · B = split · Enter = preview · double-click = drawer' },
        b.locked ? null : el('span', { class: 'ev-h l' }),
        doc.storylines.length ? el('span', { class: 'sl-dot', title: sl ? sl.name : '' }) : null,
        el('span', { class: 'n' }, (b.locked ? '🔒' : '') + labels.get(p.id)),
        (() => { const bt = b.takeId ? S.blockTake(p, b.takeId) : null; return bt ? el('span', { class: 'ev-badge ev-btake', title: 'Take ' + (bt.index + 1) + ': ' + (bt.take.version || bt.take.name || '') }, 'T' + (bt.index + 1)) : null; })(),
        (() => { const sp = b.speed !== null && b.speed !== undefined ? b.speed : S.speedOf(p); return sp !== 1 ? el('span', { class: 'ev-badge ev-bspd', title: 'Clip speed ' + sp + '×' }, sp + '×') : null; })(),
        w > 40 ? el('span', { class: 't' }, p.title || p.code || '') : null, b.locked ? null : el('span', { class: 'ev-h r' }));
      blk.addEventListener('pointerdown', (e) => evBlockDown(e, b, blk, lane));
      blk.addEventListener('dblclick', () => { drawer = true; select(p.id, b.eid); renderEditor(); });
      return blk;
    };
    let laneEls, nameEls;
    if (group === 'layers') {
      const trNums = []; for (let tr = trackCount; tr >= 1; tr--) trNums.push(tr); // V3, V2, V1 top-to-bottom (higher layer visually on top)
      laneEls = trNums.map(tr => {
        const isH = hiddenTr.has(tr);
        const lane = el('div', { class: 'ev-lane ev-vlayer' + (isH ? ' layer-hidden' : ''), dataset: { id: 'V' + tr, track: String(tr) }, style: { width: W + 'px', '--sl': tr === 1 ? '#4dabf7' : tr === 2 ? '#b67cff' : '#ffd43b' } });
        for (const b of tl.blocks.filter(b => (b.track || 1) === tr && !hidden.has(b.storyline))) lane.append(mkBlock(b, lane));
        wireLaneDrop(lane, tr);
        return lane;
      });
      nameEls = trNums.map(tr => {
        const isH = hiddenTr.has(tr);
        return el('div', { class: 'ev-name' + (isH ? ' layer-hidden' : ''), dataset: { track: String(tr) } },
          el('button', { class: 'ev-thide' + (isH ? ' off' : ''), dataset: { track: String(tr) }, title: (isH ? 'Show' : 'Hide') + ' layer V' + tr, onclick: (e) => { e.stopPropagation(); evToggleTrackHide(tr); } }, isH ? '🚫' : '👁'),
          el('span', { class: 'ev-lname' }, 'V' + tr),
          E.laneMS('V' + tr));
      });
    } else {
      const lanes = tl.lanes.filter(l => (l.count || !l.implicit) && !hidden.has(l.id));
      laneEls = lanes.map(l => {
        const lane = el('div', { class: 'ev-lane', dataset: { id: l.id }, style: { width: W + 'px', '--sl': l.color } });
        for (const b of tl.blocks.filter(b => b.storyline === l.id)) lane.append(mkBlock(b, lane));
        wireLaneDrop(lane, 1);
        return lane;
      });
      nameEls = lanes.map(l => el('div', { class: 'ev-name', style: { '--sl': l.color } }, el('span', { class: 'sw' }), el('span', { class: 'ev-lname' }, l.name), E.laneMS(l.id)));
    }
    const gapEls = tl.gaps.map(g => el('div', { class: 'ev-gap', title: 'Song gap: no storyline has a shot ' + S.fmtTime(g.from, true) + '–' + S.fmtTime(g.to, true) + ' (' + g.seconds + ' s)', style: { left: x(g.from) + 'px', width: Math.max(2, (g.to - g.from) * pps) + 'px' } }, el('span', null, 'gap ' + g.seconds + 's')));
    const swEls = tl.switches.map(s => el('div', { class: 'ev-switch', style: { left: x(s.at) + 'px' }, title: 'Storyline switch at ' + S.fmtTime(s.at, true) }));
    for (const bt of doc.downbeats || []) if (bt >= t0 && bt <= t1) ruler.append(el('span', { class: 'ev-beat down', style: { left: x(bt) + 'px' }, title: 'Downbeat ' + S.fmtTime(bt, true) }));
    for (const bt of doc.beats || []) if (bt >= t0 && bt <= t1) ruler.append(el('span', { class: 'ev-beat', style: { left: x(bt) + 'px' }, title: 'Beat ' + S.fmtTime(bt, true) }));
    { // v5.4: pacing / cut-rhythm strip + red song gaps along the bottom of the ruler
      const pc = S.pacing(doc, { songEnd: (ep.song && ep.song.seconds) || 0 });
      const strip = el('div', { class: 'ev-pacing' });
      const stop = (e) => e.stopPropagation();
      for (const sg of pc.segments) { if (sg.end < t0 || sg.start > t1) continue;
        const d = el('div', { class: 'pc-seg pc-' + sg.pace + (sg.pageId === selected ? ' sel' : ''), dataset: { id: sg.pageId }, style: { left: x(sg.start) + 'px', width: Math.max(2, sg.dur * pps - 1) + 'px', '--pi': String(sg.intensity) },
          title: 'Page ' + sg.label + (sg.title ? ' · ' + sg.title : '') + '\n' + S.fmtTime(sg.start, true) + '–' + S.fmtTime(sg.end, true) + ' · ' + (Math.round(sg.dur * 100) / 100) + ' s (' + sg.pace + ')' });
        d.addEventListener('pointerdown', stop); d.addEventListener('mousedown', stop);
        d.addEventListener('click', (e) => { e.stopPropagation(); select(sg.pageId); epSeek(sg.start); }); strip.append(d); }
      for (const g of pc.gaps) { if (g.to < t0 || g.from > t1) continue;
        const d = el('div', { class: 'pc-gap', style: { left: x(g.from) + 'px', width: Math.max(3, (g.to - g.from) * pps) + 'px' }, title: '⚠ Gap: nothing covers ' + S.fmtTime(g.from, true) + '–' + S.fmtTime(g.to, true) + ' (' + (Math.round(g.seconds * 100) / 100) + ' s)' });
        d.addEventListener('pointerdown', stop); d.addEventListener('mousedown', stop); d.addEventListener('click', (e) => { e.stopPropagation(); epSeek(g.from); }); strip.append(d); }
      ruler.append(strip);
    }
    const track = el('div', { class: 'ev-track', style: { width: W + 'px' } }, ruler, capLane(W, x, pps), el('div', { class: 'ev-lanes' }, laneEls, gapEls, swEls), E.wave, E.ph);
    const capOn = !doc.captions || doc.captions.enabled !== false;
    const capName = el('div', { class: 'ev-name ev-capname' }, el('span', { class: 'ev-lname' }, '💬 Captions'), el('button', { class: 'ev-cadd2', title: 'New caption at the playhead', onclick: (e) => { e.stopPropagation(); capAdd(); } }, '+'));
    const names = el('div', { class: 'ev-names' }, el('div', { class: 'ev-name ruler-pad' }), capName, nameEls, E.songName);
    const scroll = el('div', { class: 'ev-scroll' }, track); epWireSeek(track, scroll);
    scroll.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault();
      const r = scroll.getBoundingClientRect(); const mx = e.clientX - r.left; const tCursor = t0 + (scroll.scrollLeft + mx) / pps;
      const next = Math.max(4, Math.min(80, Math.round((pps * (e.deltaY < 0 ? 1.2 : 0.84)) * 2) / 2));
      if (next === pps) return; prefs.evZoom = next; savePrefs(); renderEdit();
      const sc2 = document.querySelector('#editView .ev-scroll'); if (sc2) sc2.scrollLeft = Math.max(0, (tCursor - t0) * next - mx);
    }, { passive: false });
    const mat = S.hasEditBlocks(doc); const mode = (doc.edit && doc.edit.mode) || 'magnetic';
    const so = evSnapOpts();
    const sOpt = (k, label) => { const cb = el('input', { type: 'checkbox', class: 'ev-sopt-' + k }); cb.checked = !!so[k]; cb.onchange = () => { const o = evSnapOpts(); o[k] = cb.checked; prefs.evSnapOpts = o; savePrefs(); }; return el('label', null, cb, label); };
    const tools = el('div', { class: 'ev-tools' },
      el('button', { id: 'evAddLayer', title: 'Add a new video layer (V' + (trackCount + 1) + ') above V' + trackCount, onclick: evAddLayer }, '+ Layer'),
      el('button', { id: 'evBinToggle', class: 'ev-tog' + (prefs.evBin ? ' on' : ''), title: 'Show / hide the Shot & Pool Bin to drag shots onto any layer', onclick: () => { prefs.evBin = !prefs.evBin; savePrefs(); renderEdit(); } }, '🎞 Shot bin'),
      el('button', { id: 'evSplit', title: 'Razor / Split selected clip or caption at the playhead (B / ⌘B)', onclick: evSplitAtPlayhead }, '✂ Split'),
      el('button', { id: 'evModeToggle', class: 'ev-tog' + (mode === 'magnetic' ? ' on' : ''), title: 'Magnetic = moving/lengthening pushes later clips; Free = clips sit anywhere with gaps', onclick: evToggleMode }, mode === 'magnetic' ? '🧲 Magnetic' : '⇿ Free'),
      el('button', { id: 'evSnap', class: 'ev-tog' + (prefs.evSnap !== false ? ' on' : ''), title: 'Snap clip and caption edges (hold Alt during drag to skip)', onclick: () => { prefs.evSnap = prefs.evSnap === false; savePrefs(); renderEdit(); } }, '🧲 Snap ' + (prefs.evSnap !== false ? 'on' : 'off')),
      prefs.evSnap !== false ? el('span', { class: 'ev-snap-opts' }, sOpt('downbeats', 'Downbeats'), sOpt('beats', 'Beats'), sOpt('words', 'Words')) : null,
      el('span', { class: 'muted ev-mode', title: mat ? 'The timeline is its own edit now (saved as edit.blocks); the board pages are unchanged.' : 'The timeline follows the board (song times and order). Your first drag or trim makes it its own edit.' }, mat ? '✂ Own edit · ' + mode + ' · ' + doc.edit.blocks.length + ' clips' : '⇆ Follows the board'),
      mat ? el('button', { id: 'evRebuild', title: 'Throw the timeline edits away and follow the board again (undo brings them back)', onclick: () => { if (confirm('Rebuild the timeline from the board? Your moves and trims on the timeline are dropped (Undo brings them back). Pages are not changed.')) { mutate(d => { delete d.edit; }); selEid = null; selEids.clear(); toast('Timeline rebuilt from the board'); } } }, '↺ Rebuild from board') : null,
      mat ? el('button', { id: 'evApplyAllTimings', title: 'Copy trimmed Edit clip durations/times back to board pages (canon fields untouched)', onclick: evApplyAllTimingsDialog }, '⏱ Apply timings…') : null,
      mat ? (() => { const used = new Set(doc.edit.blocks.map(x => x.pageId)); const fresh = S.deriveEditBlocks(doc).filter(x => !used.has(x.pageId)); return fresh.length ? el('button', { id: 'evAddNew', title: 'Pages on the board that are not in the timeline edit yet (e.g. new from Mirrage): add them at their board song time', onclick: () => mutate(d => { const bl = S.materializeEdit(d); const have = new Set(bl.map(x => x.id)); let n = bl.length; for (const f of fresh) { let id; do { id = 'e_' + String(++n).padStart(3, '0'); } while (have.has(id)); have.add(id); const c = Object.assign({}, f, { id, start: r3(f.start), duration: r3(f.duration) }); delete c.timed; bl.push(c); } }) }, '＋ ' + fresh.length + ' new on the board') : null; })() : null,
      el('button', { id: 'evRenderAll', title: 'Preload and decode all timeline clips into memory for smooth first-pass playback', onclick: epRenderAllClips }, '⚡ Render all clips'),
      el('span', { class: 'spacer' }),
      el('button', { id: 'evCapOn', class: 'ev-tog' + (capOn ? ' on' : ''), title: 'Show captions on the monitor', onclick: () => mutate(d => { const c = capEnsure(d); c.enabled = !(c.enabled !== false); }) }, capOn ? '💬 Captions on' : '💬 Captions off'),
      el('button', { id: 'evCapStyle', title: 'Caption look: animation, font, size, colours, position', onclick: () => capStylePanel(null) }, 'Aa Style'),
      el('button', { id: 'evCapImport', title: 'Import captions: .srt, .vtt, .lrc (word-timed too), .json (cues, Whisper, ElevenLabs Scribe)', onclick: capImport }, '⤓ Import'),
      el('button', { id: 'evCapExport', title: 'Export the captions as .srt', onclick: capExport }, '⤒ .srt'),
      el('button', { id: 'evCapExportAss', title: 'Export the captions as .ass (SubStation Alpha with positioning & karaoke)', onclick: capExportASS }, '⤒ .ass'),
      el('button', { id: 'evCapExportAlpha', title: 'Export transparent alpha caption overlay (PNG sequence .zip or WebM VP9 Alpha) for DaVinci Resolve', onclick: evExportCaptionsAlphaDialog }, '🎞 Alpha Captions'),
      el('button', { id: 'evExportResolve', title: 'Export 24 fps Resolve timelines (OTIO + caption markers, FCPXML, EDL, CSV)', onclick: evExportMenuDialog }, '🎞 Resolve…'),
      el('button', { id: 'evExportMp4', class: 'primary', title: 'Export the entire edit as MP4 (with or without captions)', onclick: evExportMp4Dialog }, '🎬 Export MP4'));
    const bodyWrap = el('div', { class: 'ev-main' }, prefs.evBin ? evBinPanel(tl) : null, el('div', { class: 'ev-body' }, names, scroll));
    box.append(...[head, el('div', { class: 'ev-top' }, ep.mon, E.transport), tools, el('div', { id: 'evInsp', class: 'ev-bar ev-insp' }), el('div', { id: 'evCueBar', class: 'ev-bar ev-cuebar' }), bodyWrap,
      el('p', { class: 'muted ev-hint' }, 'Layers: higher V tracks win on screen. Drag clips across layers or horizontally · Alt+drag body = slip · B = split · J/K/L = shuttle · I/O = mark range · ↑/↓ = cuts · Shift+Z = fit · F = fullscreen.')].filter(Boolean));
    // v5.7: the playhead keeps its time across edits; only clamp it when the edit really got shorter than it
    if (!ep.playing) { const songKnown = !ep.song.src || ep.song.seconds > 0 || (ep.audio.duration && isFinite(ep.audio.duration)); const end = epEnd(); if (songKnown && ep.t > end) ep.t = Math.max(0, end); if (ep.t < 0) ep.t = 0; ep.clockT = ep.t; }
    scroll.addEventListener('scroll', () => { if (ep.geo && scroll.isConnected) ep.viewT = ep.geo.t0 + scroll.scrollLeft / ep.geo.pps; }, { passive: true });
    const firstView = ep.viewT === undefined || ep.viewT === null;
    if (!firstView) scroll.scrollLeft = Math.max(0, (ep.viewT - t0) * pps);
    if (mainEl && mainEl.scrollTop !== keepMainTop) mainEl.scrollTop = keepMainTop;
    if (box.scrollTop !== keepBoxTop) box.scrollTop = keepBoxTop;
    if (document.scrollingElement && document.scrollingElement.scrollTop !== keepDocTop) document.scrollingElement.scrollTop = keepDocTop;
    epPlayhead(firstView); epTransportState(); evInspector(); evCueBar(); epFrame(true);
  }

  // ---------- v4.3: Edit-tab playback with the song as master clock, waveform, clip-sound mixer ----------
  const REW_SVG = '<svg class="ic-rew" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="2" y="2.5" width="2.2" height="11" rx="0.6" fill="currentColor"/><path d="M13.5 3.1a.6.6 0 0 0-.93-.5L5.2 7.5a.6.6 0 0 0 0 1l7.37 4.9a.6.6 0 0 0 .93-.5V3.1Z" fill="currentColor"/></svg>';
  const EP_POOL_MAX = 24;
  const ep = { playing: false, t: 0, prog: null, segs: new Map(), vidPool: new Map(), imgCache: new Map(), imgOwner: new Map(), viewT: null,
    pre: { running: false, cancel: false, done: 0, total: 0, ok: 0, failed: 0, readyKey: '', tok: 0 },
    audio: new Audio(), song: { src: '', name: '', kind: '', note: '', key: '', peaks: null, seconds: 0 }, mix: S.defaultMix(), mixKey: '',
    mon: null, vids: [], act: 0, img: null, cur: '', raf: 0, clock: 0, clockT: 0, geo: null, ph: null, lastSeek: 0, codec: new Map(), loadTok: 0, shuttle: 0, inT: null, outT: null, loop: false };
  function epAllVids() {
    const out = ep.vids.slice();
    for (const v of ep.vidPool.values()) if (!out.includes(v)) out.push(v);
    return out;
  }
  function epClearPool() {
    ep.pre.cancel = true; ep.pre.running = false; ep.pre.tok++; ep.pre.readyKey = ''; ep.pre.done = 0; ep.pre.total = 0; ep.pre.ok = 0; ep.pre.failed = 0;
    for (const v of ep.vidPool.values()) { try { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); } catch { } }
    ep.vidPool.clear(); ep.imgCache.clear(); ep.imgOwner.clear();
    evSyncRenderBtn();
  }
  ep.audio.preload = 'auto';
  const boardKey = () => (local.name || '') + '/' + (local.jsonPath || local.jsonName || '') + '|' + (doc ? doc.title || '' : '');
  function epMixLoad() { const k = 'sbs.mix:' + boardKey(); if (ep.mixKey !== k) { ep.mixKey = k; ep.mix = S.normMix(safeJson(localStorage.getItem(k))); } return ep.mix; }
  function epMixSave() { try { localStorage.setItem(ep.mixKey, JSON.stringify(ep.mix)); } catch { } epApplyAudio(); }
  function epMonitor() {
    if (ep.mon) return ep.mon;
    const mk = () => { const v = el('video', { class: 'ev-v', playsinline: '', preload: 'auto', hidden: true }); v.muted = true; v.playsInline = true; return v; };
    ep.vids = [mk(), mk()]; ep.img = el('img', { class: 'ev-img', alt: '', hidden: true });
    ep.black = el('div', { class: 'ev-black' }); ep.cap = el('div', { class: 'ev-cap' }); ep.warn = el('div', { class: 'ev-warn', hidden: true });
    ep.capCv = el('canvas', { class: 'ev-capcv', id: 'evCapCv' });
    const fsBtn = el('button', { id: 'evFsBtn', class: 'ev-fsbtn', title: 'Fullscreen monitor (F)', onclick: (e) => { e.stopPropagation(); evToggleFullscreen(); } }, '⛶');
    const fsBar = el('div', { id: 'evFsBar', class: 'ev-fsbar', onclick: (e) => e.stopPropagation() },
      el('button', { id: 'evFsRew', class: 'ev-rew', title: 'Back to beginning (Home)', 'aria-label': 'Back to beginning', html: REW_SVG, onclick: () => epSeek(0) }),
      el('button', { id: 'evFsPlay', class: 'primary', title: 'Play / pause (Space / P)', onclick: epToggle }, ep.playing ? '⏸' : '▶'),
      el('span', { id: 'evFsTime', class: 'ev-time' }, S.fmtTime(ep.t, true) + ' / ' + S.fmtTime(epEnd(), true)),
      el('div', { class: 'spacer' }),
      el('button', { id: 'evFsExit', title: 'Exit fullscreen (Esc / F)', onclick: evToggleFullscreen }, '✕ Exit'));
    ep.mon = el('div', { class: 'ev-monitor' }, el('div', { class: 'ev-screen', id: 'evScreen' }, ep.black, ep.img, ...ep.vids, ep.capCv, fsBtn, fsBar, ep.warn), ep.cap);
    if (document.fonts) { document.fonts.ready.then(epDrawCaptions); document.fonts.addEventListener && document.fonts.addEventListener('loadingdone', epDrawCaptions); }
    if (window.ResizeObserver) new ResizeObserver(() => epDrawCaptions()).observe(ep.mon);
    ep.vids.forEach(v => {
      v.addEventListener('error', () => epClipFailed(v, v.error && v.error.code));
      v.addEventListener('loadeddata', () => { if (!v.videoWidth) epClipFailed(v, 'novideo'); else if (!ep.playing) epFrame(false); });
      v.addEventListener('loadedmetadata', () => epFrame(false)); v.addEventListener('seeked', () => { if (!ep.playing) epFrame(false); });
    });
    ep.audio.addEventListener('ended', () => { if (ep.playing) epPause(); });
    return ep.mon;
  }
  /** A clip that can't play here: try its next source (the _previews copy), else show its still and say why, once per clip. */
  function epClipFailed(v, code) {
    const src = v.getAttribute('src'); if (!src) return; markBad(src);
    const name = v._name || 'this clip';
    const why = code === 4 || code === 'novideo' ? 'Chrome can\u2019t decode its video (codec, e.g. ProRes or 10-bit HEVC)' : code === 2 ? 'the file couldn\u2019t be read (still downloading from Drive?)' : 'it failed to load';
    ep.codec.set(name, why); v.removeAttribute('src'); v._src = ''; v.hidden = true; ep.cur = '';
    if (code === 4 || code === 'novideo') toastMakePreviews('⚠ ' + name + ': ' + why + '. Make playable preview copies (make-previews.command), or export it as H.264 MP4.', 9000);
    epFrame(true);
  }
  /** v4.3: say clearly when a clip can't be decoded by this browser (ProRes, 10-bit HEVC…), once per clip. */
  const codecSaid = new Set();
  function codecWarn(m, code) {
    if (code !== 4 && code !== 3) return; const name = m && (m.name || (m.path || '').split('/').pop()); if (!name || codecSaid.has(name)) return; codecSaid.add(name);
    ep.codec.set(name, 'this browser can’t decode its video (codec, e.g. ProRes or 10-bit HEVC)');
    toastMakePreviews('⚠ ' + name + ' can’t play in this browser (codec, e.g. ProRes or 10-bit HEVC). Make playable preview copies (make-previews.command), or export it as H.264 MP4.', 10000);
  }
  async function epSegsFor(p, takeId) {
    const sk = takeId ? p.id + '::' + takeId : p.id;
    const have = ep.segs.get(sk); if (have) return have; // an array, or the pending promise
    const pg = takeId ? S.resolveBlockPage(p, { takeId }) : p;
    const gen = ep.segGen; const pr = buildSegments(pg, 1280).catch(() => []).then(s => { if (ep.segGen === gen) ep.segs.set(sk, s); return s; }); ep.segs.set(sk, pr); return pr;
  }
  function epEnd() { const P = ep.prog; return Math.max(P ? P.end : 0, ep.song.seconds || 0, ep.audio.duration && isFinite(ep.audio.duration) ? ep.audio.duration : 0); }
  function epNow() {
    const rate = ep.shuttle || 1;
    if (ep.playing && rate > 0 && ep.audio.getAttribute('src') && ep.audio.readyState >= 2 && !ep.audio.paused) return ep.audio.currentTime; // the song is the clock
    return ep.playing ? ep.clockT + ((performance.now() - ep.clock) / 1000) * rate : ep.t;
  }
  function epApplyAudio() {
    const m = ep.mix; ep.audio.muted = !m.song;
    epAllVids().forEach(v => {
      if (!v.hidden && v._page) {
        const laneKey = evGroup() === 'layers' && v._track ? 'V' + v._track : v._lane;
        v.muted = !(ep.playing && (ep.shuttle || 1) > 0 && v._speed > 0 && S.clipAudible(m, v._page, laneKey));
      } else v.muted = true;
    });
    epTransportState();
  }
  function epTransportState() {
    const m = ep.mix; const b = (id) => document.getElementById(id);
    if (b('evPlay')) b('evPlay').textContent = ep.playing ? '⏸' : '▶';
    if (b('evFsPlay')) b('evFsPlay').textContent = ep.playing ? '⏸' : '▶';
    evSyncRenderBtn();
    if (b('evSongOnly')) { b('evSongOnly').classList.toggle('on', m.songOnly); b('evSongOnly').textContent = m.songOnly ? '🔇 Clips muted · song only' : '🔊 Clip sound on'; }
    if (b('evSongMute')) { b('evSongMute').classList.toggle('off', !m.song); b('evSongMute').textContent = m.song ? '🎵 Song on' : '🎵 Song muted'; }
    $$('.ev-ms').forEach(x => { const k = x.dataset.kind, id = x.dataset.id, want = x.dataset.v; const cur = k === 'lane' ? m.lanes[id] : m.clips[id]; x.classList.toggle('on', cur === want); });
    $$('.ev-block').forEach(x => { const c = m.clips[x.dataset.id]; x.classList.toggle('m-mute', c === 'mute'); x.classList.toggle('m-solo', c === 'solo'); });
  }
  function epSetMix(kind, id, val) { const o = kind === 'lane' ? ep.mix.lanes : ep.mix.clips; if (o[id] === val) delete o[id]; else { o[id] = val; if (val === 'solo' && ep.mix.songOnly) { ep.mix.songOnly = false; toast('Clip sound switched on for the solo'); } } epMixSave(); }
  /** Song for this board: a file Lucas picked or dropped (kept in this browser), else the board's song (doc.audio) from the folder or a URL,
   *  else the only audio file in the open folder. Drive-only songs can't be streamed by another site (Google blocks it). */
  async function epLoadSong() {
    const key = boardKey() + '|' + (doc.audio ? doc.audio.path || doc.audio.driveId || '' : ''); if (ep.song.key === key) return; const tok = ++ep.loadTok;
    let src = '', name = '', kind = '', note = '';
    const saved = await idbGet('song:' + boardKey()).catch(() => null);
    if (saved && saved.blob) { src = URL.createObjectURL(saved.blob); name = saved.name || 'song'; kind = 'saved'; }
    else if (doc.audio && (doc.audio.path || doc.audio.url || doc.audio.driveId)) {
      const r = await resolveMedia(doc.audio).catch(() => null); name = doc.audio.name || (doc.audio.path || '').split('/').pop() || 'song';
      if (r && r.playable) { src = r.src; kind = r.kind; } else note = doc.audio.path && !local.kind ? 'The song is in the project folder: open the folder (📂) or load the song file here.' : doc.audio.driveId ? 'The song is only on Drive; Google doesn\u2019t let other sites play Drive files. Open the project folder or load the song file here.' : 'Song file “' + name + '” not found in the folder.';
    } else if (local.kind) {
      const auds = Array.from(local.files.values()).filter(e => e.type === 'audio' && !e.session);
      if (auds.length === 1) { src = await entryUrl(auds[0]); name = auds[0].name; kind = 'folder'; note = 'Using the only audio file in the folder. Set it as the song in ⚙ Project settings to keep it.'; }
    }
    if (tok !== ep.loadTok) return;
    ep.song = { src, name, kind, note, key, peaks: null, seconds: 0 };
    if (ep.audio.getAttribute('src') !== src) { if (src) ep.audio.src = src; else ep.audio.removeAttribute('src'); }
    if (src) epPeaks(src, tok);
    if (view === 'edit') renderEdit();
  }
  const peakCache = new Map();
  async function epPeaks(src, tok) {
    try {
      let pk = peakCache.get(src);
      if (!pk) {
        const buf = await (await fetch(src)).arrayBuffer(); const AC = window.AudioContext || window.webkitAudioContext; const ac = new AC();
        const ab = await ac.decodeAudioData(buf); ac.close && ac.close();
        const chans = []; for (let c = 0; c < Math.min(2, ab.numberOfChannels); c++) chans.push(ab.getChannelData(c));
        pk = S.audioPeaks(chans, ab.sampleRate, 50); peakCache.set(src, pk);
      }
      if (tok !== ep.loadTok) return; ep.song.peaks = pk; ep.song.seconds = pk.seconds; if (view === 'edit') renderEdit();
    } catch (e) { if (tok === ep.loadTok) { ep.song.note = 'Couldn\u2019t draw the waveform (' + e.message + '); the song still plays.'; if (view === 'edit') renderEdit(); } }
  }
  async function epSaveSong(file) {
    if (!file || !(/^audio\//.test(file.type) || /\.(mp3|wav|aiff?|m4a|aac|flac|ogg)$/i.test(file.name))) return toast('That is not an audio file');
    await idbSet('song:' + boardKey(), { blob: file, name: file.name, at: Date.now() }).catch(e => toast('Could not keep the song in this browser: ' + e.message));
    ep.song.key = ''; await epLoadSong(); toast('🎵 ' + file.name + ' loaded under the edit (kept in this browser for this board)');
  }
  function epSongDialog() {
    const inp = el('input', { type: 'file', accept: 'audio/*,.wav,.mp3,.m4a,.aif,.aiff,.flac', hidden: true, onchange: () => { closeModal(); epSaveSong(inp.files[0]); } });
    modal(el('div', null, el('h2', null, '🎵 Song under the edit'), inp,
      el('p', { class: 'muted' }, 'Now: ' + (ep.song.src ? ep.song.name + ' (' + ({ saved: 'kept in this browser', local: 'from the project folder', folder: 'from the project folder', url: 'web link', remote: 'online' }[ep.song.kind] || ep.song.kind) + ')' : 'no song loaded')),
      el('div', { class: 'modal-actions', style: { justifyContent: 'flex-start', flexWrap: 'wrap' } },
        el('button', { class: 'primary ev-song-file', onclick: () => inp.click() }, 'Choose audio file…'),
        hasFolder() && local.kind === 'fsa' ? el('button', { onclick: () => pickFromFolder(null, 'audio', (rel) => { mutate(d => { d.audio = { path: rel, url: '', driveId: '', name: rel.split('/').pop() }; }); idbSet('song:' + boardKey(), null).catch(() => {}); ep.song.key = ''; closeModal(); epLoadSong(); }) }, 'Pick from the project folder (saved as the board\u2019s song)') : null,
        ep.song.kind === 'saved' ? el('button', { class: 'danger', onclick: async () => { await idbSet('song:' + boardKey(), null).catch(() => {}); ep.song.key = ''; closeModal(); epLoadSong(); } }, 'Forget the kept song') : null,
        el('button', { onclick: closeModal }, 'Close')),
      el('p', { class: 'muted', style: { fontSize: '12px' } }, 'Tip: you can also drop an audio file on the song lane. A chosen file stays in this browser (not in the board file). Song time = the page song times, so the file should start at 0:00 of the song.')));
  }
  function epSeek(t) {
    ep.t = Math.max(0, Math.min(epEnd() || 0, t)); ep.clockT = ep.t; ep.clock = performance.now();
    if (ep.audio.getAttribute('src')) { try { ep.audio.currentTime = ep.t; } catch { } }
    epFrame(true); epPlayhead(true);
  }
  function epPlay() {
    if (!ep.prog || !ep.prog.items.length) return toast('No shots on the song timeline yet');
    if (ep.loop && ep.inT !== null && ep.outT !== null && ep.outT > ep.inT && (ep.t < ep.inT || ep.t >= ep.outT - 0.05)) ep.t = ep.inT;
    else if (ep.t >= epEnd() - 0.05) ep.t = Math.max(0, ep.prog.start);
    if (!ep.shuttle || ep.shuttle < 0) ep.shuttle = 1;
    ep.playing = true; ep.clockT = ep.t; ep.clock = performance.now();
    if (ep.audio.getAttribute('src')) { try { ep.audio.currentTime = ep.t; ep.audio.playbackRate = Math.max(0.5, Math.min(2, ep.shuttle)); } catch { } ep.audio.play().catch(() => { /* no song: clock runs on its own */ }); }
    epApplyAudio(); cancelAnimationFrame(ep.raf); const loop = () => { if (!ep.playing) return; epTick(); ep.raf = requestAnimationFrame(loop); }; ep.raf = requestAnimationFrame(loop); epFrame(true);
  }
  function epPause() {
    ep.t = epNow(); ep.playing = false; ep.shuttle = 0; cancelAnimationFrame(ep.raf); ep.audio.pause(); try { ep.audio.playbackRate = 1; } catch { } epAllVids().forEach(v => { v.pause(); }); epApplyAudio(); epPlayhead();
  }
  function epToggle() { ep.playing ? epPause() : epPlay(); }
  function epTick() {
    ep.t = epNow();
    if (ep.shuttle < 0 && ep.t <= 0) { ep.t = 0; epPause(); return; }
    if (ep.loop && ep.inT !== null && ep.outT !== null && ep.outT > ep.inT && ep.t >= ep.outT) { epSeek(ep.inT); return; }
    if (ep.t >= epEnd()) { ep.t = epEnd(); epPause(); return; }
    epFrame(false); epPlayhead(true);
  }
  function epPlayhead(follow) {
    if (!ep.geo || !ep.ph || !ep.ph.isConnected) return; const x = (ep.t - ep.geo.t0) * ep.geo.pps; ep.ph.style.transform = 'translateX(' + x + 'px)';
    const txt = S.fmtTime(ep.t, true) + ' / ' + S.fmtTime(epEnd(), true);
    const tm = document.getElementById('evTime'); if (tm) tm.textContent = txt;
    const ft = document.getElementById('evFsTime'); if (ft) ft.textContent = txt;
    if (follow) { const sc = ep.ph.closest('.ev-scroll'); if (sc && (x < sc.scrollLeft + 20 || x > sc.scrollLeft + sc.clientWidth - 60)) sc.scrollLeft = Math.max(0, x - sc.clientWidth * 0.25); }
  }
  /** Draw the picture for ep.t: black in gaps, the clip at the right source time (speed, in/out, cuts), or the page still. */
  function epFrame(force) { epFrame0(force); epDrawCaptions(); }
  function epFrame0(force) {
    if (!ep.mon || !ep.prog) return; const t = ep.t; const it = S.programAt(ep.prog.items, t);
    const showOnly = (node) => { [ep.img, ...epAllVids()].forEach(n => { if (n !== node) n.hidden = true; }); if (node) node.hidden = false; };
    if (!it || !it.block) {
      if (ep.cur !== 'black') { ep.cur = 'black'; showOnly(null); epAllVids().forEach(v => v.pause()); ep.cap.textContent = it || (t > ep.prog.start && t < ep.prog.end) ? 'song gap — no shot here' : (t < ep.prog.start ? 'before the first shot' : 'end'); ep.warn.hidden = true; }
      return;
    }
    const b = it.block, p = b.page, si = b.sourceIn || 0, d = b.end - b.start + si, x = t - b.start + si; // v4.5: sourceIn = start inside the page's own picture
    const sk = b.takeId ? p.id + '::' + b.takeId : p.id;
    const segs = ep.segs.get(sk); if (!Array.isArray(segs)) { epSegsFor(p, b.takeId).then(() => { const now = ep.prog && S.programAt(ep.prog.items, ep.t); if (now && now.block && (now.block.eid || now.block.id) === (b.eid || b.id)) epFrame(true); }); return; }
    if (!segs.length) { if (ep.cur !== sk + ':none') { ep.cur = sk + ':none'; showOnly(null); ep.cap.textContent = epCaption(p, null); } return; }
    const durs = segs.map(s => (s.isCut ? s.dur : d)); const c = S.cutAt(durs, d, x); const sg0 = segs[c.k]; const key = (b.eid || p.id) + ':' + (b.takeId || '') + ':' + c.k + ':' + c.loop;
    const sg = b.speed !== null && b.speed !== undefined ? Object.assign({}, sg0, { speed: b.speed }) : sg0; // v4.5: a block's speed override
    const srcs = sg.kind === 'video' ? usable(sg.srcs || []) : [];
    if (srcs.length) {
      // v5.7: the same shot can be on the timeline more than once (duplicated clips): prefer the element already serving THIS clip, then one
      // primed for it, then the pooled / any element holding the src (one element is reused clip after clip, re-seeked at each cut)
      const src = srcs[0]; const ceid = b.eid || p.id; const owned = epAllVids().filter(z => z._src === src);
      let v = owned.find(z => z._eid === ceid) || owned.find(z => z._preEid === ceid && z.hidden) || ep.vidPool.get(src) || owned[0] || ep.vids[(ep.act + 1) % 2];
      if (v && !v.isConnected && ep.capCv && ep.capCv.parentNode) ep.capCv.parentNode.insertBefore(v, ep.capCv);
      if (v._src !== src) { v._src = src; v._fresh = true; v._preEid = ''; v.src = src; v._name = (sg.media && (sg.media.name || (sg.media.path || '').split('/').pop())) || 'clip'; }
      v._eid = ceid; v._page = p.id; v._lane = b.storyline; v._track = b.track || 1; v._speed = sg.speed;
      const rate = Math.min(16, Math.max(0.0625, Math.abs(sg.speed || 1))); if (v.playbackRate !== rate) { v.playbackRate = rate; v.defaultPlaybackRate = rate; }
      if (v.readyState >= 1) {
        const want = S.clipTime(sg.media, sg.speed || 1, c.x, durs[c.k], v.duration); if (v._fresh || v._key !== key) { v._fresh = false; v._key = key; force = true; }
        if (!ep.playing || sg.speed < 0) { if (!v.paused) v.pause(); if ((force || Math.abs(v.currentTime - want) > 0.04) && !v.seeking && performance.now() - ep.lastSeek > (ep.playing ? 40 : 0)) { ep.lastSeek = performance.now(); try { v.currentTime = want; } catch { } } }
        else {
          const m = sg.media || {};
          if (m.out !== undefined && v.currentTime >= m.out - 0.02) { if (!v.paused) v.pause(); }
          else if ((force || ep.cur !== key || Math.abs(v.currentTime - want) > 0.25) && !v.seeking) { try { v.currentTime = want; } catch { } }
          if (v.paused && !(m.out !== undefined && v.currentTime >= m.out - 0.02)) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
        }
      }
      if (ep.cur !== key) ep.img._tok = Math.random(); // a still that is still loading for the previous shot must not cover this clip
      if (v.readyState >= 2) { const vi = ep.vids.indexOf(v); if (vi >= 0) ep.act = vi; showOnly(v); epAllVids().forEach(z => { if (z !== v && !z.paused) z.pause(); }); }
      if (ep.cur !== key) { ep.cur = key; ep.cap.textContent = epCaption(p, sg, c); ep.warn.hidden = true; epApplyAudio(); epPreload(it); }
      return;
    }
    if (ep.cur !== key) {
      ep.cur = key; epAllVids().forEach(v => v.pause()); ep.cap.textContent = epCaption(p, sg, c);
      const name = sg.media && (sg.media.name || (sg.media.path || '').split('/').pop()); const why = name && (ep.codec.get(name) || (sg.kind === 'video' ? 'it didn’t play in this browser (unsupported codec such as ProRes or 10-bit HEVC, or the file can’t be read yet)' : ''));
      ep.warn.hidden = !why; if (why) setWarnWithButton(ep.warn, '⚠ ' + name + ': ' + why + '. Make a playable preview copy (make-previews.command).');
      else if (sg.kind !== 'video' && isVidMedia(sg.media) && !local.kind) { ep.warn.hidden = false; ep.warn.textContent = 'Clip not reachable here — open the project folder (📂) to play clips. Showing the still.'; }
      loadStill(ep.img, sg, p, () => { if (ep.cur === key) showOnly(null); }, () => { if (ep.cur === key) showOnly(ep.img); });
      epPreload(it);
    }
  }
  /** Load the next shot's clip into the spare video element so the cut is instant. */
  async function epPreload(it) {
    const items = ep.prog.items; const i = items.indexOf(it); const nx = items.slice(i + 1).find(x => x.block); if (!nx) return;
    const segs = await epSegsFor(nx.block.page, nx.block.takeId); const sg = segs && segs[0]; const src = sg && sg.kind === 'video' ? usable(sg.srcs || [])[0] : null; if (!src) return;
    const spare = ep.vids[(ep.act + 1) % 2]; const nxEid = nx.block.eid || nx.block.page.id;
    const holders = epAllVids().filter(v => v._src === src);
    // v5.7: if the only element holding this src is the one on screen (the next clip is the same shot again, e.g. a duplicated clip),
    // prime the spare element at the next clip's in-point instead of making the visible one jump at the cut
    if (holders.some(v => v.hidden)) return;
    if (!spare.hidden || holders.includes(spare)) return;
    spare._src = src; spare._fresh = true; spare._preEid = nxEid; spare.src = src; spare._name = sg.media && (sg.media.name || (sg.media.path || '').split('/').pop());
    if (holders.length) { const nb = nx.block, d0 = Math.max(0.1, nb.end - nb.start + (nb.sourceIn || 0)), sp = nb.speed !== null && nb.speed !== undefined ? nb.speed : (sg.speed || 1);
      spare.addEventListener('loadedmetadata', () => { if (spare._preEid === nxEid && spare._src === src) { try { spare.currentTime = S.clipTime(sg.media, sp, nb.sourceIn || 0, d0, spare.duration); } catch { } } }, { once: true }); }
  }
  /** v5.6: Render all clips — sequentially / in small bounded batches preload, decode, and seek-prime every timeline clip. */
  function epProgCacheKey() {
    if (!ep.prog || !ep.prog.items) return '';
    return ep.prog.items.filter(it => it.block).map(it => (it.block.eid || it.block.id) + ':' + (it.block.takeId || '') + ':' + (it.block.sourceIn || 0) + ':' + epMediaKey(it.block)).join('|');
  }
  /** v5.7: what a timeline clip actually shows (its page / per-clip take media), so a new take pick invalidates "clips ready". */
  function epMediaKey(b) { const pg = b.takeId ? S.resolveBlockPage(b.page, { takeId: b.takeId }) : b.page; return pg ? mkey(pageClip(pg)) + '#' + mkey(pg.image) + '#' + ((pg.cuts && pg.cuts.length) || 0) : ''; }
  /** v5.7: forget every cached segment / pooled <video> / decoded still that belongs to page `pageId` (after its picked take changed). */
  function epEvictPage(pageId) {
    if (!pageId) return;
    for (const k of [...ep.segs.keys()]) if (k === pageId || String(k).startsWith(pageId + '::')) ep.segs.delete(k);
    for (const [src, v] of [...ep.vidPool]) if (v._pids && v._pids.has(pageId)) { ep.vidPool.delete(src); try { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); } catch { } }
    for (const [u, owners] of [...ep.imgOwner]) if (owners.has(pageId)) { ep.imgOwner.delete(u); ep.imgCache.delete(u); }
    ep.vids.forEach(v => { if (v._page === pageId) v._key = ''; });
    thumbCache.delete(pageId); ep.cur = ''; ep.pre.readyKey = ''; evSyncRenderBtn();
  }
  function evSyncRenderBtn() {
    const btn = document.getElementById('evRenderAll'); if (!btn) return;
    const pr = ep.pre;
    btn.classList.remove('rendering', 'ready');
    btn.style.removeProperty('--prog');
    if (pr.running) {
      const pct = pr.total ? Math.round((pr.done / pr.total) * 100) : 0;
      btn.classList.add('rendering');
      btn.style.setProperty('--prog', pct + '%');
      btn.textContent = pr.cancel ? 'Cancelling…' : ('⏳ Rendering ' + pr.done + '/' + pr.total + '… (Cancel)');
      btn.title = 'Click to cancel pre-rendering clips';
    } else if (pr.readyKey && pr.readyKey === epProgCacheKey() && pr.total > 0) {
      btn.classList.add('ready');
      btn.textContent = pr.failed ? ('✓ ' + pr.ok + '/' + pr.total + ' clips ready') : ('✓ All ' + pr.total + ' clips ready');
      btn.title = 'All timeline clips are decoded in memory. Click to refresh.';
    } else {
      btn.textContent = '⚡ Render all clips';
      btn.title = 'Preload and decode all timeline clips into memory for smooth first-pass playback';
    }
  }
  function epPrimeVideo(src, wantTime, name) {
    return new Promise((resolve) => {
      const existing = ep.vidPool.get(src);
      if (existing && existing.readyState >= 2 && existing.videoWidth > 0) {
        if (isFinite(wantTime) && Math.abs(existing.currentTime - wantTime) > 0.05) {
          let done = false;
          const fin = () => { if (done) return; done = true; resolve({ ok: true, video: existing, pooled: true }); };
          const tm = setTimeout(fin, 1500);
          existing.addEventListener('seeked', () => { clearTimeout(tm); fin(); }, { once: true });
          try { existing.currentTime = wantTime; } catch { clearTimeout(tm); fin(); }
          return;
        }
        return resolve({ ok: true, video: existing, pooled: true });
      }
      const v = el('video', { class: 'ev-v', playsinline: '', preload: 'auto', hidden: true });
      v.muted = true; v.playsInline = true; v._src = src; v._name = name || 'clip'; v._fresh = false;
      let settled = false;
      const cleanup = () => { v.removeEventListener('loadeddata', onReady); v.removeEventListener('canplay', onReady); v.removeEventListener('error', onErr); };
      const finish = (ok) => {
        if (settled) return; settled = true; clearTimeout(timer); cleanup();
        if (!ok) { try { v.removeAttribute('src'); v.load(); } catch { } return resolve({ ok: false, video: null, pooled: false }); }
        if (isFinite(wantTime) && wantTime > 0.05 && (!isFinite(v.duration) || wantTime < v.duration - 0.05)) {
          let sd = false;
          const sfin = () => { if (sd) return; sd = true; resolve({ ok: true, video: v, pooled: false }); };
          const stm = setTimeout(sfin, 1500);
          v.addEventListener('seeked', () => { clearTimeout(stm); sfin(); }, { once: true });
          try { v.currentTime = wantTime; } catch { clearTimeout(stm); sfin(); }
          return;
        }
        resolve({ ok: true, video: v, pooled: false });
      };
      const onReady = () => { if (v.readyState >= 2) finish(v.videoWidth > 0); };
      const onErr = () => { markBad(src); finish(false); };
      const timer = setTimeout(() => finish(v.readyState >= 2 && v.videoWidth > 0), 8000);
      v.addEventListener('loadeddata', onReady);
      v.addEventListener('canplay', onReady);
      v.addEventListener('error', onErr);
      v.src = src;
      try { v.load(); } catch { }
    });
  }
  function epOwnImg(u, pid) { (ep.imgOwner.get(u) || (ep.imgOwner.set(u, new Set()), ep.imgOwner.get(u))).add(pid); }
  async function epRenderAllClips() {
    if (!doc) return;
    if (ep.pre.running) { ep.pre.cancel = true; evSyncRenderBtn(); return; }
    if (!ep.prog) ep.prog = S.editProgram(doc, evProgOpts());
    const items = (ep.prog && ep.prog.items || []).filter(it => it.block);
    const seen = new Set(); const clips = [];
    for (const it of items) {
      const b = it.block, p = b.page;
      const sk = b.takeId ? p.id + '::' + b.takeId : p.id;
      if (seen.has(sk)) continue;
      seen.add(sk); clips.push({ it, b, p, sk });
    }
    if (!clips.length) { toast('No clips on the timeline to render'); return; }
    const tok = ++ep.pre.tok;
    Object.assign(ep.pre, { running: true, cancel: false, done: 0, total: clips.length, ok: 0, failed: 0, readyKey: '' });
    evSyncRenderBtn();
    // Prime song audio in parallel if loaded and not yet ready
    const songWait = (ep.audio.getAttribute('src') && ep.audio.readyState < 2)
      ? new Promise(res => {
          const tm = setTimeout(res, 3000);
          const done = () => { clearTimeout(tm); res(); };
          ep.audio.addEventListener('canplay', done, { once: true });
          ep.audio.addEventListener('error', done, { once: true });
          try { ep.audio.load(); } catch { done(); }
        })
      : Promise.resolve();
    const processOne = async ({ b, p }) => {
      if (ep.pre.cancel || ep.pre.tok !== tok) return;
      let clipOk = false;
      try {
        const segs = await epSegsFor(p, b.takeId);
        if (ep.pre.cancel || ep.pre.tok !== tok) return;
        if (!segs || !segs.length) { clipOk = true; }
        else {
          const si = b.sourceIn || 0, d = Math.max(0.1, b.end - b.start + si);
          const durs = segs.map(s => (s.isCut ? s.dur : d));
          let anyOk = false;
          for (let k = 0; k < segs.length; k++) {
            if (ep.pre.cancel || ep.pre.tok !== tok) return;
            const sg0 = segs[k];
            const sg = b.speed !== null && b.speed !== undefined ? Object.assign({}, sg0, { speed: b.speed }) : sg0;
            const srcs = sg.kind === 'video' ? usable(sg.srcs || []) : [];
            if (srcs.length) {
              let loaded = false;
              for (const src of srcs) {
                if (ep.pre.cancel || ep.pre.tok !== tok) return;
                const want = S.clipTime(sg.media, sg.speed || 1, k === 0 ? si : 0, durs[k], Infinity);
                const name = (sg.media && (sg.media.name || (sg.media.path || '').split('/').pop())) || 'clip';
                const r = await epPrimeVideo(src, isFinite(want) ? want : 0, name);
                if (ep.pre.cancel || ep.pre.tok !== tok) {
                  if (r.video && !r.pooled) { try { r.video.removeAttribute('src'); r.video.load(); } catch { } }
                  return;
                }
                if (r.ok && r.video) {
                  (r.video._pids || (r.video._pids = new Set())).add(p.id);
                  if (!r.pooled) {
                    if (ep.vidPool.size < EP_POOL_MAX) {
                      r.video.addEventListener('error', () => epClipFailed(r.video, r.video.error && r.video.error.code));
                      r.video.addEventListener('seeked', () => { if (!ep.playing) epFrame(false); });
                      if (ep.capCv && ep.capCv.parentNode) ep.capCv.parentNode.insertBefore(r.video, ep.capCv);
                      ep.vidPool.set(src, r.video);
                    } else {
                      try { r.video.removeAttribute('src'); r.video.load(); } catch { }
                    }
                  }
                  loaded = true; anyOk = true; break;
                }
              }
              if (!loaded && sg.stills && sg.stills.length) {
                const u = usable(sg.stills)[0];
                if (u) { const im = await probeImg(u); if (im) { await im.decode().catch(() => {}); ep.imgCache.set(u, im); epOwnImg(u, p.id); anyOk = true; } }
              }
            } else if (sg.stills && sg.stills.length) {
              for (const u of usable(sg.stills)) {
                if (ep.pre.cancel || ep.pre.tok !== tok) return;
                if (ep.imgCache.has(u)) { epOwnImg(u, p.id); anyOk = true; break; }
                const im = await probeImg(u);
                if (im) { await im.decode().catch(() => {}); ep.imgCache.set(u, im); epOwnImg(u, p.id); anyOk = true; break; }
              }
            } else {
              anyOk = true;
            }
          }
          clipOk = anyOk;
        }
      } catch { clipOk = false; }
      if (ep.pre.tok !== tok) return;
      ep.pre.done++;
      if (clipOk) ep.pre.ok++; else ep.pre.failed++;
      evSyncRenderBtn();
      await new Promise(r => setTimeout(r, 0));
    };
    const CONC = 2;
    let cursor = 0;
    const worker = async () => {
      while (cursor < clips.length && !ep.pre.cancel && ep.pre.tok === tok) {
        const idx = cursor++;
        await processOne(clips[idx]);
      }
    };
    await Promise.all([songWait, ...Array.from({ length: Math.min(CONC, clips.length) }, worker)]);
    if (ep.pre.tok !== tok) return;
    const wasCancel = ep.pre.cancel;
    ep.pre.running = false; ep.pre.cancel = false;
    if (wasCancel) {
      ep.pre.readyKey = '';
      evSyncRenderBtn();
      toast('Render cancelled (' + ep.pre.ok + '/' + ep.pre.total + ' clips ready)');
    } else {
      ep.pre.readyKey = epProgCacheKey();
      evSyncRenderBtn();
      if (view === 'edit' && ep.mon) epFrame(true);
      toast(ep.pre.failed
        ? (ep.pre.ok + '/' + ep.pre.total + ' clips ready (' + ep.pre.failed + ' could not be decoded)')
        : ('All ' + ep.pre.total + ' clips ready for smooth playback'));
    }
  }
  function epCaption(p, sg, c) {
    const L = lyr(p);
    return 'Page ' + pageNumber(p.id) + (p.title ? ' · ' + p.title : '') + (sg && sg.isCut ? ' · cut ' + (c.k + 1) : '') + (sg && sg.speed && sg.speed !== 1 ? ' · ' + (sg.speed < 0 ? '◀ ' : '') + Math.round(Math.abs(sg.speed) * 100) + '%' : '') + (L ? '  —  ' + L : '');
  }
  function epWave(W, t0, pps) {
    const H = 56; const cv = el('canvas', { class: 'ev-wavecv', width: Math.min(16000, Math.max(1, Math.round(W))), height: H, style: { width: W + 'px', height: H + 'px' } });
    const pk = ep.song.peaks; if (!pk) return cv;
    const g = cv.getContext('2d'); const sx = cv.width / W; g.fillStyle = '#7ee0a8';
    for (let px = 0; px < cv.width; px++) {
      const a = t0 + (px / sx) / pps, z = t0 + ((px + 1) / sx) / pps; const i0 = Math.max(0, Math.floor(a * pk.perSec)), i1 = Math.min(pk.peaks.length, Math.ceil(z * pk.perSec));
      let mx = 0; for (let i = i0; i < i1; i++) if (pk.peaks[i] > mx) mx = pk.peaks[i];
      const h = Math.max(mx > 0 ? 1 : 0, mx * (H - 6)); g.fillRect(px, (H - h) / 2, 1, h);
    }
    return cv;
  }
  /** Transport, monitor, song lane and playhead for renderEdit (re-created on every render; playback state lives in ep). */
  function epBuild(tl, W, t0, pps, x, laneIds) {
    epMixLoad(); epMonitor(); ep.prog = S.editProgram(doc, evProgOpts()); ep.segs.clear(); ep.segGen = (ep.segGen || 0) + 1; ep.cur = ''; ep.geo = { t0, pps };
    epLoadSong();
    const m = ep.mix;
    const transport = el('div', { class: 'ev-transport' },
      el('button', { id: 'evRew', class: 'ev-rew', title: 'Back to beginning (Home)', 'aria-label': 'Back to beginning', html: REW_SVG, onclick: () => epSeek(0) }),
      el('button', { id: 'evPlay', class: 'primary', title: 'Play / pause the edit with the song (P)', onclick: epToggle }, ep.playing ? '⏸' : '▶'),
      el('button', { id: 'evFs', title: 'Fullscreen monitor with captions (F)', onclick: evToggleFullscreen }, '⛶'),
      el('span', { id: 'evTime', class: 'ev-time' }, S.fmtTime(ep.t, true) + ' / ' + S.fmtTime(epEnd(), true)),
      el('button', { id: 'evSongOnly', class: 'ev-tog' + (m.songOnly ? ' on' : ''), title: 'Master: only the song plays (all clip sound muted). Switch off to hear clip sound, then mute / solo lanes or clips.', onclick: () => { ep.mix.songOnly = !ep.mix.songOnly; epMixSave(); } }, m.songOnly ? '🔇 Clips muted · song only' : '🔊 Clip sound on'),
      el('button', { id: 'evSongMute', class: 'ev-tog' + (m.song ? '' : ' off'), title: 'Song on / muted (it stays the clock)', onclick: () => { ep.mix.song = !ep.mix.song; epMixSave(); } }, m.song ? '🎵 Song on' : '🎵 Song muted'),
      el('button', { id: 'evLoadSong', onclick: epSongDialog, title: 'Choose the song file' }, ep.song.src ? '🎵 ' + ep.song.name : '🎵 Load song…'),
      epClipMix(),
      (ep.inT !== null || ep.outT !== null) ? el('span', { class: 'ev-io-ctrl' },
        el('button', { id: 'evLoop', class: 'ev-tog' + (ep.loop ? ' on' : ''), title: 'Loop between In and Out (I / O)', onclick: epToggleLoop }, '🔁 ' + S.fmtTime(ep.inT || 0, true) + '–' + S.fmtTime(ep.outT !== null ? ep.outT : epEnd(), true)),
        el('button', { id: 'evClearIO', title: 'Clear In / Out range', onclick: epClearIO }, '✕')) : null,
      Object.keys(m.lanes).length || Object.keys(m.clips).length ? el('button', { class: 'ev-clearmix', title: 'Clear all mutes and solos', onclick: () => { ep.mix.lanes = {}; ep.mix.clips = {}; epMixSave(); } }, 'clear M/S') : null);
    const note = ep.song.note || (!ep.song.src ? 'No song loaded: the edit plays silent on its own clock. Load the song (🎵) or drop an audio file here.' : '');
    const wave = el('div', { class: 'ev-wave' + (ep.song.src ? '' : ' empty'), style: { width: W + 'px' } }, epWave(W, t0, pps), note ? el('span', { class: 'ev-wavenote' }, note) : null);
    wave.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); wave.classList.add('drop'); } });
    wave.addEventListener('dragleave', () => wave.classList.remove('drop'));
    wave.addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files[0]; if (!f) return; e.preventDefault(); e.stopPropagation(); wave.classList.remove('drop'); epSaveSong(f); });
    const ph = ep.ph = el('div', { class: 'ev-playhead' });
    const laneMS = (id) => el('span', { class: 'ev-lms' }, el('button', { class: 'ev-ms', dataset: { kind: 'lane', id, v: 'mute' }, title: 'Mute this lane\u2019s clip sound', onclick: (e) => { e.stopPropagation(); epSetMix('lane', id, 'mute'); } }, 'M'), el('button', { class: 'ev-ms', dataset: { kind: 'lane', id, v: 'solo' }, title: 'Solo this lane (only soloed lanes are heard)', onclick: (e) => { e.stopPropagation(); epSetMix('lane', id, 'solo'); } }, 'S'));
    return { transport, wave, ph, laneMS, songName: el('div', { class: 'ev-name ev-songname' }, '🎵 Song') };
  }
  function epClipMix() {
    const sel = selected && ep.prog && ep.prog.timeline.blocks.find(b => b.id === selected);
    const n = sel ? el('span', { class: 'ev-clipmix' }, 'Page ' + pageNumber(sel.id) + ' sound ', el('button', { class: 'ev-ms', dataset: { kind: 'clip', id: sel.id, v: 'mute' }, title: 'Mute this clip', onclick: () => epSetMix('clip', sel.id, 'mute') }, 'M'), el('button', { class: 'ev-ms', dataset: { kind: 'clip', id: sel.id, v: 'solo' }, title: 'Solo this clip (only soloed clips are heard)', onclick: () => epSetMix('clip', sel.id, 'solo') }, 'S')) : el('span', { class: 'muted ev-clipmix' }, 'Select a block for its M / S');
    const old = document.querySelector('.ev-transport .ev-clipmix'); if (old) { old.replaceWith(n); epTransportState(); } return n;
  }
  /** Click / drag on the ruler, the song lane or empty lane space = seek / scrub. */
  function epWireSeek(track, scroll) {
    const tAt = (e) => { const r = track.getBoundingClientRect(); return ep.geo.t0 + (e.clientX - r.left) / ep.geo.pps; };
    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.ev-block,button,.ev-gap span')) return;
      if (!e.target.closest('.ev-ruler,.ev-wave,.ev-lane,.ev-playhead,.ev-gap')) return;
      e.preventDefault(); const was = ep.playing; if (was) epPause(); epSeek(tAt(e)); track.setPointerCapture(e.pointerId);
      const mv = (ev) => epSeek(tAt(ev)); const up = () => { track.removeEventListener('pointermove', mv); track.removeEventListener('pointerup', up); if (was) epPlay(); };
      track.addEventListener('pointermove', mv); track.addEventListener('pointerup', up);
    });
  }
  // ---------- v4.5: timeline editing (edit blocks), snapping, inspector, captions lane / overlay / style ----------
  let selEid = null, selCue = null; const r3 = (v) => Math.round(v * 1000) / 1000;
  const evFps = () => doc.fps || 24;
  // ---------- v5.0: Phase 2 multi-layer Edit, Shot Bin, NLE mechanics, J/K/L & I/O, Captions Phase 2 ----------
  let selEids = new Set(), selWordIdx = -1;
  let tapState = { active: false, cid: null, words: [], idx: 0 };
  const evGroup = () => (prefs.evGroup === 'storylines' ? 'storylines' : 'layers');
  const evSnapOpts = () => Object.assign({ edges: true, downbeats: true, beats: false, words: true }, prefs.evSnapOpts || {});
  const evHiddenTracks = () => new Set((prefs.hiddenTracks || []).map(Number).filter(n => n >= 1));
  const evProgOpts = () => ({ hidden: prefs.hiddenLanes || [], hiddenTracks: [...evHiddenTracks()] });

  function evAddLayer() {
    mutate(d => { S.materializeEdit(d); d.edit.tracks = S.editTrackCount(d) + 1; });
    toast('Added video layer V' + S.editTrackCount(doc));
  }
  function evToggleTrackHide(tr) {
    const s = evHiddenTracks(); s.has(tr) ? s.delete(tr) : s.add(tr);
    prefs.hiddenTracks = [...s]; savePrefs(); renderEdit();
  }
  function evToggleMode() {
    mutate(d => { S.materializeEdit(d); d.edit.mode = (d.edit.mode || 'magnetic') === 'magnetic' ? 'free' : 'magnetic'; });
    toast('Edit mode: ' + ((doc.edit && doc.edit.mode) || 'magnetic'));
  }
  /** Add a board/pool shot onto `track` at song time `startT`. Auto-unpools pooled shots in the same undo step. */
  function evAddShotAt(pageId, track, startT) {
    let addedId = null, unpooled = false;
    mutate(d => {
      const f = findPage(pageId); if (!f) return; const p = f.page;
      if (p.pool) { p.pool = false; unpooled = true; }
      const blocks = S.materializeEdit(d);
      const have = new Set(blocks.map(x => x.id)); let n = blocks.length + 1;
      while (have.has('e_' + String(n).padStart(3, '0'))) n++;
      const id = 'e_' + String(n).padStart(3, '0'); addedId = id;
      const tr = Math.max(1, Math.round(track || 1));
      if (tr > (d.edit.tracks || 1)) d.edit.tracks = tr;
      const durS = r3(Math.max(1 / (d.fps || 24), S.pageDuration(p, d)));
      const st = r3(Math.max(0, startT !== undefined ? startT : ep.t));
      blocks.push({ id, pageId: p.id, takeId: '', track: tr, start: st, duration: durS, sourceIn: 0, speed: null, locked: false, anchor: '', enabled: true, note: '' });
      if ((d.edit.mode || 'magnetic') === 'magnetic') S.rippleLane(blocks, evLaneOf(d), id, { move: true });
    });
    if (addedId) { selEid = addedId; selEids = new Set([addedId]); select(pageId, addedId); toast((unpooled ? 'Unpooled and added' : 'Added') + ' to V' + Math.max(1, Math.round(track || 1))); }
    return addedId;
  }
  /** v5.7: Duplicate (⌘/Ctrl+D, inspector, drawer in Edit): copies the selected clip(s) ON THE TIMELINE right after themselves, with their
   *  own id / trim / take / speed / layer. The board gets no new card: both clips point at the same page. */
  function evDuplicateSelectedBlocks() {
    const ids = selEids.size > 1 ? [...selEids] : (selEid ? [selEid] : []);
    if (!ids.length) { toast('Select a clip on the timeline first'); return null; }
    const made = [];
    mutate(d => { const lo = evLaneOf(d); for (const id of ids) { const nid = S.duplicateEditBlock(d, id, { laneOf: lo }); if (nid) made.push(nid); } });
    if (!made.length) { toast('Nothing to duplicate'); return null; }
    selEids = new Set(made); selEid = made[made.length - 1];
    const nb = doc.edit.blocks.find(x => x.id === selEid);
    if (made.length > 1) { selected = nb ? nb.pageId : selected; renderEdit(); renderEditor(); } else if (nb) select(nb.pageId, selEid);
    toast('⧉ Duplicated ' + (made.length > 1 ? made.length + ' clips' : 'the clip') + ' on the timeline (board unchanged)');
    return made.length === 1 ? made[0] : made;
  }
  function evDeleteSelectedBlocks() {
    const ids = selEids.size ? [...selEids] : (selEid ? [selEid] : []);
    if (!ids.length) return;
    let removed = 0, locked = 0;
    mutate(d => {
      const blocks = S.materializeEdit(d);
      const keep = [];
      for (const b of blocks) {
        if (ids.includes(b.id)) { if (b.locked) { locked++; keep.push(b); } else removed++; }
        else keep.push(b);
      }
      d.edit.blocks = keep;
    });
    selEid = null; selEids.clear();
    if (locked) toast('🔒 ' + locked + ' locked clip(s) skipped');
    else if (removed) toast('Removed ' + removed + ' clip(s) from the edit (board pages unchanged)');
  }
  /** Razor / Split (B / Cmd+B / toolbar): splits selected caption cue OR selected/topmost clip at ep.t. */
  function evSplitAtPlayhead() {
    if (selCue && doc.captions) {
      const q = doc.captions.cues.find(x => x.id === selCue);
      if (q && ep.t > q.start + 0.05 && ep.t < q.end - 0.05) {
        let rid = null;
        mutate(d => { rid = S.splitCaptionCue(d.captions, selCue, ep.t); });
        if (rid) { selCue = rid; renderEdit(); toast('✂ Split caption at ' + S.fmtTime(ep.t, true)); return rid; }
      }
    }
    const tl = ep.prog ? ep.prog.timeline : S.editTimeline(doc);
    let target = (selEid && tl.blocks.find(b => b.eid === selEid && ep.t > b.start + 1 / evFps() && ep.t < b.end - 1 / evFps()));
    if (!target && ep.prog) { const it = S.programAt(ep.prog.items, ep.t); if (it && it.block) target = it.block; }
    if (!target) { toast('Move the playhead inside a clip (or selected caption) to split'); return null; }
    if (target.locked) { toast('🔒 Clip is locked — unlock it first to split'); return null; }
    let rid = null;
    mutate(d => { rid = S.splitEditBlock(d, target.eid, ep.t); });
    if (rid) { selEid = rid; selEids = new Set([rid]); select(target.page.id, rid); toast('✂ Split clip at ' + S.fmtTime(ep.t, true)); }
    else toast('Playhead is too close to the clip edge to split');
    return rid;
  }
  /** Jump playhead to previous (-1) or next (+1) cut point. */
  function evJumpCut(dir) {
    const pts = S.cutPoints(doc, evProgOpts()); if (!pts.length) return;
    const t = ep.t;
    if (dir > 0) { const nx = pts.find(p => p > t + 1e-3); epSeek(nx !== undefined ? nx : pts[pts.length - 1]); }
    else { const prev = [...pts].reverse().find(p => p < t - 1e-3); epSeek(prev !== undefined ? prev : pts[0]); }
  }
  /** Zoom to fit the whole edit/song into the visible timeline width (Shift+Z). */
  function evZoomFit() {
    const box = $('#editView'); const avail = Math.max(300, (box.clientWidth || $('#main').clientWidth || 900) - (prefs.evBin ? 420 : 170));
    const total = Math.max(10, epEnd() || (ep.prog ? ep.prog.end : 10));
    prefs.evZoom = Math.max(4, Math.min(80, Math.floor((avail / total) * 2) / 2));
    savePrefs(); renderEdit();
  }
  /** J / K / L shuttle playback. dir: -1 (J reverse), 0 (K pause), +1 (L forward). */
  function epShuttle(dir) {
    if (dir === 0) { ep.shuttle = 0; epPause(); return; }
    if (dir > 0) {
      ep.shuttle = !ep.playing || ep.shuttle <= 0 ? 1 : ep.shuttle < 1.5 ? 1.5 : 2;
      if (!ep.playing) epPlay(); else { ep.clockT = ep.t; ep.clock = performance.now(); try { ep.audio.playbackRate = ep.shuttle; } catch { } }
      toast('▶ ' + ep.shuttle + '×', 900);
    } else {
      ep.shuttle = !ep.playing || ep.shuttle >= 0 ? -1 : -2;
      if (!ep.playing) {
        if (!ep.prog || !ep.prog.items.length) return;
        ep.playing = true; ep.clockT = ep.t; ep.clock = performance.now(); ep.audio.pause();
        epApplyAudio(); cancelAnimationFrame(ep.raf); const loop = () => { if (!ep.playing) return; epTick(); ep.raf = requestAnimationFrame(loop); }; ep.raf = requestAnimationFrame(loop); epFrame(true);
      } else { ep.clockT = ep.t; ep.clock = performance.now(); ep.audio.pause(); }
      toast('◀ ' + Math.abs(ep.shuttle) + '×', 900);
    }
  }
  function epSetIn() { ep.inT = r3(ep.t); if (ep.outT !== null && ep.outT <= ep.inT) ep.outT = null; renderEdit(); toast('In: ' + S.fmtTime(ep.inT, true), 1000); }
  function epSetOut() { ep.outT = r3(ep.t); if (ep.inT !== null && ep.inT >= ep.outT) ep.inT = 0; renderEdit(); toast('Out: ' + S.fmtTime(ep.outT, true), 1000); }
  function epClearIO() { ep.inT = null; ep.outT = null; ep.loop = false; renderEdit(); }
  function epToggleLoop() { ep.loop = !ep.loop; renderEdit(); }

  /** Collapsible Shot / Pool Bin for dragging shots onto any video layer. */
  function evBinPanel(tl) {
    const q = (prefs.evBinQ || '').toLowerCase(); const flt = prefs.evBinFlt || 'all';
    const usage = editUsage(); const labels = S.pageLabels(doc);
    const search = el('input', { id: 'evBinSearch', type: 'search', placeholder: 'Search shots…', value: prefs.evBinQ || '' });
    search.oninput = () => { prefs.evBinQ = search.value; renderEdit(); const n = document.getElementById('evBinSearch'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } };
    const fSel = el('select', { id: 'evBinFilter' },
      el('option', { value: 'all' }, 'All shots'),
      el('option', { value: 'pool' }, 'Pool only'),
      el('option', { value: 'unused' }, 'Not in edit'),
      ...(doc.storylines || []).map(sl => el('option', { value: 'sl:' + sl.id }, sl.name)));
    fSel.value = flt; fSel.onchange = () => { prefs.evBinFlt = fSel.value; renderEdit(); };
    const pages = S.activePages(doc).filter(p => p.status !== 'cut').filter(p => {
      if (flt === 'pool' && !p.pool) return false;
      if (flt === 'unused' && usage[p.id]) return false;
      if (flt.startsWith('sl:') && S.storylineOf(doc, p) !== flt.slice(3)) return false;
      if (q) { const hay = ((p.title || '') + ' ' + (p.code || '') + ' ' + (p.lyrics || '') + ' ' + (labels.get(p.id) || '')).toLowerCase(); if (!hay.includes(q)) return false; }
      return true;
    });
    const list = el('div', { class: 'ev-bin-list' }, pages.length ? pages.map(p => {
      const sl = S.storylineById(doc, S.storylineOf(doc, p)); const u = usage[p.id];
      const item = el('div', { class: 'ev-bin-item', draggable: true, dataset: { pid: p.id }, style: { '--sl': sl ? sl.color : '#888' }, title: 'Drag onto any video layer, or click + to add at playhead' },
        el('span', { class: 'sw' }),
        el('span', { class: 'bi-t' }, (labels.get(p.id) || '') + (p.title ? ' · ' + p.title : p.code ? ' · ' + p.code : '')),
        p.pool ? el('span', { class: 'chip pool' }, 'pool') : (u ? el('span', { class: 'muted' }, '×' + u.count) : null),
        el('button', { class: 'bi-add', title: 'Add at playhead on V1', onclick: (e) => { e.stopPropagation(); evAddShotAt(p.id, 1, ep.t); } }, '+'));
      item.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-sb-page', p.id); e.dataTransfer.effectAllowed = 'copy'; });
      return item;
    }) : el('div', { class: 'muted', style: { fontSize: '12px', padding: '6px' } }, 'No matching shots'));
    return el('aside', { id: 'evBin', class: 'ev-bin' },
      el('div', { class: 'ev-bin-head' }, el('strong', null, '🎞 Shot bin'), el('span', { class: 'spacer' }), fSel),
      search, list);
  }

  /** Captions Phase 2: Tap-to-time + word nudging + ASS export + Resolve quick menu. */
  function capTapToggle() {
    if (tapState.active) { capTapFinish(true); return; }
    if (!selCue || !doc.captions) return toast('Select a caption cue first, then click Tap-to-time');
    const q = doc.captions.cues.find(x => x.id === selCue); if (!q) return;
    const toks = String(q.text || '').split(/\s+/).filter(Boolean); if (!toks.length) return;
    tapState = { active: true, cid: q.id, words: toks.map(text => ({ text, start: null, end: null })), idx: 0 };
    evCueBar();
    toast('🎙 Tap-to-time on: press T on each word (Esc to finish)');
  }
  function capTapStamp() {
    if (!tapState.active) return false;
    const t = r3(ep.t); const ws = tapState.words; const i = tapState.idx;
    if (i > 0 && ws[i - 1].end === null) ws[i - 1].end = Math.max(ws[i - 1].start + 0.05, t);
    if (i < ws.length) { ws[i].start = t; tapState.idx = i + 1; }
    if (tapState.idx >= ws.length) {
      ws[ws.length - 1].end = r3(ws[ws.length - 1].start + 0.4);
      capTapFinish(true);
    } else { evCueBar(); }
    return true;
  }
  function capTapFinish(commit) {
    const st = tapState; tapState = { active: false, cid: null, words: [], idx: 0 };
    if (commit && st.cid && st.words.some(w => w.start !== null)) {
      const stamped = st.words.filter(w => w.start !== null).map((w, k, arr) => ({ text: w.text, start: w.start, end: w.end !== null ? w.end : (arr[k + 1] ? arr[k + 1].start : r3(w.start + 0.4)) }));
      capEdit(st.cid, (c) => { c.words = stamped; c.start = stamped[0].start; c.end = Math.max(c.end, stamped[stamped.length - 1].end); });
      toast('🎙 Stamped ' + stamped.length + ' word timings');
    } else { evCueBar(); }
  }
  function capNudge(dir) {
    if (!selCue || !doc.captions) return false;
    const dt = dir * (1 / evFps());
    capEdit(selCue, (c) => {
      if (selWordIdx >= 0 && c.words && c.words[selWordIdx]) {
        const w = c.words[selWordIdx];
        w.start = r3(Math.max(0, w.start + dt)); w.end = r3(Math.max(w.start + 0.04, w.end + dt));
        c.start = Math.min(c.start, w.start); c.end = Math.max(c.end, w.end);
      } else { capShift(c, dt); }
    }, 'capnudge:' + selCue + ':' + selWordIdx);
    return true;
  }
  function capExportASS() {
    const caps = doc.captions; if (!caps || !caps.cues.length) return toast('No captions to export');
    downloadBlob(S.exportASS(caps, { title: doc.title }), 'text/plain', S.slug(doc.title || 'captions') + '.ass');
  }
  function evExportMenuDialog() {
    modal(el('div', null, el('h2', null, '🎞 Export Edit (24 fps)'),
      el('p', { class: 'muted' }, 'Exports read your multi-layer Edit tracks (V1, V2, V3…), trims (sourceIn), and speed directly at ' + (doc.fps || 24) + ' fps. OTIO also includes caption cues as timeline markers.'),
      el('div', { class: 'modal-actions', style: { justifyContent: 'flex-start', flexWrap: 'wrap' } },
        el('button', { class: 'primary', id: 'evExpOtio', onclick: () => { closeModal(); exportResolveDialog(); } }, '🎞 DaVinci Resolve (OTIO + FCPXML)'),
        el('button', { id: 'evExpEdl', onclick: () => { closeModal(); exportEdit('edl'); } }, 'CMX3600 EDL (.edl)'),
        el('button', { id: 'evExpCsv', onclick: () => { closeModal(); exportEdit('csv'); } }, 'Edit CSV (.csv)'),
        el('button', { id: 'evExpAlphaCaps', onclick: () => { closeModal(); evExportCaptionsAlphaDialog(); } }, '🎞 Captions Overlay (Alpha)'),
        el('button', { onclick: closeModal }, 'Close'))));
  }
  /** Snap targets (song seconds): clip/cue edges, playhead, downbeats, optional beats, optional caption words. */
  function evSnapCands(skipEid, skipCue) {
    const tl = ep.prog ? ep.prog.timeline : S.editTimeline(doc); const so = evSnapOpts(); const c = [ep.t];
    const skipSet = skipEid instanceof Set ? skipEid : (skipEid ? new Set([skipEid]) : new Set());
    if (so.edges !== false) {
      for (const b of tl.blocks) if (!skipSet.has(b.eid)) c.push(b.start, b.end);
      for (const q of (doc.captions && doc.captions.cues) || []) if (q.id !== skipCue) c.push(q.start, q.end);
    }
    if (so.downbeats !== false) c.push(...(doc.downbeats || []));
    if (so.beats) c.push(...(doc.beats || []));
    if (so.words) for (const q of (doc.captions && doc.captions.cues) || []) if (q.id !== skipCue) for (const w of q.words || []) c.push(w.start, w.end);
    return c;
  }
  /** Longest a block may run from its sourceIn (page time), where the clip length is known: in/out, else gen length. null = unknown / loops. */
  function evSrcLen(b) {
    const p = b.page; if (!p || (p.cuts && p.cuts.length)) return null;
    const m = isVidMedia(p.video) ? p.video : null; const sp = Math.abs(b.speed !== null && b.speed !== undefined ? b.speed : S.speedOf(p)) || 1;
    const a = m && m.in !== undefined ? m.in : 0;
    if (m && m.out !== undefined) return Math.max(0, (m.out - a) / sp);
    if (p.genSeconds) return Math.max(0, (p.genSeconds - a) / sp);
    return null;
  }
  const evLaneOf = (d) => { if (evGroup() === 'layers') return (b) => 'V' + (b.track || 1); const byId = new Map(); for (const s of d.scenes) for (const p of s.pages) byId.set(p.id, p); return (b) => { const p = byId.get(b.pageId); return (p ? S.storylineOf(d, p) : '') + '|' + (b.track || 1); }; };
  /** One undoable change to an edit block (the edit is materialized inside the same step). Pages are never touched. */
  function evEditBlock(eid, fn, opts) {
    let ok = false;
    mutate(d => {
      const blocks = S.materializeEdit(d); const eb = blocks.find(x => x.id === eid); if (!eb) return;
      if (fn(eb) === false) return; ok = true;
      eb.start = r3(Math.max(0, eb.start)); eb.duration = r3(Math.max(1 / (d.fps || 24), eb.duration)); eb.sourceIn = r3(Math.max(0, eb.sourceIn || 0));
      if ((d.edit.mode || 'magnetic') === 'magnetic' && !(opts && opts.noRipple)) S.rippleLane(blocks, evLaneOf(d), eid, { move: !!(opts && opts.move) });
    }, opts && opts.key);
    return ok;
  }
  function evGuide(t) {
    let g = document.querySelector('.ev-snapline'); const lanes = document.querySelector('.ev-lanes');
    if (t === null || !lanes || !ep.geo) { if (g) g.hidden = true; return; }
    if (!g) { g = el('div', { class: 'ev-snapline' }); lanes.append(g); }
    g.hidden = false; g.style.left = ((t - ep.geo.t0) * ep.geo.pps) + 'px';
  }
  /** Shared pointer logic for clips and cues: edge = trim, middle = move, no movement = click. */
  function evPointer(e, node, item, apply, click) {
    if (e.button !== 0) return; e.preventDefault(); e.stopPropagation();
    const r = node.getBoundingClientRect(); const ox = e.clientX - r.left; const edge = r.width > 16 ? 7 : 3;
    const rawZone = ox <= edge ? 'l' : ox >= r.width - edge ? 'r' : (e.altKey && item.allowSlip ? 'slip' : 'move');
    const zone = item.locked ? 'none' : rawZone;
    try { node.setPointerCapture(e.pointerId); } catch { }
    const x0 = e.clientX, y0 = e.clientY; let moved = false, res = null, lockedWarned = false, dropLane = null;
    const pps = ep.geo.pps, t0 = ep.geo.t0; const tol = 8 / pps; const cands = item.cands();
    const clearDrop = () => { if (dropLane) { dropLane.classList.remove('drop-target'); dropLane = null; } };
    const mv = (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 5) return;
      if (zone === 'none') { if (!lockedWarned) { lockedWarned = true; toast('🔒 Clip is locked — unlock it in the inspector to move or trim', 2200); } return; }
      moved = true; node.classList.add('dragging');
      const snap = prefs.evSnap !== false && !ev.altKey; const dt = dx / pps; let guide = null;
      let start = item.start, dur = item.dur, si = item.sourceIn || 0, targetTrack = item.track || null; const minD = item.minDur;
      if (zone === 'slip') {
        const maxSi = item.maxDur !== null && item.maxDur !== undefined ? Math.max(0, item.maxDur - dur) : Infinity;
        si = Math.max(0, Math.min(maxSi, (item.sourceIn || 0) - dt));
        res = { start, dur, sourceIn: r3(si), zone: 'slip', track: targetTrack };
        node.dataset.drag = 'Slip: in ' + (Math.round(si * 100) / 100) + 's';
        return;
      }
      if (zone === 'move') {
        start = Math.max(0, item.start + dt);
        if (snap) { const a = S.snapTime(start, cands, tol), b = S.snapTime(start + dur, cands, tol) - dur; const da = Math.abs(a - start), db = Math.abs(b - start); if (a !== start && (b === start || da <= db)) { start = a; guide = a; } else if (b !== start) { start = Math.max(0, b); guide = b + dur; } }
        if (item.allowLayer) {
          clearDrop();
          const lanes = $$('.ev-lane[data-track]');
          for (const ln of lanes) { const lr = ln.getBoundingClientRect(); if (ev.clientY >= lr.top && ev.clientY <= lr.bottom) { targetTrack = +ln.dataset.track; dropLane = ln; ln.classList.add('drop-target'); break; } }
        }
      } else if (zone === 'r') {
        let end = item.start + item.dur + dt; if (snap) { const s = S.snapTime(end, cands, tol); if (s !== end) guide = s; end = s; }
        dur = Math.max(minD, end - item.start); if (item.maxDur !== null && item.maxDur !== undefined) dur = Math.min(dur, Math.max(minD, item.maxDur - si));
      } else {
        let ns = item.start + dt; if (snap) { const s = S.snapTime(ns, cands, tol); if (s !== ns) guide = s; ns = s; }
        let delta = ns - item.start; if (item.sourceIn !== undefined) delta = Math.max(delta, -(item.sourceIn || 0)); delta = Math.max(delta, -item.start); delta = Math.min(delta, item.dur - minD);
        start = item.start + delta; dur = item.dur - delta; if (item.sourceIn !== undefined) si = (item.sourceIn || 0) + delta;
      }
      res = { start, dur, sourceIn: si, zone, track: targetTrack }; node.style.left = ((start - t0) * pps) + 'px'; node.style.width = Math.max(3, dur * pps) + 'px';
      node.dataset.drag = (targetTrack && targetTrack !== item.track ? 'V' + targetTrack + ' · ' : '') + S.fmtTime(start, true) + ' · ' + (Math.round(dur * 100) / 100) + 's'; evGuide(guide);
    };
    const up = (ev) => {
      node.removeEventListener('pointermove', mv); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up); evGuide(null); clearDrop(); node.classList.remove('dragging');
      if (!moved || !res) { click(ev); return; }
      apply(res);
    };
    node.addEventListener('pointermove', mv); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
  }
  function evBlockDown(e, b, blk, lane) {
    if (e.button !== 0) return;
    const isMultiDrag = selEids.size > 1 && selEids.has(b.eid);
    const skip = isMultiDrag ? selEids : b.eid;
    evPointer(e, blk, { start: b.start, dur: b.end - b.start, sourceIn: b.sourceIn || 0, track: b.track || 1, locked: b.locked, minDur: 1 / evFps(), maxDur: evSrcLen(b), allowSlip: true, allowLayer: evGroup() === 'layers', cands: () => evSnapCands(skip) },
      (res) => {
        if (res.zone === 'move' && isMultiDrag) {
          const dt = res.start - b.start; const dTr = (res.track || b.track || 1) - (b.track || 1);
          mutate(d => {
            const blocks = S.materializeEdit(d);
            for (const eb of blocks) {
              if (!selEids.has(eb.id) || eb.locked) continue;
              eb.start = r3(Math.max(0, eb.start + dt));
              if (dTr) { eb.track = Math.max(1, (eb.track || 1) + dTr); if (eb.track > (d.edit.tracks || 1)) d.edit.tracks = eb.track; }
            }
          });
          return;
        }
        if (!evEditBlock(b.eid, (eb) => {
          if (eb.locked) return false;
          eb.start = res.start; eb.duration = res.dur; eb.sourceIn = res.sourceIn;
          if (res.zone === 'move' && res.track && res.track !== eb.track) { eb.track = res.track; if (res.track > (doc.edit.tracks || 1)) doc.edit.tracks = res.track; }
        }, { move: res.zone === 'move', noRipple: res.zone === 'slip' })) renderEdit();
        else { selEid = b.eid; if (!selEids.has(b.eid)) selEids = new Set([b.eid]); }
      },
      (ev) => {
        if (ev.shiftKey || ev.metaKey || ev.ctrlKey) {
          if (selEid && !selEids.size) selEids.add(selEid);
          selEids.has(b.eid) ? selEids.delete(b.eid) : selEids.add(b.eid);
          selEid = b.eid; selected = b.page.id;
          $$('.ev-block').forEach(n => { n.classList.toggle('sel', n.dataset.eid === selEid); n.classList.toggle('multi-sel', selEids.size > 1 && selEids.has(n.dataset.eid)); });
          evInspector(); return;
        }
        selEids = new Set([b.eid]); select(b.page.id, b.eid);
        const r = lane.getBoundingClientRect(); epSeek(ep.geo.t0 + (ev.clientX - r.left) / ep.geo.pps);
      });
  }
  /** The selected clip: its edit block (start, duration, sourceIn, lock, reset trim, details). */
  function evInspector() {
    const box = document.getElementById('evInsp'); if (!box) return; box.innerHTML = '';
    const tl = ep.prog ? ep.prog.timeline : null; if (!tl) return;
    if (selEids.size > 1) {
      const selList = tl.blocks.filter(x => selEids.has(x.eid));
      const allLocked = selList.length && selList.every(x => x.locked);
      const nudge = (dir) => mutate(d => { const bl = S.materializeEdit(d); const dt = dir / (d.fps || 24); for (const eb of bl) if (selEids.has(eb.id) && !eb.locked) eb.start = r3(Math.max(0, eb.start + dt)); });
      box.append(
        el('strong', null, selList.length + ' clips selected'),
        el('button', { class: 'ev-mnudge-l', onclick: () => nudge(-1) }, '← 1f'),
        el('button', { class: 'ev-mnudge-r', onclick: () => nudge(1) }, '1f →'),
        el('button', { class: 'ev-mlock', onclick: () => mutate(d => { const bl = S.materializeEdit(d); for (const eb of bl) if (selEids.has(eb.id)) eb.locked = !allLocked; }) }, allLocked ? '🔓 Unlock all' : '🔒 Lock all'),
        el('button', { class: 'ev-mdup', title: 'Duplicate the selected clips on the timeline (⌘/Ctrl+D) — the board stays unchanged', onclick: evDuplicateSelectedBlocks }, '⧉ Duplicate'),
        el('button', { class: 'ev-mdel danger', onclick: evDeleteSelectedBlocks }, '🗑 Remove from edit'),
        el('button', { onclick: () => { selEids.clear(); renderEdit(); } }, 'Clear selection'));
      return;
    }
    const b = (selEid && tl.blocks.find(x => x.eid === selEid)) || (selected && tl.blocks.find(x => x.id === selected)); if (!b) { box.append(el('span', { class: 'muted' }, 'Select a clip: drag across layers or horizontally · edges = trim · Alt+drag = slip · Shift+click = multi-select · B = split')); return; }
    const p = b.page; const fps = evFps(); const n = (v) => String(Math.round(v * 1000) / 1000);
    const num = (cls, label, val, set, title) => { const inp = el('input', { type: 'number', step: 0.01, min: 0, class: cls, value: n(val), title: title || '' }); inp.disabled = b.locked; inp.onchange = () => { const v = parseFloat(inp.value); if (!isFinite(v)) return; evEditBlock(b.eid, (eb) => { if (eb.locked) return false; set(eb, v); }); }; return el('label', { class: 'ev-ifld' }, label, inp); };
    const der = S.deriveEditBlocks(doc).find(x => x.pageId === p.id); const uses = tl.blocks.filter(x => x.id === p.id).length;
    box.append(
      el('span', { class: 'ev-iname', title: p.title || '' }, (b.locked ? '🔒 ' : '') + 'Page ' + pageNumber(p.id) + (p.code ? ' · ' + p.code : '') + (p.title ? ' · ' + p.title : '') + (uses > 1 ? ' (×' + uses + ')' : '')),
      num('ev-istart', 'Start', b.start, (eb, v) => { eb.start = Math.max(0, v); }, 'Song time (s)'),
      num('ev-idur', 'Duration', b.end - b.start, (eb, v) => { const mx = evSrcLen(b); eb.duration = Math.max(1 / fps, mx !== null ? Math.min(v, mx - (eb.sourceIn || 0)) : v); }, 'Seconds on the timeline'),
      num('ev-isrc', 'Source in', b.sourceIn || 0, (eb, v) => { eb.sourceIn = Math.max(0, v); }, 'Seconds into the page\u2019s own picture (0 = as on the board)'),
      el('button', { class: 'ev-ilock' + (b.locked ? ' on' : ''), title: b.locked ? 'Unlock: let the clip move and trim' : 'Lock: the clip can\u2019t be moved or trimmed (and magnetic pushes skip it)', onclick: () => evEditBlock(b.eid, (eb) => { eb.locked = !eb.locked; }, { noRipple: true }) }, b.locked ? '🔒 Locked' : '🔓 Lock'),
      (() => {
        if (!Array.isArray(p.takes) || !p.takes.length) return null;
        const sel = el('select', { class: 'ev-itake', title: 'Swap take on this timeline clip only (canon page & takes[].pick stay untouched)' },
          el('option', { value: '' }, 'Default take'),
          ...p.takes.map((tk, idx) => el('option', { value: S.takeKey(tk, idx) }, 'T' + (idx + 1) + ': ' + (tk.version || tk.name || (tk.path || '').split('/').pop() || ('take ' + (idx + 1))) + (tk.pick ? ' ★' : ''))));
        sel.value = b.takeId || ''; sel.disabled = b.locked;
        sel.onchange = () => evEditBlock(b.eid, (eb) => { if (eb.locked) return false; eb.takeId = sel.value; }, { noRipple: true });
        return el('label', { class: 'ev-ifld' }, 'Take', sel);
      })(),
      (() => {
        const curSp = b.speed !== null && b.speed !== undefined ? b.speed : S.speedOf(p);
        const presets = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
        const applySp = (v) => {
          v = Math.max(0.1, Math.min(4, Math.round(v * 100) / 100));
          evEditBlock(b.eid, (eb) => {
            if (eb.locked) return false;
            const oldSp = eb.speed !== null && eb.speed !== undefined ? Math.abs(eb.speed) : (Math.abs(S.speedOf(p)) || 1);
            eb.speed = v === 1 ? null : v;
            if (prefs.evScaleSpeed) eb.duration = r3(Math.max(1 / fps, eb.duration * (oldSp / v)));
          });
        };
        const spSel = el('select', { class: 'ev-ispeed', title: 'Clip playback speed preset' },
          ...presets.map(v => el('option', { value: String(v) }, v + '×')),
          !presets.includes(curSp) ? el('option', { value: String(curSp) }, curSp + '×') : null);
        spSel.value = String(curSp); spSel.disabled = b.locked;
        spSel.onchange = () => { const v = parseFloat(spSel.value); if (isFinite(v) && v > 0) applySp(v); };
        const spNum = el('input', { type: 'number', class: 'ev-ispeed-num', step: 0.05, min: 0.1, max: 4, value: String(curSp), title: 'Custom speed (0.1×–4×)' });
        spNum.disabled = b.locked;
        spNum.onchange = () => { const v = parseFloat(spNum.value); if (isFinite(v) && v > 0) applySp(v); };
        const scCb = el('input', { type: 'checkbox', class: 'ev-iscale' }); scCb.checked = !!prefs.evScaleSpeed;
        scCb.onchange = () => { prefs.evScaleSpeed = scCb.checked; savePrefs(); };
        return el('span', { class: 'ev-ispeed-wrap' }, el('label', { class: 'ev-ifld' }, 'Speed', spSel, spNum), el('label', { class: 'ev-ifld ev-iscale-lbl', title: 'Scale clip duration proportionally when changing speed' }, scCb, 'Scale dur'));
      })(),
      el('button', { class: 'ev-ireset', title: 'Back to the board length, from the page\u2019s first frame', disabled: b.locked ? true : null, onclick: () => evEditBlock(b.eid, (eb) => { if (eb.locked) return false; eb.sourceIn = 0; eb.speed = null; if (der) eb.duration = der.duration; }) }, '↺ Reset trim'),
      el('button', { class: 'ev-iapply', title: 'Copy this clip\u2019s trimmed timing back to the board page (only timing fields; lyrics, prompts & notes stay untouched)' + (uses > 1 ? ' — applies this selected clip (' + S.fmtTime(b.start, true) + ')' : ''), onclick: () => evApplyTimingToPage(b.eid) }, '⏱ Apply to page'),
      el('span', { class: 'muted' }, 'V' + (b.track || 1)),
      el('button', { class: 'ev-idup', title: 'Duplicate this clip on the timeline, right after it (⌘/Ctrl+D). The board gets no new card.', onclick: () => { selEid = b.eid; selEids = new Set([b.eid]); evDuplicateSelectedBlocks(); } }, '⧉ Duplicate'),
      el('button', { class: 'ev-idetails', onclick: () => { drawer = true; select(p.id, b.eid); renderEditor(); } }, 'Open details'),
      el('button', { class: 'ev-idel danger', title: 'Remove this clip from the edit (board page stays untouched)', disabled: b.locked ? true : null, onclick: () => { selEids = new Set([b.eid]); evDeleteSelectedBlocks(); } }, '🗑'));
  }
  function evApplyTimingToPage(eid) {
    let res = null;
    mutate(d => { S.materializeEdit(d); res = S.applyEditTimingToPage(d, eid); });
    if (res) toast('⏱ Applied ' + res.duration + ' s timing to Page ' + pageNumber(res.pageId) + ' (canon fields untouched)');
    return res;
  }
  function evApplyAllTimingsDialog() {
    if (!doc || !S.hasEditBlocks(doc)) return toast('No timeline edits to apply yet');
    const tl = S.editTimeline(doc);
    const counts = new Map(); for (const b of tl.blocks) counts.set(b.id, (counts.get(b.id) || 0) + 1);
    const singleCount = [...counts.values()].filter(n => n === 1).length;
    const multiCount = [...counts.values()].filter(n => n > 1).length;
    modal(el('div', null,
      el('h2', null, '⏱ Apply Edit Timings to Pages'),
      el('p', null, 'Copy trimmed Edit durations/timecodes back to ' + singleCount + ' board page' + (singleCount === 1 ? '' : 's') + ' in one undoable step.'),
      multiCount ? el('p', { class: 'muted' }, multiCount + ' reused shot' + (multiCount === 1 ? '' : 's') + ' (×2+) will be skipped in bulk mode — select a specific clip and use “⏱ Apply to page” for those.') : null,
      el('p', { class: 'muted' }, 'Canon fields (lyrics, prompts, motionPrompt, notes, flag, comments, takes, storyline) are never modified.'),
      el('div', { class: 'modal-actions' },
        el('button', { onclick: closeModal }, 'Cancel'),
        el('button', { id: 'evApplyAllGo', class: 'primary', disabled: singleCount ? null : true, onclick: () => {
          closeModal(); let out = null;
          mutate(d => { out = S.applyAllEditTimingsToPages(d); });
          if (out) toast('⏱ Applied edit timing to ' + out.updated + ' page' + (out.updated === 1 ? '' : 's') + (out.skippedMulti.length ? ' (skipped ' + out.skippedMulti.length + ' reused)' : ''));
        } }, 'Apply to ' + singleCount + ' page' + (singleCount === 1 ? '' : 's')))));
  }
  // ----- captions -----
  function capEnsure(d) { if (!d.captions) d.captions = S.normCaptions({}); return d.captions; }
  function capNextId(caps) { const have = new Set(caps.cues.map(q => q.id)); let n = 1; while (have.has('c_' + String(n).padStart(3, '0'))) n++; return 'c_' + String(n).padStart(3, '0'); }
  function capEdit(id, fn, key) { mutate(d => { const caps = capEnsure(d); const q = caps.cues.find(x => x.id === id); if (!q) return; fn(q); q.start = r3(Math.max(0, q.start)); q.end = r3(Math.max(q.start + 0.05, q.end)); caps.cues.sort((a, b) => a.start - b.start); }, key); }
  function capAdd() {
    let id = null; mutate(d => { const caps = capEnsure(d); id = capNextId(caps); const t = r3(ep.t); const next = caps.cues.find(q => q.start > t + 0.05); const end = r3(Math.min(t + 2.5, next ? Math.max(t + 0.3, next.start) : Infinity));
      caps.cues.push({ id, start: t, end, text: 'New caption', words: [], style: {}, hold: 0.4 }); caps.cues.sort((a, b) => a.start - b.start); });
    selCue = id; renderEdit(); const inp = document.querySelector('#evCueBar .ev-ctext'); if (inp) { inp.focus(); inp.select(); }
  }
  function capDelete(id) { mutate(d => { const caps = capEnsure(d); caps.cues = caps.cues.filter(q => q.id !== id); }); if (selCue === id) selCue = null; renderEdit(); }
  function capShift(q, dt) { q.start += dt; q.end += dt; (q.words || []).forEach(w => { w.start = r3(w.start + dt); w.end = r3(w.end + dt); }); }
  function capDown(e, q, node) {
    evPointer(e, node, { start: q.start, dur: q.end - q.start, minDur: 0.1, maxDur: null, locked: false, cands: () => evSnapCands(null, q.id) },
      (res) => { selCue = q.id; capEdit(q.id, (c) => { if (res.zone === 'move') capShift(c, res.start - c.start); else { c.start = res.start; c.end = res.start + res.dur; } }); },
      () => { selCue = q.id; evCueBar(); $$('.ev-cue').forEach(n => n.classList.toggle('sel', n.dataset.cid === q.id)); epSeek(q.start); });
  }
  function evCueBar() {
    const box = document.getElementById('evCueBar'); if (!box) return; box.innerHTML = '';
    const caps = doc.captions; const q = selCue && caps && caps.cues.find(x => x.id === selCue);
    box.append(el('button', { class: 'ev-cadd', title: 'New caption at the playhead', onclick: capAdd }, '+ Cue'));
    if (!q) { box.append(el('span', { class: 'muted' }, caps && caps.cues.length ? caps.cues.length + ' captions · click one to edit it' : 'No captions yet: + Cue at the playhead, or import .srt / .vtt / .lrc / .json')); return; }
    const txt = el('input', { class: 'ev-ctext', value: q.text, placeholder: 'Caption text' });
    txt.onchange = () => capEdit(q.id, (c) => { const v = txt.value.trim(); if (!v) return; const ws = v.split(/\s+/); if (c.words.length && c.words.length === ws.length) c.words.forEach((w, i) => { w.text = ws[i]; }); else c.words = []; c.text = v; });
    const nf = (cls, label, val, set, step) => { const inp = el('input', { type: 'number', step: step || 0.01, min: 0, class: cls, value: String(Math.round(val * 1000) / 1000) }); inp.onchange = () => { const v = parseFloat(inp.value); if (isFinite(v)) capEdit(q.id, (c) => set(c, v)); }; return el('label', { class: 'ev-ifld' }, label, inp); };
    box.append(el('span', { class: 'ev-cid muted' }, q.id), txt,
      nf('ev-cstart', 'Start', q.start, (c, v) => { capShift(c, v - c.start); }),
      nf('ev-cend', 'End', q.end, (c, v) => { c.end = Math.max(c.start + 0.05, v); }),
      nf('ev-chold', 'Hold', q.hold || 0, (c, v) => { c.hold = Math.max(0, v); }, 0.1),
      el('button', { class: 'ev-csplit', title: 'Split this caption at the playhead (B)', onclick: evSplitAtPlayhead }, '✂ Split'),
      el('button', { class: 'ev-cmerge', title: 'Merge with the next caption cue', onclick: () => { let ok = false; mutate(d => { ok = S.mergeCaptionCue(d.captions, q.id); }); if (ok) toast('Merged with next caption'); else toast('No next caption to merge'); } }, '⟐ Merge'),
      el('button', { id: 'evTapBtn', class: 'ev-tog' + (tapState.active && tapState.cid === q.id ? ' on' : ''), title: 'Play the song and press T on each word to stamp live timings', onclick: capTapToggle }, tapState.active && tapState.cid === q.id ? '⏹ Finish tap' : '🎙 Tap-to-time'),
      el('button', { id: 'evCueStyle', title: 'Override style for this cue only (or Apply to all)', onclick: () => capStylePanel(q.id) }, Object.keys(q.style || {}).length ? 'Aa Cue ★' : 'Aa Cue'),
      el('button', { class: 'ev-cdel danger', title: 'Delete this caption (Delete key)', onclick: () => capDelete(q.id) }, '🗑'));
    if (tapState.active && tapState.cid === q.id) {
      const curW = tapState.words[tapState.idx];
      box.append(el('div', { class: 'ev-tap-hud' }, curW ? 'Tap [T] on: “' + curW.text + '” (' + (tapState.idx + 1) + '/' + tapState.words.length + ') · Esc to finish' : 'Done!'));
    } else if (q.words && q.words.length) {
      const wbar = el('div', { class: 'ev-wbar' }, el('span', { class: 'muted', style: { fontSize: '11px' } }, 'Words (Alt+←/→ nudge):'));
      q.words.forEach((w, wi) => {
        const chip = el('span', { class: 'ev-wchip' + (selWordIdx === wi ? ' sel' : ''), dataset: { wi: String(wi) }, title: 'Click to select word, then Alt+← / Alt+→ to nudge by 1 frame', onclick: () => { selWordIdx = selWordIdx === wi ? -1 : wi; epSeek(w.start); evCueBar(); } },
          w.text, el('span', { class: 'wt' }, (Math.round(w.start * 100) / 100) + 's'));
        wbar.append(chip);
      });
      box.append(wbar);
    }
  }
  function capImport() {
    const inp = el('input', { type: 'file', accept: '.srt,.vtt,.lrc,.json,.txt', hidden: true });
    inp.onchange = async () => { const f = inp.files[0]; if (f) capImportText(await f.text(), f.name); };
    document.body.append(inp); inp.click(); setTimeout(() => inp.remove(), 60000);
  }
  /** Parse caption text by file type and add or replace the captions (one undo step). */
  function capImportText(text, name, mode) {
    let cues; try {
      const ext = (String(name || '').match(/\.(\w+)$/) || [])[1] || ''; const t = String(text || '');
      const kind = /^json$/i.test(ext) ? 'json' : /^lrc$/i.test(ext) ? 'lrc' : /^(srt|vtt)$/i.test(ext) ? 'srt' : /^\s*(\{|\[\s*[{\]])/.test(t) ? 'json' : /-->/.test(t) ? 'srt' : /^\s*\[\d+:\d/m.test(t) ? 'lrc' : 'srt';
      cues = kind === 'json' ? S.parseCaptionJSON(t) : kind === 'lrc' ? S.parseLRC(t) : S.parseSRT(t);
    } catch (e) { toast('Could not read captions: ' + e.message); return 0; }
    if (!cues.length) { toast('No captions found in ' + (name || 'that file')); return 0; }
    const go = (replace) => { mutate(d => { const caps = capEnsure(d); if (replace) caps.cues = []; for (const q of cues) { const c = Object.assign({}, q, { id: capNextId(caps) }); caps.cues.push(c); } caps.cues.sort((a, b) => a.start - b.start); }); toast('💬 ' + cues.length + ' captions ' + (replace ? 'imported' : 'added') + ' from ' + (name || 'file')); };
    const have = doc.captions && doc.captions.cues.length;
    if (!have || mode === 'replace') go(true); else if (mode === 'add') go(false);
    else modal(el('div', null, el('h2', null, '💬 Import ' + cues.length + ' captions'), el('p', null, 'This board already has ' + have + ' captions.'),
      el('div', { class: 'modal-actions' }, el('button', { class: 'primary cap-replace', onclick: () => { closeModal(); go(true); } }, 'Replace them'), el('button', { class: 'cap-add', onclick: () => { closeModal(); go(false); } }, 'Add to them'), el('button', { onclick: closeModal }, 'Cancel'))));
    return cues.length;
  }
  function capExport() { const caps = doc.captions; if (!caps || !caps.cues.length) return toast('No captions to export'); downloadBlob(S.exportSRT(caps), 'application/x-subrip', S.slug(doc.title || 'captions') + '.srt'); }
  /** Caption look: the board-wide default style (one undo step per control, merged while dragging a slider). */
  function capStylePanel(cueId) {
    const cue = cueId && doc.captions && doc.captions.cues.find(x => x.id === cueId);
    const st = () => { const d = S.normCaptionStyle((doc.captions || {}).defaultStyle, true); return cue ? Object.assign({}, d, cue.style || {}) : d; };
    const set = (k, v) => mutate(d => {
      const caps = capEnsure(d);
      if (cueId) {
        const q = caps.cues.find(x => x.id === cueId); if (!q) return;
        const base = Object.assign(S.normCaptionStyle(caps.defaultStyle, true), q.style || {});
        const patch = typeof k === 'function' ? k(base) : { [k]: v };
        q.style = Object.assign({}, q.style || {}, patch);
      } else {
        caps.defaultStyle = Object.assign(S.normCaptionStyle(caps.defaultStyle, true), typeof k === 'function' ? k(S.normCaptionStyle(caps.defaultStyle, true)) : { [k]: v });
      }
    }, 'capstyle:' + (cueId || 'def') + ':' + (typeof k === 'string' ? k : 'x'));
    const s = st(); const row = (label, ...k) => el('div', { class: 'cs-row' }, el('label', null, label), ...k);
    const sel = (cls, opts, val, on) => { const x = el('select', { class: cls }, opts.map(([v, l]) => el('option', { value: v }, l))); x.value = val; x.onchange = () => on(x.value); return x; };
    const rng = (cls, min, max, step, val, on) => { const x = el('input', { type: 'range', class: cls, min, max, step, value: val }); const out = el('span', { class: 'cs-val' }, String(val)); x.oninput = () => { out.textContent = x.value; on(+x.value); }; return [x, out]; };
    const col = (cls, val, on) => { const x = el('input', { type: 'color', class: cls, value: /^#[0-9a-f]{6}$/i.test(val) ? val : '#ffffff' }); x.oninput = () => on(x.value); return x; };
    const enabled = el('input', { type: 'checkbox', class: 'cs-enabled' }); enabled.checked = !doc.captions || doc.captions.enabled !== false; enabled.onchange = () => mutate(d => { capEnsure(d).enabled = enabled.checked; });
    const cursor = el('input', { type: 'checkbox', class: 'cs-cursor' }); cursor.checked = !!s.cursor; cursor.onchange = () => set('cursor', cursor.checked);
    const fonts = [[S.CAPTION_FONTS[0], 'Typewriter (Special Elite)'], [S.CAPTION_FONTS[1], 'Courier Prime'], [S.CAPTION_FONTS[2], 'Serif (Georgia)'], [S.CAPTION_FONTS[3], 'Sans (Inter / Helvetica)'], [S.CAPTION_FONTS[4], 'Impact']];
    if (!fonts.some(f => f[0] === s.fontFamily)) fonts.push([s.fontFamily, s.fontFamily]);
    modal(el('div', { class: 'cap-style' }, el('h2', null, cue ? '💬 Style for cue ' + cue.id : '💬 Caption style'),
      el('p', { class: 'muted' }, cue ? 'Overrides the board style for “' + cue.text.slice(0, 36) + '”. Use Apply to all to make this the default.' : 'Applies to all captions (a cue can override it). Changes show live on the monitor.'),
      cue ? null : row('Captions on', el('label', null, enabled, ' show captions on the monitor')),
      row('Animation', sel('cs-anim', [['typewriter', 'Typewriter (letters follow the words)'], ['plain', 'Plain (whole line)'], ['word', 'Word by word'], ['karaoke', 'Karaoke (sung words highlighted)'], ['pop', 'Pop (scale-in per word)'], ['fade', 'Fade (smooth opacity)'], ['slide', 'Slide (upward slide + fade)']], s.animation, (v) => set('animation', v))),
      row('Font', sel('cs-font', fonts, s.fontFamily, (v) => set('fontFamily', v))),
      row('Size (1080p px)', ...rng('cs-size', 20, 160, 2, s.fontSize, (v) => set('fontSize', v))),
      row('Colour', col('cs-color', s.color, (v) => set('color', v)), el('span', { class: 'muted' }, ' highlight '), col('cs-hl', s.highlightColor, (v) => set('highlightColor', v))),
      row('Outline', ...rng('cs-outline', 0, 12, 1, s.outline.width, (v) => set((o) => ({ outline: { width: v, color: o.outline.color } }))), col('cs-outcol', s.outline.color, (v) => set((o) => ({ outline: { width: o.outline.width, color: v } })))),
      row('Shadow', ...rng('cs-shadow', 0, 40, 1, s.shadow.blur, (v) => set((o) => ({ shadow: { blur: v, color: o.shadow.color } })))),
      row('Position', sel('cs-pos', [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], s.position, (v) => { set(() => ({ position: v, y: { top: 0.12, middle: 0.5, bottom: 0.86 }[v] })); capStylePanel(cueId); }), ...rng('cs-y', 0.02, 0.98, 0.01, s.y, (v) => set('y', v))),
      row('Align', sel('cs-align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], s.align, (v) => set('align', v))),
      row('Words at once', ...rng('cs-wps', 0, 12, 1, s.wordsPerScreen, (v) => set('wordsPerScreen', v)), el('span', { class: 'muted' }, ' (0 = whole caption)')),
      row('Max lines', ...rng('cs-lines', 1, 4, 1, s.maxLines, (v) => set('maxLines', v))),
      row('Cursor', el('label', null, cursor, ' show a typing cursor (typewriter)')),
      el('div', { class: 'modal-actions' }, cue ? el('button', { class: 'cs-apply-all', onclick: () => { mutate(d => { const caps = capEnsure(d); const q = caps.cues.find(x => x.id === cueId); if (!q) return; caps.defaultStyle = S.normCaptionStyle(Object.assign(S.normCaptionStyle(caps.defaultStyle, true), q.style || {}), true); caps.cues.forEach(x => { x.style = {}; }); }); toast('Applied cue style to all captions'); closeModal(); } }, 'Apply to all') : null, cue ? el('button', { class: 'cs-clear-cue', onclick: () => { mutate(d => { const q = capEnsure(d).cues.find(x => x.id === cueId); if (q) q.style = {}; }); closeModal(); } }, 'Clear override') : el('button', { class: 'cs-reset', onclick: () => { mutate(d => { capEnsure(d).defaultStyle = S.defaultCaptionStyle(); }); closeModal(); capStylePanel(null); } }, 'Reset style'), el('button', { class: 'primary', onclick: closeModal }, 'Done'))), { wide: false });
  }
  // ---------- v4.6: shared styled-caption renderer (Edit fullscreen, Play, Spacebar preview) & Quick Export MP4 ----------
  function hasStyledCaptions() { return !!(doc && doc.captions && doc.captions.enabled !== false && Array.isArray(doc.captions.cues) && doc.captions.cues.length); }
  /** Draw styled captions for song time t onto 2D context g inside picture rect (0, 0, w, h). Returns { text, cue, frame } or null. */
  function drawCaptionOnCtx(g, w, h, captions, t) {
    const fr = captions ? S.captionFrame(captions, t) : null;
    if (!fr) return null;
    const st = fr.style; const k = h / 1080; const fs = Math.max(6, st.fontSize * k);
    g.save();
    g.font = fs + 'px ' + st.fontFamily;
    if ('letterSpacing' in g) g.letterSpacing = (st.letterSpacing || 0) * k + 'px';
    g.textBaseline = 'middle';
    const space = g.measureText(' ').width; const maxW = w * 0.9; const lines = [[]]; let lw = 0;
    for (const wd of fr.words) { const ww = g.measureText(wd.text).width; if (lines[lines.length - 1].length && lw + space + ww > maxW) { lines.push([]); lw = 0; } const L = lines[lines.length - 1]; lw += (L.length ? space : 0) + ww; L.push({ wd, ww }); }
    let lastVis = -1; lines.forEach((L, i) => { if (L.some(o => o.wd.chars > 0)) lastVis = i; });
    const maxL = st.maxLines || 2; const first = Math.max(0, (lastVis < 0 ? 0 : lastVis) - maxL + 1); const show = lines.slice(first, first + maxL);
    const lh = fs * 1.25; const cy = st.y * h; const blockW = Math.max(...show.map(L => L.reduce((a, o, i) => a + o.ww + (i ? space : 0), 0)));
    const cx = st.x * w; let shown = '';
    g.shadowBlur = (st.shadow && st.shadow.blur || 0) * k; g.shadowColor = st.shadow && st.shadow.color || 'transparent';
    show.forEach((L, li) => {
      const lineW = L.reduce((a, o, i) => a + o.ww + (i ? space : 0), 0);
      let x = st.align === 'left' ? cx - blockW / 2 : st.align === 'right' ? cx + blockW / 2 - lineW : cx - lineW / 2; const y = cy + (li - (show.length - 1) / 2) * lh;
      for (const { wd, ww } of L) {
        const vis = wd.text.slice(0, wd.chars);
        if (vis && (wd.alpha === undefined || wd.alpha > 0.005)) {
          g.save();
          if (wd.alpha !== undefined && wd.alpha < 1) g.globalAlpha = wd.alpha;
          const wy = y + (wd.dy || 0) * fs;
          if (wd.scale && wd.scale !== 1) { const mx = x + ww / 2; g.translate(mx, wy); g.scale(wd.scale, wd.scale); g.translate(-mx, -wy); }
          g.fillStyle = wd.hl ? st.highlightColor : st.color;
          if (st.outline && st.outline.width > 0) { g.lineWidth = st.outline.width * 2 * k; g.strokeStyle = st.outline.color; g.lineJoin = 'round'; g.strokeText(vis, x, wy); }
          g.fillText(vis, x, wy); shown += (shown ? ' ' : '') + vis;
          g.restore();
        }
        if (fr.cursor && wd.chars > 0 && wd.chars < wd.text.length) { g.fillStyle = st.color; g.fillText('▌', x + g.measureText(vis).width, y); }
        x += ww + space;
      }
    });
    g.restore();
    return { text: shown, cue: fr.cue.id, frame: fr };
  }
  /** Resize cv to its container (device pixels), letterbox to doc.aspect, and draw styled captions for song time t. */
  function drawStageCaptions(cv, t, allow) {
    if (!cv || !cv.isConnected) return null;
    const scr = cv.parentElement; let w = scr ? scr.clientWidth : 0, h = scr ? scr.clientHeight : 0; if (!w || !h) return null;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    if (!allow || !doc || t === null || t === undefined || !isFinite(t)) { cv.dataset.text = ''; cv.dataset.cue = ''; return null; }
    const [aw, ah] = String(doc.aspect || '16:9').split(':').map(Number); const a = aw > 0 && ah > 0 ? aw / ah : 16 / 9;
    let fw = w, fh = w / a; if (fh > h) { fh = h; fw = h * a; }
    g.setTransform(dpr, 0, 0, dpr, ((w - fw) / 2) * dpr, ((h - fh) / 2) * dpr);
    const res = drawCaptionOnCtx(g, fw, fh, doc.captions, t);
    cv.dataset.text = res ? res.text : ''; cv.dataset.cue = res ? res.cue : '';
    return res ? res.frame : null;
  }
  function plSongTime() {
    const a = $('#plAudio');
    if (a && songOn() && a.readyState >= 2 && !a.paused) return a.currentTime;
    if (pl.editMode) return (pl.starts[pl.i] || 0) + pl.elapsed;
    const p = pl.seq[pl.i]; if (!p) return 0;
    const st = S.parseTime(p.start);
    return (st !== null ? st : (doc.audioOffset || 0) + (pl.starts[pl.i] || 0)) + pl.elapsed;
  }
  function plDrawCaptions() {
    const cv = $('#plCapCv'); if (!cv) return;
    if ($('#player').hidden) { cv.dataset.text = ''; cv.dataset.cue = ''; return; }
    const on = $('#plCaptions').checked && hasStyledCaptions();
    $('#plCaption').hidden = on;
    drawStageCaptions(cv, plSongTime(), on);
  }
  function qlSongTime() {
    const f = ql.id && findPage(ql.id); if (!f) return null; const p = f.page;
    const tl = S.editTimeline(doc);
    const b = (selEid && tl.blocks.find(x => x.eid === selEid && x.id === p.id)) || tl.blocks.find(x => x.id === p.id);
    const s0 = b ? b.start : S.parseTime(p.start);
    if (s0 === null) return null;
    const d = Math.max(0.01, b ? b.end - b.start : dur(p));
    return s0 + (((performance.now() - ql.t0) / 1000) % d);
  }
  function qlDrawCaptions() {
    const cv = $('#qlCapCv'); if (!cv) return;
    if (!ql.open) { cv.dataset.text = ''; cv.dataset.cue = ''; return; }
    const t = qlSongTime();
    drawStageCaptions(cv, t, t !== null && hasStyledCaptions());
  }
  function redrawAllCaptions() { epDrawCaptions(); plDrawCaptions(); qlDrawCaptions(); }
  function evToggleFullscreen() {
    const scr = document.getElementById('evScreen'); if (!scr) return;
    const cur = document.fullscreenElement || document.webkitFullscreenElement;
    if (cur === scr) { (document.exitFullscreen || document.webkitExitFullscreen || (() => {})).call(document); }
    else { const req = scr.requestFullscreen || scr.webkitRequestFullscreen; if (req) Promise.resolve(req.call(scr)).catch(() => {}); }
  }
  function evSyncFsBtn() {
    const scr = document.getElementById('evScreen'); const cur = document.fullscreenElement || document.webkitFullscreenElement;
    const on = !!(scr && cur === scr);
    if (scr) scr.classList.toggle('fs-active', on);
    const b1 = document.getElementById('evFsBtn'); if (b1) { b1.textContent = on ? '✕' : '⛶'; b1.title = on ? 'Exit fullscreen (Esc / F)' : 'Fullscreen monitor (F)'; }
    const b2 = document.getElementById('evFs'); if (b2) b2.classList.toggle('on', on);
  }
  document.addEventListener('fullscreenchange', () => { evSyncFsBtn(); if (view === 'edit' && ep.mon) epFrame(true); redrawAllCaptions(); requestAnimationFrame(redrawAllCaptions); });
  window.addEventListener('resize', () => redrawAllCaptions());

  // ---------- v4.6: Quick Export MP4 (WebCodecs H.264 + AAC/Opus + vendored Mp4Muxer, MediaRecorder fallback) ----------
  function mp4Dimensions(aspect, preset) {
    const [aw, ah] = String(aspect || '16:9').split(':').map(Number);
    const a = aw > 0 && ah > 0 ? aw / ah : 16 / 9;
    const even = (n) => Math.max(2, Math.round(n / 2) * 2);
    return a >= 1 ? { w: even(preset * a), h: even(preset) } : { w: even(preset), h: even(preset / a) };
  }
  function drawMediaFit(g, media, mw, mh, W, H) {
    if (!mw || !mh) return;
    const s = Math.min(W / mw, H / mh); const dw = mw * s, dh = mh * s;
    g.drawImage(media, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }
  function loadExportVideo(src) {
    return new Promise((res) => {
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto';
      if (/^https?:/i.test(src) && !src.startsWith(location.origin)) v.crossOrigin = 'anonymous';
      let done = false; const fin = (ok) => { if (done) return; done = true; clearTimeout(tm); res(ok ? v : null); };
      const tm = setTimeout(() => fin(v.readyState >= 1), 8000);
      v.addEventListener('loadeddata', () => fin(true), { once: true });
      v.addEventListener('loadedmetadata', () => { if (v.readyState >= 2) fin(true); }, { once: true });
      v.addEventListener('error', () => fin(false), { once: true });
      v.src = src; v.load();
    });
  }
  function seekExportVideo(v, want) {
    const t = Math.max(0, isFinite(v.duration) ? Math.min(Math.max(0, v.duration - 0.002), want) : want);
    if (Math.abs(v.currentTime - t) < 0.004 && v.readyState >= 2) return Promise.resolve();
    return new Promise((res) => {
      let done = false; const fin = () => { if (done) return; done = true; clearTimeout(tm); v.removeEventListener('seeked', fin); res(); };
      const tm = setTimeout(fin, 1500);
      v.addEventListener('seeked', fin, { once: true });
      try { v.currentTime = t; } catch { fin(); }
    });
  }
  function loadExportImage(src) {
    return new Promise((res) => {
      const im = new Image(); if (/^https?:/i.test(src) && !src.startsWith(location.origin)) im.crossOrigin = 'anonymous';
      let done = false; const fin = (ok) => { if (done) return; done = true; clearTimeout(tm); res(ok && im.naturalWidth ? im : null); };
      const tm = setTimeout(() => fin(false), 6000);
      im.onload = () => fin(true); im.onerror = () => fin(false); im.src = src;
    });
  }
  async function resolveExportAudio() {
    if (ep.song && ep.song.src) return { src: ep.song.src, name: ep.song.name || 'song' };
    if (doc && doc.audio && (doc.audio.path || doc.audio.url || doc.audio.driveId)) {
      const r = await resolveMedia(doc.audio).catch(() => null);
      if (r && r.playable) return { src: r.src, name: doc.audio.name || (doc.audio.path || '').split('/').pop() || 'song' };
    }
    return null;
  }
  async function prepareExportAudioBuffer(src, total, offset, wantRate) {
    const resp = await fetch(src); const buf = await resp.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext; const ac = new AC();
    let ab; try { ab = await ac.decodeAudioData(buf); } finally { ac.close && ac.close(); }
    const sr = wantRate || ab.sampleRate; const ch = Math.min(2, ab.numberOfChannels || 1);
    const needSamples = Math.max(1, Math.ceil(total * sr));
    const oac = new OfflineAudioContext(ch, needSamples, sr);
    const srcNode = oac.createBufferSource(); srcNode.buffer = ab; srcNode.connect(oac.destination);
    const off = Number(offset) || 0;
    if (off >= 0) srcNode.start(0, off, total); else srcNode.start(-off, 0, Math.max(0, total + off));
    return await oac.startRendering();
  }
  async function pickVideoCodec(W, H, fps, bitrate) {
    for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.640033', 'avc1.42001f']) {
      try { const r = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate, framerate: fps }); if (r && r.supported) return codec; } catch { }
    }
    return null;
  }
  async function pickAudioCodec(channels, sampleRate) {
    if (typeof AudioEncoder !== 'function' || typeof AudioData !== 'function') return null;
    for (const [codec, mux, sr] of [['mp4a.40.2', 'aac', sampleRate], ['opus', 'opus', 48000]]) {
      try { const r = await AudioEncoder.isConfigSupported({ codec, sampleRate: sr, numberOfChannels: channels, bitrate: 128000 }); if (r && r.supported) return { codec, mux, sampleRate: sr }; } catch { }
    }
    return null;
  }
  async function evExportMp4(opts) {
    opts = opts || {}; const preset = opts.resolution || 1080; const includeCaptions = !!opts.includeCaptions;
    const onProgress = opts.onProgress || (() => {}); const signal = opts.signal || { cancelled: false };
    const prog = S.editProgram(doc, evProgOpts());
    const audInfo = await resolveExportAudio();
    const total = Math.max(prog.end || 0, ep.song.seconds || 0, ep.audio.duration && isFinite(ep.audio.duration) ? ep.audio.duration : 0);
    if (total <= 0) throw new Error('Nothing on the timeline to export.');
    const fps = doc.fps || 24; const { w: W, h: H } = mp4Dimensions(doc.aspect, preset);
    const totalFrames = Math.max(1, Math.ceil(total * fps));
    const capObj = includeCaptions && doc.captions && doc.captions.cues && doc.captions.cues.length ? Object.assign({}, doc.captions, { enabled: true }) : null;
    onProgress(0, 'Preparing clips…');
    // Pre-resolve segments and media elements for every unique page in the program
    const segMap = new Map(); const vidMap = new Map(); const imgMap = new Map();
    const entries = new Map(); for (const it of prog.items) if (it.block) { const b = it.block, k = b.takeId ? b.page.id + '::' + b.takeId : b.page.id; if (!entries.has(k)) entries.set(k, { pid: b.page.id, pg: S.resolveBlockPage(b.page, b) }); }
    for (const [sk, ent] of entries) {
      if (signal.cancelled) return null;
      const segs = await buildSegments(ent.pg, Math.max(W, H)).catch(() => []);
      segMap.set(sk, segs);
      for (const sg of segs) {
        const srcs = sg.kind === 'video' ? usable(sg.srcs || []) : [];
        if (srcs.length && !vidMap.has(srcs[0])) { const v = await loadExportVideo(srcs[0]); if (v) vidMap.set(srcs[0], v); }
        const stList = usable((sg.stills || []).concat(cardVisual(ent.pid) ? [cardVisual(ent.pid)] : []));
        if (stList.length && !imgMap.has(stList[0])) { const im = await loadExportImage(stList[0]); if (im) imgMap.set(stList[0], im); }
      }
    }
    if (signal.cancelled) return null;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
    const renderAt = async (t) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
      const it = S.programAt(prog.items, t);
      if (it && it.block) {
        const b = it.block, p = b.page, si = b.sourceIn || 0, d = b.end - b.start + si, x = t - b.start + si;
        const segs = segMap.get(b.takeId ? p.id + '::' + b.takeId : p.id) || [];
        if (segs.length) {
          const durs = segs.map(s => (s.isCut ? s.dur : d)); const c = S.cutAt(durs, d, x); const sg0 = segs[c.k];
          const sg = b.speed !== null && b.speed !== undefined ? Object.assign({}, sg0, { speed: b.speed }) : sg0;
          const srcs = sg.kind === 'video' ? usable(sg.srcs || []) : [];
          const v = srcs.length ? vidMap.get(srcs[0]) : null;
          if (v && v.videoWidth) {
            const want = S.clipTime(sg.media, sg.speed || 1, c.x, durs[c.k], v.duration);
            await seekExportVideo(v, want);
            drawMediaFit(g, v, v.videoWidth, v.videoHeight, W, H);
          } else {
            const stList = usable((sg.stills || []).concat(cardVisual(p.id) ? [cardVisual(p.id)] : []));
            const im = stList.length ? imgMap.get(stList[0]) : null;
            if (im) drawMediaFit(g, im, im.naturalWidth, im.naturalHeight, W, H);
          }
        }
      }
      if (capObj) drawCaptionOnCtx(g, W, H, capObj, t);
    };
    const safeTitle = (doc.title || 'Storyboard').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Storyboard';
    const baseName = safeTitle + ' - Edit' + (includeCaptions ? ' (captions)' : '');
    const bitrate = preset >= 1080 ? 8_000_000 : 4_500_000;
    const vCodec = (typeof VideoEncoder === 'function' && typeof VideoFrame === 'function' && typeof Mp4Muxer !== 'undefined') ? await pickVideoCodec(W, H, fps, bitrate) : null;
    if (!vCodec) {
      // MediaRecorder fallback (real-time)
      if (typeof MediaRecorder !== 'function' || typeof cv.captureStream !== 'function') throw new Error('This browser cannot export video (neither WebCodecs nor MediaRecorder is available).');
      const mime = ['video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)) || 'video/webm';
      const ext = mime.startsWith('video/mp4') ? '.mp4' : '.webm';
      const stream = cv.captureStream(fps);
      let ac = null, audEl = null;
      if (audInfo) {
        try {
          ac = new (window.AudioContext || window.webkitAudioContext)(); const dest = ac.createMediaStreamDestination();
          const ab = await prepareExportAudioBuffer(audInfo.src, total, doc.audioOffset || 0, ac.sampleRate);
          const bs = ac.createBufferSource(); bs.buffer = ab; bs.connect(dest); bs.start(0);
          dest.stream.getAudioTracks().forEach(tr => stream.addTrack(tr));
        } catch { }
      }
      const chunks = []; const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const doneP = new Promise(r => { rec.onstop = r; }); rec.start(250);
      const tStart = performance.now();
      for (let f = 0; f < totalFrames; f++) {
        if (signal.cancelled) { rec.stop(); if (ac) ac.close(); return null; }
        const t = f / fps; await renderAt(t);
        const wait = (f + 1) * 1000 / fps - (performance.now() - tStart);
        if (wait > 1) await new Promise(r => setTimeout(r, wait));
        onProgress((f + 1) / totalFrames, 'Recording (fallback) ' + S.fmtTime(t) + ' / ' + S.fmtTime(total) + '…');
      }
      rec.stop(); await doneP; if (ac) ac.close();
      const blob = new Blob(chunks, { type: mime });
      const filename = baseName + ext;
      if (!opts.noDownload) { const a = el('a', { href: URL.createObjectURL(blob), download: filename }); document.body.append(a); a.click(); a.remove(); }
      return { blob, filename, frames: totalFrames, width: W, height: H, fps, videoCodec: mime, audioCodec: audInfo ? 'fallback' : null };
    }
    // WebCodecs + Mp4Muxer fast non-realtime path
    let aConf = null, decodedAudio = null;
    if (audInfo) {
      onProgress(0.02, 'Decoding song audio…');
      try {
        const probe = await pickAudioCodec(2, 48000);
        if (probe) {
          decodedAudio = await prepareExportAudioBuffer(audInfo.src, total, doc.audioOffset || 0, probe.sampleRate);
          aConf = { codec: probe.codec, mux: probe.mux, sampleRate: decodedAudio.sampleRate, numberOfChannels: decodedAudio.numberOfChannels };
        }
      } catch (e) { console.warn('Audio decode failed, exporting video only:', e); aConf = null; decodedAudio = null; }
    }
    if (signal.cancelled) return null;
    const target = new Mp4Muxer.ArrayBufferTarget();
    const muxer = new Mp4Muxer.Muxer({
      target,
      video: { codec: 'avc', width: W, height: H },
      audio: aConf ? { codec: aConf.mux, numberOfChannels: aConf.numberOfChannels, sampleRate: aConf.sampleRate } : undefined,
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset'
    });
    let encErr = null;
    const vEnc = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (e) => { encErr = e; }
    });
    vEnc.configure({ codec: vCodec, width: W, height: H, bitrate, framerate: fps });
    let aEnc = null;
    if (aConf && decodedAudio) {
      aEnc = new AudioEncoder({
        output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
        error: (e) => { encErr = e; }
      });
      aEnc.configure({ codec: aConf.codec, sampleRate: aConf.sampleRate, numberOfChannels: aConf.numberOfChannels, bitrate: 128000 });
      onProgress(0.05, 'Encoding audio…');
      const ch = decodedAudio.numberOfChannels, sr = decodedAudio.sampleRate, len = decodedAudio.length;
      const step = aConf.mux === 'opus' ? 960 : 1024;
      for (let off = 0; off < len; off += step) {
        if (signal.cancelled || encErr) break;
        const n = Math.min(step, len - off);
        const data = new Float32Array(n * ch);
        for (let c = 0; c < ch; c++) data.set(decodedAudio.getChannelData(c).subarray(off, off + n), c * n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: ch, timestamp: Math.round(off * 1_000_000 / sr), data });
        aEnc.encode(ad); ad.close();
        if (aEnc.encodeQueueSize > 16) await new Promise(r => setTimeout(r, 5));
      }
      if (!signal.cancelled && !encErr) await aEnc.flush();
      aEnc.close();
    }
    if (signal.cancelled) { try { vEnc.close(); } catch { } return null; }
    if (encErr) { try { vEnc.close(); } catch { } throw encErr; }
    const frameUs = Math.round(1_000_000 / fps);
    for (let f = 0; f < totalFrames; f++) {
      if (signal.cancelled || encErr) break;
      const t = f / fps;
      await renderAt(t);
      const vf = new VideoFrame(cv, { timestamp: Math.round(f * 1_000_000 / fps), duration: frameUs });
      vEnc.encode(vf, { keyFrame: f % (fps * 2) === 0 }); vf.close();
      if (vEnc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 10));
      if (f % 3 === 0 || f === totalFrames - 1) {
        onProgress(0.08 + 0.90 * ((f + 1) / totalFrames), 'Exporting ' + S.fmtTime(t) + ' / ' + S.fmtTime(total) + '…');
        await new Promise(r => setTimeout(r, 0));
      }
    }
    if (signal.cancelled) { try { vEnc.close(); } catch { } return null; }
    if (encErr) { try { vEnc.close(); } catch { } throw encErr; }
    onProgress(0.99, 'Finalizing MP4…');
    await vEnc.flush(); vEnc.close();
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    const filename = baseName + '.mp4';
    if (!opts.noDownload) { const a = el('a', { href: URL.createObjectURL(blob), download: filename }); document.body.append(a); a.click(); a.remove(); }
    onProgress(1, 'Done! Downloaded ' + filename);
    return { blob, filename, frames: totalFrames, width: W, height: H, fps, videoCodec: vCodec, audioCodec: aConf ? aConf.codec : null };
  }
  function evExportMp4Dialog() {
    if (!doc) return;
    if (ep.playing) epPause();
    const prog = S.editProgram(doc, evProgOpts());
    const total = Math.max(prog.end || 0, ep.song.seconds || 0, ep.audio.duration && isFinite(ep.audio.duration) ? ep.audio.duration : 0);
    if (total <= 0) return toast('No shots or song on the timeline to export yet');
    const cues = (doc.captions && doc.captions.cues) || [];
    const capChk = el('input', { type: 'checkbox', id: 'mp4Caps' });
    capChk.checked = hasStyledCaptions();
    const d1080 = mp4Dimensions(doc.aspect, 1080), d720 = mp4Dimensions(doc.aspect, 720);
    const resSel = el('select', { id: 'mp4Res' },
      el('option', { value: '1080' }, '1080p (' + d1080.w + '×' + d1080.h + ')'),
      el('option', { value: '720' }, '720p (' + d720.w + '×' + d720.h + ') · faster'));
    const hasWC = typeof VideoEncoder === 'function' && typeof VideoFrame === 'function' && typeof Mp4Muxer !== 'undefined';
    const progBar = el('progress', { id: 'mp4Prog', max: 1, value: 0 });
    const status = el('div', { id: 'mp4Status', class: 'mp4-status muted' });
    const progWrap = el('div', { class: 'mp4-prog', hidden: true }, progBar, status);
    const signal = { cancelled: false }; let running = false;
    const goBtn = el('button', { id: 'mp4Go', class: 'primary' }, 'Export');
    const cancelBtn = el('button', { id: 'mp4Cancel' }, 'Cancel');
    cancelBtn.onclick = () => { if (running) { signal.cancelled = true; status.textContent = 'Cancelling…'; } else closeModal(); };
    goBtn.onclick = async () => {
      if (running) return; running = true; signal.cancelled = false;
      goBtn.disabled = true; capChk.disabled = true; resSel.disabled = true; progWrap.hidden = false;
      try {
        const out = await evExportMp4({
          includeCaptions: capChk.checked,
          resolution: +resSel.value,
          signal,
          onProgress: (p, msg) => { progBar.value = p; status.textContent = msg; }
        });
        if (signal.cancelled) { status.textContent = 'Export cancelled.'; }
        else if (out) { toast('🎬 Exported ' + out.filename); setTimeout(() => closeModal(), 600); }
      } catch (e) { status.textContent = '⚠ Export failed: ' + (e && e.message ? e.message : e); toast('Export failed: ' + (e && e.message ? e.message : e), 6000); }
      finally { running = false; goBtn.disabled = false; capChk.disabled = false; resSel.disabled = false; }
    };
    const songName = (ep.song && ep.song.src && ep.song.name) || (doc.audio && (doc.audio.name || (doc.audio.path || '').split('/').pop())) || '';
    modal(el('div', { class: 'mp4-modal' },
      el('h2', null, '🎬 Export MP4'),
      el('p', { class: 'muted' }, (doc.fps || 24) + ' fps · ' + S.fmtTime(total, true) + ' · ' + (songName ? '🎵 ' + songName : 'no song (video only)')),
      el('div', { class: 'mp4-row' }, el('label', null, 'Captions'), el('label', null, capChk, ' Include captions', el('span', { class: 'muted' }, cues.length ? ' (' + cues.length + ' cues)' : ' (no cues yet)'))),
      el('div', { class: 'mp4-row' }, el('label', null, 'Resolution'), resSel),
      !hasWC ? el('p', { class: 'muted', style: { fontSize: '12px' } }, 'Note: WebCodecs is unavailable in this browser; export will use real-time MediaRecorder fallback.') : null,
      progWrap,
      el('div', { class: 'modal-actions' }, cancelBtn, goBtn)));
  }
  // ---------- v5.1 (Phase 3): Transparent Alpha Caption Overlay Export (PNG Sequence .zip + WebM VP9 Alpha) ----------
  async function evExportCaptionsAlpha(opts) {
    opts = opts || {};
    const format = opts.format || 'png-zip';
    const preset = opts.resolution || 1080;
    const onProgress = opts.onProgress || (() => {});
    const signal = opts.signal || { cancelled: false };
    const caps = doc && doc.captions && doc.captions.cues && doc.captions.cues.length ? Object.assign({}, doc.captions, { enabled: true }) : null;
    if (!caps) throw new Error('No caption cues to export yet.');
    const prog = S.editProgram(doc, evProgOpts());
    const cueEnd = Math.max(0, ...caps.cues.map(q => q.end + (q.hold || 0)));
    const fullEnd = Math.max(prog.end || 0, cueEnd, ep.song.seconds || 0, ep.audio.duration && isFinite(ep.audio.duration) ? ep.audio.duration : 0);
    const hasIO = ep.inT !== null && ep.outT !== null && ep.outT > ep.inT;
    const useIO = opts.range === 'io' && hasIO;
    const startT = opts.start !== undefined ? Math.max(0, opts.start) : (useIO ? ep.inT : 0);
    const endT = opts.end !== undefined ? Math.max(startT + 0.05, opts.end) : (useIO ? ep.outT : fullEnd);
    const durT = Math.max(0.05, endT - startT);
    const fps = doc.fps || 24;
    const { w: W, h: H } = mp4Dimensions(doc.aspect, preset);
    const totalFrames = Math.max(1, Math.ceil(durT * fps));
    const safeTitle = (doc.title || 'Storyboard').replace(/[\\/:*?"<>|]/g, '-').trim() || 'Storyboard';
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { alpha: true });

    if (format === 'webm') {
      const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(m => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m));
      if (!mime) throw new Error('Transparent WebM (MediaRecorder VP9) is not supported in this browser; use PNG Sequence (.zip) instead.');
      const stream = cv.captureStream(fps);
      const chunks = [];
      const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: preset >= 2160 ? 20_000_000 : 10_000_000 });
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const done = new Promise(res => { rec.onstop = res; });
      rec.start();
      const stepMs = 1000 / fps;
      for (let f = 0; f < totalFrames; f++) {
        if (signal.cancelled) break;
        const t = startT + f / fps;
        g.clearRect(0, 0, W, H);
        const fr = S.captionFrame(caps, t);
        if (fr) drawCaptionOnCtx(g, W, H, caps, t);
        if (f % 4 === 0 || f === totalFrames - 1) onProgress((f + 1) / totalFrames, 'Recording WebM alpha ' + (f + 1) + ' / ' + totalFrames + '…');
        await new Promise(r => setTimeout(r, stepMs));
      }
      rec.stop(); await done;
      if (signal.cancelled) return null;
      const blob = new Blob(chunks, { type: 'video/webm' });
      const filename = safeTitle + ' - Captions Alpha (' + fps + 'fps).webm';
      if (!opts.noDownload) { const a = el('a', { href: URL.createObjectURL(blob), download: filename }); document.body.append(a); a.click(); a.remove(); }
      onProgress(1, 'Done! Downloaded ' + filename);
      return { blob, filename, format: 'webm', frames: totalFrames, uniqueFrames: totalFrames, width: W, height: H, fps };
    }

    if (format === 'prores') {
      // v5.5: ProRes 4444 Alpha (.mov) via the Mac Local Helper (deduplicated PNG frames → POST /api/captions-prores4444)
      // v5.7.1: frames stay binary Blobs. They go to the helper as multipart/form-data (binary, streamed to disk) when it supports it
      // (Mac Helper v4.4.0+), otherwise as JSON built from Blob pieces — never one giant base64 string / JSON.stringify
      // (4K frames made that throw "RangeError: Invalid string length").
      const token = (opts.token || '').trim() || (() => { try { return localStorage.getItem(HELPER_TOKEN_KEY) || ''; } catch { return ''; } })();
      if (!token) throw new Error('Paste the Mac Helper token first (copy-token.command).');
      const health = await helperHealth().catch(() => null);
      const binaryOk = !!(health && health.capabilities && health.capabilities.captions_prores4444_binary);
      const keyIds = new Map(); const uniqueFrames = new Map(); const frameOrder = [];
      const toPngBlob = () => new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('PNG encode failed')), 'image/png'));
      for (let f = 0; f < totalFrames; f++) {
        if (signal.cancelled) return null;
        const t = startT + f / fps;
        const fr = S.captionFrame(caps, t);
        const key = S.captionFrameKey(fr);
        let id = keyIds.get(key);
        if (!id) {
          g.clearRect(0, 0, W, H);
          if (fr) drawCaptionOnCtx(g, W, H, caps, t);
          id = 'k' + keyIds.size; keyIds.set(key, id);
          uniqueFrames.set(id, await toPngBlob());
        }
        frameOrder.push(id);
        if (f % 6 === 0 || f === totalFrames - 1) {
          onProgress(0.4 * ((f + 1) / totalFrames), 'Rendering frame ' + (f + 1) + ' / ' + totalFrames + ' (' + keyIds.size + ' unique PNGs)…');
          await new Promise(r => setTimeout(r, 0));
        }
      }
      let rawBytes = 0; for (const b of uniqueFrames.values()) rawBytes += b.size;
      const jsonBytes = Math.ceil(rawBytes / 3) * 4 + frameOrder.length * 8 + 200;
      let body, ctype;
      if (binaryOk) {
        const fd = new FormData();
        fd.append('meta', JSON.stringify({ title: doc.title || 'Storyboard', fps, outputDir: (opts.outputDir || '').trim(), frameOrder }));
        for (const [id, b] of uniqueFrames) fd.append(id, b, id + '.png');
        body = fd; ctype = null; // browser sets multipart boundary
        onProgress(0.42, 'Sending ' + keyIds.size + ' unique frames to the Mac Helper (' + (rawBytes / 1048576).toFixed(0) + ' MB)…');
      } else {
        if (jsonBytes > HELPER_CAPTION_JSON_LIMIT - 1048576) {
          const e = new Error('These ' + W + '×' + H + ' caption frames are ' + (jsonBytes / 1048576).toFixed(0) + ' MB, too much for Mac Helper v' + ((health && health.version) || '?') + ' (limit 128 MB as JSON). Update the Mac Helper to v4.4.0 or newer for large / 4K ProRes exports — or export the PNG Sequence (.zip) and run the ffmpeg command shown below.');
          e.code = 'helper-too-old-for-large-captions'; throw e;
        }
        const parts = ['{' + JSON.stringify('title') + ':' + JSON.stringify(doc.title || 'Storyboard') + ',' + JSON.stringify('fps') + ':' + JSON.stringify(fps) + ',' + JSON.stringify('outputDir') + ':' + JSON.stringify((opts.outputDir || '').trim()) + ',"uniqueFrames":{'];
        let first = true;
        for (const [id, b] of uniqueFrames) {
          parts.push((first ? '' : ',') + JSON.stringify(id) + ':' + JSON.stringify(bytesToB64(new Uint8Array(await b.arrayBuffer())))); first = false;
        }
        parts.push('},"frameOrder":' + JSON.stringify(frameOrder) + '}');
        body = new Blob(parts, { type: 'application/json' }); ctype = 'application/json';
        onProgress(0.42, 'Sending ' + keyIds.size + ' unique frames to the Mac Helper…');
      }
      uniqueFrames.clear();
      const hdr = { 'X-Helper-Token': token }; if (ctype) hdr['Content-Type'] = ctype;
      const r = await fetch(helperBase() + '/api/captions-prores4444', { method: 'POST', headers: hdr, body });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) throw new Error('The helper token is missing or wrong (401). Copy it again with copy-token.command.');
      if (r.status === 404) throw new Error('This Mac Helper is too old — install Mac Helper v4.2.0.');
      if (r.status === 413) throw new Error('The caption frames are too large for this Mac Helper (128 MB limit). Update the Mac Helper to v4.4.0 or newer for large / 4K ProRes exports, or export the PNG Sequence (.zip) and run the ffmpeg command.');
      if (!r.ok) throw new Error(j.error || ('Helper error ' + r.status));
      let st = null;
      for (;;) {
        if (signal.cancelled) return null;
        await new Promise(res => setTimeout(res, 300));
        const pr = await fetch(helperBase() + '/api/job/' + encodeURIComponent(j.jobId), { headers: { 'X-Helper-Token': token }, cache: 'no-store' });
        st = await pr.json().catch(() => ({}));
        if (!pr.ok) throw new Error(st.error || ('Helper error ' + pr.status));
        onProgress(0.45 + 0.55 * (st.progress || 0), 'Encoding ProRes 4444 · frame ' + (st.done || 0) + ' / ' + (st.total || totalFrames) + '…');
        if (st.status !== 'running') break;
      }
      if (st.status === 'error') throw new Error(st.error || 'ProRes export failed');
      const res = st.result || st;
      onProgress(1, 'Done! Saved ' + res.outputPath);
      return { filename: res.outputPath.split('/').pop(), outputPath: res.outputPath, sizeBytes: res.sizeBytes, format: 'prores', frames: res.frames, uniqueFrames: res.uniqueFrames, width: W, height: H, fps };
    }
    // PNG Sequence (.zip) with duplicate-frame caching
    const dir = safeTitle + '_Captions_' + fps + 'fps';
    const pngCache = new Map();
    const files = [];
    let uniqueCount = 0;
    const toPngBytes = () => new Promise((res, rej) => cv.toBlob(b => b ? b.arrayBuffer().then(ab => res(new Uint8Array(ab)), rej) : rej(new Error('PNG encode failed')), 'image/png'));
    for (let f = 0; f < totalFrames; f++) {
      if (signal.cancelled) return null;
      const t = startT + f / fps;
      const fr = S.captionFrame(caps, t);
      const key = S.captionFrameKey(fr);
      let bytes = pngCache.get(key);
      if (!bytes) {
        g.clearRect(0, 0, W, H);
        if (fr) drawCaptionOnCtx(g, W, H, caps, t);
        bytes = await toPngBytes();
        pngCache.set(key, bytes);
        uniqueCount++;
      }
      files.push({ name: dir + '/caption_' + String(f + 1).padStart(6, '0') + '.png', data: bytes });
      if (f % 6 === 0 || f === totalFrames - 1) {
        onProgress(0.92 * ((f + 1) / totalFrames), 'Rendering frame ' + (f + 1) + ' / ' + totalFrames + ' (' + uniqueCount + ' unique PNGs)…');
        await new Promise(r => setTimeout(r, 0));
      }
    }
    if (signal.cancelled) return null;
    files.push({ name: dir + '/README.txt', data: [
      'Storyboard Studio — Transparent Alpha Caption Overlay',
      'Resolution: ' + W + 'x' + H + ' (RGBA PNG, full alpha transparency)',
      'Frame rate: ' + fps + ' fps',
      'Frames: ' + totalFrames + ' (' + S.fmtTime(startT, true) + ' – ' + S.fmtTime(endT, true) + ')',
      'Unique frames rendered: ' + uniqueCount + ' (identical frames cached)',
      '',
      'DaVinci Resolve import:',
      '1. Unzip this folder.',
      '2. Drag the "' + dir + '" folder into Resolve\'s Media Pool.',
      '3. Resolve automatically imports the numbered PNGs as a single ' + fps + ' fps clip with alpha.',
      '4. Drop it onto Video Track 2 above your 4K master!'
    ].join('\n') + '\n' });
    onProgress(0.96, 'Packaging ZIP (' + totalFrames + ' PNGs)…');
    await new Promise(r => setTimeout(r, 0));
    // v5.7.1: zip as Blob parts (no single multi-GB ArrayBuffer → "Failed to construct 'Blob'" on long 4K sequences)
    const blob = new Blob(S.zipStoreParts(files), { type: 'application/zip' });
    const filename = safeTitle + ' - Captions Alpha (' + fps + 'fps).zip';
    if (!opts.noDownload) { const a = el('a', { href: URL.createObjectURL(blob), download: filename }); document.body.append(a); a.click(); a.remove(); }
    onProgress(1, 'Done! Downloaded ' + filename + ' (' + totalFrames + ' frames, ' + uniqueCount + ' unique)');
    return { blob, filename, format: 'png-zip', frames: totalFrames, uniqueFrames: uniqueCount, width: W, height: H, fps };
  }
  const HELPER_CAPTION_JSON_LIMIT = 128 * 1024 * 1024; // Mac Helper ≤ v4.3.5: CAPTION_BODY_LIMIT for the JSON upload
  function bytesToB64(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  /** v5.5: one-line ffmpeg command converting an unzipped PNG caption folder into ProRes 4444 alpha. */
  function proresCommand(fps, title) {
    const safe = (title || 'Storyboard').replace(/[\\/:*?"<>|]/g, '-').trim() || 'Storyboard';
    const dir = safe + '_Captions_' + fps + 'fps';
    const rate = Math.abs(fps - 23.976) < 0.01 ? '24000/1001' : Math.abs(fps - 29.97) < 0.01 ? '30000/1001' : String(fps);
    return 'cd ~/Downloads/' + shellQuote(dir) + ' && ffmpeg -framerate ' + rate + ' -i caption_%06d.png -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -vendor apl0 -movflags +faststart ' + shellQuote('../' + safe + ' - Captions Alpha (' + fps + 'fps).mov');
  }
  function evExportCaptionsAlphaDialog(opts0) {
    if (!doc) return;
    if (ep.playing) epPause();
    const cues = (doc.captions && doc.captions.cues) || [];
    if (!cues.length) return toast('Add or import captions first before exporting an alpha overlay');
    const prog = S.editProgram(doc, evProgOpts());
    const cueEnd = Math.max(0, ...cues.map(q => q.end + (q.hold || 0)));
    const fullEnd = Math.max(prog.end || 0, cueEnd, ep.song.seconds || 0, ep.audio.duration && isFinite(ep.audio.duration) ? ep.audio.duration : 0);
    const hasIO = ep.inT !== null && ep.outT !== null && ep.outT > ep.inT;
    const fmtSel = el('select', { id: 'capAlphaFmt' },
      el('option', { value: 'png-zip' }, 'Transparent PNG Sequence (.zip) · recommended for DaVinci Resolve'),
      el('option', { value: 'webm' }, 'Transparent WebM (VP9 Alpha) · real-time'),
      el('option', { value: 'prores' }, 'ProRes 4444 Alpha (.mov) — DaVinci Resolve (Mac Helper)'));
    // v5.5: Mac Helper panel for ProRes 4444
    const prTok = el('input', { id: 'capPrToken', type: 'password', placeholder: 'Paste helper token (copy-token.command)', autocomplete: 'off', style: { flex: '1' } });
    try { prTok.value = localStorage.getItem(HELPER_TOKEN_KEY) || ''; } catch { }
    prTok.addEventListener('change', () => { try { if (prTok.value.trim()) localStorage.setItem(HELPER_TOKEN_KEY, prTok.value.trim()); } catch { } });
    const prDir = el('input', { id: 'capPrDir', type: 'text', placeholder: 'Blank = save to ~/Desktop (or e.g. /Volumes/T7/Project/Exports)', style: { flex: '1' } });
    try { prDir.value = localStorage.getItem('sb.proresDir') || ''; } catch { }
    prDir.addEventListener('change', () => { try { localStorage.setItem('sb.proresDir', prDir.value.trim()); } catch { } });
    const prBadge = el('div', { id: 'capPrBadge', class: 'mp-badge' }, 'Checking Mac Helper…');
    const cmd = proresCommand(doc.fps || 24, doc.title);
    const cmdBox = el('code', { id: 'capPrCmd', style: { display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: '11px', padding: '6px', background: 'rgba(0,0,0,.3)', borderRadius: '4px' } }, cmd);
    const copyBtn = el('button', { id: 'capPrCopy', type: 'button', onclick: () => { try { navigator.clipboard.writeText(cmd); } catch { } lastCopied = cmd; toast('ffmpeg command copied — export the PNG Sequence (.zip), unzip it in Downloads, paste into Terminal'); } }, '📋 Copy ffmpeg command');
    const prFallback = el('div', { id: 'capPrFallback', hidden: true },
      el('p', { class: 'muted', style: { fontSize: '12px' } }, 'Install or open the updated Mac Helper v4.2.0 (Podcast-Studio-Helper-Mac.zip) to export straight to .mov — or export the PNG Sequence (.zip), unzip it in Downloads and run this in Terminal:'),
      cmdBox, el('div', { style: { marginTop: '6px' } }, copyBtn));
    const prPanel = el('div', { id: 'capPrPanel', hidden: true },
      prBadge,
      el('div', { class: 'mp4-row' }, el('label', null, 'Helper token'), prTok),
      el('div', { class: 'mp4-row' }, el('label', null, 'Save to folder'), prDir),
      prFallback);
    let prOk = false;
    const prCheck = async () => {
      const h = await helperHealth();
      prOk = !!(h && ((h.capabilities && h.capabilities.captions_prores4444) || h.captionsProres4444) && !S.versionNewer('4.2.0', h.version));
      if (prOk) { prBadge.className = 'mp-badge ok'; prBadge.textContent = '● Mac Helper connected (v' + h.version + ') — ProRes 4444 alpha ready'; }
      else if (h) { prBadge.className = 'mp-badge warn'; prBadge.textContent = 'Mac Helper v' + h.version + ' is too old for ProRes export — install Mac Helper v4.2.0.'; }
      else { prBadge.className = 'mp-badge off'; prBadge.textContent = '○ Mac Helper not running — open Podcast Studio Helper (v4.2.0).'; }
      prFallback.hidden = prOk; syncFmt();
    };
    const syncFmt = () => {
      const pr = fmtSel.value === 'prores';
      prPanel.hidden = !pr;
      if (!running) goBtn.disabled = pr && !prOk;
      goBtn.textContent = pr ? 'Export ProRes .mov' : 'Export Alpha';
    };
    fmtSel.addEventListener('change', () => { syncFmt(); if (fmtSel.value === 'prores') prCheck(); });
    const d4k = mp4Dimensions(doc.aspect, 2160), d1080 = mp4Dimensions(doc.aspect, 1080), d720 = mp4Dimensions(doc.aspect, 720);
    const resSel = el('select', { id: 'capAlphaRes' },
      el('option', { value: '2160' }, '4K UHD (' + d4k.w + '×' + d4k.h + ')'),
      el('option', { value: '1080', selected: true }, '1080p (' + d1080.w + '×' + d1080.h + ')'),
      el('option', { value: '720' }, '720p (' + d720.w + '×' + d720.h + ') · fastest'));
    const rangeSel = el('select', { id: 'capAlphaRange' },
      el('option', { value: 'full' }, 'Full timeline (0:00 – ' + S.fmtTime(fullEnd, true) + ')'),
      hasIO ? el('option', { value: 'io', selected: true }, 'In / Out range (' + S.fmtTime(ep.inT, true) + ' – ' + S.fmtTime(ep.outT, true) + ')') : null);
    const progBar = el('progress', { id: 'capAlphaProg', max: 1, value: 0 });
    const status = el('div', { id: 'capAlphaStatus', class: 'mp4-status muted' });
    const progWrap = el('div', { class: 'mp4-prog', hidden: true }, progBar, status);
    const signal = { cancelled: false }; let running = false;
    const goBtn = el('button', { id: 'capAlphaGo', class: 'primary' }, 'Export Alpha');
    // (v5.5 ProRes panel wired below)
    const cancelBtn = el('button', { id: 'capAlphaCancel' }, 'Cancel');
    cancelBtn.onclick = () => { if (running) { signal.cancelled = true; status.textContent = 'Cancelling…'; } else closeModal(); };
    goBtn.onclick = async () => {
      if (running) return; running = true; signal.cancelled = false;
      goBtn.disabled = true; fmtSel.disabled = true; resSel.disabled = true; rangeSel.disabled = true; progWrap.hidden = false;
      try {
        const out = await evExportCaptionsAlpha({
          format: fmtSel.value,
          resolution: +resSel.value,
          range: rangeSel.value,
          token: prTok.value, outputDir: prDir.value,
          signal,
          onProgress: (p, msg) => { progBar.value = p; status.textContent = msg; }
        });
        if (signal.cancelled) status.textContent = 'Export cancelled.';
        else if (out && out.format === 'prores') { status.textContent = '✅ Saved ProRes 4444 alpha: ' + out.outputPath + ' (' + out.frames + ' frames, ' + out.uniqueFrames + ' unique, ' + (out.sizeBytes / 1048576).toFixed(1) + ' MB)'; status.dataset.path = out.outputPath; toast('🎞 Saved ' + out.outputPath, 8000); }
        else if (out) { toast('🎞 Exported ' + out.filename); setTimeout(() => closeModal(), 600); }
      } catch (e) { status.textContent = '⚠ Export failed: ' + (e && e.message ? e.message : e); toast('Alpha export failed: ' + (e && e.message ? e.message : e), 6000); }
      finally { running = false; goBtn.disabled = false; fmtSel.disabled = false; resSel.disabled = false; rangeSel.disabled = false; syncFmt(); }
    };
    modal(el('div', { class: 'mp4-modal', id: 'capAlphaDialog' },
      el('h2', null, '🎞 Export Captions Overlay (Alpha)'),
      el('p', { class: 'muted' }, (doc.fps || 24) + ' fps · ' + cues.length + ' caption cues · full RGBA transparency (no background).'),
      el('div', { class: 'mp4-row' }, el('label', null, 'Format'), fmtSel),
      el('div', { class: 'mp4-row' }, el('label', null, 'Resolution'), resSel),
      el('div', { class: 'mp4-row' }, el('label', null, 'Range'), rangeSel),
      prPanel,
      el('p', { class: 'muted', style: { fontSize: '12px' } }, 'Tip: Unzip and drag the folder into DaVinci Resolve\'s Media Pool — it imports as a single ' + (doc.fps || 24) + ' fps transparent clip to drop on V2 above your master!'),
      progWrap,
      el('div', { class: 'modal-actions' }, cancelBtn, goBtn)));
    if (opts0 && opts0.format === 'prores') { fmtSel.value = 'prores'; syncFmt(); prCheck(); }
  }
  /** Draw the captions for ep.t on the monitor canvas (crisp: device pixels, sized to the picture; font size is relative to 1080p). */
  function epDrawCaptions() { ep.capFrame = drawStageCaptions(ep.capCv, ep.t, true); }
  /** Captions lane (top of the timeline). */
  function capLane(W, x, pps) {
    const caps = doc.captions; const lane = el('div', { class: 'ev-caplane' + (caps && caps.enabled === false ? ' off' : ''), style: { width: W + 'px' } });
    for (const q of (caps && caps.cues) || []) {
      const w = Math.max(4, (q.end - q.start) * pps); const holdW = Math.max(0, (q.hold || 0) * pps);
      const n = el('div', { class: 'ev-cue' + (q.id === selCue ? ' sel' : ''), dataset: { cid: q.id }, title: q.text + '\n' + S.fmtTime(q.start, true) + '–' + S.fmtTime(q.end, true) + (q.hold ? ' (+' + q.hold + ' s hold)' : '') + '\nDrag = move · edges = trim · click = edit', style: { left: x(q.start) + 'px', width: w + 'px', '--hold': holdW + 'px' } },
        el('span', { class: 'ev-h l' }), el('span', { class: 'ct' }, q.text), el('span', { class: 'ev-h r' }));
      n.addEventListener('pointerdown', (e) => capDown(e, q, n));
      lane.append(n);
    }
    return lane;
  }
  function select(id, eid) {
    selected = id; selEid = id ? eid || null : null; if (id) selectScene(null);
    $$('.card.sel').forEach(c => c.classList.remove('sel'));
    const c = id && document.querySelector('.card[data-id="' + CSS.escape(id) + '"]'); if (c) c.classList.add('sel');
    $$('.ev-block.sel').forEach(b => b.classList.remove('sel')); const eb = id && document.querySelector(selEid ? '.ev-block[data-eid="' + CSS.escape(selEid) + '"]' : '.ev-block[data-id="' + CSS.escape(id) + '"]'); if (eb) eb.classList.add('sel');
    if (view === 'edit' && ep.prog) { epClipMix(); evInspector(); }
    renderEditor();
  }
  function renderEditor() {
    const ed = $('#editor');
    const f = selected && doc && findPage(selected);
    if (!f) { ed.hidden = true; ed.innerHTML = ''; return; }
    const { page: p, scene } = f; const num = pageNumber(p.id);
    const keepScroll = ed.scrollTop; ed.hidden = false; ed.innerHTML = '';
    const total = activePages().length; const all = allPages(); const ix = all.findIndex(x => x.id === p.id);
    const field = (key, label, opts = {}) => {
      const inp = opts.multiline ? el('textarea', { rows: opts.rows || 3, placeholder: opts.placeholder || '' }) : el('input', Object.assign({ placeholder: opts.placeholder || '' }, opts.list ? { list: opts.list } : {}));
      inp.value = p[key] == null ? '' : p[key]; inp.dataset.field = key;
      inp.addEventListener('input', () => {
        mutate(() => { const x = findPage(p.id).page; x[key] = opts.number ? (parseFloat(inp.value) > 0 ? parseFloat(inp.value) : null) : inp.value; }, 'f:' + p.id + ':' + key, { render: false });
        updateCard(p.id); renderHeader(); if (view === 'script') renderScript();
      });
      return el('div', { class: 'fld' + (opts.cls ? ' ' + opts.cls : '') }, el('label', null, label, opts.extra || null), inp);
    };
    const statusSel = el('select', { 'data-field': 'status' }, S.STATUSES.map(s => el('option', { value: s.id }, s.label))); statusSel.value = p.status;
    statusSel.addEventListener('change', () => mutate(() => { findPage(p.id).page.status = statusSel.value; }));
    const sceneSel = el('select', { title: 'Move to scene', 'data-field': 'scene' }, doc.scenes.map(s => el('option', { value: s.id }, s.title))); sceneSel.value = scene.id;
    sceneSel.addEventListener('change', () => movePageToScene(p.id, sceneSel.value));
    ed.classList.toggle('drawer', drawer);
    const tabs = [['page', 'Page'], ['cuts', 'Cuts' + (p.cuts.length ? ' ' + p.cuts.length : '')], ['prompts', 'Prompts'], ['cast', 'Cast' + (p.characters.length ? ' ' + p.characters.length : '')], ['takes', 'Takes' + (p.takes.length ? ' ' + p.takes.length : '')], ['log', 'Log' + (p.genLog.length ? ' ' + p.genLog.length : '')]];
    const copyBtn = (key) => el('button', { class: 'copy-btn', title: 'Copy to clipboard', onclick: (e) => { e.preventDefault(); copyText(findPage(p.id).page[key] || '', 'Prompt copied'); } }, '⧉ copy');
    const promptBlock = (key, toolKey, label, ph) => el('div', { class: 'pblock' },
      field(key, label, { multiline: true, rows: 4, placeholder: ph, extra: copyBtn(key) }),
      field(toolKey, 'Tool', { list: 'toolList', placeholder: 'midjourney, nanoBanana, imagine, seedance, wan, kling, cppPrevis, cppPostfix… or any', cls: 'tool' }));
    const autoLyr = !p.lyrics ? S.lyricsFor(p, doc) : '';
    const body = {
      page: () => [
        editorWarnings(p), altStrip(p, scene),
        el('div', { class: 'row' }, el('div', { class: 'fld' }, el('label', null, 'Status'), statusSel), el('div', { class: 'fld' }, el('label', null, 'Scene'), sceneSel)),
        storylineRow(p), previsRow(p),
        (() => { const u = editUsage()[p.id]; return el('div', { class: 'inedit-row muted' }, u ? ['In edit: ' + u.count + ' clip' + (u.count > 1 ? 's' : '') + ' · first at ' + S.fmtTime(u.firstStart, true) + ' · ' + u.totalDuration + ' s' + (u.trimmed ? ' · trimmed on the timeline' : '') + ' ', el('button', { class: 'copy-btn inedit-go', onclick: () => { const tl = S.editTimeline(doc); const b = tl.blocks.find(x => x.id === p.id && Math.abs(x.start - u.firstStart) < 1e-6) || tl.blocks.find(x => x.id === p.id); const vb = document.querySelector('.seg button[data-view="edit"]'); if (vb) vb.click(); select(p.id, b && b.eid); epSeek(u.firstStart); } }, 'show in edit →')] : (p.pool ? 'Not in the edit (pool)' : p.status === 'cut' ? 'Not in the edit (cut)' : 'Not in the edit')); })(),
        p.status === 'cut' ? el('label', { class: 'bridged-row', title: 'The real edit bridges this page\'s song time (e.g. the neighbours were extended), so the gap check treats it as covered.' }, (() => { const cb = el('input', { type: 'checkbox', class: 'f-bridged' }); cb.checked = !!p.bridged; cb.onchange = () => mutate(() => { findPage(p.id).page.bridged = cb.checked; }); return cb; })(), ' Bridged in the edit (no gap for its song time)') : null,
        el('div', { class: 'row' }, roleSel(p), speedField(p), retimeSel(p)),
        field('effect', 'Effect', { placeholder: 'e.g. flicker, strobe' }),
        mediaSlot(p, 'image'), mediaSlot(p, 'video'),
        el('div', { class: 'cuts-sum muted' }, p.cuts.length ? '✂ ' + p.cuts.length + ' cuts · ' : 'No cut burst. ', el('button', { class: 'copy-btn go-cuts', onclick: () => { edTab = 'cuts'; renderEditor(); } }, p.cuts.length ? 'edit cuts →' : 'make one →')),
        el('div', { class: 'row' }, field('start', 'Start (song time)', { placeholder: '1:57' }), field('end', 'End', { placeholder: '2:03' }), field('duration', 'Duration (s)', { number: true, placeholder: 'auto ' + (Math.round(dur(p) * 10) / 10) }), field('genSeconds', 'Gen length (s)', { number: true, placeholder: 'e.g. 6' })),
        el('div', { class: 'row' }, field('title', 'Short title', { placeholder: 'e.g. First breath' }), field('code', 'Code / old page no.', { placeholder: 'e.g. 03' })),
        field('lyrics', 'Lyrics / dialogue', { multiline: true, rows: 2, placeholder: autoLyr ? '♪ from the song: ' + autoLyr : '',
          extra: autoLyr ? el('button', { class: 'copy-btn lyr-fill', title: 'Copy the song lyrics for this time range into the page', onclick: (e) => { e.preventDefault(); mutate(() => { findPage(p.id).page.lyrics = autoLyr; }); } }, '♪ fill from song') : null }),
        field('description', 'Description / action', { multiline: true, rows: 4 }),
        el('div', { class: 'row' }, field('camera', 'Camera', { placeholder: 'e.g. medium shot, fast push-in' }), field('mood', 'Mood', { placeholder: 'e.g. eerie calm, neon dread' })),
        charPicker(p),
        field('notes', 'Notes', { multiline: true, rows: 2 }),
        field('flag', 'Flag (needs Lucas OK…)', { placeholder: 'e.g. drink – Lucas to OK' }),
        commentsBox(p)],
      prompts: () => [
        promptBlock('imagePrompt', 'imageTool', 'Image prompt', 'Still image prompt'),
        promptBlock('videoPrompt', 'videoTool', 'Video prompt (image-to-video)', '(6 s, image-to-video) …'),
        el('div', { class: 'row' }, field('genSeconds', 'Generation length (s) — checked against page length, speed and source in/out', { number: true, placeholder: 'e.g. 6' })),
        promptBlock('negativePrompt', 'negativeTool', 'Negative prompt', 'what to avoid'),
        p.characters.length ? el('div', { class: 'muted', style: { fontSize: '12px' } }, 'Character blocks (canon + look + refs) are on the Cast tab.') : null],
      cast: () => castTab(p, scene),
      cuts: () => cutsTab(p),
      takes: () => takesTab(p),
      log: () => logTab(p)
    };
    if (!body[edTab]) edTab = 'page';
    ed.append(
      el('div', { class: 'ed-head' },
        el('button', { title: 'Previous page', disabled: ix <= 0, onclick: () => select(all[ix - 1].id) }, '‹'),
        el('h2', null, 'Page ' + num + ' / ' + total),
        el('button', { title: 'Next page', disabled: ix >= all.length - 1, onclick: () => select(all[ix + 1].id) }, '›'),
        el('button', { title: drawer ? 'Narrow editor' : 'Open the large breakout drawer (or double-click a page)', class: 'ed-drawer', onclick: () => { drawer = !drawer; renderEditor(); } }, drawer ? '⇥' : '⤢'),
        el('button', { title: 'Close', class: 'ed-close', onclick: () => select(null) }, '✕')),
      el('div', { class: 'ed-tools' },
        el('button', { class: 'ed-up', onclick: () => movePage(p.id, -1), title: 'Move earlier' }, '↑ Earlier'),
        el('button', { class: 'ed-down', onclick: () => movePage(p.id, 1), title: 'Move later' }, '↓ Later'),
        el('button', { onclick: () => addPage(scene.id, p.id), title: 'Insert a new page after this one' }, '+ After'),
        view === 'edit' && selEid ? el('button', { class: 'ed-dup ed-dup-clip', title: 'Duplicate this clip on the Edit timeline, right after it (⌘/Ctrl+D). The board gets no new card.', onclick: () => { selEids = new Set([selEid]); evDuplicateSelectedBlocks(); } }, '⧉ Duplicate clip')
          : el('button', { class: 'ed-dup', onclick: () => duplicatePage(p.id) }, '⧉ Duplicate'),
        el('button', { class: 'ed-alt', title: 'Add an alternative shot of this page (inactive until you pick it)', onclick: () => addPageAltUI(p.id) }, '⇄ Alternative'),
        el('button', { onclick: () => play(p.id) }, '▶ From here'),
        view === 'edit' && selEid ? el('button', { class: 'ed-rmclip', title: 'Remove only this clip from the timeline (the board page and other clips stay)', onclick: () => { selEids = new Set([selEid]); evDeleteSelectedBlocks(); } }, '✂ Remove clip') : null,
        el('button', { class: 'danger ed-del', title: view === 'edit' ? 'Delete the whole page from the board (and all its clips)' : '', onclick: () => deletePage(p.id) }, view === 'edit' ? '🗑 Delete page' : '🗑 Delete')),
      el('div', { class: 'ed-tabs', role: 'tablist' }, tabs.map(([id, label]) => el('button', { class: 'tab-' + id + (edTab === id ? ' on' : ''), onclick: () => { edTab = id; renderEditor(); } }, label))),
      el('div', { class: 'ed-body ed-' + edTab }, body[edTab]()),
      el('div', { class: 'muted', style: { fontSize: '11px', marginTop: '10px' } }, 'id: ' + p.id)
    );
    ed.scrollTop = keepScroll;
  }
  function editorWarnings(p) {
    const w = []; const dw = S.durationWarning(p, doc); if (dw) w.push('⏱ ' + dw);
    const ov = S.cutsOverrun(p, doc);
    if (ov) w.push(el('span', { class: 'overrun-msg' }, '✂ The cuts add up to ' + ov.total + ' s on a ' + (Math.round(ov.page * 1000) / 1000) + ' s page (+' + ov.over + ' s). ',
      el('button', { class: 'copy-btn trim-fit', onclick: () => mutate(() => { S.trimCutsToFit(findPage(p.id).page, doc); }) }, 'trim last cut to fit'), ' ',
      el('button', { class: 'copy-btn stretch-page', title: 'Sets the page duration to the cuts\' total (song start/end stay)', onclick: () => mutate(() => { S.stretchPageToCuts(findPage(p.id).page, doc); }) }, 'stretch page')));
    const gi = gapFor(p.id);
    if (gi.gap) w.push('⚠ Song-time gap: nothing covers ' + S.fmtTime(gi.gap.from, true) + ' → ' + S.fmtTime(gi.gap.to, true) + ' (' + (Math.round(gi.gap.seconds * 10) / 10) + ' s) before this page. Fill it, or set the role of an out-of-order page to Insert / Flash-forward / Flashback.');
    if (gi.overlap) w.push('⚠ Overlaps the previous linear page by ' + (Math.round(gi.overlap.seconds * 10) / 10) + ' s of song time.');
    return w.length ? el('div', { class: 'ed-warn' }, w.map(t => el('div', null, t))) : null;
  }
  /** v5.3: optional C++ previs presets (page.previs: move / transition / accentColor). Only written when set. */
  function previsRow(p) {
    const pv = p.previs || {};
    const setPv = (k, v) => { const cur = (findPage(p.id).page.previs || {})[k] || ''; if (cur === (v || '')) return; mutate(() => { const x = findPage(p.id).page; const o = Object.assign({}, x.previs || {}); if (v) o[k] = v; else delete o[k]; const n = S.normPrevis(o); if (n) x.previs = n; else delete x.previs; }); };
    const opt = (list, cur) => [el('option', { value: '' }, '— auto —')].concat(list.map(id => el('option', { value: id }, id)));
    const mv = el('select', { 'data-field': 'previs-move', title: 'C++ previs camera move (empty = engine picks from Camera text)' }, opt(S.PREVIS_MOVES)); mv.value = pv.move || '';
    mv.addEventListener('change', () => setPv('move', mv.value));
    const tr = el('select', { 'data-field': 'previs-transition', title: 'C++ previs transition into this shot' }, opt(S.PREVIS_TRANSITIONS)); tr.value = pv.transition || '';
    tr.addEventListener('change', () => setPv('transition', tr.value));
    const col = el('input', { type: 'color', 'data-field': 'previs-accent-picker', value: pv.accentColor || '#ff6b35', title: 'Accent colour' });
    const hex = el('input', { 'data-field': 'previs-accent', placeholder: '#ff6b35', value: pv.accentColor || '', style: { width: '6.5em' } });
    col.addEventListener('change', () => setPv('accentColor', col.value));
    hex.addEventListener('change', () => { const n = S.normPrevis({ accentColor: hex.value }); if (hex.value.trim() && !n) { toast('Accent colour must be a hex like #ff6b35'); hex.value = pv.accentColor || ''; return; } setPv('accentColor', n ? n.accentColor : ''); });
    const clr = el('button', { class: 'copy-btn previs-clear', 'data-field': 'previs-clear', title: 'Clear all previs presets', onclick: (e) => { e.preventDefault(); mutate(() => { delete findPage(p.id).page.previs; }); } }, 'clear');
    return el('div', { class: 'row previs-row' + (p.previs ? ' set' : '') },
      el('div', { class: 'fld' }, el('label', null, 'Previs move (C++)'), mv),
      el('div', { class: 'fld' }, el('label', null, 'Previs transition'), tr),
      el('div', { class: 'fld previs-accent' }, el('label', null, 'Accent ', p.previs ? clr : null), el('div', { class: 'previs-accent-in' }, col, hex)));
  }
  function roleSel(p) {
    const sel = el('select', { 'data-field': 'role' }, S.ROLES.map(r => el('option', { value: r.id }, r.label))); sel.value = p.role || 'linear';
    sel.addEventListener('change', () => mutate(() => { findPage(p.id).page.role = sel.value === 'linear' ? '' : sel.value; }));
    return el('div', { class: 'fld' }, el('label', { title: 'Linear pages follow the song. Inserts and flashes may sit anywhere in song time.' }, 'Role'), sel);
  }
  function speedField(p) {
    const inp = el('input', { type: 'number', step: '0.05', placeholder: '1 = normal', 'data-field': 'speed', title: '1 = normal · 0.4 = 40% slow motion · 2 = double · negative = reverse' });
    inp.value = p.speed == null ? '' : p.speed;
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      mutate(() => { findPage(p.id).page.speed = isFinite(v) && v !== 0 && v !== 1 ? v : (v === 1 ? 1 : null); }, 'f:' + p.id + ':speed', { render: false });
      updateCard(p.id); renderHeader();
    });
    return el('div', { class: 'fld' }, el('label', null, 'Speed (×)'), inp);
  }
  function retimeSel(p) {
    const sel = el('select', { 'data-field': 'retime' }, el('option', { value: '' }, '—'), S.RETIMES.map(r => el('option', { value: r.id }, r.label))); sel.value = p.retime || '';
    sel.addEventListener('change', () => mutate(() => { findPage(p.id).page.retime = sel.value; }));
    return el('div', { class: 'fld' }, el('label', { title: 'How the editor (Resolve) should retime. Label only: the preview uses plain playback speed.' }, 'Retime'), sel);
  }
  function driftLine(m) {
    if (!m) return null;
    const bits = [m.version ? 'version ' + m.version : '', m.modifiedTime ? 'modified ' + m.modifiedTime.replace('T', ' ').slice(0, 19) : '', m.md5 ? 'md5 ' + m.md5.slice(0, 10) + '…' : ''].filter(Boolean);
    return bits.length ? el('div', { class: 'drift', title: m.md5 ? 'md5 ' + m.md5 : '' }, bits.join(' · ')) : null;
  }
  const numOrUndef = (v) => { const n = parseFloat(v); return isFinite(n) && n >= 0 ? Math.round(n * 1000) / 1000 : undefined; };
  /** in/out inputs for a media object; get() returns the live media object inside a mutate */
  function inOutRow(pid, get, videoEl, key) {
    const m = get(findPage(pid).page) || {};
    const mk = (k) => {
      const inp = el('input', { type: 'number', step: '0.01', min: 0, placeholder: k === 'in' ? '0' : 'end', 'data-field': 'media-' + k });
      inp.value = m[k] === undefined ? '' : m[k];
      inp.addEventListener('input', () => { mutate(() => { const x = get(findPage(pid).page); if (!x) return; const v = numOrUndef(inp.value); if (v === undefined) delete x[k]; else x[k] = v; }, 'f:' + pid + ':' + key + k, { render: false }); updateCard(pid); renderHeader(); });
      return inp;
    };
    const iIn = mk('in'), iOut = mk('out');
    const setFrom = (k, inp) => () => {
      const v = videoEl && videoEl(); if (!v) return toast('Play or scrub the video above first');
      inp.value = Math.round(v.currentTime * 100) / 100; inp.dispatchEvent(new Event('input'));
    };
    return el('div', { class: 'inout' },
      el('div', { class: 'fld' }, el('label', null, 'Source in (s)'), iIn),
      el('div', { class: 'fld' }, el('label', null, 'Source out (s)'), iOut),
      videoEl ? el('button', { class: 'set-in', title: 'Set source in from the current frame of the video above', onclick: setFrom('in', iIn) }, '⇤ in = frame') : null,
      videoEl ? el('button', { class: 'set-out', title: 'Set source out from the current frame of the video above', onclick: setFrom('out', iOut) }, 'out = frame ⇥') : null);
  }
  function cutsBox(p) {
    const list = el('div', { class: 'cuts' }); const cutW = S.cutWarnings(p, doc);
    p.cuts.forEach((c, i) => {
      const num = (k, ph, title) => {
        const inp = el('input', { type: 'number', step: '0.01', placeholder: ph, title, class: 'cut-' + k });
        const src = k === 'in' || k === 'out' || k === 'genSeconds' ? c.media : c; inp.value = src[k] == null ? '' : src[k];
        inp.addEventListener('input', () => {
          mutate(() => {
            const x = findPage(p.id).page.cuts[i]; const v = parseFloat(inp.value);
            if (k === 'in' || k === 'out') { const n = numOrUndef(inp.value); if (n === undefined) delete x.media[k]; else x.media[k] = n; }
            else if (k === 'genSeconds') { if (v > 0) x.media.genSeconds = v; else delete x.media.genSeconds; }
            else x[k] = isFinite(v) && v !== 0 && (k === 'speed' || v > 0) ? v : null;
          }, 'f:' + p.id + ':cut' + i + k, { render: false });
          updateCard(p.id); renderHeader();
        });
        return inp;
      };
      const move = (d) => mutate(() => { const a = findPage(p.id).page.cuts; const j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; });
      const cw = cutW.find(x => x.i === i); const kg = S.clipGenSeconds(c.media, doc, p);
      list.append(el('div', { class: 'cut' + (cw ? ' warn' : ''), dataset: { i }, title: cw ? cw.msg : '' },
        el('b', null, (i + 1) + '.'), el('span', { class: 'nm', title: mediaLabel(c.media) }, c.media.name || c.media.path || c.media.driveId || 'link'),
        'in', num('in', '0', 'Source in (s)'), 'out', num('out', 'end', 'Source out (s)'), 'dur', num('duration', 'auto', 'On-screen duration (s); empty = share the page evenly'), '×', num('speed', '1', 'Speed (negative = reverse)'), 'gen', num('genSeconds', kg && !c.media.genSeconds ? String(kg) : '–', 'Generation length of this clip (s). Empty = taken from a page using the same clip' + (kg ? ' (' + kg + ' s)' : '')),
        el('button', { class: 'cut-up', title: 'Earlier', disabled: i === 0, onclick: () => move(-1) }, '↑'),
        el('button', { class: 'cut-down', title: 'Later', disabled: i === p.cuts.length - 1, onclick: () => move(1) }, '↓'),
        el('button', { class: 'danger cut-del', title: 'Remove cut', onclick: () => mutate(() => { findPage(p.id).page.cuts.splice(i, 1); }) }, '✕')));
    });
    const addCut = (media) => mutate(() => { findPage(p.id).page.cuts.push({ media, duration: null, speed: null }); });
    const fromFile = () => {
      const inp = $('#fileMedia'); inp.accept = 'video/*,image/*'; inp.multiple = true; inp.value = '';
      inp.onchange = async () => { const fs = Array.from(inp.files); inp.multiple = false; for (const f of fs) { const m = await mediaFromFile(f, IMG_EXT.test(f.name) ? 'image' : 'video'); if (m) addCut(m); } };
      inp.click();
    };
    const fromLink = async () => {
      const r = await promptModal('Add cut', [{ key: 'drive', label: 'Google Drive link or file ID (optional)', placeholder: 'https://drive.google.com/file/d/…' }, { key: 'path', label: 'Path inside the project folder', placeholder: 'e.g. bp-sb2-clips/SB2_01_v2.mp4' }], 'Add');
      if (!r) return; const id = S.parseDriveId(r.drive.trim()); const path = normPath(r.path.trim());
      if (!id && !path) return; const nm = path ? mref(path, path.split('/').pop()) : { driveId: '', path: '', url: '', name: '' }; nm.driveId = id || ''; addCut(S.normMedia(nm));
    };
    return el('div', { class: 'fld cutsfld' }, el('label', { title: 'Fast cut / flicker burst: plays these in order inside the page length, looping if they are shorter.' }, '✂ Cuts (' + p.cuts.length + ')' + (p.cuts.length ? ' · ' + (Math.round(p.cuts.reduce((a, c) => a + (c.duration || 0), 0) * 100) / 100 || 'auto') + ' s' : '')), list,
      el('div', { class: 'btns' },
        el('button', { class: 'cut-add-file', onclick: fromFile }, '+ File…'),
        hasFolder() ? el('button', { class: 'cut-add-folder', onclick: () => pickFromFolder(p.id, 'video', (rel) => addCut(mref(rel, rel.split('/').pop()))) }, '+ From folder…') : null,
        el('button', { class: 'cut-add-link', onclick: fromLink }, '+ Drive link / path…'),
        p.video && !p.cuts.length ? el('button', { class: 'cut-add-self', title: 'Start a cut list with the page video', onclick: () => addCut(JSON.parse(JSON.stringify(p.video))) }, '+ Page video') : null));
  }
  // ---------- v2: cast, takes, generation log ----------
  let edTab = 'page', drawer = false;
  let lastCopied = '';
  async function copyText(t, msg) {
    lastCopied = t;
    try { await navigator.clipboard.writeText(t); }
    catch { const ta = el('textarea', { style: { position: 'fixed', opacity: 0 } }); ta.value = t; document.body.append(ta); ta.select(); try { document.execCommand('copy'); } catch { } ta.remove(); }
    toast(msg || 'Copied');
  }
  function mediaThumbInto(img, m, size) {
    resolveMedia(m).then(r => { if (!r) { img.remove(); return; } img.src = r.kind === 'drive' ? driveThumb(m.driveId, size || 96) : r.src; }).catch(() => img.remove());
    img.onerror = () => img.remove();
    return img;
  }
  /** card chip for a character: thumbnail of the chosen look's first ref image + name */
  function castChip(p, r) {
    const c = charById(r.charId); const f = findPage(p.id); const e = S.effectiveLook(doc, f && f.scene, p, r.charId);
    const thumb = e && e.thumbs[0];
    return el('span', { class: 'chip castchip', style: { borderColor: c.color }, title: c.name + (e && e.look ? ' · ' + e.look.label : '') + (e && Object.keys(e.overrides).length ? ' (override)' : '') },
      thumb ? mediaThumbInto(el('img', { alt: '', class: 'cthumb' }), thumb, 64) : null, c.name, e && e.look ? el('span', { class: 'lk' }, ' · ' + e.look.label) : null);
  }
  function castTab(p, scene) {
    const box = el('div', { class: 'cast' });
    const tool = el('input', { list: 'toolList', placeholder: 'tool for the prompt block', class: 'cast-tool', value: p.imageTool || p.videoTool || '' });
    if (!doc.characters.length) box.append(el('p', { class: 'muted' }, 'No characters yet. Add some in the cast manager.'));
    for (const r of p.characters) {
      const c = charById(r.charId); const e = S.effectiveLook(doc, scene, p, r.charId);
      if (!e) continue;
      const sel = el('select', { class: 'look-sel', title: 'Look for this page' }, el('option', { value: '' }, '(scene / default: ' + ((S.effectiveLook(doc, scene, Object.assign({}, p, { characters: [] }), r.charId) || {}).look || { label: 'none' }).label + ')'), e.char.looks.map(l => el('option', { value: l.id }, l.label)));
      sel.value = r.lookId || '';
      sel.addEventListener('change', () => mutate(() => { const x = findPage(p.id).page.characters.find(q => q.charId === r.charId); x.lookId = sel.value; }));
      const thumbs = el('div', { class: 'thumbs' }, e.thumbs.slice(0, 6).map(m => mediaThumbInto(el('img', { alt: '', title: m.path || m.name || m.driveId }), m, 160)));
      const conf = S.canonConflicts(e.char.canon, S.LOOK_FIELDS.map(k => e.merged[k]).join('. '));
      const lk = S.LOOK_FIELDS.filter(k => e.merged[k]).map(k => el('span', { class: 'kv' + (e.overrides[k] !== undefined ? ' ov' : '') }, k + ': ' + e.merged[k]));
      const card = el('div', { class: 'castcard', dataset: { char: r.charId }, title: 'Double-click to edit the look', ondblclick: (ev) => { if (!ev.target.closest('select,button,input')) lookEditor(p.id, r.charId); } },
        el('div', { class: 'ch' }, el('b', { style: { color: c.color } }, c.name), ' ', sel,
          el('button', { class: 'look-edit', onclick: () => lookEditor(p.id, r.charId), title: 'Edit look (or double-click the card)' }, '✎ Look'),
          el('button', { class: 'copy-btn cast-copy', title: 'Copy the character block (canon + look + overrides + refs) for the tool', onclick: () => copyText(S.promptBlock(doc, scene, p, r.charId, tool.value.trim()), 'Character block copied') }, '⧉ prompt block')),
        e.char.canon ? el('div', { class: 'canon' }, '🔒 ' + e.char.canon) : null,
        el('div', { class: 'muted src' }, e.look ? 'look "' + e.look.label + '" from ' + e.source + (Object.keys(e.overrides).length ? ' + overrides' : '') : 'no look yet', e.refSet ? ' · refs: ' + e.refSet.label : ''),
        lk.length ? el('div', { class: 'kvs' }, lk) : null,
        conf.length ? el('div', { class: 'ed-warn canon-warn' }, '⚠ ' + conf.join(' · ')) : null,
        thumbs);
      box.append(card);
    }
    // scene-level default looks
    const sceneRows = scene.pages.some(q => q.characters.length) || scene.characters.length ? doc.characters.filter(c => c.looks.length).map(c => {
      const sr = scene.characters.find(q => q.charId === c.id);
      const sel = el('select', { class: 'scene-look', dataset: { char: c.id } }, el('option', { value: '' }, '(character default)'), c.looks.map(l => el('option', { value: l.id }, l.label)));
      sel.value = sr ? sr.lookId : '';
      sel.addEventListener('change', () => mutate(d => { const s = d.scenes.find(x => x.id === scene.id); const x = s.characters.find(q => q.charId === c.id); if (x) { x.lookId = sel.value; if (!x.lookId && !Object.keys(x.overrides).length) s.characters = s.characters.filter(q => q !== x); } else if (sel.value) s.characters.push({ charId: c.id, lookId: sel.value, overrides: {} }); }));
      return el('div', { class: 'row' }, el('span', { style: { minWidth: '90px' } }, c.name), sel);
    }) : [];
    box.append(el('div', { class: 'fld' }, el('label', null, 'Prompt block tool'), tool));
    if (sceneRows.length) box.append(el('div', { class: 'fld' }, el('label', { title: 'Page look beats scene look beats the character default.' }, 'Scene "' + scene.title + '" looks'), sceneRows));
    box.append(charPicker(p), el('button', { class: 'cast-manage', onclick: () => castManager() }, '👥 Cast manager…'));
    return box;
  }
  /** Look editor for one character on one page: save as a new look, or override just here. */
  function lookEditor(pageId, charId) {
    const f = findPage(pageId); const p = f.page; const e = S.effectiveLook(doc, f.scene, p, charId); if (!e) return;
    const ch = e.char; const inputs = {};
    const rs = el('select', { class: 'le-refset' }, el('option', { value: '' }, '(no ref set)'), ch.refSets.map(r => el('option', { value: r.id }, r.label))); rs.value = e.refSet ? e.refSet.id : '';
    const warn = el('div', { class: 'ed-warn le-warn', hidden: true });
    const check = () => { const c = S.canonConflicts(ch.canon, S.LOOK_FIELDS.map(k => inputs[k].value).join('. ')); warn.hidden = !c.length; warn.textContent = '⚠ Contradicts canon: ' + c.join(' · '); };
    const fields = S.LOOK_FIELDS.map(k => { inputs[k] = el(k === 'notes' ? 'textarea' : 'input', { class: 'le-' + k, rows: 2 }); inputs[k].value = e.merged[k] || ''; inputs[k].addEventListener('input', check); return el('div', { class: 'fld' }, el('label', null, k), inputs[k]); });
    const label = el('input', { class: 'le-label', placeholder: 'new look name, e.g. Rain-soaked' });
    const collect = () => { const o = {}; for (const k of S.LOOK_FIELDS) o[k] = inputs[k].value.trim(); return o; };
    const box = el('div', { class: 'look-editor' }, el('h2', null, '✎ ' + ch.name + ' — look on page ' + pageNumber(pageId)),
      ch.canon ? el('div', { class: 'canon' }, el('b', null, '🔒 Canon (locked): '), ch.canon) : el('div', { class: 'muted' }, 'No canon notes yet (cast manager).'),
      el('div', { class: 'fld' }, el('label', null, 'Reference set'), rs),
      el('div', { class: 'grid2' }, fields), warn,
      el('div', { class: 'fld' }, el('label', null, 'Name for “Save as new look”'), label),
      el('div', { class: 'modal-actions' },
        el('button', { onclick: closeModal }, 'Cancel'),
        el('button', { class: 'le-override', title: 'Keep the look, store only the differences on this page', onclick: () => {
          const v = collect(); const base = e.look || {}; const ov = {};
          for (const k of S.LOOK_FIELDS) if (v[k] !== (base[k] || '')) ov[k] = v[k];
          if (rs.value && rs.value !== (base.refSetId || '')) ov.refSetId = rs.value;
          mutate(() => { const x = findPage(pageId).page.characters.find(q => q.charId === charId); x.overrides = ov; if (!x.lookId && e.lookId && e.source === 'page') x.lookId = e.lookId; });
          closeModal(); toast(Object.keys(ov).length ? 'Override saved on this page' : 'No differences: override cleared');
        } }, 'Override just here'),
        el('button', { class: 'primary le-new', onclick: () => {
          const v = collect(); const lab = label.value.trim() || 'Look ' + (ch.looks.length + 1);
          let id = S.slug(lab) || 'look'; while (ch.looks.find(l => l.id === id)) id += '-2';
          mutate(d => { const c = d.characters.find(x => x.id === charId); c.looks.push(Object.assign({ id, label: lab, refSetId: rs.value }, v)); const x = findPage(pageId).page.characters.find(q => q.charId === charId); x.lookId = id; x.overrides = {}; });
          closeModal(); toast('Saved look "' + lab + '"');
        } }, 'Save as new look')));
    modal(box); check();
  }
  function takeMedia(t) { const m = {}; for (const k of ['driveId', 'path', 'url', 'name', 'in', 'out', 'md5', 'modifiedTime', 'version']) if (t[k] !== undefined && t[k] !== '') m[k] = t[k]; return S.normMedia(m); }
  function takesTab(p) {
    const box = el('div', { class: 'takes' });
    const isVid = (t) => VID_EXT.test(t.path || t.name || t.url || '');
    const viewer = (t) => {
      const w = el('div', { class: 'tview' });
      resolveMedia(t).then(r => {
        if (!r) { w.append(el('div', { class: 'muted' }, 'not found')); return; }
        if (r.playable && isVid(t)) w.append(el('video', { src: r.src, controls: true, playsinline: true, preload: 'metadata', muted: true }));
        else w.append(mediaThumbInto(el('img', { alt: '' }), t, 640));
      }).catch(() => {});
      return w;
    };
    p.takes.forEach((t, i) => {
      const inp = (k, ph, w) => { const x = el('input', { value: t[k] || '', placeholder: ph, class: 'take-' + k, style: { width: w }, list: k === 'tool' ? 'toolList' : null }); x.addEventListener('input', () => mutate(() => { findPage(p.id).page.takes[i][k] = x.value; }, 'f:' + p.id + ':take' + i + k, { render: false })); return x; };
      box.append(el('div', { class: 'take' + (t.pick ? ' picked' : ''), dataset: { i } },
        viewer(t),
        el('div', { class: 'tmeta' },
          el('div', { class: 'nm', title: mediaLabel(t) }, (t.pick ? '★ ' : '') + (t.name || t.path || t.driveId || 'take ' + (i + 1))),
          el('div', { class: 'row' }, inp('version', 'v1', '60px'), inp('tool', 'tool', '110px'), inp('note', 'note', '100%')),
          el('div', { class: 'btns' },
            el('button', { class: 'take-pick' + (t.pick ? ' primary' : ''), title: 'Use this take as the page media', onclick: () => pickTake(p.id, i) }, t.pick ? '★ Picked' : '☆ Pick'),
            el('button', { class: 'danger take-del', onclick: () => mutate(() => { findPage(p.id).page.takes.splice(i, 1); }) }, '✕')))));
    });
    const addTake = (m) => mutate(() => { const pg = findPage(p.id).page; pg.takes.push(Object.assign(m, { tool: '', note: '', pick: false })); if (pg.status === 'idea' || pg.status === 'prompted') pg.status = 'rendered'; });
    const fromFile = () => {
      const inp = $('#fileMedia'); inp.accept = 'video/*,image/*'; inp.multiple = true; inp.value = '';
      inp.onchange = async () => { const fs = Array.from(inp.files); inp.multiple = false; for (const f of fs) { const m = await mediaFromFile(f, IMG_EXT.test(f.name) ? 'image' : 'video'); if (m) addTake(m); } };
      inp.click();
    };
    const fromLink = async () => {
      const r = await promptModal('Add take', [{ key: 'drive', label: 'Google Drive link or file ID (optional)' }, { key: 'path', label: 'Path inside the project folder', placeholder: 'e.g. bp-sb2-clips/SB2_03_v3.mp4' }], 'Add');
      if (!r) return; const id = S.parseDriveId(r.drive.trim()); const path = normPath(r.path.trim()); if (!id && !path) return;
      const m = path ? mref(path, path.split('/').pop()) : { driveId: '', path: '', url: '', name: '' }; m.driveId = id || ''; addTake(S.normMedia(m));
    };
    // compare
    if (p.takes.length >= 2) {
      const a = el('select', { class: 'cmp-a' }), b = el('select', { class: 'cmp-b' });
      p.takes.forEach((t, i) => { const lab = (i + 1) + '. ' + (t.version || '') + ' ' + (t.tool || '') + ' ' + (t.name || ''); a.append(el('option', { value: i }, lab)); b.append(el('option', { value: i }, lab)); });
      a.value = 0; b.value = 1;
      const mode = el('select', { class: 'cmp-mode' }, el('option', { value: 'side' }, 'side by side'), el('option', { value: 'toggle' }, 'toggle A/B'));
      const stage = el('div', { class: 'cmp-stage' }); let showB = false;
      const draw = () => {
        stage.innerHTML = ''; stage.className = 'cmp-stage ' + mode.value;
        if (mode.value === 'side') stage.append(el('div', null, el('b', null, 'A'), viewer(p.takes[a.value])), el('div', null, el('b', null, 'B'), viewer(p.takes[b.value])));
        else stage.append(el('div', null, el('b', { class: 'cmp-which' }, showB ? 'B' : 'A'), viewer(p.takes[showB ? b.value : a.value])), el('button', { class: 'cmp-flip', onclick: () => { showB = !showB; draw(); } }, '⇄ Flip A/B'));
      };
      [a, b, mode].forEach(x => x.addEventListener('change', draw));
      box.prepend(el('div', { class: 'fld compare' }, el('label', null, 'Compare takes'), el('div', { class: 'row' }, a, b, mode), stage));
      draw();
    }
    box.append(el('div', { class: 'btns' },
      el('button', { class: 'take-add-file', onclick: fromFile }, '+ File…'),
      hasFolder() ? el('button', { class: 'take-add-folder', onclick: () => pickFromFolder(p.id, 'video', (rel) => addTake(mref(rel, rel.split('/').pop()))) }, '+ From folder…') : null,
      el('button', { class: 'take-add-link', onclick: fromLink }, '+ Drive link / path…'),
      (p.video || p.image) && !p.takes.length ? el('button', { class: 'take-add-current', onclick: () => mutate(() => { const pg = findPage(p.id).page; pg.takes.push(Object.assign(JSON.parse(JSON.stringify(pg.video || pg.image)), { tool: pg.video ? pg.videoTool : pg.imageTool, note: '', pick: true })); }) }, '+ Current media as take 1') : null));
    if (!p.takes.length) box.prepend(el('p', { class: 'muted' }, 'Keep every render here (v1, v2, other tools). The picked take becomes the page image or video.'));
    return box;
  }
  /** v5.7: picking a take updates the media the page really plays (board card, Edit monitor + timeline clips, exports), lets the page's
   *  timeline clips follow the new pick, and evicts the page's cached segments / pooled video / decoded stills so nothing stale shows. */
  function pickTake(pageId, i) {
    let res = null, followed = 0;
    mutate((d) => {
      const f = findPage(pageId); if (!f) return; const pg = f.page;
      res = S.applyTakePick(pg, i); if (!res) return;
      followed = S.followPickedTake(d, pageId);
      const rank = (x) => S.STATUS_IDS.indexOf(x); if (pg.status !== 'cut' && rank(pg.status) < rank('picked')) pg.status = 'picked';
      epEvictPage(pageId); // before the re-render below rebuilds the Edit monitor
    });
    if (!res) return;
    if (view === 'edit' && ep.mon) epFrame(true);
    toast('Take ' + (i + 1) + ' is now the page media' + (followed ? ' · ' + followed + ' timeline clip' + (followed > 1 ? 's' : '') + ' now follow' + (followed > 1 ? '' : 's') + ' the pick' : '') + (res.videoKept ? ' (the page still has its own video, which plays in the edit; clear it on the Page tab to show this still)' : ''), res.videoKept ? 5000 : 2200);
  }
  function logTab(p) {
    const box = el('div', { class: 'genlog' });
    if (!p.genLog.length) box.append(el('p', { class: 'muted' }, 'Generation log: which tool and model made what, the cost, and who approved it.'));
    p.genLog.forEach((g, i) => box.append(el('div', { class: 'gl' },
      el('div', null, el('b', null, S.toolLabel(g.tool) || '?'), g.model ? ' · ' + g.model : '', g.resolution ? ' · ' + g.resolution : '', g.seconds !== null ? ' · ' + g.seconds + ' s' : '', g.credits !== null ? ' · ' + g.credits + ' credits' : '',
        el('button', { class: 'danger gl-del', style: { float: 'right', padding: '0 6px' }, onclick: () => mutate(() => { findPage(p.id).page.genLog.splice(i, 1); }) }, '✕')),
      g.approvedBy || g.approvedAt ? el('div', { class: 'muted' }, '✔ approved' + (g.approvedBy ? ' by ' + g.approvedBy : '') + (g.approvedAt ? ' · ' + S.fmtStamp(g.approvedAt) : '')) : null,
      g.quote ? el('div', { class: 'q' }, '“' + g.quote + '”') : null)));
    box.append(el('button', { class: 'gl-add', onclick: async () => {
      const last = p.genLog[p.genLog.length - 1] || {};
      const r = await promptModal('Add generation log entry', [
        { key: 'tool', label: 'Tool', value: last.tool || p.videoTool || p.imageTool || '', list: 'toolList' }, { key: 'model', label: 'Model', value: last.model || '', placeholder: 'e.g. Kling 2.1 Master' },
        { key: 'resolution', label: 'Resolution', value: last.resolution || '', placeholder: '1080p' }, { key: 'seconds', label: 'Seconds', value: String(S.promptSeconds(p.videoPrompt) || '') },
        { key: 'credits', label: 'Credits', placeholder: 'e.g. 35' }, { key: 'approvedBy', label: 'Approved by', value: prefs.name || 'Lucas' },
        { key: 'approvedAt', label: 'Approved at', value: S.isoLocal(new Date()) }, { key: 'quote', label: 'Quote / approval words', placeholder: '“yes, this one”' }], 'Add');
      if (!r) return;
      mutate(() => { findPage(p.id).page.genLog.push(S.normGen(r)); });
    } }, '+ Add entry'));
    return box;
  }
  /** Cast manager: characters, canon, ref sets, looks, "used in". Works on a copy; Save applies it (one undo step). */
  function castManager(focusId) {
    const work = JSON.parse(JSON.stringify(doc.characters)); let cur = focusId || (work[0] && work[0].id) || ''; let canonOpen = false;
    const box = el('div', { class: 'castmgr' });
    const tmpDoc = () => Object.assign({}, doc, { characters: work });
    const used = (cid, what) => { const u = S.usedIn(tmpDoc(), cid, what); return el('div', { class: 'muted used' }, 'Used in: ' + (u.length ? u.map(x => x.label).join(', ') : 'nothing yet')); };
    const txt = (o, k, ph, cls, multi) => { const x = el(multi ? 'textarea' : 'input', { placeholder: ph || '', class: cls || '', rows: 2 }); x.value = o[k] || ''; x.addEventListener('input', () => { o[k] = x.value; }); return x; };
    const draw = () => {
      box.innerHTML = '';
      const c = work.find(x => x.id === cur);
      const list = el('div', { class: 'cm-list' }, work.map(x => el('button', { class: 'cm-char' + (x.id === cur ? ' on' : ''), style: { borderColor: x.color }, onclick: () => { cur = x.id; canonOpen = false; draw(); } }, x.name)),
        el('button', { class: 'cm-addchar', onclick: () => { const id = 'char' + (work.length + 1); work.push(S.normCharacter({ id, name: 'New character' }, work.length)); cur = id; draw(); } }, '+ character'));
      const detail = el('div', { class: 'cm-detail' });
      if (c) {
        const canon = el('textarea', { rows: 3, class: 'cm-canon', readonly: !canonOpen }); canon.value = c.canon; canon.addEventListener('input', () => { c.canon = canon.value; });
        detail.append(
          el('div', { class: 'row' }, el('input', { type: 'color', value: c.color, style: { width: '36px', padding: 0 }, oninput: (e) => { c.color = e.target.value; } }), txt(c, 'name', 'Name', 'cm-name'),
            el('button', { class: 'danger', onclick: () => { if (confirm('Delete ' + c.name + '? Pages keep the id until you remove it.')) { work.splice(work.indexOf(c), 1); cur = work[0] ? work[0].id : ''; draw(); } } }, '🗑')),
          el('div', { class: 'fld' }, el('label', null, (canonOpen ? '🔓' : '🔒') + ' Canon (locked notes) ', el('button', { class: 'cm-unlock copy-btn', onclick: () => { canonOpen = !canonOpen; draw(); } }, canonOpen ? 'lock' : 'unlock to edit')), canon),
          el('h3', null, 'Reference sets'));
        c.refSets.forEach((r, ri) => {
          const imgs = el('div', { class: 'thumbs' }, r.images.map((m, mi) => el('span', { class: 'ri' }, mediaThumbInto(el('img', { alt: '', title: m.path || m.driveId }), m, 160), el('button', { class: 'danger', onclick: () => { r.images.splice(mi, 1); draw(); } }, '✕'))));
          const pub = el('input', { type: 'checkbox' }); pub.checked = r.publicOnly; pub.onchange = () => { r.publicOnly = pub.checked; };
          const tools = el('input', { value: r.allowedTools.join(', '), placeholder: 'allowed tools (empty = any), e.g. midjourney, kling', class: 'cm-tools' }); tools.oninput = () => { r.allowedTools = tools.value.split(',').map(x => S.toolId(x) || x.trim()).filter(Boolean); };
          const addImg = async () => { const q = await promptModal('Add reference image', [{ key: 'drive', label: 'Google Drive link or file ID (optional)' }, { key: 'path', label: 'Path inside the project folder', placeholder: 'e.g. refs/saisha/front.jpg' }], 'Add'); if (q) { const id = S.parseDriveId(q.drive.trim()); const pth = normPath(q.path.trim()); if (id || pth) r.images.push(S.normMedia({ driveId: id || '', path: pth })); } modal(box, { wide: true }); draw(); };
          detail.append(el('div', { class: 'refset', dataset: { id: r.id } },
            el('div', { class: 'row' }, txt(r, 'label', 'Ref set name', 'cm-rslabel'), el('label', { class: 'chk' }, pub, 'public-safe only'), el('button', { class: 'danger', onclick: () => { c.refSets.splice(ri, 1); draw(); } }, '✕')),
            tools, imgs,
            el('div', { class: 'btns' }, el('button', { class: 'cm-addimg', onclick: addImg }, '+ image link / path'),
              hasFolder() ? el('button', { onclick: () => pickFromFolder(null, 'image', (rel) => { r.images.push(mref(rel, rel.split('/').pop())); modal(box, { wide: true }); draw(); }) }, '+ from folder') : null),
            used(c.id, { refSetId: r.id })));
        });
        detail.append(el('button', { class: 'cm-addrs', onclick: () => { let id = 'refs' + (c.refSets.length + 1); while (c.refSets.find(x => x.id === id)) id += 'b'; c.refSets.push({ id, label: 'Refs ' + (c.refSets.length + 1), images: [], allowedTools: [], publicOnly: false, notes: '' }); draw(); } }, '+ reference set'), el('h3', null, 'Looks'));
        const def = el('select', { class: 'cm-default' }, el('option', { value: '' }, '(first look)'), c.looks.map(l => el('option', { value: l.id }, l.label))); def.value = c.defaultLookId; def.onchange = () => { c.defaultLookId = def.value; };
        if (c.looks.length) detail.append(el('div', { class: 'row' }, el('span', null, 'Default look'), def));
        c.looks.forEach((l, li) => {
          const rs = el('select', null, el('option', { value: '' }, '(no ref set)'), c.refSets.map(r => el('option', { value: r.id }, r.label))); rs.value = l.refSetId; rs.onchange = () => { l.refSetId = rs.value; };
          const warn = el('div', { class: 'ed-warn', hidden: true });
          const chk = () => { const w = S.canonConflicts(c.canon, S.LOOK_FIELDS.map(k => l[k]).join('. ')); warn.hidden = !w.length; warn.textContent = '⚠ Contradicts canon: ' + w.join(' · '); };
          const fl = S.LOOK_FIELDS.map(k => { const x = txt(l, k, k, 'cm-l-' + k, k === 'notes'); x.addEventListener('input', chk); return el('div', { class: 'fld' }, el('label', null, k), x); });
          detail.append(el('div', { class: 'look', dataset: { id: l.id } }, el('div', { class: 'row' }, txt(l, 'label', 'Look name', 'cm-llabel'), rs, el('button', { class: 'danger', onclick: () => { c.looks.splice(li, 1); draw(); } }, '✕')), el('div', { class: 'grid2' }, fl), warn, used(c.id, { lookId: l.id })));
          chk();
        });
        detail.append(el('button', { class: 'cm-addlook', onclick: () => { let id = 'look' + (c.looks.length + 1); while (c.looks.find(x => x.id === id)) id += 'b'; c.looks.push({ id, label: 'Look ' + (c.looks.length + 1), age: '', hair: '', outfit: '', makeup: '', props: '', refSetId: c.refSets[0] ? c.refSets[0].id : '', notes: '' }); draw(); } }, '+ look'));
      } else detail.append(el('p', { class: 'muted' }, 'Add a character to start.'));
      box.append(el('h2', null, '👥 Cast'), el('div', { class: 'cm-wrap' }, list, detail),
        el('div', { class: 'modal-actions' }, el('button', { onclick: closeModal }, 'Cancel'), el('button', { class: 'primary cm-save', onclick: () => {
          mutate(d => { d.characters = work.filter(x => x.name.trim()).map((x, i) => { const n = S.normCharacter(x, i); if (!x.id || /^char\d+$/.test(x.id)) { let id = S.slug(x.name) || x.id; if (d.characters.find(o => o.id === id) && id !== x.id) id = x.id; n.id = id; } return n; }); });
          closeModal(); toast('Cast saved');
        } }, 'Save cast')));
    };
    draw(); modal(box, { wide: true });
  }
  function exportEdit(kind) {
    const base = S.slug(doc.title);
    if (kind === 'csv') downloadBlob(S.toCSV(doc), 'text/csv', base + '-edit.csv');
    else if (kind === 'edl') downloadBlob(S.toCMX3600(doc), 'text/plain', base + '.edl');
    else downloadBlob(S.toEDLText(doc), 'text/plain', base + '-edit-list.txt');
  }

  // ---------- v4.2: DaVinci Resolve export (OTIO + FCPXML per timeline, zipped) ----------
  const resolveKey = () => 'sb-resolve:' + (local.name || 'nofolder') + '/' + (local.jsonPath || '') + '|' + (doc.title || '');
  function probeDuration(entry, ms = 6000) {
    return new Promise(async (res) => {
      let done = false; const fin = (v) => { if (!done) { done = true; v0.removeAttribute('src'); v0.load(); res(v); } };
      const v0 = document.createElement('video'); v0.preload = 'metadata'; v0.muted = true;
      v0.onloadedmetadata = () => fin(isFinite(v0.duration) && v0.duration > 0 ? v0.duration : null); v0.onerror = () => fin(null);
      setTimeout(() => fin(null), ms);
      try { v0.src = await entryUrl(entry); } catch { fin(null); }
    });
  }
  async function resolveDurations() {
    const out = {}; if (!local.kind) return out;
    const seen = new Set(); const want = [];
    for (const p of allPages()) for (const m of [p.video, ...(p.takes || []), ...(p.cuts || []).map(c => c.media), doc.audio]) {
      if (!m || !m.path || seen.has(m.path) || !S.isVideoMedia(m) && !(doc.audio && m === doc.audio)) continue; seen.add(m.path);
      const e = localEntry(m.path); if (e) want.push([m.path, e]);
    }
    for (let i = 0; i < want.length; i += 6) await Promise.all(want.slice(i, i + 6).map(async ([path, e]) => { const d = await probeDuration(e); if (d) out[path] = d; }));
    return out;
  }
  function exportResolveDialog() {
    const saved = safeJson(localStorage.getItem(resolveKey())) || {};
    const tls = S.resolveTimelines(doc, { fps: doc.fps || 24 });
    const [aw, ah] = (doc.aspect || '16:9').split(':').map(Number); const W = aw >= ah ? 1920 : Math.round(1920 * aw / ah / 2) * 2, H = aw >= ah ? Math.round(1920 * ah / aw / 2) * 2 : 1920;
    const root = el('input', { class: 'rs-root', value: saved.root || '', placeholder: '/Users/you/Google Drive/' + (local.name || 'Project folder'), style: { width: '100%' } });
    const relink = el('input', { type: 'checkbox', class: 'rs-relink' }); relink.checked = !!saved.relink;
    const fps = el('select', { class: 'rs-fps' }, [doc.fps ? String(doc.fps) : null, '23.976', '24', '25', '29.97', '30'].filter((v, i, a) => v && a.indexOf(v) === i).map(v => el('option', { value: v }, v + (doc.fps && v === String(doc.fps) ? ' (board)' : ''))));
    fps.value = saved.fps || String(doc.fps || 24);
    const checks = tls.map(t => { const c = el('input', { type: 'checkbox', class: 'rs-tl', dataset: { key: t.key } }); c.checked = !(saved.off || []).includes(t.key); return el('label', { class: 'rs-row' }, c, ' ' + t.file + ' ', el('span', { class: 'muted' }, '· ' + t.tracks.reduce((n, L) => n + L.length, 0) + ' clips' + (t.audio.length ? ' + song' : ''))); });
    const status = el('div', { class: 'muted rs-status' });
    const go = el('button', { class: 'primary rs-go', onclick: async () => {
      const only = $$('.rs-tl', box).filter(c => c.checked).map(c => c.dataset.key); if (!only.length) { status.textContent = 'Pick at least one timeline.'; return; }
      const r = root.value.trim().replace(/^['"]|['"]$/g, '');
      if (!relink.checked && r && !r.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(r)) { status.textContent = 'The project folder must be a full path, e.g. /Users/lucas/…'; return; }
      localStorage.setItem(resolveKey(), JSON.stringify({ root: r, relink: relink.checked, fps: fps.value, off: tls.map(t => t.key).filter(k => !only.includes(k)) }));
      go.disabled = true; status.textContent = local.kind ? 'Reading clip lengths…' : 'Building…';
      try {
        const durations = await resolveDurations();
        const pk = S.resolvePackage(doc, { fps: +fps.value, root: r, relink: relink.checked || !r, base: local.base || '', folderName: local.name || S.slug(doc.title), width: W, height: H, durations, only, exported: new Date().toLocaleString() });
        const zip = S.zipStore(pk.files, new Date()); window.__sb.lastResolve = pk;
        const a = el('a', { href: URL.createObjectURL(new Blob([zip], { type: 'application/zip' })), download: pk.dir + '.zip' }); document.body.append(a); a.click(); a.remove();
        closeModal(); toast('🎞 ' + pk.timelines.length + ' Resolve timelines exported — see "HOW TO IMPORT.txt" in the zip', 5000);
      } catch (e) { go.disabled = false; status.textContent = 'Export failed: ' + e.message; }
    } }, 'Export .zip');
    const box = el('div', { class: 'rs-dlg' }, el('h2', null, '🎞 DaVinci Resolve timelines'),
      el('p', { class: 'muted' }, 'One timeline per section, video clips only (stills are left out). Each timeline comes as OTIO (best for Resolve 21: keeps markers with lyrics, prompts and notes) and as FCPXML 1.10 (fallback). Import: File › Import › Timeline… and select all the .otio files.'),
      el('div', { class: 'fld' }, el('label', null, 'Project folder on your Mac' + (local.name ? ' (the folder "' + local.name + '" you opened)' : ' (the folder with this storyboard)')), root,
        el('div', { class: 'muted', style: { fontSize: '12px', marginTop: '3px' } }, 'In Finder: right-click the folder, hold ⌥ Option, "Copy … as Pathname", paste here. Remembered for this board.')),
      el('label', { class: 'rs-row' }, relink, ' Relink mode — don\u2019t write real paths; in Resolve select the offline clips › Relink Media › pick the folder (matches by file name)'),
      el('div', { class: 'row' }, el('span', null, 'Frame rate '), fps, el('span', { class: 'muted' }, ' · ' + W + '×' + H + ' (' + (doc.aspect || '16:9') + ')')),
      el('div', { class: 'fld' }, el('label', null, 'Timelines'), checks), status,
      el('div', { class: 'modal-actions' }, el('button', { onclick: closeModal }, 'Cancel'), go));
    modal(box);
  }
  // ---------- v3: alternatives strip, cut timeline, edit-list import, variants ----------
  function altStrip(p, scene) {
    const grp = scene.pages.filter(q => q.id === (p.altOf || p.id) || q.altOf === (p.altOf || p.id));
    const out = [];
    if (scene.slot) out.push(el('div', { class: 'muted alt-scene' }, '⇄ Scene "' + scene.title + '" is ' + (scene.active === false ? 'an inactive' : 'the active') + ' alternative' + (scene.altLabel ? ' (' + scene.altLabel + ')' : '') + ' of its slot.',
      scene.active === false ? el('button', { class: 'copy-btn', onclick: () => setActiveSceneUI(scene.id) }, 'make active') : null));
    if (grp.length > 1) {
      const lab = el('input', { class: 'alt-label', value: p.altLabel || '', placeholder: 'label, e.g. B close-up', style: { width: '150px' } });
      lab.addEventListener('input', () => mutate(() => { findPage(p.id).page.altLabel = lab.value; }, 'f:' + p.id + ':altLabel', { render: false }));
      lab.addEventListener('change', () => renderBoard());
      out.push(el('div', { class: 'alt-strip' }, el('span', null, '⇄ Alternative shots: '), grp.map(q => el('button', { class: 'alt-pick' + (q.id === p.id ? ' cur' : '') + (q.active !== false ? ' on' : ''), title: q.active !== false ? 'active' : 'inactive', onclick: () => select(q.id) }, (q.altLabel || '?') + (q.active !== false ? ' ●' : ''))),
        p.active === false ? el('button', { class: 'primary alt-activate', onclick: () => setActivePageUI(p.id) }, 'Make this one active') : el('span', { class: 'muted' }, ' (this one plays)'), ' ', lab));
    }
    return out.length ? el('div', { class: 'alts' }, out) : null;
  }
  function cutsTab(p) {
    const box = el('div', { class: 'cutstab' });
    const d = dur(p); const per = p.cuts.map(c => c.duration || d / p.cuts.length); const tot = per.reduce((a, b) => a + b, 0) || 1;
    if (p.cuts.length) {
      const ctl = el('div', { class: 'ctl', title: 'Drag blocks to reorder; drag a block\u2019s right edge to change its duration' });
      p.cuts.forEach((c, i) => {
        const blk = el('div', { class: 'cblk' + (c.duration ? '' : ' auto'), dataset: { i }, style: { flexBasis: (per[i] / tot * 100) + '%' }, title: (c.media.name || c.media.path || '') + ' · ' + (Math.round(per[i] * 1000) / 1000) + ' s' + (c.speed ? ' · ' + c.speed + '×' : '') },
          el('span', { class: 'cn' }, (i + 1) + ''), el('span', { class: 'cl' }, (Math.round(per[i] * 100) / 100) + 's' + (c.speed ? ' ' + (c.speed < 0 ? '◀' : '') + Math.abs(c.speed) + '×' : '')),
          el('span', { class: 'cedge', title: 'Drag to change the duration' }));
        const edge = blk.querySelector('.cedge');
        edge.addEventListener('pointerdown', (e) => {
          e.preventDefault(); e.stopPropagation(); edge.setPointerCapture(e.pointerId);
          const pxs = ctl.getBoundingClientRect().width / tot; const x0 = e.clientX; const d0 = per[i]; let nd = d0;
          const mv = (ev) => { nd = Math.max(0.04, Math.round((d0 + (ev.clientX - x0) / pxs) * 100) / 100); blk.style.flexBasis = (nd / tot * 100) + '%'; blk.querySelector('.cl').textContent = nd + 's'; };
          const up = () => { edge.removeEventListener('pointermove', mv); edge.removeEventListener('pointerup', up); mutate(() => { findPage(p.id).page.cuts[i].duration = nd; }); };
          edge.addEventListener('pointermove', mv); edge.addEventListener('pointerup', up);
        });
        ctl.append(blk);
      });
      sortables.push(Sortable.create(ctl, { animation: 120, direction: 'horizontal', filter: '.cedge', preventOnFilter: false, onEnd: () => {
        const ord = $$('.cblk', ctl).map(b => +b.dataset.i); if (ord.every((x, k) => x === k)) return;
        mutate(() => { const pg = findPage(p.id).page; pg.cuts = ord.map(k => pg.cuts[k]); });
      } }));
      const loops = d / tot;
      box.append(el('div', { class: 'fld' }, el('label', null, 'Timeline · cuts ' + (Math.round(tot * 100) / 100) + ' s / page ' + (Math.round(d * 100) / 100) + ' s' + (Math.abs(loops - 1) > 0.02 ? (loops > 1 ? ' · loops ×' + (Math.round(loops * 10) / 10) : ' · last cuts are cut off') : '')), ctl));
    }
    box.prepend(editorWarnings(p) || '');
    box.append(cutsBox(p), el('div', { class: 'btns' }, el('button', { class: 'cut-import', onclick: () => importEditDialog({ mode: 'cuts', pageId: p.id }) }, '⬇ Import cuts from CSV / EDL…')));
    return box;
  }
  function folderFiles() { return S.folderMediaIndex(Array.from(local.files.keys()), local.base); } // v3.2: matching logic lives in lib.js (tested headless)
  /** Import a Resolve edit (CSV or CMX3600 EDL): preview, then apply onto pages by song time, or into one page's cuts. */
  function importEditDialog(opts = {}) {
    const ta = el('textarea', { rows: 7, class: 'ie-text', placeholder: 'Paste an EDL (CMX3600) or a CSV here, or choose a file…' });
    const file = el('input', { type: 'file', accept: '.edl,.csv,.txt,.tsv', class: 'ie-file' });
    file.onchange = async () => { if (file.files[0]) { ta.value = await file.files[0].text(); preview(); } };
    const fps = el('input', { type: 'number', step: '0.001', value: doc.fps || 24, class: 'ie-fps', style: { width: '80px' } });
    const mode = el('select', { class: 'ie-mode' }, el('option', { value: 'pages' }, 'Map onto pages by song time'), el('option', { value: 'cuts' }, 'Into the selected page\u2019s cuts'));
    mode.value = opts.mode || 'pages';
    const off = el('input', { class: 'ie-offset', value: '0:00', style: { width: '80px' }, title: 'Song time at the start of the record timeline (01:00:00:00 or 00:00:00:00)' });
    const snapF = el('input', { type: 'number', min: '0', step: '1', value: '4', class: 'ie-snap', style: { width: '60px' }, title: 'Event edges within this many frames of a page boundary snap to it' });
    const onlyB = el('input', { type: 'checkbox', class: 'ie-only' }); const sugg = el('input', { type: 'checkbox', class: 'ie-suggest', checked: true }); sugg.checked = true; const rejected = new Set(); const trimO = el('input', { type: 'checkbox', class: 'ie-trim' });
    const out = el('div', { class: 'ie-out' }); let plan = null;
    const preview = () => {
      out.innerHTML = '';
      const evs = S.parseEditList(ta.value, parseFloat(fps.value) || 24);
      if (!evs.length) { out.append(el('p', { class: 'muted' }, ta.value.trim() ? 'No events found. Expecting a CMX3600 EDL or a CSV with clip / source in / out / record in columns.' : '')); plan = null; return; }
      const pid = opts.pageId || selected;
      if (mode.value === 'cuts' && !pid) { out.append(el('p', { class: 'ed-warn' }, 'Select a page first.')); plan = null; return; }
      plan = S.planEditImport(doc, evs, { mode: mode.value, pageId: pid, offset: S.parseTime(off.value) || 0, files: folderFiles(), fps: parseFloat(fps.value) || 24, snapFrames: parseFloat(snapF.value) >= 0 ? parseFloat(snapF.value) : 4, onlyBoard: onlyB.checked, suggest: sugg.checked, reject: [...rejected] });
      const labels = S.pageLabels(doc); const assigned = plan.rows.filter(r => r.pageId).length;
      const spd = (r) => { const i = r.speedInfo; const t = (r.speed < 0 ? '◀ ' : '') + Math.round(Math.abs(r.speed) * 1000) / 10 + '%';
        const tip = i ? 'from ' + ({ comment: '* SPEED comment', ratio: 'source ÷ record duration', m2: 'M2 (' + i.m2Kind + ')', default: 'default' })[i.from] + ' · comment ' + (i.values.comment ?? '–') + ' · src/rec ' + (i.values.ratio ?? '–') + ' · M2 ' + (i.m2Raw ?? '–') + (i.m2Kind ? ' read as ' + i.m2Kind + ' = ' + i.values.m2 : '') + (i.conflict ? ' · DISAGREE: ' + i.conflicts.join(', ') : '') : '';
        return el('td', { class: 'ie-speed' + (i && i.conflict ? ' disagree' : ''), title: tip }, t + (i && i.conflict ? ' ⚠' : '')); };
      const fr = (x) => (x > 0 ? '+' : '−') + Math.abs(Math.round(x * plan.fps)) + 'f';
      const snapTd = (r) => { const a = r.snapped.start, b = r.snapped.end; const t = (a ? 'in ' + fr(a) : '') + (a && b ? ' ' : '') + (b ? 'out ' + fr(b) : '');
        return el('td', { class: 'ie-song', title: t ? 'Snapped to the page boundary: ' + t + ' (alignment and tie-breaks only; the page is chosen by the unsnapped majority)' : '' }, (r.songIn !== null ? S.fmtTime(r.songIn, true) + (r.songOut !== null ? '–' + S.fmtTime(r.songOut, true) : '') : '') + (t ? ' ⇥' + t : '')); };
      const ex = plan.excluded; const grp = {}; for (const r of ex) { const k = (r.ev.clip.split(/[\\/]/).pop().match(/^[A-Za-z]+_/) || ['other'])[0]; grp[k] = (grp[k] || 0) + 1; }
      const ns = plan.rows.filter(r => r.suggestion && r.suggestion.inside).length;
      out.append(el('p', null, plan.rows.length + ' events · ' + assigned + ' assigned · ' + plan.rows.filter(r => r.found).length + ' matched to files in the folder · ' + plan.rows.filter(r => r.onBoard).length + ' on the board' + (local.kind ? '' : ' (no folder open: clip names are kept as paths)')),
        ex.length ? el('details', { class: 'ie-excluded' }, el('summary', null, ex.length + ' excluded (not on the board): ' + Object.entries(grp).map(([k, n]) => k + ' ×' + n).join(', ')), el('div', { class: 'muted' }, ex.map(r => '#' + r.ev.n + ' ' + r.ev.clip).join(' · '))) : null,
        ns ? el('p', { class: 'ie-sugg-sum' }, ns + ' event(s) fall inside cut/bridged pages: ' + plan.rows.filter(r => r.suggested).length + ' assigned to the nearest page (suggestion), ' + (ns - plan.rows.filter(r => r.suggested).length) + ' left unassigned.') : null,
        Object.keys(plan.overruns).length ? el('p', { class: 'ed-warn ie-overruns' }, '✂ Overrun: ' + Object.entries(plan.overruns).map(([id, o]) => 'page ' + labels.get(id) + ' cuts ' + o.total + ' s on ' + (Math.round(o.page * 1000) / 1000) + ' s (+' + o.over + ' s)').join(' · ') + '. Tick "trim last cut to fit", or fix it later in the drawer.') : null,
        el('table', { class: 'ie-table' }, el('tr', null, ['#', 'clip', 'file', 'src in–out', 'speed', 'song', '→ page'].map(h => el('th', null, h))),
          plan.rows.filter(r => !r.excluded).map(r => el('tr', { class: (r.pageId ? '' : 'unassigned') + (plan.overruns[r.pageId] ? ' over' : ''), dataset: { n: r.ev.n } }, el('td', null, String(r.ev.n)), el('td', null, r.ev.clip), el('td', null, r.found ? '✓ ' + r.media.path : r.onBoard ? '☁ on board: ' + (r.media.path || r.media.driveId) : '✗ not found'),
            el('td', null, (r.media.in ?? '') + '–' + (r.media.out ?? '')), spd(r), snapTd(r),
            el('td', { class: 'ie-page' }, r.pageId ? labels.get(r.pageId) + (plan.pages[r.pageId].length > 1 ? ' (cut ' + (plan.pages[r.pageId].indexOf(r) + 1) + ')' : '') : '—',
              r.suggestion && r.suggestion.inside ? el('label', { class: 'ie-sugg', title: 'Falls inside ' + (r.suggestion.bridged ? 'bridged ' : '') + 'cut page ' + labels.get(r.suggestion.inside) + '. Suggested: nearest page by time (' + r.suggestion.distance + ' s away). Untick to leave it unassigned.' },
                (() => { const cb = el('input', { type: 'checkbox', class: 'ie-sugg-cb' }); cb.checked = r.suggested; cb.disabled = !sugg.checked; cb.onchange = () => { if (cb.checked) rejected.delete(r.ev.n); else rejected.add(r.ev.n); preview(); }; return cb; })(),
                ' → ' + labels.get(r.suggestion.pageId) + ' (in cut ' + labels.get(r.suggestion.inside) + ')') : null)))),
        el('p', { class: 'muted' }, mode.value === 'cuts' ? 'Apply replaces the page\u2019s cuts with these events.' : 'A page that gets one event: its video and source in/out are set. A page that gets several: they become its cuts.'));
    };
    [ta, fps, mode, off, snapF, onlyB, sugg].forEach(x => x.addEventListener(x === ta ? 'input' : 'change', preview));
    const box = el('div', { class: 'import-edit' }, el('h2', null, '⬇ Import cut list (CSV / EDL)'), ta, el('div', { class: 'row' }, file),
      el('div', { class: 'row' }, el('label', null, 'Mode ', mode), el('label', null, 'fps ', fps), el('label', null, 'record start = song ', off), el('label', null, 'snap ', snapF, ' frames')),
      el('div', { class: 'row' }, el('label', { title: 'Match by file name or Drive ID against media already on the board; skip the rest (e.g. CO_, BP_, STILL_ clips)' }, onlyB, ' only clips that match existing board media'), el('label', null, trimO, ' trim last cut to fit on overrun'), el('label', { title: 'Events inside a cut or bridged page go to the nearest page by time. Untick here (or per row) to leave them unassigned.' }, sugg, ' assign events inside cut pages to the nearest page')), out,
      el('div', { class: 'modal-actions' }, el('button', { onclick: closeModal }, 'Cancel'), el('button', { class: 'ie-preview', onclick: preview }, 'Preview'),
        el('button', { class: 'primary ie-apply', onclick: () => { if (!plan || !Object.keys(plan.pages).length) return toast('Nothing to apply'); const m = mode.value; const tr = trimO.checked; mutate(d => { S.applyEditPlan(d, plan, m, { trimOverruns: tr }); }); closeModal(); toast('Applied ' + plan.rows.filter(r => r.pageId).length + ' events to ' + Object.keys(plan.pages).length + ' page(s). Undo with Ctrl/Cmd+Z.', 4000); } }, 'Apply')));
    modal(box, { wide: true });
  }
  function renderVariantBar() {
    const sel = $('#variantSel'); const has = doc && (doc.variants.length || allPages().length !== activePages().length || doc.scenes.some(x => x.slot));
    $('#variantWrap').hidden = !has; if (!has) return;
    sel.innerHTML = '';
    const cur = doc.variants.find(v => v.id === doc.activeVariant); const match = cur && S.variantMatches(doc, cur);
    sel.append(el('option', { value: '' }, cur && !match ? '✎ ' + cur.name + ' (changed)' : '— current choices —'));
    for (const v of doc.variants) sel.append(el('option', { value: v.id }, v.name));
    sel.value = match ? cur.id : '';
  }
  function applyVariantUI(id) {
    const v = doc.variants.find(x => x.id === id); if (!v) return;
    const before = S.timeline(doc).screen; mutate(d => { S.applyVariant(d, v); d.activeVariant = v.id; });
    toast(v.name + ' · runtime ' + S.fmtTime(S.timeline(doc).screen) + ' (' + fmtDiff(S.timeline(doc).screen - before) + ')', 2600);
  }
  function exportVariant(v, kind) {
    const dd = S.withVariant(doc, v); const base = S.slug(doc.title) + '-' + S.slug(v.name);
    if (kind === 'csv') downloadBlob(S.toCSV(dd), 'text/csv', base + '-edit.csv'); else downloadBlob(S.toCMX3600(dd), 'text/plain', base + '.edl');
  }
  function exportAllVariants() {
    if (!doc.variants.length) return toast('No variants yet. Save the current choices as a variant first.');
    downloadBlob(S.toCSVAllVariants(doc), 'text/csv', S.slug(doc.title) + '-all-variants.csv');
    doc.variants.forEach((v, i) => setTimeout(() => exportVariant(v, 'edl'), 400 * (i + 1)));
  }
  function variantManager() {
    const box = el('div', { class: 'varmgr' });
    const draw = () => {
      box.innerHTML = '';
      const c = S.currentChoices(doc); const n = Object.keys(c.slots).length + Object.keys(c.pages).length;
      const name = el('input', { class: 'vm-name', placeholder: 'e.g. Director\u2019s cut' });
      box.append(el('h2', null, '⇄ Variants'), el('p', { class: 'muted' }, 'A variant remembers which alternative is active in every scene slot and page group (' + n + ' choice' + (n === 1 ? '' : 's') + ' on this board). Inactive alternatives are never deleted.'));
      for (const v of doc.variants) {
        const match = S.variantMatches(doc, v); const dd = S.withVariant(doc, v);
        const rn = el('input', { value: v.name, class: 'vm-rename' }); rn.addEventListener('change', () => { mutate(d => { d.variants.find(x => x.id === v.id).name = rn.value.trim() || v.name; }); draw(); });
        box.append(el('div', { class: 'vrow' + (match ? ' on' : ''), dataset: { id: v.id } }, rn, el('span', { class: 'muted' }, S.fmtTime(S.timeline(dd).screen) + (match ? ' · active' : '')),
          el('button', { class: 'vm-apply', disabled: match, onclick: () => { applyVariantUI(v.id); draw(); } }, 'Switch'),
          el('button', { class: 'vm-update', title: 'Store the current choices in this variant', onclick: () => { mutate(d => { const x = d.variants.find(y => y.id === v.id); const cc = S.currentChoices(d); x.slots = cc.slots; x.pages = cc.pages; d.activeVariant = v.id; }); draw(); } }, 'Update'),
          el('button', { class: 'vm-csv', onclick: () => exportVariant(v, 'csv') }, 'CSV'), el('button', { class: 'vm-edl', onclick: () => exportVariant(v, 'edl') }, 'EDL'),
          el('button', { class: 'danger vm-del', onclick: () => { mutate(d => { d.variants = d.variants.filter(x => x.id !== v.id); if (d.activeVariant === v.id) d.activeVariant = ''; }); draw(); } }, '✕')));
      }
      box.append(el('div', { class: 'row' }, name, el('button', { class: 'primary vm-save', onclick: () => {
        const nm = name.value.trim() || 'Variant ' + (doc.variants.length + 1); let id = 'v_' + (S.slug(nm) || 'variant'); while (doc.variants.find(x => x.id === id)) id += '2';
        mutate(d => { const cc = S.currentChoices(d); d.variants.push({ id, name: nm, slots: cc.slots, pages: cc.pages }); d.activeVariant = id; }); draw();
      } }, 'Save current choices as variant')),
        el('div', { class: 'modal-actions' }, el('button', { class: 'vm-all', onclick: exportAllVariants }, 'Export all variants (CSV + one EDL each)'), el('button', { class: 'primary', onclick: closeModal }, 'Close')));
    };
    draw(); modal(box, { wide: true });
  }
  function charPicker(p) {
    const box = el('div', { class: 'charpick' });
    doc.characters.forEach(c => {
      const cb = el('input', { type: 'checkbox' }); cb.checked = p.characters.some(r => r.charId === c.id);
      cb.addEventListener('change', () => { mutate(() => { const x = findPage(p.id).page; x.characters = cb.checked ? (x.characters.some(r => r.charId === c.id) ? x.characters : x.characters.concat([{ charId: c.id, lookId: '', overrides: {} }])) : x.characters.filter(r => r.charId !== c.id); }); });
      box.append(el('label', { style: { borderColor: c.color } }, cb, c.name));
    });
    box.append(el('button', { style: { fontSize: '12px', padding: '2px 8px' }, onclick: addCharacterPrompt }, '+ character'));
    return el('div', { class: 'fld' }, el('label', null, 'Characters'), box);
  }
  async function addCharacterPrompt() {
    const r = await promptModal('Add character', [{ key: 'name', label: 'Name', placeholder: 'e.g. Saisha' }]);
    if (!r || !r.name.trim()) return;
    mutate(d => { const id = S.slug(r.name); if (!d.characters.find(c => c.id === id)) d.characters.push(S.normCharacter({ id, name: r.name.trim(), color: S.SCENE_COLORS[d.characters.length % S.SCENE_COLORS.length] }, d.characters.length)); });
  }
  function commentsBox(p) {
    const list = el('div', { class: 'comments' });
    let replyTo = '';
    const ta = el('textarea', { rows: 2, placeholder: 'Comment for Mirrage / Lucas…', class: 'cm-new' });
    const replyNote = el('div', { class: 'muted cm-replying', style: { fontSize: '11.5px' }, hidden: true });
    for (const { c, depth } of S.commentThreads(p.comments)) {
      const done = el('input', { type: 'checkbox', title: 'Resolved' }); done.checked = c.done;
      done.addEventListener('change', () => mutate(() => { findPage(p.id).page.comments.find(x => x.id === c.id).done = done.checked; }));
      const rb = el('button', { class: 'rbtn cm-reply', title: 'Reply to this comment', onclick: () => { replyTo = c.id; replyNote.hidden = false; replyNote.textContent = '↳ replying to ' + (c.by || '?') + ' · '; replyNote.append(el('a', { href: '#', onclick: (e) => { e.preventDefault(); replyTo = ''; replyNote.hidden = true; } }, 'cancel')); ta.focus(); } }, '↩ Reply');
      list.append(el('div', { class: 'cm' + (c.done ? ' done' : '') + (depth ? ' reply' : ''), dataset: { id: c.id }, style: depth ? { marginLeft: Math.min(depth, 4) * 18 + 'px' } : null }, done, ' ', el('b', null, c.by || '?'), el('span', { class: 'when' }, S.fmtStamp(c.at)), rb,
        el('div', { style: { whiteSpace: 'pre-wrap' } }, c.text)));
    }
    const add = el('button', { class: 'cm-add', onclick: () => { if (!ta.value.trim()) return; const c = { id: S.uid('c'), by: prefs.name || 'Lucas', at: S.isoLocal(new Date()), text: ta.value.trim(), done: false }; if (replyTo) c.replyTo = replyTo; mutate(() => { findPage(p.id).page.comments.push(c); }); } }, 'Add comment');
    return el('div', { class: 'fld' }, el('label', null, 'Comments (' + p.comments.filter(c => !c.done).length + ' open)'), list, replyNote, ta, el('div', { style: { marginTop: '4px' } }, add));
  }
  function mediaSlot(p, type) {
    const m = p[type];
    const prev = el('div', { class: 'prev' });
    const note = (t) => el('div', { class: 'muted', style: { fontSize: '12px', padding: '8px', textAlign: 'center' } }, t);
    (async () => {
      const r = await resolveMedia(m).catch(() => null);
      if (!r) { prev.append(note(m ? (local.kind ? 'File not found in the opened folder' : 'Open the project folder to see this file') : 'Drop ' + (type === 'image' ? 'an image' : 'a video') + ' here')); return; }
      if (type === 'video' && r.playable) prev.append(el('video', { src: r.src, controls: true, playsinline: true, preload: 'metadata' }));
      else {
        const img = el('img', { src: r.kind === 'drive' ? driveThumb(m.driveId, 800) : r.src, alt: '' });
        img.onerror = () => img.replaceWith(note(onlineOnly(m) ? '☁ Online only (Drive). The thumbnail needs Google sign-in in this browser; use ↗ Drive to open it.' : type === 'video' ? 'Video on Drive. Open the folder locally to play it here, or use ↗ Drive.' : 'Drive image not visible. Sign in to Google in this browser, or open the folder locally.'));
        prev.append(img);
      }
    })();
    const btns = el('div', { class: 'btns' },
      el('button', { class: 'm-file', onclick: () => pickFileFor(p.id, type), title: 'Choose a file from this computer' }, '📁 File…'),
      hasFolder() ? el('button', { class: 'm-folder', onclick: () => pickFromFolder(p.id, type), title: 'Pick a file that is already in the project folder' }, '🗂 From folder…') : null,
      el('button', { class: 'm-link', onclick: () => linkDialog(p.id, type), title: 'Paste a Google Drive link or ID, or type a path' }, '🔗 Drive link / path…'),
      m && m.driveId ? el('a', { href: driveView(m.driveId), target: '_blank', rel: 'noopener' }, el('button', { type: 'button' }, '↗ Drive')) : null,
      type === 'video' && m && m.driveId && !localEntry(m.path) ? el('button', { title: 'Try the Drive player (needs Google sign-in; may not work in every browser)', onclick: () => { prev.innerHTML = ''; prev.append(el('iframe', { src: drivePreview(m.driveId), allow: 'autoplay; fullscreen', allowfullscreen: true })); } }, '▶ Drive player') : null,
      m ? el('button', { class: 'danger m-clear', title: 'Remove', onclick: () => mutate(() => { findPage(p.id).page[type] = null; }) }, '✕') : null);
    const slot = el('div', { class: 'slot slot-' + type }, el('div', { class: 'slot-title' }, type === 'image' ? '🖼 Image' : '🎞 Video / animated'), prev, el('div', { class: 'src' }, mediaLabel(m)), driftLine(m),
      type === 'video' && m ? inOutRow(p.id, (pg) => pg.video, () => prev.querySelector('video'), 'v') : null, btns);
    addMediaDrop(slot, p.id, type);
    return slot;
  }

  // ---------- page/scene operations ----------
  function addPage(sceneId, afterId) {
    const np = S.normPage({ id: S.uid('p') });
    mutate(d => { const s = d.scenes.find(x => x.id === sceneId); const i = afterId ? s.pages.findIndex(p => p.id === afterId) + 1 : s.pages.length; s.pages.splice(i, 0, np); });
    select(np.id);
    const c = document.querySelector('.card[data-id="' + np.id + '"]'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'nearest' });
    const t = $('#editor textarea[data-field="description"]'); if (t) t.focus();
    return np.id;
  }
  function duplicatePage(id) {
    const f = findPage(id); const cp = JSON.parse(JSON.stringify(f.page)); cp.id = S.uid('p'); cp.comments = []; cp.altOf = ''; cp.altLabel = ''; cp.active = true;
    mutate(d => { const s = d.scenes.find(x => x.id === f.scene.id); const it = S.pageItems(s).find(x => x.pages.some(q => q.id === id)); s.pages.splice(s.pages.indexOf(it.pages[it.pages.length - 1]) + 1, 0, cp); });
    select(cp.id); toast('Page duplicated');
  }
  function deletePage(id) {
    const n = pageNumber(id);
    mutate(d => { S.removePage(d, id); });
    if (selected === id) select(null);
    toast('Page ' + n + ' deleted · Undo with Ctrl/Cmd+Z');
  }
  function movePage(id, delta) {
    const f = findPage(id);
    mutate(d => { // moves the whole alternative group of the page
      const s = d.scenes.find(x => x.id === f.scene.id); const items = S.pageItems(s); const i = items.findIndex(it => it.pages.some(q => q.id === id));
      if (delta < 0 && i > 0) { [items[i - 1], items[i]] = [items[i], items[i - 1]]; s.pages = items.flatMap(it => it.pages); }
      else if (delta > 0 && i < items.length - 1) { [items[i + 1], items[i]] = [items[i], items[i + 1]]; s.pages = items.flatMap(it => it.pages); }
      else { const si = d.scenes.indexOf(s); const tgt = d.scenes[si + delta]; if (!tgt) return; const grp = items[i].pages; s.pages = s.pages.filter(q => !grp.includes(q)); if (delta < 0) tgt.pages.push(...grp); else tgt.pages.unshift(...grp); }
    });
  }
  function movePageToScene(id, sceneId) {
    mutate(d => { let pg; for (const s of d.scenes) { const i = s.pages.findIndex(p => p.id === id); if (i >= 0) pg = s.pages.splice(i, 1)[0]; } d.scenes.find(s => s.id === sceneId).pages.push(pg); });
  }
  function addScene() {
    const s = S.normScene({ title: 'Scene ' + (doc.scenes.length + 1), pages: [] }, doc.scenes.length);
    mutate(d => d.scenes.push(s));
    setTimeout(() => { const n = document.getElementById('scene-' + s.id); if (n) { n.scrollIntoView({ behavior: 'smooth' }); n.querySelector('.sc-title').select(); } }, 50);
  }
  function moveScene(id, delta) {
    mutate(d => { S.moveSceneItem(d, id, delta); });
  }
  function duplicateScene(id) {
    mutate(d => { const i = d.scenes.findIndex(s => s.id === id); const cp = JSON.parse(JSON.stringify(d.scenes[i])); cp.id = S.uid('s'); cp.title += ' (copy)'; cp.slot = ''; cp.altLabel = ''; cp.active = true; const mp = new Map(); cp.pages.forEach(p => { const n = S.uid('p'); mp.set(p.id, n); p.id = n; p.comments = []; }); cp.pages.forEach(p => { if (p.altOf) p.altOf = mp.get(p.altOf) || ''; }); const items = S.sceneItems(d); const it = items.find(x => x.scenes.some(y => y.id === id)); const last = it.scenes[it.scenes.length - 1]; d.scenes.splice(d.scenes.indexOf(last) + 1, 0, cp); });
  }
  async function deleteScene(id) {
    const s = doc.scenes.find(x => x.id === id);
    if (s.pages.length) {
      const r = await ask('Delete scene?', 'Delete <b>' + esc(s.title) + '</b> and its ' + s.pages.length + ' page(s)? You can undo this.', [{ label: 'Cancel', value: false }, { label: 'Delete', value: true, cls: 'danger' }]);
      if (!r) return;
    }
    mutate(d => { S.removeScene(d, id); if (!d.scenes.length) d.scenes.push(S.normScene({ title: 'Scene 1' }, 0)); });
    if (selected && !findPage(selected)) select(null);
  }
  async function editSceneNotes(id) {
    const s = doc.scenes.find(x => x.id === id);
    const r = await promptModal('Notes for ' + s.title, [{ key: 'notes', label: 'Scene notes (mood, location, purpose…)', multiline: true, rows: 6, value: s.notes }], 'Save');
    if (r) mutate(d => { d.scenes.find(x => x.id === id).notes = r.notes; });
  }

  // ---------- media replacement ----------
  const mref = (path, name) => { const r = { driveId: '', path, url: '', name }; const v = S.versionLabel(name); if (v) r.version = v; return r; };
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  function addMediaDrop(node, pageId, type) {
    node.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); node.classList.add('dragover'); });
    node.addEventListener('dragleave', () => node.classList.remove('dragover'));
    node.addEventListener('drop', (e) => {
      node.classList.remove('dragover');
      const files = e.dataTransfer && e.dataTransfer.files; if (!files || !files.length) return;
      e.preventDefault(); e.stopPropagation(); $('#dropHint').hidden = true;
      attachFiles(pageId, Array.from(files), type);
    });
  }
  async function attachFiles(pageId, files, forceType) {
    for (const file of files) {
      const t = forceType || (file.type.startsWith('video') || VID_EXT.test(file.name) ? 'video' : file.type.startsWith('image') || IMG_EXT.test(file.name) ? 'image' : null);
      if (!t) { toast('Not an image or video: ' + file.name); continue; }
      const m = await mediaFromFile(file, t);
      if (!m) continue;
      mutate(() => {
        const pg = findPage(pageId).page; pg[t] = m;
        bumpStatus(pg, t);
      });
      if (!m.url || !m.url.startsWith('data:')) toast((t === 'image' ? 'Image' : 'Video') + ' set: ' + (m.path || m.name));
    }
  }
  /** Turns a dropped/picked file into a media reference. Reuses a matching file already in the folder, copies into media/ when writable. */
  async function mediaFromFile(file, type) {
    const name = file.name.normalize('NFC');
    if (local.kind) {
      for (const e of local.files.values()) {
        if (e.name === name && !e.path.startsWith('session:')) {
          const f = e.file || await e.handle.getFile().catch(() => null);
          if (f && f.size === file.size) return mref(relFromBase(e.path), name);
        }
      }
    }
    if (local.kind === 'fsa') {
      try {
        let dir = local.root; for (const part of local.base ? local.base.split('/') : []) dir = await dir.getDirectoryHandle(part);
        const mdir = await dir.getDirectoryHandle('media', { create: true });
        let fname = name, i = 1;
        while (true) { try { await mdir.getFileHandle(fname); fname = name.replace(/(\.[^.]+)?$/, '-' + (++i) + '$1'); } catch { break; } }
        const fh = await mdir.getFileHandle(fname, { create: true });
        const w = await fh.createWritable(); await w.write(file); await w.close();
        const full = joinPath(local.base, 'media/' + fname);
        const entry = { path: full, name: fname, handle: fh, type };
        local.files.set(full, entry); local.lower.set(full.toLowerCase(), entry);
        return mref('media/' + fname, fname);
      } catch (e) { console.warn(e); toast('Could not copy into the folder: ' + e.message); }
    }
    if (type === 'image') {
      const url = await downscale(file, 1280, 0.82);
      toast('Image embedded in the storyboard file. Better: put it in the Drive folder and link it.', 4500);
      return { driveId: '', path: '', url, name };
    }
    // video without a writable folder: link by name; plays this session only
    const full = joinPath(local.base, name);
    const entry = { path: full, name, file, type, session: true };
    local.files.set(full, entry); local.lower.set(full.toLowerCase(), entry);
    if (!local.kind) local.kind = 'session';
    toast('Video linked by file name "' + name + '". Put it in the project folder so it plays next time.', 5000);
    return mref(name, name);
  }
  function downscale(file, max, q) {
    return new Promise((res, rej) => {
      const img = new Image(); const u = URL.createObjectURL(file);
      img.onload = () => {
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
        res(c.toDataURL('image/jpeg', q));
      };
      img.onerror = () => rej(new Error('Unreadable image')); img.src = u;
    });
  }
  function pickFileFor(pageId, type) {
    const inp = $('#fileMedia'); inp.accept = type === 'image' ? 'image/*' : 'video/*'; inp.value = '';
    inp.onchange = () => { if (inp.files.length) attachFiles(pageId, [inp.files[0]], type); };
    inp.click();
  }
  async function linkDialog(pageId, type) {
    const m = findPage(pageId).page[type] || {};
    const r = await promptModal((type === 'image' ? 'Image' : 'Video') + ' link', [
      { key: 'drive', label: 'Google Drive link or file ID', value: m.driveId || (m.url && !m.url.startsWith('data:') ? m.url : ''), placeholder: 'https://drive.google.com/file/d/…/view', help: 'In Drive: right-click the file → Share → Copy link. Used for thumbnails online.' },
      { key: 'path', label: 'Path inside the project folder', value: m.path || '', placeholder: 'e.g. bp-sb2-clips/SB2_03_v2.mp4', help: 'Relative to the folder that holds the storyboard file. Used when the folder is opened on your computer.' },
      { key: 'version', label: 'Version label (optional)', value: m.version || '', placeholder: 'e.g. v2 (filled from _v2 in the name)' }
    ], 'Set');
    if (!r) return;
    const raw = r.drive.trim(); const id = S.parseDriveId(raw); const isUrl = !id && /^https?:/.test(raw);
    if (raw && !id && !isUrl) return toast('That does not look like a Drive link or ID');
    const path = normPath(r.path.trim()); const same = path === (m.path || '') && (id || '') === (m.driveId || '');
    const keep = same ? { in: m.in, out: m.out, md5: m.md5, modifiedTime: m.modifiedTime, name: m.name } : {};
    const nm = S.normMedia(Object.assign(keep, { driveId: id || '', path, url: isUrl ? raw : '', version: r.version.trim() || S.versionLabel(path) || '' }));
    mutate(() => { findPage(pageId).page[type] = nm; });
  }
  function pickFromFolder(pageId, type, onPick) {
    const re = type === 'image' ? IMG_EXT : type === 'video' ? VID_EXT : AUD_EXT;
    const items = Array.from(local.files.values()).filter(e => re.test(e.name) && !e.session).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    const q = el('input', { type: 'search', placeholder: 'Filter ' + items.length + ' files…', style: { width: '100%', marginBottom: '8px' } });
    const grid = el('div', { class: 'picker-grid' });
    const draw = () => {
      grid.innerHTML = ''; const f = q.value.toLowerCase();
      items.filter(e => e.path.toLowerCase().includes(f)).slice(0, 300).forEach(e => {
        const t = el('div', { class: 't' });
        if (type === 'image') entryUrl(e).then(u => t.append(el('img', { src: u, loading: 'lazy' }))).catch(() => {});
        else if (type === 'video') entryUrl(e).then(u => { const v = el('video', { src: u + '#t=0.1', preload: 'metadata' }); v.muted = true; t.append(v); }).catch(() => {});
        else t.append('♪');
        grid.append(el('div', { class: 'it', title: e.path, onclick: () => {
          closeModal(); const rel = relFromBase(e.path);
          if (onPick) return onPick(rel);
          mutate(() => { const pg = findPage(pageId).page; pg[type] = mref(rel, e.name); bumpStatus(pg, type); });
        } }, t, el('div', { class: 'n' }, relFromBase(e.path))));
      });
    };
    q.addEventListener('input', draw); draw();
    modal(el('div', null, el('h2', null, 'Pick ' + (type === 'image' ? 'an image' : type === 'video' ? 'a video' : 'audio') + ' from ' + local.name), q, grid,
      el('div', { class: 'modal-actions' }, el('button', { onclick: closeModal }, 'Cancel'))), { wide: true });
  }

  // ---------- open / save ----------
  const hasFolder = () => local.kind === 'fsa' || local.kind === 'files';
  function setDoc(d, { keepUndo } = {}) {
    doc = S.normalizeDoc(d);
    if (!keepUndo) { undoStack = []; redoStack = []; epClearPool(); ep.viewT = null; }
    selected = null; dirty = false; lastKey = null;
    render(); updateSaveState();
  }
  function resetLocal() {
    epClearPool();
    for (const p of urlCache.values()) p.then(u => URL.revokeObjectURL(u)).catch(() => {});
    urlCache.clear(); thumbCache.clear(); badUrls.clear();
    Object.assign(local, { kind: null, root: null, name: '', files: new Map(), lower: new Map(), proxies: new Map(), base: '', jsonPath: '', jsonHandle: null, jsonMtime: 0, jsonRev: undefined, jsonText: undefined, jsonName: '', single: false });
    remoteBase = null;
  }
  async function walk(dir, prefix, depth, out) { return S.walkDir(dir, { filter: { test: (n) => IMG_EXT.test(n) || VID_EXT.test(n) || AUD_EXT.test(n) || /\.json$/i.test(n) } }, prefix, depth, out); }
  function indexEntries(entries) {
    local.files = new Map(); local.lower = new Map(); local.proxies = new Map();
    for (const e of entries) {
      if (PROXY_DIR.test(e.path)) { local.proxies.set(e.path, e); local.proxies.set(e.path.toLowerCase(), e); continue; } // v4.1 preview clips: not board media
      e.type = IMG_EXT.test(e.name) ? 'image' : VID_EXT.test(e.name) ? 'video' : AUD_EXT.test(e.name) ? 'audio' : 'json';
      local.files.set(e.path, e); local.lower.set(e.path.toLowerCase(), e);
    }
  }
  async function openFolder() {
    if (dirty && doc && !(await confirmDiscard())) return;
    if (!HAS_FSA) { const inp = $('#fileDir'); inp.value = ''; inp.click(); return; }
    let dir;
    try { dir = await window.showDirectoryPicker({ id: 'storyboard', mode: 'readwrite' }); } catch (e) { if (e.name !== 'AbortError') toast('Could not open folder: ' + e.message); return; }
    await loadFolderHandle(dir);
  }
  async function loadFolderHandle(dir) {
    toast('Reading folder…', 8000);
    const entries = []; await walk(dir, '', 0, entries);
    const wantJson = local.wantJson; resetLocal(); local.kind = 'fsa'; local.root = dir; local.name = dir.name; local.wantJson = wantJson; indexEntries(entries);
    idbSet('lastDir', dir).catch(() => {});
    await chooseJsonInFolder();
  }
  async function onDirInput(files) {
    if (!files.length) return;
    const entries = []; let rootName = '';
    for (const f of files) {
      const parts = (f.webkitRelativePath || f.name).split('/'); rootName = parts.length > 1 ? parts[0] : 'folder';
      const path = (parts.length > 1 ? parts.slice(1) : parts).join('/').normalize('NFC');
      if (path.split('/').some(x => x.startsWith('.'))) continue;
      if (IMG_EXT.test(f.name) || VID_EXT.test(f.name) || AUD_EXT.test(f.name) || /\.json$/i.test(f.name)) entries.push({ path, name: f.name.normalize('NFC'), file: f });
    }
    resetLocal(); local.kind = 'files'; local.name = rootName; indexEntries(entries);
    await chooseJsonInFolder();
  }
  async function chooseJsonInFolder() {
    const jsons = Array.from(local.files.values()).filter(e => SB_FILE.test(e.path)).sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path));
    let pick = jsons[0]; const wanted = local.wantJson && jsons.find(j => j.name === local.wantJson); local.wantJson = '';
    if (wanted) pick = wanted;
    else if (jsons.length > 1) {
      pick = await new Promise(res => modal(el('div', null, el('h2', null, 'Which storyboard?'), el('p', { class: 'muted' }, 'This folder has several storyboard files.'),
        jsons.map(j => el('div', { style: { margin: '6px 0' } }, el('button', { class: 'pick-json', style: { width: '100%', textAlign: 'left' }, onclick: () => { closeModal(); res(j); } }, '📄 ' + j.path))),
        el('div', { class: 'modal-actions' }, el('button', { onclick: () => { closeModal(); res(null); } }, 'Cancel')))));
      if (!pick) { render(); return; }
    }
    if (!pick) {
      const imgs = Array.from(local.files.values()).filter(e => e.type === 'image').length;
      const r = await ask('No storyboard in “' + esc(local.name) + '” yet', 'Start a new storyboard file in this folder?' + (imgs ? '<br>I found <b>' + imgs + '</b> images; I can make one page per image (sorted by name).' : ''), [
        { label: 'Cancel', value: null }, { label: 'Empty storyboard', value: 'empty' }, imgs ? { label: 'One page per image', value: 'images', cls: 'primary' } : null].filter(Boolean));
      if (!r) { resetLocal(); render(); return; }
      const d = S.normalizeDoc({ title: local.name, scenes: [{ title: 'Scene 1', pages: r === 'empty' ? [{}] : [] }] });
      if (r === 'images') {
        const list = Array.from(local.files.values()).filter(e => e.type === 'image').sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
        d.scenes[0].pages = list.map(e => { const m = S.matchNumber(e.name); return S.normPage({ image: { path: e.path, name: e.name }, status: 'image', code: m ? S.pad2(m.num) : '' }); });
      }
      local.jsonPath = 'storyboard.json'; local.jsonName = 'storyboard.json'; local.base = '';
      setDoc(d);
      if (local.kind === 'fsa') {
        local.jsonHandle = await local.root.getFileHandle('storyboard.json', { create: true });
        await save({ force: true }); toast('Created storyboard.json in ' + local.name);
      } else { dirty = true; updateSaveState(); toast('Read-only folder: use Save to download storyboard.json, then put it in the folder.', 5000); }
      return;
    }
    await loadJsonEntry(pick);
  }
  async function loadJsonEntry(e) {
    const f = e.file || await e.handle.getFile();
    const txt = await f.text(); const d = safeJson(txt);
    if (!d) { await ask('Could not read ' + esc(e.path), 'The file is not valid JSON. If Mirrage just edited it, ask Mirrage to check the file. Nothing was changed.', [{ label: 'OK', value: 1 }]); return false; }
    local.jsonPath = e.path; local.jsonName = e.name; local.jsonHandle = e.handle || null; local.jsonMtime = f.lastModified; local.jsonRev = revOf(d); local.jsonText = txt;
    local.base = e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : '';
    setDoc(d);
    const missing = allPages().reduce((a, p) => a + [p.image, p.video].filter(m => m && m.path && !localEntry(m.path)).length, 0);
    toast('Opened ' + e.path + (missing ? ' · ' + missing + ' linked file(s) not found in this folder' : ''), 3500);
    return true;
  }
  async function openFile() {
    if (dirty && doc && !(await confirmDiscard())) return;
    if (window.showOpenFilePicker) {
      try {
        const [h] = await window.showOpenFilePicker({ id: 'storyboard', types: [{ description: 'Storyboard', accept: { 'application/json': ['.json'] } }] });
        const f = await h.getFile(); const txt = await f.text(); const d = safeJson(txt); if (!d) return toast('Not valid JSON');
        resetLocal(); local.jsonHandle = h; local.jsonName = f.name; local.jsonMtime = f.lastModified; local.jsonRev = revOf(d); local.jsonText = txt; local.single = true;
        setDoc(d); fileOnlyNotice();
      } catch (e) { if (e.name !== 'AbortError') toast(e.message); }
      return;
    }
    const inp = $('#fileJson'); inp.value = ''; inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return; const d = safeJson(await f.text()); if (!d) return toast('Not valid JSON');
      resetLocal(); local.jsonName = f.name; setDoc(d);
    }; inp.click();
  }
  async function openUrl(url) {
    try {
      const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json(); resetLocal(); remoteBase = new URL(url, location.href).href; local.jsonName = url.split('/').pop();
      setDoc(d); return true;
    } catch (e) { toast('Could not load ' + url + ' (' + e.message + ')'); return false; }
  }
  function confirmDiscard() {
    return ask('Unsaved changes', 'You have unsaved changes in this storyboard. Discard them?', [{ label: 'Keep editing', value: false }, { label: 'Discard', value: true, cls: 'danger' }]);
  }
  const revOf = (d) => (d && Number.isInteger(d.revision) && d.revision > 0 ? d.revision : 0);
  /** Every save bumps revision past both our copy and whatever is on disk; updated is local time with offset. */
  function stamp(diskRev) { doc.revision = Math.max(revOf(doc), diskRev || 0, local.jsonRev || 0) + 1; doc.updated = S.isoLocal(new Date()); doc.updatedBy = (prefs.name || 'Lucas') + ' (app)'; }
  let saving = false;
  async function save({ auto, force } = {}) {
    if (!doc) return;
    const handle = local.jsonHandle;
    if (handle && (local.kind === 'fsa' || local.single)) {
      if (saving) return; saving = true;
      try {
        // Re-read before writing: a changed revision (or changed bytes) means someone else saved in between.
        const cur = await handle.getFile(); const curTxt = await cur.text(); const disk = safeJson(curTxt); const diskRev = revOf(disk);
        const revChanged = disk && local.jsonRev !== undefined && diskRev !== local.jsonRev;
        const bytesChanged = local.jsonMtime && cur.lastModified !== local.jsonMtime && local.jsonText !== undefined && curTxt !== local.jsonText;
        if (!force && (revChanged || bytesChanged)) {
          saving = false;
          const who = disk && disk.updatedBy ? ' by <b>' + esc(disk.updatedBy) + '</b>' : '';
          const r = await ask('The file changed on disk', 'Someone (for example Mirrage, through Drive) changed <b>' + esc(local.jsonName) + '</b> after you opened it' + who + '.' + (revChanged ? '<br>Revision on disk: <b>' + diskRev + '</b> · yours was based on <b>' + local.jsonRev + '</b>.' : ''), [
            { label: 'Load their version', value: 'reload' }, { label: 'Save mine as a copy', value: 'copy' }, { label: 'Overwrite with mine', value: 'overwrite', cls: 'danger' }]);
          if (r === 'reload') return reloadFromDisk(true);
          if (r === 'copy') return saveCopy();
          return save({ force: true });
        }
        stamp(diskRev);
        const out = S.serialize(doc);
        const w = await handle.createWritable(); await w.write(out); await w.close();
        local.jsonMtime = (await handle.getFile()).lastModified; local.jsonRev = doc.revision; local.jsonText = out; dirty = false; updateSaveState();
        if (!auto) toast('Saved to ' + (local.jsonPath || local.jsonName));
      } catch (e) {
        console.error(e); toast('Save failed: ' + e.message + '. Use ☰ → Download storyboard JSON.', 6000);
      } finally { saving = false; }
      return;
    }
    downloadJson(); dirty = false; updateSaveState();
  }
  async function saveCopy() {
    const name = (local.jsonName || 'storyboard.json').replace(/(\.storyboard)?\.json$/i, '') + ' (' + (prefs.name || 'Lucas') + ' ' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + ').storyboard.json';
    if (local.kind === 'fsa') {
      let dir = local.root; for (const part of local.base ? local.base.split('/') : []) dir = await dir.getDirectoryHandle(part);
      const fh = await dir.getFileHandle(name, { create: true }); stamp();
      const out = S.serialize(doc);
      const w = await fh.createWritable(); await w.write(out); await w.close();
      local.jsonHandle = fh; local.jsonName = name; local.jsonPath = joinPath(local.base, name); local.jsonMtime = (await fh.getFile()).lastModified; local.jsonRev = doc.revision; local.jsonText = out;
      dirty = false; render(); toast('Saved as ' + name);
    } else downloadJson(name);
  }
  function downloadJson(name) {
    stamp();
    const blob = new Blob([S.serialize(doc)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: name || local.jsonName || (S.slug(doc.title) + '.storyboard.json') });
    document.body.append(a); a.click(); a.remove();
    toast('Downloaded ' + a.download + (local.kind === 'files' ? '. Put it back in the project folder (replace the old one).' : ''), 4500);
  }
  async function reloadFromDisk(silent) {
    if (!local.jsonHandle) return toast('Nothing to reload: no file is open from disk');
    if (!silent && dirty && !(await confirmDiscard())) return;
    const sel = selected;
    if (local.kind === 'fsa' && local.root) {
      const entries = []; await walk(local.root, '', 0, entries); indexEntries(entries);
      const e = local.files.get(local.jsonPath); if (e && await loadJsonEntry(e)) { if (sel && findPage(sel)) select(sel); }
      return;
    }
    const f = await local.jsonHandle.getFile(); const txt = await f.text(); const d = safeJson(txt); if (d) { local.jsonMtime = f.lastModified; local.jsonRev = revOf(d); local.jsonText = txt; setDoc(d); if (sel && findPage(sel)) select(sel); toast('Reloaded'); }
  }
  // Watch for outside changes (Mirrage editing through Drive for desktop)
  async function checkExternal() {
    if (!doc || !local.jsonHandle || saving) return;
    try {
      const f = await local.jsonHandle.getFile();
      if (local.jsonMtime && f.lastModified !== local.jsonMtime) {
        const txt = await f.text();
        if (txt === local.jsonText) { local.jsonMtime = f.lastModified; return; } // touched, not changed
        if (!dirty) {
          const d = safeJson(txt); if (!d) return;
          const sel = selected; undoStack.push(JSON.stringify(doc)); local.jsonMtime = f.lastModified; local.jsonRev = revOf(d); local.jsonText = txt;
          doc = S.normalizeDoc(d); selected = sel && findPage(sel) ? sel : null; render();
          toast('Updated from disk' + (d.updatedBy ? ' (by ' + d.updatedBy + ')' : ''));
        } else { const d = safeJson(txt); $('#saveState').textContent = '⚠ Changed on disk' + (d && revOf(d) !== local.jsonRev ? ' (rev ' + revOf(d) + ')' : ''); }
      }
    } catch { /* file moved or permission gone */ }
  }
  setInterval(() => { if (!document.hidden) checkExternal(); }, 5000);

  // ---------- auto-link, import, export, print ----------
  function autoLinkDialog() {
    if (!hasFolder()) return ask('Open the project folder first', 'Auto-link matches numbered files in the opened folder (e.g. <code>shot 03.jpg</code>, <code>SB2_03_v2.mp4</code>) to pages.', [{ label: 'OK', value: 1 }]);
    const filter = el('input', { placeholder: 'only paths containing… (e.g. bp-sb2-clips)', style: { width: '100%' }, class: 'al-filter' });
    const cb = (on, cls) => { const c = el('input', { type: 'checkbox', class: cls }); c.checked = on; return c; };
    const cbI = cb(true, 'al-img'), cbV = cb(true, 'al-vid'), cbE = cb(true, 'al-empty'), cbN = cb(false, 'al-new');
    const by = el('select', { class: 'al-by' }, el('option', { value: 'code' }, 'page code (old page no.), else position'), el('option', { value: 'pos' }, 'position in the board'));
    const out = el('pre', { class: 'al-out', style: { whiteSpace: 'pre-wrap', fontSize: '12px', maxHeight: '30vh', overflow: 'auto', background: '#121218', padding: '8px', borderRadius: '8px' } });
    const plan = () => {
      const f = filter.value.trim().toLowerCase();
      const files = Array.from(local.files.values()).filter(e => !e.session && ((e.type === 'image' && cbI.checked) || (e.type === 'video' && cbV.checked)))
        .filter(e => !f || e.path.toLowerCase().includes(f)).filter(e => !local.base || e.path.startsWith(local.base + '/'));
      const best = new Map();
      for (const e of files) { const m = S.matchNumber(e.name); if (!m) continue; const k = e.type + ':' + m.num; const cur = best.get(k); if (!cur || m.ver > cur.ver || (m.ver === cur.ver && e.path < cur.e.path)) best.set(k, { e, ver: m.ver, num: m.num }); }
      const pages = activePages(); const changes = []; const used = new Set();
      pages.forEach((p, i) => {
        const num = by.value === 'code' && parseInt(p.code, 10) > 0 ? parseInt(p.code, 10) : i + 1;
        for (const t of ['image', 'video']) {
          const b = best.get(t + ':' + num); if (!b) continue; used.add(t + ':' + num);
          if (cbE.checked && p[t]) continue;
          const rel = relFromBase(b.e.path); if (p[t] && p[t].path === rel) continue;
          changes.push({ id: p.id, t, rel, name: b.e.name, n: i + 1 });
        }
      });
      const extra = cbN.checked ? Array.from(best.entries()).filter(([k]) => k.startsWith('image:') && !used.has(k)).map(([, b]) => b).sort((a, b) => a.num - b.num) : [];
      out.textContent = (changes.map(c => 'Page ' + c.n + ' ' + c.t + ' ← ' + c.rel).join('\n') + (extra.length ? '\n+ ' + extra.length + ' new page(s): ' + extra.map(b => b.e.name).join(', ') : '')) || 'No matches. Files need a number in their name, e.g. "shot 03.jpg" or "SB2_03_v2.mp4".';
      return { changes, extra };
    };
    filter.addEventListener('input', plan); [cbI, cbV, cbE, cbN, by].forEach(n => n.addEventListener('change', plan));
    modal(el('div', null, el('h2', null, '🔗 Auto-link media by number'),
      el('p', { class: 'muted' }, 'Matches the number in each file name to a page. The highest _v2/_v3 version wins.'),
      el('div', { class: 'fld' }, el('label', null, 'Folder filter'), filter),
      el('div', { class: 'fld' }, el('label', null, 'Match the number to'), by),
      el('div', { class: 'row', style: { flexWrap: 'wrap' } }, el('label', { class: 'chk' }, cbI, 'images'), el('label', { class: 'chk' }, cbV, 'videos'), el('label', { class: 'chk' }, cbE, 'only fill empty slots'), el('label', { class: 'chk' }, cbN, 'add pages for unmatched images')),
      el('h3', null, 'Preview'), out,
      el('div', { class: 'modal-actions' }, el('button', { onclick: closeModal }, 'Cancel'), el('button', { class: 'primary al-apply', onclick: () => {
        const { changes, extra } = plan(); closeModal();
        if (!changes.length && !extra.length) return toast('Nothing to link');
        mutate(() => {
          for (const c of changes) { const p = findPage(c.id).page; p[c.t] = mref(c.rel, c.name); bumpStatus(p, c.t); }
          const last = doc.scenes[doc.scenes.length - 1];
          for (const b of extra) last.pages.push(S.normPage({ image: mref(relFromBase(b.e.path), b.e.name), status: 'image', code: S.pad2(b.num) }));
        });
        toast('Linked ' + changes.length + ' file(s)' + (extra.length ? ', added ' + extra.length + ' page(s)' : ''));
      } }, 'Apply'))));
    plan();
  }
  async function importTextDialog() {
    const r = await promptModal('Import Mirrage storyboard text', [{ key: 'text', label: 'Paste the storyboard doc text (PAGE 01 · 0:37-0:39, Lyric:, Description:, IMAGE PROMPT:, CLIP PROMPT:)', multiline: true, rows: 14 }], 'Import');
    if (!r || !r.text.trim()) return;
    const scenes = S.parseMirrageText(r.text);
    const n = scenes.reduce((a, s) => a + s.pages.length, 0);
    if (!n) return toast('No "PAGE nn" blocks found');
    if (!doc) setDoc({ title: (r.text.match(/^#\s*(.+)$/m) || [0, 'Imported storyboard'])[1].replace(/\\/g, '').trim(), scenes: [] });
    mutate(d => { d.scenes = d.scenes.filter(s => s.pages.length).concat(scenes); for (const x of scenes.storylines || []) if (!d.storylines.some(y => y.id === x.id || y.name.toLowerCase() === x.name.toLowerCase())) d.storylines.push(x); else { const y = d.storylines.find(q => q.name.toLowerCase() === x.name.toLowerCase()); if (y && y.id !== x.id) for (const s of scenes) for (const p of s.pages) if (p.storyline === x.id) p.storyline = y.id; } });
    toast('Imported ' + n + ' pages in ' + scenes.length + ' scene(s)');
  }
  function downloadBlob(text, type, name) {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove();
  }
  function exportMd() { downloadBlob(S.toMarkdown(doc), 'text/markdown', S.slug(doc.title) + '.md'); }
  async function printBoard() {
    let withAlts = false;
    if (allPages().length !== activePages().length) { const r = await ask('Print', 'This board has inactive alternatives.', [{ label: 'Active only', value: 'a' }, { label: 'Include alternatives', value: 'all' }, { label: 'Cancel', value: null }]); if (!r) return; withAlts = r === 'all'; }
    const labels = S.pageLabels(doc);
    const pr = $('#print'); pr.innerHTML = '';
    pr.append(el('div', { class: 'pr-head' }, el('span', null, doc.title + (doc.project ? ' · ' + doc.project : '')), el('span', null, $('#runtime').textContent + ' · ' + new Date().toLocaleDateString())));
    let n = 0; const waits = [];
    for (const s of (withAlts ? doc : S.activeDoc(doc)).scenes) {
      pr.append(el('div', { class: 'pr-scene' }, s.title + (s.active === false ? ' — alternative ' + (s.altLabel || '') + ' (inactive)' : '')));
      const g = el('div', { class: 'pr-grid' });
      for (const p of s.pages) {
        n = labels.get(p.id) + (p.active === false && s.active !== false ? ' (alt ' + (p.altLabel || '') + ')' : ''); const im = el('div', { class: 'im' });
        const r = await resolveMedia(p.image).catch(() => null) || (p.video && p.video.driveId ? { src: driveThumb(p.video.driveId) } : null);
        if (r) { const img = el('img', { src: r.src }); waits.push(new Promise(ok => { img.onload = ok; img.onerror = () => { img.remove(); ok(); }; })); im.append(img); } else im.append(el('span', null, p.title || ''));
        g.append(el('div', { class: 'pr-card' }, im, el('div', { class: 'tx' },
          el('div', { class: 'h' }, n + (p.start ? ' · ' + [p.start, p.end].filter(Boolean).join('–') : '') + ' · ' + (Math.round(dur(p) * 10) / 10) + 's' + (p.camera ? ' · ' + p.camera : '')),
          lyr(p) ? el('div', { class: 'l' }, lyr(p)) : null, p.description ? el('div', null, p.description) : null)));
      }
      pr.append(g);
    }
    await Promise.race([Promise.all(waits), new Promise(r => setTimeout(r, 5000))]);
    window.print();
  }

  // ---------- settings / help ----------
  function settingsDialog() {
    const t = el('input', { value: doc.title, class: 'set-title' }), pj = el('input', { value: doc.project, placeholder: 'e.g. Rich by Friday' });
    const asp = el('select', null, ['16:9', '9:16', '4:3', '1:1', '2.39:1', '4:5'].map(a => el('option', { value: a }, a))); asp.value = doc.aspect;
    const dd = el('input', { type: 'number', min: '0.5', step: '0.5', value: doc.defaultDuration });
    const fid = el('input', { value: doc.driveFolderId, placeholder: 'Drive folder link or ID (optional)' });
    const nm = el('input', { value: prefs.name }); const au = el('input', { type: 'checkbox' }); au.checked = prefs.autosave;
    const notes = el('textarea', { rows: 3 }); notes.value = doc.notes;
    const audioPath = el('input', { value: doc.audio ? doc.audio.path : '', placeholder: 'e.g. audio/Bleeding Page.mp3', class: 'set-audio' });
    const audioOff = el('input', { type: 'number', step: '0.1', value: doc.audioOffset || 0 });
    const lyricsTa = el('textarea', { rows: 6, class: 'set-lyrics', placeholder: '0:37 First line of the song\n0:41 Next line…' });
    lyricsTa.value = doc.songLyrics.map(l => S.fmtTime(l.t, true) + ' ' + l.text).join('\n');
    const fps = el('input', { type: 'number', step: '0.001', value: doc.fps || '', placeholder: '24', class: 'set-fps' });
    const box = el('div', null, el('h2', null, '⚙ Project settings'),
      el('div', { class: 'row' }, el('div', { class: 'fld' }, el('label', null, 'Title'), t), el('div', { class: 'fld' }, el('label', null, 'Project / album'), pj)),
      el('div', { class: 'row' }, el('div', { class: 'fld' }, el('label', null, 'Aspect ratio'), asp), el('div', { class: 'fld' }, el('label', null, 'Default page duration (s)'), dd)),
      el('div', { class: 'fld' }, el('label', null, 'Drive folder (for reference)'), fid),
      el('div', { class: 'row' }, el('div', { class: 'fld', style: { flex: 3 } }, el('label', null, 'Song audio (path in the project folder), plays in ▶ Play'), audioPath,
        hasFolder() ? el('button', { style: { marginTop: '4px', fontSize: '12px' }, onclick: () => { pickFromFolder(null, 'audio', (rel) => { audioPath.value = rel; modal(box); }); } }, 'Pick from folder…') : null),
        el('div', { class: 'fld' }, el('label', null, 'Song time at page 1 (s)'), audioOff)),
      el('div', { class: 'fld' }, el('label', null, 'Characters'), el('button', { class: 'set-cast', onclick: () => { closeModal(); castManager(); } }, '👥 Open the cast manager (' + doc.characters.length + ')')),
      el('div', { class: 'fld' }, el('label', null, 'Song lyrics with times (one line each: m:ss text) — fills page lyrics that are empty'), lyricsTa),
      el('div', { class: 'fld' }, el('label', null, 'Frame rate for EDL export'), fps),
      el('div', { class: 'fld' }, el('label', null, 'Storyboard notes'), notes),
      el('div', { class: 'row' }, el('div', { class: 'fld' }, el('label', null, 'Your name (comments and "updatedBy")'), nm), el('div', { class: 'fld' }, el('label', null, 'Autosave to the file'), el('label', { class: 'chk' }, au, 'save automatically while editing'))),
      el('div', { class: 'modal-actions' }, el('button', { onclick: closeModal }, 'Cancel'), el('button', { class: 'primary set-save', onclick: () => {
        prefs.name = nm.value.trim() || 'Lucas'; prefs.autosave = au.checked; savePrefs();
        mutate(d => {
          d.title = t.value.trim() || 'Untitled storyboard'; d.project = pj.value.trim(); d.aspect = asp.value; d.defaultDuration = parseFloat(dd.value) > 0 ? parseFloat(dd.value) : 3;
          d.driveFolderId = S.parseDriveId(fid.value) || fid.value.trim(); d.notes = notes.value;
          const ap = normPath(audioPath.value.trim());
          d.audio = ap ? Object.assign({}, d.audio && d.audio.path === ap ? d.audio : { driveId: '' }, { path: ap, url: '', name: ap.split('/').pop() }) : null; d.audioOffset = parseFloat(audioOff.value) || 0;
          d.songLyrics = lyricsTa.value.split('\n').map(l => { const m = l.trim().match(/^\[?(\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?)\]?\s+(.+)$/); return m ? { t: S.parseTime(m[1]), text: m[2].trim() } : null; }).filter(l => l && l.t !== null).sort((x, y) => x.t - y.t);
          d.fps = parseFloat(fps.value) > 0 ? parseFloat(fps.value) : null;
        });
        closeModal();
      } }, 'Save')));
    modal(box);
  }
  function helpDialog() {
    modal(el('div', null, el('div', { html: `<h2>❓ How it works <small class="muted">Storyboard Studio ${APP_VERSION}</small></h2>
<p><b>The storyboard is one plain file</b> (<code>storyboard.json</code> or <code>Name.storyboard.json</code>) in the Drive project folder. Mirrage reads and edits that file; you edit it here. Pages point to images and clips by <b>path inside the folder</b> and by <b>Drive file ID</b>.</p>
<ul>
<li><b>Reorder:</b> drag pages (also into another scene); drag scenes by ⠿ or in the left list. The ↑/↓ buttons do the same.</li>
<li><b>Replace an image or clip:</b> drop a file on a page, or select the page and use File…, From folder…, or Drive link / path….</li>
<li><b>▶ Play</b> runs the animatic: pages in order with their durations; local clips play inline; the song plays if you set it in ⚙ settings.</li>
<li><b>Open project folder</b> (Chrome or Edge): pick the folder on your Mac (Google Drive for desktop, or a downloaded copy). Changes save straight into the file, and when Mirrage changes it the board updates by itself.</li>
<li><b>Safari / iPhone:</b> folders open read-only, so Save downloads the file.</li>
<li><b>Double-click a page</b> for the breakout drawer: Page · Prompts (image/video/negative + tool + copy) · Cast (looks, canon, prompt block) · Takes (compare, pick) · Log.</li>
<li><b>Speed</b> 0.4 = slow motion, negative = reverse; <b>source in/out</b> trims the clip; <b>cuts</b> make flicker bursts. ▶ Play previews them.</li>
<li><b>Role</b> (insert / flash-forward / flashback) is shown on cards; ⚠ in the header lists song-time gaps between linear pages; ⏱ means the video prompt length differs from the page.</li>
<li><b>☰ Cast manager</b>: characters, locked canon, reference sets and looks. <b>☰ Export</b> CSV / EDL for DaVinci Resolve.</li>
<li>Every save raises <code>revision</code>; if the file changed since you opened it, you are asked before anything is overwritten.</li>
<li><b>Edit tab with the song (v4.3):</b> ▶ (or P) plays the edit in sync with the song: the song is the clock, the monitor shows the clip, still or black (song gap). Click the ruler, the song lane or a block to jump; drag to scrub. 🎵 loads the song (or drop an audio file on the song lane). Clip sound starts muted (🔇 song only); switch it on and use M / S per lane or per selected block.</li><li><b>Clips not playing?</b> If the top bar shows 📄 (only the file is open), use “Open its folder”: the app needs the folder to reach the clips.</li><li><b>DaVinci Resolve (v4.2):</b> ☰ → 🎞 DaVinci Resolve timelines exports Edit, each storyline, Board, each character and Extras as separate timelines (video clips only). In Resolve: File › Import › Timeline…, select all the .otio files. See HOW TO IMPORT.txt in the zip.</li><li><b>Video previews (v4.1):</b> with the project folder open, clips play in the big preview and on the cards (hover, or 🎞 clips: loop). Online with Drive links, press <b>▶ Play here</b> (or V) in the big preview to play the clip with Google's Drive player: it works when this browser is signed in to Google with access to the file, or when the file is shared “Anyone with the link”. Optional: run <code>make-previews.command</code> once for small, smooth preview clips (_previews folders).</li>
<li><b>Online without the folder:</b> images show as Drive thumbnails if you're signed in to Google in this browser.</li>
</ul>
<p>Shortcuts: <code>Ctrl/Cmd+Z</code> undo · <code>Ctrl/Cmd+Shift+Z</code> redo · <code>Ctrl/Cmd+S</code> save · <code>Space</code> big preview of the selected page or scene (Space / Esc / click outside closes; ←/→ pages, ↑/↓ scenes, Enter opens the drawer, V plays a Drive clip here; also the 👁 button on a card, swipe on touch) · <code>P</code> play (Space plays/pauses only inside Play mode) · <code>N</code> new page after the selected one · <code>←/→</code> previous/next page · paste an image or Drive link to put it on the selected page.</p>` }),
      el('div', { class: 'modal-actions' }, el('button', { class: 'primary', onclick: closeModal }, 'OK'))));
  }

  // ---------- player (animatic) ----------
  // Each page becomes a list of segments: its cuts (looped to fill the page) or one segment with the page video/image.
  const pl = { seq: [], items: [], durs: [], editMode: false, sourceOff: 0, i: 0, t0: 0, elapsed: 0, playing: false, raf: 0, total: 0, starts: [], token: 0, segs: [], seg: -1, lastSeek: 0 };
  async function play(fromId, opts) {
    if (!doc) return;
    if (ep.playing) epPause();
    opts = opts || {};
    const prog = S.editProgram(doc, evProgOpts());
    const useEdit = (S.hasEditBlocks(doc) || view === 'edit') && prog.items.some(it => it.block);
    let initOff = 0;
    if (useEdit) {
      pl.editMode = true;
      const items = prog.items.slice();
      if (items.length && items[0].from > 0.001) items.unshift({ from: 0, to: items[0].from, block: null });
      pl.items = items;
      pl.seq = items.map(it => it.block ? it.block.page : null);
      pl.starts = items.map(it => it.from);
      pl.durs = items.map(it => Math.max(0.01, it.to - it.from));
      pl.total = Math.max(0.01, prog.end);
      let idx = 0;
      const startAt = opts.at !== undefined && isFinite(opts.at) ? opts.at : (view === 'edit' && !fromId && ep.t > 0 ? ep.t : null);
      if (startAt !== null) {
        const at = Math.max(0, Math.min(pl.total, startAt));
        idx = items.findIndex(it => at >= it.from && at < it.to);
        if (idx < 0) idx = items.length - 1;
        initOff = Math.max(0, at - items[idx].from);
      } else if (fromId) {
        idx = selEid ? items.findIndex(it => it.block && it.block.eid === selEid) : -1;
        if (idx < 0) idx = items.findIndex(it => it.block && it.block.page.id === fromId);
        if (idx < 0) idx = 0;
      }
      pl.i = Math.max(0, idx);
    } else {
      pl.editMode = false; pl.items = [];
      pl.seq = activePages().filter(p => p.status !== 'cut' && !p.pool);
      if (!pl.seq.length) return toast('No pages to play');
      pl.starts = []; pl.durs = []; let t = 0;
      for (const p of pl.seq) { const d = dur(p); pl.starts.push(t); pl.durs.push(d); t += d; }
      pl.total = t;
      pl.i = Math.max(0, fromId ? pl.seq.findIndex(p => p.id === fromId) : 0);
    }
    $('#player').hidden = false;
    const ticks = $('#plTicks'); ticks.innerHTML = ''; pl.starts.forEach(s => ticks.append(el('span', { style: { left: (s / pl.total * 100) + '%' } })));
    const a = $('#plAudio');
    let ar = doc.audio ? await resolveMedia(doc.audio).catch(() => null) : null;
    if (!(ar && ar.playable) && ep.song && ep.song.src) ar = { playable: true, src: ep.song.src };
    a.removeAttribute('src'); if (ar && ar.playable) a.src = ar.src;
    $('#plSong').parentElement.style.display = ar && ar.playable ? '' : 'none';
    $('#plSync').parentElement.style.display = ar && ar.playable ? '' : 'none';
    try { if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen(); } catch { /* not allowed */ }
    pl.elapsed = initOff; await showStep(pl.i, initOff); resume();
  }
  function songOn() { return !!$('#plAudio').getAttribute('src') && $('#plSong').checked; }
  /** Segments to show for a page (one per cut, else one). Each carries `stills`, an ordered fallback list of image URLs
   *  (v3.4: same resolver as the cards), and `driveVideo` when the clip only exists on Drive. */
  async function buildSegments(p, w = 1600) {
    const d = dur(p); const pageSpeed = S.speedOf(p);
    const clip = pageClip(p);
    const raw = p.cuts && p.cuts.length
      ? p.cuts.map(c => ({ media: c.media, dur: c.duration || d / p.cuts.length, speed: c.speed || pageSpeed, isCut: true }))
      : [{ media: clip || p.image, dur: d, speed: pageSpeed, isCut: false }];
    const plan = await visualPlan(p, w);
    const segs = [];
    for (const sg of raw) {
      const m = sg.media; const r = await resolveMedia(m).catch(() => null);
      const vid = isVidMedia(m) || (!!m && m === clip && !sg.isCut);
      const proxy = vid ? await proxyUrl(m) : null; // v4.1: small preview clip next to the clip (_previews/)
      let kind = 'blank', stills = [];
      if (sg.isCut) {
        if (r && r.playable && vid) kind = 'video';
        stills = await mediaStills(m, w);              // the cut's own still / its Drive thumbnail first
        if (vid && m.driveId && !stills.length) stills.push(driveThumb(m.driveId, w));
        plan.stills.concat(plan.vstills).forEach(u => { if (!stills.includes(u)) stills.push(u); });
      } else {
        if (r && r.playable && vid) kind = 'video';
        stills = plan.stills.concat(plan.vstills.filter(u => !plan.stills.includes(u)));
        if (!vid && r && r.playable && !stills.includes(r.src)) stills.unshift(r.src);
      }
      if (kind !== 'video' && proxy) kind = 'video';
      if (kind !== 'video' && (stills.length || r)) kind = 'image';
      const driveVideo = vid && m && m.driveId ? m.driveId : ''; // offered whenever the clip is not playing here
      const srcs = kind === 'video' ? [r && r.playable ? r.src : null, proxy].filter((u, i, a) => u && a.indexOf(u) === i) : [];
      segs.push(Object.assign({}, sg, { r, kind, stills, driveVideo, srcs }));
    }
    return segs;
  }
  /** v3.4: load the first still that works; then the card's own picture; then give up (onFail).
   *  v4.1: URLs are probed off-screen (the visible picture only changes when the next one is ready, so it never goes
   *  black in between), known-bad URLs are skipped, and an <img> already showing one of the candidates is left alone. */
  function loadStill(img, sg, p, onFail, onShow) {
    const all = (sg.stills || []).slice(); const cv = cardVisual(p.id); if (cv && !all.includes(cv)) all.push(cv);
    const token = img._tok = Math.random(); const done = () => { if (onShow) onShow(img); };
    const list = usable(all); let k = 0; const cur = img.getAttribute('src');
    if (cur && list[0] === cur && img.complete && img.naturalWidth > 0) { img.hidden = false; return done(); }
    if (list[0] && ep.imgCache && ep.imgCache.has(list[0])) { img.onerror = null; if (cur !== list[0]) img.src = list[0]; img.hidden = false; return done(); }
    const next = () => {
      if (img._tok !== token) return;
      if (k >= list.length) { img.hidden = true; img.removeAttribute('src'); return onFail(); }
      const u = list[k++];
      probeImg(u).then(ok => {
        if (img._tok !== token) return; if (!ok) return next();
        img.onerror = null; if (img.getAttribute('src') !== u) img.src = u; img.hidden = false; done();
      });
    };
    next();
  }
  // ---------- v5.4: Before/After take wipe ----------
  const wp = { on: false, pos: 50, a: -1, b: -1, pageId: null, token: 0 };
  const videoTakes = (p) => ((p && p.takes) || []).map((t, i) => ({ t, i })).filter(x => S.isVideoMedia(x.t));
  const takeName = (x) => x ? ((x.t.tool ? S.toolLabel(x.t.tool) : '') || x.t.version || x.t.name || ('Take ' + (x.i + 1))) : '';
  const takeOpt = (x) => 'T' + (x.i + 1) + ' · ' + (x.t.version || x.t.name || x.t.path || '') + (x.t.tool ? ' · ' + S.toolLabel(x.t.tool) : '');
  function wipeUpdate(p) {
    const vt = videoTakes(p); const btn = $('#plWipeBtn');
    btn.hidden = vt.length < 2;
    if (vt.length < 2) { if (wp.on) wipeExit(); wp.pageId = p ? p.id : null; return; }
    if (wp.pageId !== p.id) {
      wp.pageId = p.id; const pk = vt.find(x => x.t.pick) || vt[vt.length - 1]; wp.b = pk.i;
      const k = vt.indexOf(pk); wp.a = (k > 0 ? vt[k - 1] : vt[1]).i;
      const fill = (sel, v) => { sel.innerHTML = ''; vt.forEach(x => sel.append(el('option', { value: String(x.i) }, takeOpt(x)))); sel.value = String(v); };
      fill($('#plWipeSelA'), wp.a); fill($('#plWipeSelB'), wp.b);
    }
    if (wp.on) wipeLoad();
  }
  async function wipeLoad() {
    const p = pl.seq[pl.i]; if (!p) return; const tok = ++wp.token;
    const side = async (idx, vid, lab, pre) => {
      const t = p.takes[idx]; if (!t) return; const segs = await epSegsFor(p, S.takeKey(t, idx)); if (tok !== wp.token) return;
      const sg = segs && segs[0]; const src = sg && sg.kind === 'video' ? usable(sg.srcs || [])[0] : null;
      if (src && vid.getAttribute('src') !== src) vid.src = src; if (!src) vid.removeAttribute('src');
      $(lab).textContent = pre + ': ' + takeName({ t, i: idx });
    };
    await Promise.all([side(wp.a, $('#plWipeA'), '#plWipeLA', 'Before'), side(wp.b, $('#plWipeB'), '#plWipeLB', 'After')]);
    wipeSync(true);
  }
  function wipePos(v) { wp.pos = Math.max(0, Math.min(100, v)); $('#plWipeA').style.clipPath = 'inset(0 ' + (100 - wp.pos) + '% 0 0)'; $('#plWipeDiv').style.left = wp.pos + '%'; }
  function wipeSync(force) {
    if (!wp.on) return; const v = $('#plVid');
    const t = (!v.hidden && v.readyState >= 1) ? v.currentTime : (pl.sourceOff || 0) + pl.elapsed;
    for (const w of [$('#plWipeA'), $('#plWipeB')]) {
      if (w.readyState >= 1) { const tt = isFinite(w.duration) ? Math.min(t, Math.max(0, w.duration - 0.05)) : t; if (force || (!w.seeking && Math.abs(w.currentTime - tt) > 0.25)) { try { w.currentTime = tt; } catch { } } }
      if (pl.playing && w.paused && !w.ended) w.play().catch(() => {}); else if (!pl.playing && !w.paused) w.pause();
    }
  }
  function wipeEnter() { const p = pl.seq[pl.i]; if (videoTakes(p).length < 2) return; wp.on = true; $('#plWipe').hidden = false; $('#plWipeSel').hidden = false; $('#plWipeBtn').classList.add('on'); wipePos(wp.pos); wipeLoad(); }
  function wipeExit() { wp.on = false; wp.token++; $('#plWipe').hidden = true; $('#plWipeSel').hidden = true; $('#plWipeBtn').classList.remove('on'); for (const w of [$('#plWipeA'), $('#plWipeB')]) { w.pause(); w.removeAttribute('src'); w.load(); } }
  $('#plWipeBtn').onclick = () => (wp.on ? wipeExit() : wipeEnter());
  $('#plWipeSelA').onchange = () => { wp.a = +$('#plWipeSelA').value; wipeLoad(); };
  $('#plWipeSelB').onchange = () => { wp.b = +$('#plWipeSelB').value; wipeLoad(); };
  $('#plWipeDiv').addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation(); const st = $('#plWipe').getBoundingClientRect();
    const mv = (ev) => wipePos((ev.clientX - st.left) / st.width * 100);
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); mv(e);
  });
  $('#plVid').addEventListener('seeked', () => wipeSync(true));
  async function showStep(i, offset) {
    pl.i = i; pl.elapsed = offset || 0; pl.seg = -1;
    const it = pl.editMode ? pl.items[i] : null;
    const b = it ? it.block : null;
    const p = pl.seq[i];
    wipeUpdate(p);
    pl.sourceOff = b ? (b.sourceIn || 0) + Math.max(0, it.from - b.start) : 0;
    const stage = $('#player .stage');
    if (!p) {
      $('#plInfo').textContent = it ? ('Gap · ' + S.fmtTime(it.from, true) + ' – ' + S.fmtTime(it.to, true)) : 'Gap';
      $('#plFx').hidden = true; $('#plCaption').textContent = '';
      stage.classList.remove('fx-flicker', 'fx-strobe');
      $('#plImg').hidden = true; $('#plVid').hidden = true; $('#plVid').pause(); $('#plBlank').textContent = '';
      pl.segs = []; plDrawCaptions(); syncAudio(true); return;
    }
    const sp = (b && b.speed !== null && b.speed !== undefined) ? b.speed : S.speedOf(p);
    const fx = [p.role && p.role !== 'linear' ? S.ROLES.find(r => r.id === p.role).label : '', sp !== 1 ? (sp < 0 ? '◀◀ reverse ' + Math.abs(sp) + '× (simulated)' : Math.round(sp * 100) + '% speed') : '', p.retime ? S.RETIMES.find(r => r.id === p.retime).label + ' (not simulated)' : '', p.effect ? 'effect: ' + p.effect : '', p.cuts.length ? p.cuts.length + ' cuts' : ''].filter(Boolean).join(' · ');
    const trBadge = b && (b.track || 1) > 1 ? ' · V' + b.track : '';
    $('#plInfo').textContent = 'Page ' + pageNumber(p.id) + ' / ' + activePages().length + (p.title ? ' · ' + p.title : '') + trBadge + (!pl.editMode && p.start ? ' · ' + p.start : '');
    $('#plFx').textContent = fx; $('#plFx').hidden = !fx;
    $('#plCaption').textContent = $('#plCaptions').checked ? lyr(p) : '';
    plDrawCaptions();
    stage.classList.toggle('fx-flicker', /flicker/i.test(p.effect)); stage.classList.toggle('fx-strobe', /strobe/i.test(p.effect));
    const token = pl.token = Math.random();
    const segs = await buildSegments(b ? S.resolveBlockPage(p, b) : p);
    if (token !== pl.token) return;
    if (b && b.speed !== null && b.speed !== undefined) segs.forEach(sg => { sg.speed = b.speed; });
    pl.segs = segs;
    renderSegment(true);
    syncAudio(true);
  }
  /** Which segment is on screen at the current page time, and how far into it. */
  function segAt(t) {
    const total = pl.segs.reduce((a, s) => a + s.dur, 0) || 1;
    let x = pl.segs.length > 1 ? t % total : t; let k = 0;
    while (k < pl.segs.length - 1 && x >= pl.segs[k].dur) { x -= pl.segs[k].dur; k++; }
    return { k, x };
  }
  function videoTimeFor(sg, x, v) {
    const m = sg.media || {}; const full = isFinite(v.duration) ? v.duration : Infinity;
    const a = m.in !== undefined ? m.in : 0; const b = m.out !== undefined ? Math.min(m.out, full) : full;
    if (sg.speed < 0) return Math.max(a, (isFinite(b) ? b : a + sg.dur * Math.abs(sg.speed)) - x * Math.abs(sg.speed));
    return Math.min(isFinite(b) ? b : Infinity, a + x * sg.speed);
  }
  function renderSegment(force) {
    if (!pl.segs.length) return;
    const p = pl.seq[pl.i]; if (!p) return; const { k, x } = segAt(pl.elapsed + (pl.sourceOff || 0)); const sg = pl.segs[k];
    const img = $('#plImg'), vid = $('#plVid'), blank = $('#plBlank');
    if (force || k !== pl.seg) {
      pl.seg = k;
      vid.hidden = true; blank.textContent = ''; vid.pause(); if (sg.kind === 'video') img.hidden = true; // v4.1: a still stays up until the next one is ready
      if (sg.kind === 'video') {
        if (vid.getAttribute('src') !== sg.srcs[0]) vid.src = sg.srcs[0];
        vid.onerror = () => { if (pl.segs[pl.seg] !== sg) return; vid.hidden = true; img.hidden = false; loadStill(img, sg, p, () => { blank.textContent = (p.title ? p.title + ' — ' : '') + (p.description || ''); }); };
        vid.muted = songOn() || !pl.playing; vid.hidden = false;
        const rate = Math.min(16, Math.max(0.0625, Math.abs(sg.speed)));
        vid.playbackRate = rate; vid.defaultPlaybackRate = rate;
        const seek = () => { try { vid.currentTime = videoTimeFor(sg, x, vid); } catch { } if (pl.playing && sg.speed > 0) vid.play().catch(() => { vid.muted = true; vid.play().catch(() => {}); }); };
        if (vid.readyState >= 1) seek(); else vid.addEventListener('loadedmetadata', seek, { once: true });
      } else if (sg.kind === 'image') {
        img.classList.remove('kb'); void img.offsetWidth; img.style.setProperty('--kbdur', sg.dur + 's');
        loadStill(img, sg, p, () => { blank.textContent = (p.title ? p.title + ' — ' : '') + (p.description || '(image not available here)'); }); if (!sg.isCut) img.classList.add('kb'); img.style.animationPlayState = pl.playing ? 'running' : 'paused';
      } else { img.hidden = true; blank.textContent = (p.title ? p.title + ' — ' : '') + (p.description || '(no image yet)'); }
      return;
    }
    if (sg.kind === 'video' && vid.readyState >= 1) {
      const want = videoTimeFor(sg, x, vid);
      if (sg.speed < 0) { // reverse: browsers cannot play backwards, so step the frame by seeking
        if (!vid.paused) vid.pause();
        if (!vid.seeking && performance.now() - pl.lastSeek > 40) { pl.lastSeek = performance.now(); try { vid.currentTime = want; } catch { } }
      } else {
        const m = sg.media || {};
        if (m.out !== undefined && vid.currentTime >= m.out - 0.02) { if (!vid.paused) vid.pause(); } // hold the out frame
        else if (Math.abs(vid.currentTime - want) > 0.3 && !vid.seeking) { try { vid.currentTime = want; } catch { } }
        else if (vid.paused && pl.playing && !vid.ended) vid.play().catch(() => {});
      }
    }
  }
  function syncAudio(seek) {
    const a = $('#plAudio'); if (!a.getAttribute('src')) return;
    if (!songOn() || !pl.playing) { a.pause(); return; }
    const p = pl.seq[pl.i];
    const st = !pl.editMode && p && $('#plSync').checked ? S.parseTime(p.start) : null;
    const want = pl.editMode ? (pl.starts[pl.i] + pl.elapsed) : ((st !== null ? st : (doc.audioOffset || 0) + pl.starts[pl.i]) + pl.elapsed);
    if (seek || Math.abs(a.currentTime - want) > 0.35) { try { a.currentTime = want; } catch { } }
    if (a.paused) a.play().catch(() => {});
  }
  function tick(now) {
    if (!pl.playing) return;
    const stepD = pl.durs[pl.i] || (pl.seq[pl.i] ? dur(pl.seq[pl.i]) : 0.1);
    pl.elapsed = (now - pl.t0) / 1000;
    if (pl.elapsed >= stepD) {
      if (pl.i + 1 >= pl.seq.length) { pl.elapsed = stepD; updateBar(); pause(); $('#plInfo').textContent += ' · end'; return; }
      pl.t0 = now; showStep(pl.i + 1, 0);
    } else { renderSegment(false); if (!$('#plSync').checked || pl.editMode) syncAudio(false); wipeSync(false); }
    updateBar(); plDrawCaptions(); pl.raf = requestAnimationFrame(tick);
  }
  function updateBar() {
    const stepD = pl.durs[pl.i] || (pl.seq[pl.i] ? dur(pl.seq[pl.i]) : 0);
    const t = (pl.starts[pl.i] || 0) + Math.min(pl.elapsed, stepD);
    $('#plFill').style.width = (t / pl.total * 100) + '%';
    $('#plTime').textContent = S.fmtTime(t) + ' / ' + S.fmtTime(pl.total);
  }
  function resume() {
    pl.playing = true; pl.t0 = performance.now() - pl.elapsed * 1000; $('#plToggle').textContent = '⏸';
    const v = $('#plVid'); const sg = pl.segs[pl.seg];
    if (!v.hidden && sg && sg.speed > 0) { v.muted = songOn(); v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); }
    $('#plImg').style.animationPlayState = 'running';
    syncAudio(true); plDrawCaptions(); wipeSync(true); cancelAnimationFrame(pl.raf); pl.raf = requestAnimationFrame(tick);
  }
  function pause() {
    pl.playing = false; $('#plToggle').textContent = '▶'; cancelAnimationFrame(pl.raf);
    $('#plVid').pause(); $('#plAudio').pause(); $('#plImg').style.animationPlayState = 'paused'; plDrawCaptions(); wipeSync(true);
  }
  function stepTo(i) { i = Math.max(0, Math.min(pl.seq.length - 1, i)); pl.t0 = performance.now(); showStep(i, 0); updateBar(); }
  function plRewind() {
    if (!pl.seq || !pl.seq.length) return;
    pl.t0 = performance.now(); pl.elapsed = 0;
    const a = $('#plAudio'); if (a && a.getAttribute('src')) { try { a.currentTime = 0; } catch { } }
    showStep(0, 0); updateBar(); plDrawCaptions();
  }
  function closePlayer() {
    pause(); if (wp.on) wipeExit(); wp.pageId = null; $('#player').hidden = true; drawStageCaptions($('#plCapCv'), 0, false); $('#plVid').removeAttribute('src'); $('#plVid').load();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    const cur = pl.seq[pl.i]; if (cur) select(cur.id);
  }
  $('#plRew').onclick = plRewind;
  $('#plToggle').onclick = () => (pl.playing ? pause() : resume());
  $('#plPrev').onclick = () => stepTo(pl.i - 1);
  $('#plNext').onclick = () => stepTo(pl.i + 1);
  $('#plClose').onclick = closePlayer;
  $('#plCaptions').onchange = () => { $('#plCaption').textContent = $('#plCaptions').checked && pl.seq[pl.i] ? lyr(pl.seq[pl.i]) : ''; plDrawCaptions(); };
  $('#plSong').onchange = () => { $('#plVid').muted = songOn(); syncAudio(true); };
  $('#plSync').onchange = () => syncAudio(true);
  $('#plProgress').addEventListener('click', (e) => {
    const r = e.currentTarget.getBoundingClientRect(); const t = (e.clientX - r.left) / r.width * pl.total;
    let i = pl.starts.findIndex((s, k) => t >= s && (k === pl.starts.length - 1 || t < pl.starts[k + 1]));
    if (i < 0) i = 0; const off = t - pl.starts[i]; pl.t0 = performance.now() - off * 1000; showStep(i, off); updateBar(); plDrawCaptions();
  });


  // ---------- v3.3: Quick Look style big preview (Space) ----------
  let selScene = null;
  function selectScene(id) {
    selScene = id; $$('.scene.sel-scene').forEach(n => n.classList.remove('sel-scene'));
    if (id) { selected = null; $$('.card.sel').forEach(c => c.classList.remove('sel')); renderEditor(); const n = document.getElementById('scene-' + id); if (n) n.classList.add('sel-scene'); }
  }
  const ql = { story: null, open: false, id: null, segs: [], seg: -1, t0: 0, raf: 0, token: 0, lastSeek: 0, segTok: 0, embedId: '', embedOn: false, embedT: 0 };
  /** Page to preview: the selected page, else the first active page of the selected scene/slot (or of the whole board). */
  function qlTarget() {
    if (selected && findPage(selected)) return selected;
    const ad = S.activeDoc(doc);
    if (selScene) { let sc = ad.scenes.find(x => x.id === selScene); if (!sc) { const s0 = sceneOf(selScene); sc = s0 && s0.slot ? ad.scenes.find(x => x.slot === s0.slot) : null; } if (sc && sc.pages.length) return sc.pages[0].id; }
    return null;
  }
  async function qlOpen(id) {
    if (!doc || !id) return; const f = findPage(id); if (!f) return;
    ql.story = view === 'story' && storyTab && doc.storylines.length && S.storyPages(doc, storyTab).some(x => x.id === id) ? storyTab : null; // v4.4: opened from the Story tab, so arrows follow that storyline
    ql.open = true; $('#qlook').hidden = false; document.body.classList.add('ql-on');
    await qlShow(id);
  }
  async function qlShow(id) {
    const f = findPage(id); if (!f) return; const p = f.page; ql.id = id;
    if (selected !== id) select(id);
    const c = document.querySelector('.card[data-id="' + CSS.escape(id) + '"]'); if (c) c.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const seq = qlSeq(); let i = seq.findIndex(x => x.id === id); if (i < 0 && !ql.story) { i = seq.findIndex(x => x.id === p.altOf); }
    const pos = ql.story ? ' · ' + S.storylineById(doc, ql.story).name + ' story ' + (i >= 0 ? (i + 1) + ' / ' + seq.length : '') : '';
    const role = p.role && p.role !== 'linear' ? S.ROLES.find(r => r.id === p.role).label : 'linear';
    const st = (S.STATUSES.find(x => x.id === p.status) || { label: p.status }).label; const sp = S.speedOf(p);
    $('#qlHead').textContent = 'Page ' + pageNumber(id) + (i >= 0 ? ' / ' + (ql.story ? activePages().length : seq.length) : ' (inactive alternative)') + pos + (p.code ? ' · code ' + p.code : '') + ' · ' + (Math.round(dur(p) * 100) / 100) + ' s' + (p.start ? ' · ♪ ' + [p.start, p.end].filter(Boolean).join('–') : '') + ' · ' + role + ' · ' + st + (sp !== 1 ? ' · ' + (sp < 0 ? '◀ ' : '') + Math.round(Math.abs(sp) * 100) + '%' : '') + (p.cuts.length ? ' · ' + p.cuts.length + ' cuts' : '') + ' · ' + f.scene.title;
    $('#qlTitle').textContent = p.title || '';
    $('#qlLyr').textContent = lyr(p) || '';
    $('#qlDesc').textContent = p.description || ''; $('#qlook .ql-cap').classList.remove('open'); $('#qlMore').textContent = 'more ▾'; $('#qlMore').hidden = !(p.description || lyr(p) || p.title);
    $('#qlPrev').disabled = i <= 0; $('#qlNext').disabled = i < 0 || i >= seq.length - 1;
    const token = ql.token = Math.random(); cancelAnimationFrame(ql.raf);
    const segs = await buildSegments(p); if (token !== ql.token || !ql.open) return;
    ql.segs = segs; ql.seg = -1; ql.t0 = performance.now(); ql.embedId = embedIdFor(p, segs); qlFrameOff();
    qlRender(true); ql.raf = requestAnimationFrame(qlTick);
    if (ql.embedId && prefs.driveEmbed) { clearTimeout(ql.embedT); ql.embedT = setTimeout(() => { if (token === ql.token && ql.open) qlFrameOn(); }, 450); } // dwell: arrowing through pages does not load a player per page
  }
  function qlSegAt(t, p) {
    const total = ql.segs.reduce((a, s) => a + s.dur, 0) || 1; let x = ql.segs.length > 1 ? t % total : t; let k = 0; // cuts loop within the page, like Play
    while (k < ql.segs.length - 1 && x >= ql.segs[k].dur) { x -= ql.segs[k].dur; k++; }
    return { k, x };
  }
  /** v4.1: the Drive clip the "Play here" player shows for a page: only when nothing plays locally. */
  function embedIdFor(p, segs) {
    if (segs.some(sg => sg.kind === 'video')) return '';
    const c = pageClip(p); if (c && c.driveId && isVidMediaOrClip(c, p)) return c.driveId;
    const sg = segs.find(x => x.driveVideo); return sg ? sg.driveVideo : '';
  }
  const isVidMediaOrClip = (m, p) => isVidMedia(m) || m === pageClip(p);
  /** v4.1: Google's own Drive player (iframe) on top of the still. Works for clips this browser may open
   *  (signed in to Google with access, or shared "Anyone with the link"). Keys stay with the preview (see focus guard). */
  function qlFrameOn() {
    if (!ql.embedId) return; const f = $('#qlFrame'); const src = drivePreview(ql.embedId);
    if (f.getAttribute('src') !== src) { f.classList.remove('ready'); f.onload = () => f.classList.add('ready'); f.src = src; }
    f.hidden = false; ql.embedOn = true; $('#qlEmbed').textContent = '🖼 Picture'; $('#qlEmbed').title = 'Back to the still (V)'; $('#qlook').classList.add('ql-embed');
  }
  function qlFrameOff() {
    clearTimeout(ql.embedT); const f = $('#qlFrame'); if (!f.hidden || f.getAttribute('src')) { f.hidden = true; f.removeAttribute('src'); f.classList.remove('ready'); }
    ql.embedOn = false; $('#qlook').classList.remove('ql-embed');
    const b = $('#qlEmbed'); b.hidden = !ql.embedId; b.textContent = '▶ Play here'; b.title = 'Play this Drive clip inside the preview with Google’s player (V). Needs Google sign-in with access, or the file shared “Anyone with the link”.';
  }
  function qlToggleEmbed() { if (!ql.embedId) return; if (ql.embedOn) { prefs.driveEmbed = false; savePrefs(); qlFrameOff(); } else { prefs.driveEmbed = true; savePrefs(); qlFrameOn(); } }
  /** Shows one segment. v4.1: nothing is hidden before its replacement is ready (no black frames), and a page that loops
   *  (or a segment with the same media) keeps its <img>/<video> as is: the old code re-ran this every loop of the page,
   *  hiding the picture and reloading it, which is what made the preview go dark and come back. */
  function qlRender(force) {
    qlDrawCaptions();
    if (!ql.segs.length) return; const p = findPage(ql.id).page;
    const el2 = (performance.now() - ql.t0) / 1000; const { k, x } = qlSegAt(el2, p); const sg = ql.segs[k];
    const img = $('#qlImg'), vid = $('#qlVid'), blank = $('#qlBlank');
    if (ql.embedOn && !force) return; // Google's player is showing: leave it alone
    if (force || k !== ql.seg) {
      ql.seg = k; const tok = ql.segTok = Math.random(); const mine = () => ql.segTok === tok && ql.open;
      const dl = $('#qlDrive'); const showDrive = (on) => { dl.hidden = !(on && sg.driveVideo); if (sg.driveVideo) dl.href = driveView(sg.driveVideo); }; showDrive(sg.kind !== 'video');
      const fit = (wd, ht) => { if (wd && ht) $('#qlook').style.setProperty('--ql-ar', wd + ' / ' + ht); };
      const shown = (which) => { // reveal one layer, hide the others
        if (!mine()) return;
        if (which !== 'img' && !img.hidden) img.hidden = true; if (which !== 'vid') { if (!vid.hidden) vid.hidden = true; vid.pause(); } if (which !== 'blank' && !blank.hidden) blank.hidden = true;
        if (which === 'img') fit(img.naturalWidth, img.naturalHeight);
      };
      const noMedia = () => { // only when nothing could be shown: clean placeholder, text stays in the caption strip
        if (!mine()) return; shown('blank');
        const anyMedia = !!(p.image || pageClip(p) || (p.cuts && p.cuts.length));
        blank.hidden = false; blank.innerHTML = '';
        blank.append(el('div', { class: 'ql-ph-icon' }, anyMedia ? '🖼' : '✎'), el('div', { class: 'ql-ph-txt' }, anyMedia ? (local.kind ? 'This page’s media isn’t in the opened folder and Drive didn’t answer.' : 'Media not visible here. Sign in to Google in this browser, or open the project folder.') : 'No image or clip yet'));
      };
      const still = () => { const l = sg.stills && sg.stills.length ? sg : { stills: [] }; loadStill(img, l, p, noMedia, () => shown('img')); };
      if (sg.kind === 'video') {
        const srcs = usable(sg.srcs || []); let si = 0;
        const rate = Math.min(16, Math.max(0.0625, Math.abs(sg.speed)));
        const seekPlay = () => { if (!mine()) return; try { const at = qlSegAt((performance.now() - ql.t0) / 1000, p); vid.currentTime = videoTimeFor(sg, at.k === k ? at.x : 0, vid); } catch { } if (sg.speed > 0) vid.play().catch(() => {}); };
        const tryClip = () => {
          if (!mine()) return; if (si >= srcs.length) { showDrive(true); vid.removeAttribute('src'); return still(); }
          const src = srcs[si++];
          vid.onerror = () => { if (!mine()) return; markBad(src); codecWarn(sg.media, vid.error && vid.error.code); tryClip(); };
          vid.onloadeddata = () => { if (!mine()) return; markGood(src); shown('vid'); vid.hidden = false; };
          vid.onloadedmetadata = () => fit(vid.videoWidth, vid.videoHeight);
          if (vid.getAttribute('src') !== src) { vid.src = src; vid.addEventListener('loadedmetadata', seekPlay, { once: true }); }
          else if (vid.readyState >= 2) { shown('vid'); vid.hidden = false; fit(vid.videoWidth, vid.videoHeight); seekPlay(); }
          else vid.addEventListener('loadedmetadata', seekPlay, { once: true });
        };
        vid.muted = true; vid.playbackRate = rate; vid.defaultPlaybackRate = rate;
        if ((vid.hidden || vid.getAttribute('src') !== srcs[0]) && sg.stills && sg.stills.length) loadStill(img, sg, p, () => {}, () => { if (!vid.hidden && vid.getAttribute('src') === srcs[0]) img.hidden = true; else fit(img.naturalWidth, img.naturalHeight); }); // poster while the clip loads
        tryClip();
      } else if (sg.kind === 'image') {
        still();
      } else {
        const cv = cardVisual(p.id); // last resort: whatever the card shows
        if (cv) loadStill(img, { stills: [cv] }, p, noMedia, () => shown('img')); else noMedia();
      }
      return;
    }
    const prog = $('#qlProg'); const showProg = sg.kind === 'video' && !vid.hidden; if (prog.hidden === showProg) prog.hidden = !showProg;
    if (showProg) prog.firstChild.style.width = Math.min(100, x / (sg.dur || 1) * 100).toFixed(1) + '%'; // v4.1: the clip is playing
    if (sg.kind === 'video' && !vid.hidden && vid.readyState >= 1) {
      const want = videoTimeFor(sg, x, vid); const m = sg.media || {};
      if (sg.speed < 0) { if (!vid.paused) vid.pause(); if (!vid.seeking && performance.now() - ql.lastSeek > 40) { ql.lastSeek = performance.now(); try { vid.currentTime = want; } catch { } } }
      else if (Math.abs(vid.currentTime - want) > 0.3 && !vid.seeking) { try { vid.currentTime = want; } catch { } if (vid.paused) vid.play().catch(() => {}); } // also restarts the clip when the page loops
      else if (m.out !== undefined && vid.currentTime >= m.out - 0.02) { if (!vid.paused) vid.pause(); }
      else if (vid.paused && !vid.ended) vid.play().catch(() => {});
    }
  }
  function qlTick(now) {
    if (!ql.open) return; const p = findPage(ql.id) && findPage(ql.id).page; if (!p) return qlClose();
    if ((now - ql.t0) / 1000 >= dur(p)) ql.t0 = now; qlDrawCaptions(); // the page loops; v4.1: without re-rendering (that was the flicker)
    qlRender(false);
    ql.raf = requestAnimationFrame(qlTick);
  }
  /** v4.4: pages the preview steps through: the Story tab's storyline in its displayed (story) order when opened there, else the board (active pages). */
  function qlSeq() { return ql.story && doc.storylines.some(x => x.id === ql.story) ? S.storyPages(doc, ql.story) : activePages(); }
  function qlStep(delta) { const seq = qlSeq(); let i = seq.findIndex(x => x.id === ql.id); if (i < 0) { const f = findPage(ql.id); i = seq.findIndex(x => x.id === (f && f.page.altOf)); } const n = seq[i + delta]; if (n) qlShow(n.id); }
  function qlScene(delta) {
    const ad = S.activeDoc(doc); const scs = ad.scenes.filter(x => x.pages.length); const cur = scs.findIndex(x => x.pages.some(q => q.id === ql.id));
    const t = scs[(cur < 0 ? 0 : cur) + delta]; if (t) qlShow(t.pages[0].id);
  }
  function qlClose() {
    drawStageCaptions($('#qlCapCv'), 0, false);
    ql.open = false; ql.token = 0; ql.segTok = 0; cancelAnimationFrame(ql.raf); $('#qlook').hidden = true; document.body.classList.remove('ql-on');
    const v = $('#qlVid'); v.pause(); v.removeAttribute('src'); v.load(); v.hidden = true; $('#qlProg').hidden = true; ql.embedId = ''; qlFrameOff();
    const c = ql.id && document.querySelector('.card[data-id="' + CSS.escape(ql.id) + '"]'); if (c) c.focus({ preventScroll: true });
  }
  // v4.1 focus guard: a click inside Google's player moves keyboard focus into that (cross-origin) frame, where our keys
  // never arrive. Take focus back right after, so Space still closes, the arrows still turn pages.
  window.addEventListener('blur', () => { if (!ql.open) return; setTimeout(() => { const a = document.activeElement; if (ql.open && a && a.tagName === 'IFRAME') { a.blur(); $('#qlStage').focus({ preventScroll: true }); } }, 120); });
  function qlDrawer() { const id = ql.id; qlClose(); drawer = true; select(id); renderEditor(); }
  $('#qlook').addEventListener('click', (e) => { if (e.target.id === 'qlook') qlClose(); });
  $('#qlMore').onclick = (e) => { e.stopPropagation(); const c = $('#qlook .ql-cap'); c.classList.toggle('open'); $('#qlMore').textContent = c.classList.contains('open') ? 'less ▴' : 'more ▾'; };
  $('#qlClose').onclick = qlClose; $('#qlEmbed').onclick = (e) => { e.stopPropagation(); qlToggleEmbed(); $('#qlStage').focus({ preventScroll: true }); }; $('#qlPrev').onclick = () => qlStep(-1); $('#qlNext').onclick = () => qlStep(1); $('#qlOpenDrawer').onclick = qlDrawer;
  { let sx = null, sy = 0; const st = $('#qlStage');
    st.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; sx = e.clientX; sy = e.clientY; }); st.addEventListener('dragstart', (e) => e.preventDefault());
    st.addEventListener('pointerup', (e) => { if (sx === null || e.pointerType === 'touch') return; const dx = e.clientX - sx, dy = e.clientY - sy; sx = null; if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) qlStep(dx < 0 ? 1 : -1); });
    st.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
    st.addEventListener('touchend', (e) => { if (sx === null) return; const t = e.changedTouches[0]; const dx = t.clientX - sx, dy = t.clientY - sy; sx = null; if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) qlStep(dx < 0 ? 1 : -1); }); }

  // ---------- IndexedDB (remember the last folder) ----------
  function idb() { return new Promise((res, rej) => { const r = indexedDB.open('storyboard-studio', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  async function idbSet(k, v) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
  async function idbGet(k) { const db = await idb(); return new Promise((res, rej) => { const tx = db.transaction('kv'); const r = tx.objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

  // ---------- wiring ----------
  async function loadSample() {
    if (dirty && doc && !(await confirmDiscard())) return;
    if (location.protocol.startsWith('http') && await openUrl('sample/storyboard.json')) return toast('Sample loaded. Edits stay in this browser; Save downloads a copy.', 3500);
    resetLocal(); setDoc(window.SB_SAMPLE || { title: 'Sample storyboard', scenes: [{ title: 'Scene 1', pages: [{ description: 'Open the sample-project folder from the starter kit to see images and clips.' }] }] });
  }
  async function newDoc() {
    if (dirty && doc && !(await confirmDiscard())) return;
    resetLocal(); setDoc({ title: 'New storyboard', scenes: [{ title: 'Scene 1', pages: [{}, {}, {}] }] });
    toast('New storyboard. Save downloads it; or open a project folder to keep it there.', 4000);
  }

  // ---------- v5.2: 🎬 Make Previews (two-tier: Mac Local Helper 1-click, or download make-previews.command) ----------
  const HELPER_TOKEN_KEY = 'sb.helperToken';
  const MP_SCRIPT = "#!/bin/bash\n# Storyboard Studio v5.2.1 — make small preview clips for the board.\n# For every clip in the project folder it writes  <clip folder>/_previews/<name>.preview.mp4\n# (640 px wide, H.264, no sound, a few hundred KB). Storyboard Studio uses them for the moving cards\n# and as a fallback in the big preview (e.g. for ProRes .mov files Chrome can't play). Your clips are not changed.\n# Use: double-click (it asks for the folder), or:  ./make-previews.command \"/path/to/project folder\"\n# Needs ffmpeg:  brew install ffmpeg   (https://brew.sh)\nset -u\nDIR=\"${1:-}\"\nif [ -z \"$DIR\" ]; then\n  if command -v osascript >/dev/null 2>&1; then\n    DIR=$(osascript -e 'POSIX path of (choose folder with prompt \"Pick the storyboard project folder (the one with the .storyboard.json)\")' 2>/dev/null) || { echo \"Cancelled.\"; exit 1; }\n  else DIR=\"$(cd \"$(dirname \"$0\")\" && pwd)\"; fi\nfi\nDIR=\"${DIR%/}\"\n[ -d \"$DIR\" ] || { echo \"Not a folder: $DIR\"; exit 1; }\nFF=\"\"\nfor c in ffmpeg /opt/homebrew/bin/ffmpeg /usr/local/bin/ffmpeg \"$HOME/bin/ffmpeg\"; do command -v \"$c\" >/dev/null 2>&1 && { FF=\"$c\"; break; }; done\nif [ -z \"$FF\" ]; then\n  echo \"ffmpeg is not installed.\"\n  echo \"Install it once with Homebrew:  brew install ffmpeg   (get Homebrew at https://brew.sh)\"\n  echo \"Then run this again.\"\n  read -r -p \"Press Return to close.\" _ 2>/dev/null || true; exit 1\nfi\nWIDTH=\"${PREVIEW_WIDTH:-640}\"\nmade=0; skipped=0; failed=0\necho \"Making preview clips in: $DIR\"\nwhile IFS= read -r -d '' IN; do\n  IN=\"$DIR/${IN#./}\"; d=$(dirname \"$IN\"); b=$(basename \"$IN\"); stem=\"${b%.*}\"\n  OUT=\"$d/_previews/$stem.preview.mp4\"\n  if [ -f \"$OUT\" ] && [ \"$OUT\" -nt \"$IN\" ]; then skipped=$((skipped+1)); continue; fi\n  mkdir -p \"$d/_previews\"\n  printf '  %s … ' \"${IN#$DIR/}\"\n  if \"$FF\" -nostdin -v error -y -i \"$IN\" -vf \"scale='min($WIDTH,iw)':-2\" -c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -an -movflags +faststart \"$OUT.tmp.mp4\" && mv \"$OUT.tmp.mp4\" \"$OUT\"; then\n    echo \"ok\"; made=$((made+1))\n  else echo \"FAILED\"; rm -f \"$OUT.tmp.mp4\"; failed=$((failed+1)); fi\ndone < <(cd \"$DIR\" && find . -type f \\( -iname '*.mp4' -o -iname '*.m4v' -o -iname '*.mov' -o -iname '*.webm' -o -iname '*.mkv' \\) -not -path '*/_previews/*' -not -name '._*' -not -path '*/.*' -print0)\necho \"Done: $made made, $skipped already up to date, $failed failed.\"\necho \"Reload Storyboard Studio (or reopen the folder) to use them.\"\n[ -t 0 ] && [ -z \"${1:-}\" ] && { read -r -p \"Press Return to close.\" _ || true; }\nexit 0\n";
  function helperBase() { try { return (localStorage.getItem('sb.helperUrl') || 'http://127.0.0.1:8789').replace(/\/+$/, ''); } catch { return 'http://127.0.0.1:8789'; } }
  function makePreviewsButton(cls) {
    return el('button', { class: 'mp-btn ' + (cls || ''), type: 'button', title: 'Make small playable preview copies (_previews) for the clips in this project', onclick: (e) => { e.stopPropagation(); e.preventDefault(); makePreviewsDialog(); } }, '🎬 Make Previews');
  }
  /** Toast with the codec message plus a clickable Make Previews button. */
  function toastMakePreviews(msg, ms = 9000) {
    const t = $('#toast'); t.textContent = '';
    t.append(el('span', null, msg + ' '), makePreviewsButton('mp-toast'));
    t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms);
  }
  function setWarnWithButton(node, msg) {
    node.textContent = ''; node.append(el('span', null, msg + ' '), makePreviewsButton('mp-warn'));
  }
  const mpBoardKey = () => 'sb.previewFolder.' + (local.name || (doc && doc.title) || 'board');
  function folderPlaceholder() { return '/Volumes/T7/.../' + (local.name || '<project folder>'); }
  async function helperHealth() {
    const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 1500);
    try {
      const r = await fetch(helperBase() + '/api/health', { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) return null;
      const j = await r.json(); return j && j.ok ? j : null;
    } catch { return null; } finally { clearTimeout(to); }
  }
  function shellQuote(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
  /** v5.2.1: tiny uncompressed (STORE) PKZIP with one Unix-mode entry, so macOS extracts make-previews.command as executable (0755). */
  function crc32(bytes) {
    let c = ~0;
    for (let i = 0; i < bytes.length; i++) { c ^= bytes[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
    return ~c >>> 0;
  }
  function makeZipStored(name, text, mode = 0o100755) {
    const enc = new TextEncoder(), data = enc.encode(text), nm = enc.encode(name), crc = crc32(data);
    const d = new Date(), dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const lh = new Uint8Array(30 + nm.length), lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true); lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, nm.length, true); lv.setUint16(28, 0, true);
    lh.set(nm, 30);
    const cd = new Uint8Array(46 + nm.length), cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 0x031E, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, nm.length, true); // CD: name length is at 28
    cv.setUint16(30, 0, true); cv.setUint16(32, 0, true); cv.setUint16(34, 0, true);
    cv.setUint32(38, ((mode << 16) >>> 0), true); cv.setUint32(42, 0, true);
    cd.set(nm, 46);
    const eo = new Uint8Array(22), ev = new DataView(eo.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true);
    ev.setUint32(12, cd.length, true); ev.setUint32(16, lh.length + data.length, true); ev.setUint16(20, 0, true);
    const out = new Uint8Array(lh.length + data.length + cd.length + eo.length); let o = 0;
    for (const part of [lh, data, cd, eo]) { out.set(part, o); o += part.length; }
    return out;
  }
  /** v5.2.1: Terminal one-liner that works in macOS zsh and bash. Empty folder → native Finder folder picker (osascript). */
  function terminalCommand(folder) {
    const f = (folder || '').trim();
    const setDir = f ? 'DIR=' + shellQuote(f)
      : "DIR=$(osascript -e 'POSIX path of (choose folder with prompt " + '"' + 'Pick your storyboard project folder' + '"' + ")')";
    const body = [
      'set -u',
      setDir + ' || { echo "Cancelled."; exit 1; }',
      'DIR="${DIR%/}"',
      '[ -n "$DIR" ] && [ -d "$DIR" ] || { echo "Not a folder: $DIR"; exit 1; }',
      'FF=""',
      'for c in ffmpeg /opt/homebrew/bin/ffmpeg /usr/local/bin/ffmpeg "$HOME/bin/ffmpeg"; do command -v "$c" >/dev/null 2>&1 && { FF="$c"; break; }; done',
      'if [ -z "$FF" ]; then echo "ffmpeg is not installed. Install it once with Homebrew: brew install ffmpeg (get Homebrew at https://brew.sh)"; exit 1; fi',
      'made=0; skipped=0; failed=0',
      'echo "Making preview clips in: $DIR"',
      'while IFS= read -r -d "" IN; do',
      '  IN="$DIR/${IN#./}"; d=$(dirname "$IN"); b=$(basename "$IN"); stem="${b%.*}"',
      '  OUT="$d/_previews/$stem.preview.mp4"',
      '  if [ -f "$OUT" ] && [ "$OUT" -nt "$IN" ]; then skipped=$((skipped+1)); continue; fi',
      '  mkdir -p "$d/_previews"',
      '  printf "  %s … " "${IN#$DIR/}"',
      '  if "$FF" -nostdin -v error -y -i "$IN" -vf "scale=\'min(640,iw)\':-2" -c:v libx264 -preset veryfast -crf 24 -pix_fmt yuv420p -an -movflags +faststart "$OUT.tmp.mp4" && mv "$OUT.tmp.mp4" "$OUT"; then echo ok; made=$((made+1)); else echo FAILED; rm -f "$OUT.tmp.mp4"; failed=$((failed+1)); fi',
      'done < <(cd "$DIR" && find . -type f \\( -iname "*.mp4" -o -iname "*.m4v" -o -iname "*.mov" -o -iname "*.webm" -o -iname "*.mkv" \\) -not -path "*/_previews/*" -not -name "._*" -not -path "*/.*" -print0)',
      'echo "Done: $made made, $skipped skipped, $failed failed."',
      'echo "Reload Storyboard Studio (or reopen the folder) to use them."',
    ].join('\n');
    return 'bash -c ' + shellQuote(body);
  }
  /** Re-scan the open project folder so newly written _previews/ files are picked up, then redraw. */
  async function refreshAfterPreviews() {
    if (local.kind === 'fsa' && local.root) {
      const entries = []; await walk(local.root, '', 0, entries); indexEntries(entries);
    }
    for (const p of urlCache.values()) p.then(u => URL.revokeObjectURL(u)).catch(() => {});
    urlCache.clear(); badUrls.clear(); goodUrls.clear(); thumbCache.clear();
    codecSaid.clear(); if (ep && ep.codec) ep.codec.clear();
    if (ep) { epClearPool(); ep.segGen = (ep.segGen || 0) + 1; ep.segs.clear(); ep.cur = ''; ep.vids.forEach(v => { v.removeAttribute('src'); v._src = ''; }); }
    render();
    try { if (ep && !$('#editView').hidden) epFrame(true); } catch { }
  }
  async function makePreviewsDialog() {
    const pathIn = el('input', { type: 'text', id: 'mpFolder', spellcheck: 'false', placeholder: folderPlaceholder(), 'aria-label': 'Local project folder path' });
    try { pathIn.value = localStorage.getItem(mpBoardKey()) || ''; } catch { }
    const tokIn = el('input', { type: 'password', id: 'mpToken', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste the helper token', 'aria-label': 'Helper token' });
    try { tokIn.value = localStorage.getItem(HELPER_TOKEN_KEY) || ''; } catch { }
    const badge = el('div', { id: 'mpBadge', class: 'mp-badge' }, 'Checking for the Mac Local Helper…');
    const genBtn = el('button', { class: 'primary', id: 'mpGenerate', disabled: true }, '▶ Generate Previews Now');
    const prog = el('div', { id: 'mpProgress', class: 'mp-progress', hidden: true }, el('div', { class: 'mp-bar' }, el('i')), el('div', { class: 'mp-prog-text', id: 'mpProgText' }));
    const tier1 = el('div', { id: 'mpTier1', class: 'mp-tier' },
      badge,
      el('label', { class: 'mp-label' }, 'Local project folder path', pathIn),
      el('label', { class: 'mp-label' }, 'Helper token', tokIn),
      el('div', { class: 'mp-hint' }, 'Find the token: ', el('code', null, 'cat ~/Library/Application\\ Support/PodcastStudioHelper/token'), ' (or double-click copy-token.command). Saved in this browser once pasted.'),
      el('div', { class: 'modal-actions mp-actions' }, genBtn),
      prog);
    const dlBtn = el('button', { id: 'mpDownload' }, '⬇ Download make-previews-mac.zip');
    const cpBtn = el('button', { id: 'mpCopy' }, '📋 Copy Terminal command');
    const tier2 = el('div', { id: 'mpTier2', class: 'mp-tier' },
      el('h3', null, 'Without the helper'),
      el('p', { class: 'muted' }, 'Download the zip, unzip it, then right-click ', el('code', null, 'make-previews.command'), ' → Open (first time) and pick your project folder — or copy the Terminal command (it asks for the folder if none is filled in above). Needs ffmpeg (', el('code', null, 'brew install ffmpeg'), ').'),
      el('div', { class: 'modal-actions mp-actions' }, dlBtn, cpBtn),
      el('div', { class: 'mp-hint', id: 'mpTier2Note' }, 'Installing the Mac Local Helper (Podcast-Studio-Helper-Mac.zip) unlocks 1-click in-app previews.'));
    const box = el('div', { id: 'mpDialog' },
      el('h2', null, '🎬 Make Previews'),
      el('p', { class: 'muted' }, 'Makes small 640 px H.264 copies in ', el('code', null, '_previews/'), ' next to each clip, so ProRes / 10-bit HEVC clips and heavy 4K files play smoothly. Your original clips are never changed.'),
      tier1, el('hr', { class: 'mp-div' }), tier2,
      el('div', { class: 'modal-actions' }, el('button', { onclick: () => closeModal() }, 'Close')));
    modal(box);

    dlBtn.onclick = () => {
      const a = el('a', { href: URL.createObjectURL(new Blob([makeZipStored('make-previews.command', MP_SCRIPT)], { type: 'application/zip' })), download: 'make-previews-mac.zip' });
      document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      toast('Unzip make-previews-mac.zip, then right-click make-previews.command → Open (first time) and pick your project folder.', 8000);
    };
    cpBtn.onclick = async () => {
      const cmd = terminalCommand(pathIn.value);
      try { await navigator.clipboard.writeText(cmd); toast(pathIn.value.trim() ? 'Terminal command copied — paste it into Terminal.' : 'Terminal command copied — paste it into Terminal and pick your project folder in the Finder window.', 6000); }
      catch { const ta = el('textarea', { class: 'mp-cmd' }); ta.value = cmd; box.append(ta); ta.select(); try { document.execCommand('copy'); toast('Terminal command copied'); } catch { toast('Copy failed: select the command and copy it'); } }
    };
    const saveInputs = () => {
      try { if (pathIn.value.trim()) localStorage.setItem(mpBoardKey(), pathIn.value.trim()); if (tokIn.value.trim()) localStorage.setItem(HELPER_TOKEN_KEY, tokIn.value.trim()); } catch { }
    };
    pathIn.addEventListener('change', saveInputs); tokIn.addEventListener('change', saveInputs);

    const health = await helperHealth();
    if (!$('#mpDialog')) return;
    if (health && health.storyboardPreviews) {
      badge.className = 'mp-badge ok'; badge.textContent = '● Mac Helper connected (v' + health.version + ')';
      genBtn.disabled = false;
    } else if (health) {
      badge.className = 'mp-badge warn'; badge.textContent = 'Mac Helper v' + health.version + ' is running but too old for in-app previews — install Helper v4.1 or use the download below.';
    } else {
      badge.className = 'mp-badge off'; badge.textContent = '○ Mac Local Helper not running — use the download below, or start Podcast Studio Helper.';
      const hr = $('.mp-div', box);
      box.insertBefore(tier2, tier1); box.insertBefore(hr, tier1);
      tier2.classList.add('primary-tier');
    }

    genBtn.onclick = async () => {
      const folder = pathIn.value.trim(), token = tokIn.value.trim();
      if (!folder) { pathIn.focus(); toast('Enter the local project folder path first'); return; }
      if (!token) { tokIn.focus(); toast('Paste the helper token first'); return; }
      saveInputs();
      genBtn.disabled = true; prog.hidden = false; prog.classList.remove('has-errors');
      const bar = $('.mp-bar i', prog), txt = $('#mpProgText', prog);
      const setP = (done, total, msg) => { bar.style.width = (total ? Math.round(done / total * 100) : 0) + '%'; txt.textContent = msg; };
      setP(0, 0, 'Starting…');
      const hdr = { 'Content-Type': 'application/json', 'X-Helper-Token': token };
      try {
        const r = await fetch(helperBase() + '/api/storyboard-previews', { method: 'POST', headers: hdr, body: JSON.stringify({ folderPath: folder, width: 640, force: false }) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 401) throw new Error('The helper token is missing or wrong (401). Copy it again with copy-token.command.');
        if (!r.ok) throw new Error(j.error || ('Helper error ' + r.status));
        let st = null;
        for (;;) {
          await new Promise(res => setTimeout(res, 400));
          const pr = await fetch(helperBase() + '/api/job/' + encodeURIComponent(j.jobId), { headers: { 'X-Helper-Token': token }, cache: 'no-store' });
          st = await pr.json().catch(() => ({}));
          if (!pr.ok) throw new Error(st.error || ('Helper error ' + pr.status));
          setP(st.done, st.total, 'Created ' + st.created + ' · Skipped ' + st.skipped + ' / Total ' + st.total + (st.currentFile ? ' — ' + st.currentFile : ''));
          if (st.status !== 'running') break;
        }
        if (st.status === 'error') throw new Error(st.error || 'Preview job failed');
        const errs = (st.errors || []).length;
        setP(st.total, st.total, 'Done: Created ' + st.created + ' · Skipped ' + st.skipped + ' / Total ' + st.total + (errs ? ' · ' + errs + ' failed (' + st.errors[0].file + ')' : ''));
        prog.classList.toggle('has-errors', !!errs);
        await refreshAfterPreviews();
        if (local.kind !== 'fsa') txt.textContent += local.kind === 'files' ? ' — reopen the folder (📂) to load them.' : ' — open the project folder (📂) to load them.';
        else toast('Previews ready: ' + st.created + ' made, ' + st.skipped + ' already up to date');
      } catch (e) {
        txt.textContent = '⚠ ' + (e && e.message ? e.message : e);
        prog.classList.add('has-errors');
      } finally { genBtn.disabled = false; }
    };
  }

  const actions = {
    openFolder, openFile, sample: loadSample, new: newDoc, reload: () => reloadFromDisk(false), autolink: autoLinkDialog, importText: importTextDialog,
    downloadJson: () => doc && downloadJson(), exportMd: () => doc && exportMd(), cast: () => doc && castManager(), exportCsv: () => doc && exportEdit('csv'), exportEdl: () => doc && exportEdit('edl'), exportResolve: () => doc && exportResolveDialog(), exportEdlText: () => doc && exportEdit('txt'), importEdit: () => doc && importEditDialog({ mode: 'pages' }), variants: () => doc && variantManager(), exportAllVariants: () => doc && exportAllVariants(), print: () => doc && printBoard(), settings: () => doc && settingsDialog(), makePreviews: () => makePreviewsDialog(), help: helpDialog
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]'); if (a) { $('#menu').hidden = true; if (actions[a.dataset.act]) actions[a.dataset.act](); return; }
    if (!e.target.closest('.menu-wrap')) $('#menu').hidden = true;
  });
  $('#btnMenu').onclick = () => { $('#menu').hidden = !$('#menu').hidden; };
  $('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
  $('#btnSave').onclick = () => save(); $('#btnPlay').onclick = () => play(selected);
  $('#btnAddScene').onclick = addScene;
  $('#variantSel').onchange = () => { const v = $('#variantSel').value; if (v) applyVariantUI(v); };
  $('#btnVariants').onclick = () => doc && variantManager();
  $('#docTitle').addEventListener('input', () => mutate(d => { d.title = $('#docTitle').value; }, 'doc-title', { render: false }));
  $$('.seg button').forEach(b => b.onclick = () => { view = b.dataset.view; $$('.seg button').forEach(x => x.classList.toggle('on', x === b)); render(); });
  const applyFilter = () => { $$('.card').forEach(c => c.classList.toggle('filtered-out', !pageMatches(findPage(c.dataset.id).page))); $$('#script .sp').forEach(c => c.classList.toggle('filtered-out', !pageMatches(findPage(c.dataset.id).page))); };
  $('#search').addEventListener('input', applyFilter); $('#fStatus').addEventListener('change', applyFilter); $('#fChar').addEventListener('change', applyFilter); $('#fStory').addEventListener('change', applyFilter);
  $('#zoom').value = prefs.zoom; $('#zoom').oninput = () => { prefs.zoom = +$('#zoom').value; savePrefs(); document.documentElement.style.setProperty('--card', prefs.zoom + 'px'); };
  $('#showText').checked = prefs.showText; $('#showText').onchange = () => { prefs.showText = $('#showText').checked; savePrefs(); $('#board').classList.toggle('hide-text', !prefs.showText); };
  $('#cardClips').value = prefs.cardClips || 'hover'; $('#cardClips').onchange = () => { prefs.cardClips = $('#cardClips').value; savePrefs(); thumbCache.clear(); if (motionIO) { motionIO.disconnect(); motionIO = null; } render(); };
  $('#fileDir').addEventListener('change', (e) => onDirInput(Array.from(e.target.files)));
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => {
    const ae = document.activeElement; const mod = e.metaKey || e.ctrlKey; const typing = !!ae && (/INPUT|TEXTAREA|SELECT/.test(ae.tagName) || ae.isContentEditable);
    if (ql.open) { // v3.3 preview keys
      if (e.key === ' ' || e.key === 'Escape') { e.preventDefault(); qlClose(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); qlStep(1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); qlStep(-1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); qlScene(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); qlScene(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); qlDrawer(); }
      else if (e.key === 'v' || e.key === 'V') { e.preventDefault(); qlToggleEmbed(); }
      return;
    }
    if (!$('#player').hidden) {
      if (e.key === 'Escape') closePlayer(); else if (e.key === ' ') { e.preventDefault(); pl.playing ? pause() : resume(); } else if (e.key === 'Home') { e.preventDefault(); plRewind(); } else if (e.key === 'ArrowRight') stepTo(pl.i + 1); else if (e.key === 'ArrowLeft') stepTo(pl.i - 1);
      return;
    }
    if (e.key === 'Escape' && !$('#modal').hidden) return closeModal();
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); return save(); }
    if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (mod && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); return redo(); }
    if (mod && e.key.toLowerCase() === 'b' && !typing && view === 'edit' && doc && $('#modal').hidden) { e.preventDefault(); evSplitAtPlayhead(); return; }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'd' && !typing && view === 'edit' && doc && $('#modal').hidden && (selEids.size || selEid)) { e.preventDefault(); evDuplicateSelectedBlocks(); return; }
    if (e.altKey && !mod && !typing && view === 'edit' && doc && $('#modal').hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && selCue) { e.preventDefault(); capNudge(e.key === 'ArrowRight' ? 1 : -1); return; }
    if (typing || mod || e.altKey || !doc || !$('#modal').hidden) return;
    if (view === 'edit') { // v4.5 / v5.0: Edit-tab NLE transport & editing keys
      if (tapState.active && (e.key === 't' || e.key === 'T')) { e.preventDefault(); capTapStamp(); return; }
      if (tapState.active && e.key === 'Escape') { e.preventDefault(); capTapFinish(true); return; }
      if (e.key === ' ') { e.preventDefault(); epToggle(); return; }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); if (ep.playing) epPause(); const st = e.shiftKey ? 1 : 1 / (doc.fps || 24); epSeek(Math.round((ep.t + (e.key === 'ArrowRight' ? st : -st)) * 1e6) / 1e6); return; }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); evJumpCut(e.key === 'ArrowDown' ? 1 : -1); return; }
      if (e.key === 'Home') { e.preventDefault(); epSeek(0); return; }
      if (e.key === 'End') { e.preventDefault(); epSeek(epEnd()); return; }
      if (e.key === 'j' || e.key === 'J') { e.preventDefault(); epShuttle(-1); return; }
      if (e.key === 'k' || e.key === 'K') { e.preventDefault(); epShuttle(0); return; }
      if (e.key === 'l' || e.key === 'L') { e.preventDefault(); epShuttle(1); return; }
      if (e.key === 'i' || e.key === 'I') { e.preventDefault(); epSetIn(); return; }
      if (e.key === 'o' || e.key === 'O') { e.preventDefault(); epSetOut(); return; }
      if (e.key === 'b' || e.key === 'B') { e.preventDefault(); evSplitAtPlayhead(); return; }
      if (e.shiftKey && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); evZoomFit(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selCue) { e.preventDefault(); capDelete(selCue); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && (selEids.size || selEid)) { e.preventDefault(); evDeleteSelectedBlocks(); return; }
      if (e.key === 'f' || e.key === 'F') { e.preventDefault(); evToggleFullscreen(); return; }
      if (e.key === 'Enter') { e.preventDefault(); const t = qlTarget(); if (t) qlOpen(t); return; }
    }
    if (e.key === ' ') { e.preventDefault(); const t = qlTarget(); if (t) qlOpen(t); else toast('Click a page (or a scene header) first, then press Space for a big preview.'); return; }
    if (e.key === 'p' || e.key === 'P') { if (view === 'edit') epToggle(); else play(selected); }
    else if ((e.key === 'n' || e.key === 'N') && doc.scenes.length) { e.preventDefault(); const f = selected && findPage(selected); addPage(f ? f.scene.id : doc.scenes[doc.scenes.length - 1].id, f ? selected : null); }
    else if (e.key === 'Escape') select(null);
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && selected) { const ps = allPages(); const i = ps.findIndex(p => p.id === selected) + (e.key === 'ArrowRight' ? 1 : -1); if (ps[i]) select(ps[i].id); }
  });
  document.addEventListener('paste', (e) => {
    if (!selected || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
    const files = Array.from(e.clipboardData.files || []); if (files.length) { e.preventDefault(); attachFiles(selected, files); return; }
    const id = S.parseDriveId(e.clipboardData.getData('text'));
    if (id) { e.preventDefault(); mutate(() => { findPage(selected).page.image = { driveId: id, path: '', url: '', name: '' }; }); toast('Drive image linked to the selected page'); }
  });
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => { if (doc && hasFiles(e)) { dragDepth++; $('#dropHint').hidden = false; } });
  document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropHint').hidden = true; } });
  document.addEventListener('drop', (e) => { dragDepth = 0; $('#dropHint').hidden = true; if (e.dataTransfer && e.dataTransfer.files.length) e.preventDefault(); });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('beforeunload', (e) => { if (dirty && !((local.kind === 'fsa' || local.single) && prefs.autosave)) { e.preventDefault(); e.returnValue = ''; } });


  // ---------- v4.3: notices (single-file open, updates) ----------
  const LIVE_URL = 'https://kmhkasper-boop.github.io/storyboard-studio/';
  function notice(id, text, buttons, cls) {
    let box = $('#notices'); if (!box) { box = el('div', { id: 'notices' }); document.body.prepend(box); }
    const old = document.getElementById('nt-' + id); if (old) old.remove(); if (!text) return null;
    const n = el('div', { class: 'notice ' + (cls || ''), id: 'nt-' + id }, el('span', { class: 'nt-text', html: text }), ...(buttons || []).map(b => el('button', { class: b.cls || '', onclick: b.onclick }, b.label)), el('button', { class: 'nt-x', title: 'Hide', onclick: () => n.remove() }, '✕'));
    box.append(n); return n;
  }
  /** Lucas's "videos don't play" (Nov 2026): Bleeding Page was opened with "Open storyboard file", which gives the app the JSON
   *  but no access to the folder with the clips. Say so as long as it lasts, with a one-click fix that opens the picker in that folder. */
  function fileOnlyNotice() {
    if (!local.single || !doc) return notice('single', '');
    const clips = allPages().filter(p => isVidMedia(p.video) && p.video.path).length;
    notice('single', '📄 Only the file <b>' + esc(local.jsonName) + '</b> is open, so the app can\u2019t reach its folder' + (clips ? ': <b>' + clips + ' clips won\u2019t play</b>' : '') + ' (Drive thumbnails only).',
      [{ label: '📂 Open its folder (clips play)', cls: 'primary nt-openfolder', onclick: () => openFolderOfFile() }], 'warn');
  }
  async function openFolderOfFile() {
    const want = local.jsonName, h = local.jsonHandle; let dir;
    try { dir = await window.showDirectoryPicker({ id: 'storyboard', mode: 'readwrite', startIn: h || 'documents' }); } catch (e) { if (e.name !== 'AbortError') toast('Could not open folder: ' + e.message); return; }
    if (dirty && !(await confirmDiscard())) return;
    local.wantJson = want; await loadFolderHandle(dir); notice('single', '');
  }
  async function checkForUpdate() {
    let v = null; try { const r = await fetch(LIVE_URL + 'version.json?t=' + Date.now(), { cache: 'no-store' }); if (r.ok) v = (await r.json()).version; } catch { return; }
    if (!v || !S.versionNewer(v, APP_VERSION)) return notice('update', '');
    if (location.protocol === 'file:') notice('update', '⬆ This offline copy is <b>' + APP_VERSION + '</b>; <b>' + esc(v) + '</b> is out. Use the online app, or download the new kit from the Storyboard Studio folder on Drive and delete this old copy.', [{ label: 'Open online app', cls: 'primary', onclick: () => window.open(LIVE_URL, '_blank') }]);
    else notice('update', '⬆ Storyboard Studio <b>' + esc(v) + '</b> is ready (you have ' + APP_VERSION + ').', [{ label: 'Reload now', cls: 'primary nt-reload', onclick: () => reloadForUpdate() }]);
  }
  async function reloadForUpdate() { if (dirty && doc) { try { await save(); } catch { } } try { const r = await navigator.serviceWorker?.getRegistration(); await r?.update(); } catch { } location.reload(); }
  // ---------- init ----------
  async function init() {
    $('#fsaNote').innerHTML = HAS_FSA
      ? 'Tip: open the Drive folder through <b>Google Drive for desktop</b> (Finder → Google Drive → My Drive → …). Every change then saves straight to Drive, where Mirrage sees it.'
      : 'This browser opens folders <b>read-only</b> (Safari, iPhone, Firefox): Save downloads the file. Use Chrome or Edge on your Mac to save straight into the folder.';
    const params = new URLSearchParams(location.search);
    render();
    if (params.get('open')) { await openUrl(params.get('open')); return; }
    if (params.has('sample')) { await loadSample(); return; }
    if (HAS_FSA) {
      const last = await idbGet('lastDir').catch(() => null);
      if (last) $('.empty-actions').prepend(el('button', { class: 'primary', onclick: async () => {
        try { if ((await last.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await last.requestPermission({ mode: 'readwrite' })) !== 'granted') return toast('Permission denied'); await loadFolderHandle(last); } catch (e) { toast('Could not reopen: ' + e.message); }
      } }, '↻ Reopen “' + last.name + '”'));
    }
    const auto = safeJson(localStorage.getItem(LS_AUTOSAVE));
    if (auto && auto.doc) $('.empty-actions').append(el('button', { class: 'restore', onclick: () => { setDoc(auto.doc); dirty = true; updateSaveState(); toast('Restored the copy autosaved in this browser (' + new Date(auto.at).toLocaleString() + '). Save to keep it.', 5000); } }, '⟲ Restore browser copy (' + new Date(auto.at).toLocaleDateString() + ')'));
  }
  $('#appVer').textContent = APP_VERSION; document.title = 'Storyboard Studio ' + APP_VERSION;
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => { r.update().catch(() => {}); setInterval(() => r.update().catch(() => {}), 30 * 60 * 1000); }).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) checkForUpdate(); });
  }
  if (location.protocol === 'https:' || location.protocol === 'file:') { setTimeout(checkForUpdate, 4000); setInterval(checkForUpdate, 30 * 60 * 1000); document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); }); }
  // test/automation hook
  window.__sb = { render: () => render(), APP_VERSION, thumbCache, badUrls, qlToggleEmbed, qlOpen, qlClose, importTextDialog, renderEdit: () => renderEdit(), get ql() { return ql; }, get selScene() { return selScene; }, importEditDialog, variantManager, applyVariantUI, setActiveSceneUI, setActivePageUI, get doc() { return doc; }, get local() { return local; }, get dirty() { return dirty; }, get selected() { return selected; }, get undoDepth() { return undoStack.length; }, setDoc, select, save, undo, redo, play, attachFiles, loadFolderHandle, movePage, addPage, checkExternal, onDirInput, get lastCopied() { return lastCopied; }, get pl() { return pl; }, castManager, pickTake, exportEdit, exportResolveDialog, resolveDurations, lastResolve: null, ep, epFrame, epPlay, epPause, epSeek, epSaveSong, epSetMix, evEditBlock, evInspector, capAdd, capDelete, capEdit, capImportText, capStylePanel, epDrawCaptions, plDrawCaptions, qlDrawCaptions, evToggleFullscreen, evExportMp4, evExportMp4Dialog, evExportCaptionsAlpha, evExportCaptionsAlphaDialog, evApplyTimingToPage, evApplyAllTimingsDialog, mp4Dimensions, evAddLayer, evToggleTrackHide, evToggleMode, evAddShotAt, evSplitAtPlayhead, evDeleteSelectedBlocks, evDuplicateSelectedBlocks, epEvictPage, epProgCacheKey, evJumpCut, evZoomFit, epShuttle, epSetIn, epSetOut, epClearIO, epToggleLoop, capTapToggle, capTapStamp, capTapFinish, capNudge, capExportASS, evExportMenuDialog, get selEids() { return [...selEids]; }, get tapState() { return tapState; }, editUsage, get selEid() { return selEid; }, get selCue() { return selCue; }, set selCue(v) { selCue = v; }, checkForUpdate, openFolderOfFile, fileOnlyNotice, get drawer() { return drawer; }, makePreviewsDialog, refreshAfterPreviews, terminalCommand, makeZipStored, helperHealth };
  Object.defineProperty(window.__sb, 'wipe', { get: () => ({ on: wp.on, pos: wp.pos, a: wp.a, b: wp.b, pageId: wp.pageId }) }); window.__sb.wipeEnter = wipeEnter; window.__sb.wipeExit = wipeExit; window.__sb.epRenderAllClips = epRenderAllClips; window.__sb.plRewind = plRewind; window.__sb.pacing = () => S.pacing(doc, { songEnd: (ep.song && ep.song.seconds) || 0 });
  init();
})();
