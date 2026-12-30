import { realApi, demoApi, ApiError, uid, sleep } from './api.js';
import { PLATFORMS, nameOf, CAPTION_MAX, FILE_MAX, videoType, youtubeTitle, problem, needsShrink, buildPost, destState, isLive } from './rules.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const PRE = DEMO ? 'postall-demo:' : 'postall:';
const HOME = location.origin + location.pathname;

const store = {
  get(k, d = null) { try { const v = localStorage.getItem(PRE + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(PRE + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(PRE + k); } catch (e) { /* private mode */ } }
};

const ICONS = {
  tiktok: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.2 2.5h-3.3v13.2a2.7 2.7 0 1 1-2.7-2.7c.3 0 .5 0 .8.1V9.7a6 6 0 1 0 5.2 6V9a7.6 7.6 0 0 0 4.4 1.4V7.1a4.4 4.4 0 0 1-4.4-4.6z"/></svg>',
  instagram: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="5.2"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.2" cy="6.8" r="1.2" fill="currentColor" stroke="none"/></svg>',
  youtube: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M5 4.8h14a3.6 3.6 0 0 1 3.6 3.6v7.2a3.6 3.6 0 0 1-3.6 3.6H5a3.6 3.6 0 0 1-3.6-3.6V8.4A3.6 3.6 0 0 1 5 4.8zm5 3.9v6.6l5.7-3.3z"/></svg>',
  facebook: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22 12a10 10 0 1 0-11.6 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.2c-1.3 0-1.6.8-1.6 1.6V12h2.7l-.4 2.9h-2.3v7A10 10 0 0 0 22 12z"/></svg>'
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https:\/\//i.test(u || '') ? u : '');

const api = DEMO ? demoApi() : realApi(() => store.get('key', ''));
let accounts = store.get('accounts', []);
let accountsError = '';
let posts = null;
let postsError = '';
let view = 'new';
let queued = null;      // {when} while waiting for the upload or sending
let run = null;         // AbortController of the current upload
let sendCtl = null;     // AbortController of the current send
let sending = false;    // true once the post request itself is on its way
let file = null;

const draft = Object.assign({ caption: '', ytTitle: '', ai: false, off: {}, video: null }, store.get('draft', {}));
if (draft.video && (draft.video.status !== 'ready' || Date.now() - draft.video.at > 6 * 864e5)) draft.video = null; // the file itself is gone after a restart
function saveDraft() {
  if (!store.set('draft', draft) && draft.video) store.set('draft', { ...draft, video: { ...draft.video, thumb: '' } });
}

/* ---------- helpers ---------- */
let toastTimer;
function toast(text) { $('toast').textContent = text; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500); }
const size = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB');
const length = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
function whenText(d) {
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date())) / 864e5);
  const date = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return `${date}, ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}
const zone = () => new Date().toLocaleTimeString('en-US', { timeZoneName: 'short' }).split(' ').pop();
let lock = null;
async function keepAwake(on) {
  try {
    if (on && !lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); }
    if (!on && lock) await lock.release();
  } catch (e) { lock = null; }
}

/** The account used for each platform: the one he picked, else the first that works. */
function chosen() {
  const picked = store.get('picked', {});
  const out = {};
  for (const { id } of PLATFORMS) {
    const list = accounts.filter((a) => a.platform === id && a.isEnabled !== false);
    const a = list.find((x) => x.id === picked[id]) || list.find(works) || list[0];
    if (a) out[id] = a;
  }
  return out;
}
const works = (a) => a.status === 'connected' && !a.needsReconnection;
function targets() { const c = chosen(); return PLATFORMS.map((p) => p.id).filter((p) => c[p] && works(c[p]) && !draft.off[p]); }

/* ---------- pages ---------- */
function show(v) {
  view = v;
  const ready = DEMO || !!store.get('key');
  if (!ready) view = 'setup';
  for (const [id, name] of [['viewSetup', 'setup'], ['viewNew', 'new'], ['viewPosts', 'posts'], ['viewAccounts', 'accounts']]) $(id).hidden = view !== name;
  $('top').hidden = view === 'setup';
  $('actions').hidden = view !== 'new';
  for (const [id, name] of [['tabNew', 'new'], ['tabPosts', 'posts'], ['gear', 'accounts']]) { if (view === name) $(id).setAttribute('aria-current', 'page'); else $(id).removeAttribute('aria-current'); }
  if (view === 'setup') renderSetup();
  if (view === 'new') renderNew();
  if (view === 'posts') { renderPosts(); loadPosts(); }
  if (view === 'accounts') { renderAccounts(); loadAccounts(); }
  scrollTo(0, 0);
}

function renderSetup() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const el = $('viewSetup');
  if (ios && !installed) {
    el.innerHTML = `<h1>Put Post All on your phone</h1>
      <ol class="steps"><li>Tap the <b>Share</b> button in Safari.</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open <b>Post All</b> from your home screen.</li></ol>
      <a class="btn" href="?demo">Try the demo first</a>`;
    return;
  }
  el.innerHTML = `<h1>Paste your key</h1>
    <p class="dim">You do this once. The key stays on this phone.</p>
    <div class="field"><label for="key">Zernio key</label><input id="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sk_…"></div>
    <p id="keyMsg" class="state bad" role="alert"></p>
    <div class="stack"><button id="keySave" class="btn primary">Continue</button>
    <a class="btn" href="https://zernio.com/dashboard/api-keys" target="_blank" rel="noopener">Get a key</a>
    <a class="btn" href="?demo">Try the demo</a></div>`;
  $('keySave').onclick = async () => {
    const key = $('key').value.trim();
    if (!/^(sk|zrk)_\S{10,}$/.test(key)) { $('keyMsg').textContent = 'That does not look like a Zernio key. It starts with sk_.'; return; }
    $('keySave').disabled = true;
    $('keyMsg').textContent = '';
    store.set('key', key);
    try {
      accounts = await api.accounts();
      store.set('accounts', accounts);
      show(Object.keys(chosen()).length ? 'new' : 'accounts');
    } catch (e) {
      store.del('key');
      $('keySave').disabled = false;
      $('keyMsg').textContent = e.code === 'invalid_credentials' ? 'That key was not accepted. Copy it again.' : e.message;
    }
  };
}

/* ---------- new post ---------- */
function renderNew() {
  const c = chosen();
  const missing = PLATFORMS.filter((p) => !c[p.id] || !works(c[p.id]));
  $('connectBox').hidden = missing.length < 4;
  if (missing.length === 4) {
    $('connectBox').innerHTML = `<p><b>${accountsError ? 'Could not load your accounts' : 'Connect your accounts first'}</b></p>${accountsError ? `<p class="dim">${esc(accountsError)}</p>` : ''}<div class="row"><button class="small on">Open accounts</button></div>`;
    $('connectBox').querySelector('button').onclick = () => show('accounts');
  }
  if ($('caption').value !== draft.caption) $('caption').value = draft.caption;
  if ($('ytTitle').value !== draft.ytTitle) $('ytTitle').value = draft.ytTitle;
  $('ai').checked = draft.ai;
  renderVideo();
  renderPlatforms();
  renderText();
  renderActions();
}

function renderVideo() {
  const v = draft.video;
  const el = $('videoCard');
  if (!v) {
    el.innerHTML = '<button class="pick"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 16v3a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-3"/></svg>Upload video</button>';
    el.querySelector('button').onclick = () => $('file').click();
    return;
  }
  const facts = [v.dur ? length(v.dur) : '', size(v.size)].filter(Boolean).join(', ');
  el.innerHTML = `<div class="video"><div class="thumb"></div><div class="info"><b>${esc(v.name)}</b><span class="meta">${facts}</span>
    <div class="bar" ${v.status === 'uploading' ? '' : 'hidden'}><i></i></div><span class="state ${v.status === 'ready' ? 'ok' : v.status === 'error' ? 'bad' : ''}"></span>
    <div class="row">${v.status === 'error' ? '<button class="small on" data-a="again">Try again</button>' : ''}<button class="small" data-a="change">Change</button></div></div></div>`;
  if (v.thumb) el.querySelector('.thumb').style.backgroundImage = `url("${v.thumb}")`;
  el.querySelector('[data-a=change]').onclick = () => { if (!sending) $('file').click(); };
  const again = el.querySelector('[data-a=again]');
  if (again) again.onclick = () => startUpload();
  renderProgress();
}
function renderProgress() {
  const v = draft.video;
  const s = $('videoCard').querySelector('.state');
  if (!v || !s) return;
  const pct = Math.floor((v.progress || 0) * 100);
  s.textContent = v.status === 'ready' ? 'Uploaded' : v.status === 'error' ? v.error : `Uploading ${pct}%. Keep the app open.`;
  const bar = $('videoCard').querySelector('.bar i');
  if (bar) bar.style.width = pct + '%';
}

function renderPlatforms() {
  const c = chosen();
  $('platforms').innerHTML = PLATFORMS.map((p) => {
    const ok = c[p.id] && works(c[p.id]);
    const on = ok && !draft.off[p.id];
    return `<button class="plat ${ok ? '' : 'off'}" data-p="${p.id}" ${ok ? `aria-pressed="${on}"` : ''}>${ICONS[p.id]}<span>${ok ? p.name : c[p.id] ? 'Reconnect' : 'Connect'}</span></button>`;
  }).join('');
  $('platforms').querySelectorAll('button').forEach((b) => {
    const p = b.dataset.p;
    if (!c[p] || !works(c[p])) b.setAttribute('aria-label', `Connect ${nameOf(p)}`);
    b.onclick = () => {
      if (queued) return;
      if (!c[p] || !works(c[p])) { show('accounts'); return; }
      draft.off[p] = !draft.off[p];
      saveDraft(); hideProblem(); renderPlatforms(); renderText();
    };
  });
}

function renderText() {
  const n = [...draft.caption].length;
  $('count').textContent = `${n.toLocaleString('en-US')} / ${CAPTION_MAX.toLocaleString('en-US')}`;
  $('count').className = n > CAPTION_MAX ? 'over' : '';
  $('ytTitle').placeholder = youtubeTitle('', draft.caption) || 'First line of your caption';
}

function hideProblem() { $('problem').hidden = true; }
function showProblem(t) { $('problem').textContent = t; $('problem').hidden = false; }

function renderActions(text) {
  const pending = store.get('pending');
  $('pendingBox').hidden = !pending || !!queued;
  if (pending && !queued) {
    $('pendingBox').innerHTML = '<p><b>Your last post was not confirmed</b></p><p class="dim">The connection dropped while sending. Trying again is safe, it will not post twice.</p><div class="row"><button class="small on" data-a="go">Try again</button><button class="small" data-a="drop">Forget it</button></div>';
    $('pendingBox').querySelector('[data-a=go]').onclick = () => sendPending();
    $('pendingBox').querySelector('[data-a=drop]').onclick = () => { store.del('pending'); toast('Check Posts, it may have gone through.'); renderActions(); };
  }
  $('busy').hidden = !queued;
  $('buttons').hidden = !!queued;
  $('btnNow').disabled = $('btnSchedule').disabled = !!pending;
  for (const id of ['caption', 'ytTitle', 'ai']) $(id).disabled = !!queued;
  if (queued) {
    $('busyStop').hidden = sending;
    $('busyText').textContent = text || (queued.when ? 'Will schedule when the upload is done' : 'Will post when the upload is done');
  }
}

/** Read length, shape and a preview picture. Never blocks the upload if the phone refuses. */
function inspect(f) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(f);
    const out = { dur: 0, w: 0, h: 0, thumb: '' };
    let finished = false;
    const end = () => { if (finished) return; finished = true; clearTimeout(t); v.pause(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); resolve(out); };
    const t = setTimeout(end, 9000);
    const facts = () => { if (Number.isFinite(v.duration)) out.dur = v.duration; out.w = v.videoWidth; out.h = v.videoHeight; };
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    const c = document.createElement('canvas');
    /** Draws the current frame. Safari hands over black frames until the video has really started, so those are refused. */
    const draw = () => {
      facts();
      if (!out.w || v.readyState < 2) return false;
      const k = 240 / Math.max(out.w, out.h);
      c.width = Math.round(out.w * k); c.height = Math.round(out.h * k);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(v, 0, 0, c.width, c.height);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let light = 0;
      for (let i = 0; i < px.length; i += 400) light = Math.max(light, px[i], px[i + 1], px[i + 2]);
      return light > 30;
    };
    v.onloadedmetadata = async () => {
      facts();
      v.play().catch(() => {});
      for (let i = 0; i < 16 && !finished; i++) {
        await sleep(200);
        try { if (v.currentTime > 0.3 && draw()) { out.thumb = c.toDataURL('image/jpeg', 0.72); break; } } catch (e) { break; }
      }
      end();
    };
    v.onerror = end;
    v.src = url;
    v.load();
  });
}

async function pickFile(f) {
  const type = videoType(f);
  if (!type) { toast('Pick an MP4 or MOV video.'); return; }
  if (f.size > FILE_MAX) { toast('That file is over 5 GB.'); return; }
  if (!f.size) { toast('That file is empty.'); return; }
  if (run) run.abort();
  if (queued && !sending) { queued = null; }
  file = f;
  hideProblem();
  draft.video = { name: f.name, size: f.size, type, status: 'uploading', progress: 0, dur: 0, w: 0, h: 0, thumb: '' };
  const v = draft.video;
  renderNew();
  v.facts = inspect(f).then((x) => { Object.assign(v, x); if (draft.video === v) { renderVideo(); if (v.status === 'ready') saveDraft(); } });
  startUpload();
}

async function startUpload() {
  const v = draft.video;
  if (!v || !file) return;
  const ctl = new AbortController();
  run = ctl;
  Object.assign(v, { status: 'uploading', progress: 0, error: '' });
  renderVideo(); hideProblem(); keepAwake(true);
  try {
    const url = await api.upload(file, v.type, v.name, (p) => { v.progress = p; if (draft.video === v) renderProgress(); }, ctl.signal);
    if (draft.video !== v || ctl.signal.aborted) return;
    Object.assign(v, { status: 'ready', url, at: Date.now() });
    await v.facts;
    if (draft.video !== v) return;
    saveDraft();
    renderVideo();
    if (queued) await send();
  } catch (e) {
    if (e.code === 'aborted' || draft.video !== v) return;
    Object.assign(v, { status: 'error', error: e.message });
    queued = null;
    renderVideo(); renderActions();
  } finally {
    if (run === ctl) { run = null; keepAwake(false); }
  }
}

function check() {
  const p = problem({ video: draft.video, caption: draft.caption, ytTitle: draft.ytTitle, targets: targets() });
  if (p) showProblem(p); else hideProblem();
  return !p;
}

async function submit(when) {
  if (queued || store.get('pending') || !check()) return;
  queued = { when };
  renderActions();
  if (draft.video.status === 'ready') await send();
}

async function send() {
  const q = queued;
  if (!q || !check()) { queued = null; renderActions(); return; }
  const ctl = new AbortController();
  sendCtl = ctl;
  const t = targets();
  const v = draft.video;
  try {
    let igUrl = '';
    if (needsShrink(v, t)) {
      renderActions('Making a smaller copy for Instagram');
      keepAwake(true);
      igUrl = await api.shrinkForInstagram(v.url, ctl.signal);
    }
    if (ctl.signal.aborted || queued !== q) return;
    const c = chosen();
    const body = buildPost({ video: v, caption: draft.caption, ytTitle: draft.ytTitle, ai: draft.ai, targets: t, accounts: Object.fromEntries(t.map((p) => [p, c[p].id])), when: q.when, igUrl });
    // Saved before sending: if the signal drops, the exact same request is sent again and can't post twice.
    store.set('pending', { key: uid(), body, at: Date.now(), thumb: v.thumb });
    await sendPending();
  } catch (e) {
    if (e.code !== 'aborted') showProblem(e.message);
    if (queued === q) queued = null;
    renderActions();
  } finally {
    if (sendCtl === ctl) sendCtl = null;
    if (!run) keepAwake(false);
  }
}

async function sendPending() {
  const p = store.get('pending');
  if (!p || sending) return;
  if (Date.now() - p.at > 23 * 36e5) { // the double-post guard lasts 24 hours
    store.del('pending'); queued = null; renderActions();
    toast('That post is too old to resend safely. Check Posts first.');
    return;
  }
  sending = true;
  queued = queued || { when: p.body.scheduledFor ? new Date(p.body.scheduledFor) : null };
  hideProblem();
  renderActions(p.body.scheduledFor ? 'Scheduling' : 'Sending');
  try {
    const post = await api.createPost(p.body, p.key);
    store.del('pending');
    rememberThumb(post.id, p.thumb);
    clearDraft();
    toast(p.body.publishNow ? 'Sent. Posting now.' : `Scheduled for ${whenText(new Date(p.body.scheduledFor))}`);
    sending = false; queued = null;
    show('posts');
  } catch (e) {
    if (!(e instanceof ApiError) || !e.unsure) store.del('pending'); // clearly refused, so nothing was posted
    sending = false; queued = null;
    showProblem(e.message);
    renderActions();
  }
}

function clearDraft() {
  Object.assign(draft, { caption: '', ytTitle: '', ai: false, video: null });
  file = null;
  $('file').value = $('caption').value = $('ytTitle').value = '';
  $('ai').checked = false;
  $('more').open = false;
  saveDraft();
}
function rememberThumb(id, thumb) {
  if (!id || !thumb) return;
  const all = store.get('thumbs', []).filter((x) => x[0] !== id);
  all.unshift([id, thumb]);
  store.set('thumbs', all.slice(0, 40));
}

/* ---------- time picker ---------- */
const localValue = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function pickTime({ title, start, button, onPick }) {
  const at = (days, h) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d; };
  const quick = [at(0, 12), at(0, 18), at(0, 21), at(1, 9), at(1, 12), at(1, 18)].filter((d) => d > Date.now() + 10 * 60000).slice(0, 4);
  const s = $('sheet');
  s.innerHTML = `<h1>${esc(title)}</h1><div class="chips">${quick.map((d, i) => `<button class="small" data-q="${i}">${whenText(d)}</button>`).join('')}</div>
    <label class="label" for="when">Date and time (${esc(zone())})</label><input id="when" type="datetime-local">
    <p id="whenMsg" class="state bad" role="alert"></p>
    <div class="stack"><button id="whenOk" class="btn primary"></button><button id="whenNo" class="btn">Cancel</button></div>`;
  const input = $('when');
  const read = () => (input.value ? new Date(input.value) : null);
  const refresh = () => { const d = read(); $('whenOk').textContent = d ? `${button} ${whenText(d)}` : button; $('whenMsg').textContent = ''; };
  input.value = localValue(start || quick[0]);
  input.min = localValue(new Date());
  input.oninput = refresh;
  s.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => { input.value = localValue(quick[+b.dataset.q]); refresh(); }; });
  $('whenOk').onclick = () => {
    const d = read();
    if (!d || Number.isNaN(d.getTime())) { $('whenMsg').textContent = 'Pick a date and time.'; return; }
    if (d.getTime() < Date.now() + 2 * 60000) { $('whenMsg').textContent = 'Pick a time at least 2 minutes from now.'; return; }
    s.close();
    onPick(d);
  };
  $('whenNo').onclick = () => s.close();
  refresh();
  s.showModal();
}
function confirmSheet(title, text, button, onYes) {
  const s = $('sheet');
  s.innerHTML = `<h1>${esc(title)}</h1><p class="dim">${esc(text)}</p><div class="stack"><button id="cYes" class="btn primary">${esc(button)}</button><button id="cNo" class="btn">Go back</button></div>`;
  $('cYes').onclick = () => { s.close(); onYes(); };
  $('cNo').onclick = () => s.close();
  s.showModal();
}

/* ---------- posts ---------- */
let postsTimer;
let postsLoading = false;
async function loadPosts() {
  clearTimeout(postsTimer);
  if (postsLoading || (!DEMO && !store.get('key'))) return;
  postsLoading = true;
  try { posts = await api.posts(); postsError = ''; } catch (e) { postsError = e.message; } finally { postsLoading = false; }
  const waiting = (posts || []).filter((p) => p.status === 'scheduled').length;
  $('postsBadge').hidden = !waiting;
  $('postsBadge').textContent = waiting;
  if (view === 'posts') renderPosts();
  clearTimeout(postsTimer);
  if (document.visibilityState === 'visible' && (posts || []).some((p) => isLive(p))) postsTimer = setTimeout(loadPosts, DEMO ? 1000 : 5000);
}

function renderPosts() {
  const el = $('viewPosts');
  if (!posts) { el.innerHTML = postsError ? `<div class="notice"><p>${esc(postsError)}</p><div class="row"><button class="small on" id="reload">Try again</button></div></div>` : '<p class="dim">Loading your posts</p>'; if ($('reload')) $('reload').onclick = () => { postsError = ''; renderPosts(); loadPosts(); }; return; }
  const list = posts.filter((p) => p.status !== 'draft');
  if (!list.length) { el.innerHTML = '<h1>No posts yet</h1><p class="dim">Videos you post or schedule show up here.</p>'; return; }
  const thumbs = new Map(store.get('thumbs', []));
  const soon = list.filter((p) => p.status === 'scheduled').sort((a, b) => new Date(a.scheduledFor) - new Date(b.scheduledFor));
  const rest = list.filter((p) => p.status !== 'scheduled');
  const card = (p) => {
    const t = new Date(p.scheduledFor);
    const editable = p.status === 'scheduled' && t.getTime() > Date.now() + 60000;
    const failed = p.status === 'failed' || p.status === 'partial';
    const dests = (p.platforms || []).map((d) => {
      const s = destState(p, d);
      const url = safeUrl(d.platformPostUrl);
      return `<div class="dest"><span class="name">${esc(nameOf(d.platform))}</span><span class="${s.cls}">${s.text}</span>${url && s.cls === 'ok' ? `<a href="${esc(url)}" target="_blank" rel="noopener">Open</a>` : ''}</div>${d.status === 'failed' && d.error ? `<p class="why">${esc(d.error.message || 'No reason given')}</p>` : ''}`;
    }).join('');
    return `<article class="post" data-id="${esc(p.id)}"><div class="thumb"></div><div class="body"><div class="cap">${esc(p.content || 'No caption')}</div><div class="when">${whenText(t)}</div>${dests}
      ${editable ? '<div class="row"><button class="small" data-a="time">Change time</button><button class="small" data-a="now">Post now</button><button class="small danger" data-a="cancel">Cancel</button></div>' : ''}
      ${failed ? '<div class="row"><button class="small on" data-a="retry">Try again</button></div>' : ''}</div></article>`;
  };
  el.innerHTML = (postsError ? `<div class="notice"><p>${esc(postsError)}</p></div>` : '') + (soon.length ? `<h2>Scheduled</h2>${soon.map(card).join('')}` : '') + (rest.length ? `<h2>Recent</h2>${rest.map(card).join('')}` : '');
  el.querySelectorAll('.post').forEach((node) => {
    const p = list.find((x) => x.id === node.dataset.id);
    const pic = thumbs.get(p.id) || safeUrl(p.mediaItems && p.mediaItems[0] && p.mediaItems[0].thumbnail);
    if (pic) node.querySelector('.thumb').style.backgroundImage = `url("${pic.replace(/["\\\n]/g, encodeURIComponent)}")`;
    const act = async (fn, ok) => { try { await fn(); toast(ok); } catch (e) { toast(e.message); } loadPosts(); };
    const on = (a, fn) => { const b = node.querySelector(`[data-a=${a}]`); if (b) b.onclick = fn; };
    const t = new Date(p.scheduledFor);
    on('time', () => pickTime({ title: 'Change time', start: t, button: 'Move to', onPick: (d) => act(() => api.updatePost(p.id, { scheduledFor: d.toISOString() }), `Moved to ${whenText(d)}`) }));
    on('now', () => confirmSheet('Post it now?', 'It goes out to every place on this post.', 'Post now', () => act(() => api.updatePost(p.id, { publishNow: true }), 'Posting now')));
    on('cancel', () => confirmSheet('Cancel this post?', (p.platforms.some((d) => d.platform === 'youtube') && t - Date.now() < 16 * 60000) ? 'YouTube gets the video up to 15 minutes early, so it may already be there. Check YouTube Studio after you cancel.' : 'It will not go out, and it is removed from this list.', 'Cancel post', () => act(() => api.deletePost(p.id), 'Cancelled')));
    on('retry', () => confirmSheet('Try the failed ones again?', 'Check first that the video is not already up on ' + p.platforms.filter((d) => d.status === 'failed').map((d) => nameOf(d.platform)).join(' or ') + ', so it does not post twice.', 'Try again', () => act(() => api.retryPost(p.id), 'Trying again')));
  });
}

