// Opens the app fast and offline. Bump VERSION when files change. Posting traffic is never touched or cached.
const VERSION = 'post-all-v1';
const SHELL = ['./', './index.html', './styles.css', './app.js', './api.js', './rules.js', './manifest.webmanifest', './icons/icon-192.png', './icons/apple-touch-icon.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
// Only clears this app's own old copies: other apps on the same address keep theirs.
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x.startsWith('post-all-') && x !== VERSION).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.search) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(VERSION).then((c) => c.put(e.request, copy))); }
    return res;
  }).catch(() => caches.open(VERSION).then((c) => c.match(e.request)).then((r) => r || Response.error())));
});
