// Talks to the posting service (Zernio API v2). The key lives only in this phone's app storage.
const BASE = 'https://api.zernio.com/v2';

export class ApiError extends Error {
  constructor(message, { code = 'unknown', status = 0, unsure = false } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.unsure = unsure; // true = the service may have received it, so only ever resend with the same key
  }
}

const FRIENDLY = {
  invalid_credentials: 'The key was not accepted. Paste it again under Accounts.',
  duplicate_content: 'This same video and caption already went to one of these accounts in the last 24 hours.',
  rate_limited: 'Too many requests right now. Wait a minute and try again.'
};

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function realApi(getKey) {
  async function call(method, path, body, idem) {
    const headers = { Authorization: 'Bearer ' + getKey() };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idem) headers['Idempotency-Key'] = idem;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 60000);
    let res, text;
    try {
      res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal, cache: 'no-store' });
      text = await res.text();
    } catch (e) {
      throw new ApiError('No connection. Check your signal and try again.', { code: 'network', unsure: true });
    } finally {
      clearTimeout(t);
    }
    let json = null;
    try { json = text ? JSON.parse(text) : {}; } catch (e) { /* handled below */ }
    if (!res.ok) {
      const err = (json && json.error) || {};
      const code = err.code || 'http_' + res.status;
      throw new ApiError(FRIENDLY[code] || err.message || `The posting service had a problem (${res.status}).`,
        { code, status: res.status, unsure: res.status >= 500 || res.status === 429 || code === 'idempotency_conflict' });
    }
    if (!json) throw new ApiError('The posting service sent a reply I could not read.', { code: 'bad_reply', unsure: true });
    return json;
  }

  return {
    demo: false,
    async accounts() {
      return (await call('GET', '/accounts?category=social&limit=100')).data;
    },
    async connect(platform, redirectUrl, reconnectAccountId) {
      const profiles = (await call('GET', '/profiles?limit=100')).data;
      const profile = profiles.find((p) => p.isDefault) || profiles[0];
      const body = { platform, redirectUrl };
      if (profile) body.profileId = profile.id;
      if (reconnectAccountId) body.reconnectAccountId = reconnectAccountId;
      if (platform === 'facebook') { body.hostedSelection = true; body.singleSelection = true; }
      return (await call('POST', '/connections', body)).authUrl;
    },
    /** Upload one file. onProgress(0..1). signal aborts it. */
    async upload(file, type, name, onProgress, signal) {
      let last;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (signal.aborted) throw new ApiError('Stopped', { code: 'aborted' });
        if (attempt) await sleep(1500 * attempt);
        try {
          const up = await call('POST', '/media/uploads', { filename: name, contentType: type, size: file.size }, uid());
          await put(up.uploadUrl, file, type, onProgress, signal);
          for (let i = 0; ; i++) {
            try { return (await call('POST', `/media/uploads/${encodeURIComponent(up.id)}/complete`)).url; } catch (e) {
              if (i >= 4 || !(e.status === 404 || e.unsure)) throw e;
              await sleep(1000 * (i + 1));
            }
          }
        } catch (e) {
          if (e.code === 'aborted' || (e.status >= 400 && e.status < 500 && ![404, 408, 429].includes(e.status) && e.code !== 'storage')) throw e;
          last = e;
        }
      }
      throw last;
    },
    /** Make a smaller copy Instagram accepts. */
    async shrinkForInstagram(url, signal) {
      let job = await call('POST', '/media/preparations', { url, target: 'instagram' }, uid());
      const end = Date.now() + 15 * 60000;
      let misses = 0;
      while (job.status === 'queued' || job.status === 'running') {
        if (signal.aborted) throw new ApiError('Stopped', { code: 'aborted' });
        if (Date.now() > end) throw new ApiError('Making a smaller copy for Instagram took too long. Try again, or turn Instagram off.');
        await sleep(4000);
        try { job = await call('GET', '/jobs/' + encodeURIComponent(job.id)); misses = 0; } catch (e) { if (!e.unsure || ++misses > 5) throw e; }
      }
      if (job.status !== 'succeeded' || !job.result || !job.result.url) {
        throw new ApiError('Instagram could not take this video: ' + ((job.errors && job.errors[0] && job.errors[0].message) || 'unknown reason') + ' Turn Instagram off or pick a smaller file.');
      }
      return job.result.url;
    },
    createPost: (body, key) => call('POST', '/posts', body, key),
    async posts() { return (await call('GET', '/posts?limit=30&sort=scheduled-desc')).data; },
    updatePost: (id, body) => call('PATCH', '/posts/' + encodeURIComponent(id), body),
    deletePost: (id) => call('DELETE', '/posts/' + encodeURIComponent(id)),
    retryPost: (id) => call('POST', `/posts/${encodeURIComponent(id)}/retries`, {})
  };
}