/* ---------- accounts ---------- */
async function loadAccounts() {
  if (!DEMO && !store.get('key')) return;
  try { accounts = await api.accounts(); accountsError = ''; store.set('accounts', accounts); } catch (e) { accountsError = e.message; }
  if (view === 'accounts') renderAccounts();
  if (view === 'new' && !queued) renderNew();
}

function renderAccounts() {
  const c = chosen();
  const el = $('viewAccounts');
  el.innerHTML = `<h1>Accounts</h1>${accountsError ? `<div class="notice"><p>${esc(accountsError)}</p></div>` : ''}` + PLATFORMS.map((p) => {
    const a = c[p.id];
    const many = accounts.filter((x) => x.platform === p.id && x.isEnabled !== false).length > 1;
    const ok = a && works(a);
    const line = a ? (ok ? esc(a.username ? '@' + a.username.replace(/^@/, '') : a.displayName) : 'Needs a new sign-in') : p.id === 'instagram' ? 'Needs a Creator or Business account' : p.id === 'facebook' ? 'Posts to a Page, not a profile' : 'Not connected';
    return `<div class="acct" data-p="${p.id}">${ICONS[p.id]}<div class="who"><b>${p.name}</b><span class="${a && !ok ? 'bad' : ''}">${line}</span></div>${many ? '<button class="small" data-a="switch">Switch</button>' : ''}${ok ? '' : `<button class="small on" data-a="connect">${a ? 'Reconnect' : 'Connect'}</button>`}</div>`;
  }).join('') + `<p class="dim">Zernio includes 2 accounts free. Each one after that is $6 a month.</p>
    <div class="stack"><a class="btn" href="https://zernio.com/dashboard" target="_blank" rel="noopener">Open Zernio</a>${DEMO ? '' : '<button class="btn" id="forget">Remove key from this phone</button>'}</div>`;
  el.querySelectorAll('.acct').forEach((row) => {
    const p = row.dataset.p;
    const sw = row.querySelector('[data-a=switch]');
    if (sw) sw.onclick = () => {
      const list = accounts.filter((x) => x.platform === p && x.isEnabled !== false);
      const next = list[(list.findIndex((x) => x.id === c[p].id) + 1) % list.length];
      store.set('picked', { ...store.get('picked', {}), [p]: next.id });
      renderAccounts();
    };
    const b = row.querySelector('[data-a=connect]');
    if (b) b.onclick = async () => {
      b.disabled = true; b.textContent = 'Opening';
      try { const url = safeUrl(await api.connect(p, HOME, c[p] && c[p].id)); if (!url) throw new Error('No sign-in page came back. Try again.'); location.href = url; } catch (e) { accountsError = e.message; renderAccounts(); }
    };
  });
  if ($('forget')) $('forget').onclick = () => confirmSheet('Remove the key?', 'Scheduled posts still go out. You will need to paste a key to use the app again.', 'Remove key', () => { store.del('key'); store.del('accounts'); accounts = []; posts = null; show('new'); });
}

/** Page shown after signing in to TikTok, Instagram and so on. */
function connectReturn() {
  if (!params.has('connected') && !params.has('error')) return false;
  const bad = params.get('error');
  const p = PLATFORMS.find((x) => x.id === params.get('connected') || x.id === params.get('platform'));
  $('viewSetup').hidden = false;
  $('viewSetup').innerHTML = `<h1>${bad ? 'That did not connect' : esc((p ? p.name : 'Account') + ' is connected')}</h1><p class="dim">${bad ? esc(params.get('error_message') || bad) : 'Close this page to go back to Post All.'}</p><div class="stack"><a class="btn primary" href="${esc(HOME)}">Open Post All</a></div>`;
  history.replaceState(null, '', HOME);
  return true;
}

/* ---------- start ---------- */
$('demoBar').hidden = !DEMO;
$('tabNew').onclick = () => show('new');
$('tabPosts').onclick = () => show('posts');
$('gear').onclick = () => show('accounts');
$('file').onchange = (e) => { const f = e.target.files[0]; if (f && !sending) pickFile(f); e.target.value = ''; };
$('caption').oninput = (e) => { draft.caption = e.target.value; saveDraft(); hideProblem(); renderText(); };
$('ytTitle').oninput = (e) => { draft.ytTitle = e.target.value; saveDraft(); hideProblem(); };
$('ai').onchange = (e) => { draft.ai = e.target.checked; saveDraft(); };
$('btnNow').onclick = () => submit(null);
$('btnSchedule').onclick = () => { if (check()) pickTime({ title: 'When should it post?', button: 'Schedule', onPick: (d) => submit(d) }); };
$('busyStop').onclick = () => { if (sending) return; if (sendCtl) sendCtl.abort(); queued = null; renderActions(); toast('Stopped. Nothing was posted.'); };
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (run) keepAwake(true);
  loadAccounts(); loadPosts();
});
addEventListener('beforeunload', (e) => { if (run || sending) e.preventDefault(); });

if (!connectReturn()) { show('new'); loadAccounts(); loadPosts(); }
if ('serviceWorker' in navigator && !DEMO) navigator.serviceWorker.register('sw.js').catch(() => {});