function put(url, file, type, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    let timer;
    const done = (fn, v) => { clearTimeout(timer); signal.removeEventListener('abort', stop); fn(v); };
    const fail = (msg, code = 'storage') => done(reject, new ApiError(msg, { code }));
    const stop = () => { x.onabort = null; x.abort(); fail('Stopped', 'aborted'); };
    const watch = (ms) => { clearTimeout(timer); timer = setTimeout(() => { x.onabort = null; x.abort(); fail('The upload stalled. Check your signal.'); }, ms); };
    x.open('PUT', url);
    x.setRequestHeader('Content-Type', type);
    x.upload.onprogress = (e) => { watch(e.loaded >= e.total ? 180000 : 60000); if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? done(resolve) : fail(`The upload was refused (${x.status}).`));
    x.onerror = () => fail('The upload was cut off. Check your signal.');
    x.onabort = () => fail('The upload was cut off. Keep the app open while it uploads.');
    signal.addEventListener('abort', stop);
    watch(60000);
    x.send(file);
  });
}

/** Pretend service for the demo: same shape, nothing leaves the phone. */
export function demoApi() {
  const accounts = ['tiktok', 'instagram', 'youtube', 'facebook'].map((p) => ({ id: 'demo_' + p, platform: p, username: 'demo', displayName: 'Demo account', status: 'connected', isEnabled: true, needsReconnection: false }));
  let posts = [];
  const go = (post) => {
    post.status = 'publishing';
    post.platforms.forEach((d, i) => { d.status = 'processing'; setTimeout(() => { d.status = 'published'; if (post.platforms.every((x) => x.status === 'published')) post.status = 'published'; }, 1500 + i * 1100); });
  };
  const copy = (v) => JSON.parse(JSON.stringify(v));
  return {
    demo: true,
    accounts: async () => copy(accounts),
    connect: async () => null,
    async upload(file, type, name, onProgress, signal) {
      for (let i = 1; i <= 20; i++) { await sleep(110); if (signal.aborted) throw new ApiError('Stopped', { code: 'aborted' }); onProgress(i / 20); }
      return 'https://example.com/demo.mp4';
    },
    shrinkForInstagram: async (url) => { await sleep(1500); return url; },
    async createPost(body) {
      const post = { id: 'demo_' + uid(), content: body.content, scheduledFor: body.scheduledFor || new Date().toISOString(), status: 'scheduled', mediaItems: [], platforms: body.platforms.map((p) => ({ platform: p.platform, status: 'pending', platformPostUrl: null, error: null })) };
      posts.unshift(post);
      if (body.publishNow) go(post);
      return copy(post);
    },
    posts: async () => copy(posts),
    async updatePost(id, b) { const p = posts.find((x) => x.id === id); if (b.publishNow) { p.scheduledFor = new Date().toISOString(); go(p); } else p.scheduledFor = b.scheduledFor; return copy(p); },
    async deletePost(id) { posts = posts.filter((x) => x.id !== id); return { id, deleted: true }; },
    retryPost: async () => ({})
  };
}
