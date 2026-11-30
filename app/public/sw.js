// Service worker: makes the app installable and lets the screens open offline.
// Network first for the app's own files (always the latest when online), cached copy when offline.
// Never cached: /api/* and /healthz (answers, grades, transcripts), other origins, anything but GET.
// /vendor/* (React, GSAP, Motion, Vanta) is left out on purpose: it is large and only decorates, so it is
// cached on first use instead, and the screens work without it.
const CACHE = 'gtb-shell-v3';
const SHELL = [
  '/', '/index.html', '/manifest.webmanifest',
  '/css/base.css', '/css/components.css', '/css/bits.css', '/css/screens.css',
  '/js/app.js', '/js/api.js', '/js/codeview.js', '/js/commands.js', '/js/components.js', '/js/dom.js', '/js/idb.js',
  '/js/pitch.js', '/js/recorder.js', '/js/report.js', '/js/stt-live.js', '/js/tts.js', '/js/ui.js', '/js/viva.js', '/js/wav.js', '/js/interviewer.js',
  '/js/islands.js', '/js/fx.js', '/js/bits/SplitText.js', '/js/bits/SpotlightCard.js', '/js/bits/CountUp.js', '/js/bits/AeroShards.js',
  '/js/bits/HoldButton.js', '/js/bits/LatticeLoader.js', '/js/bits/RubberSegment.js',
  '/fonts/plex-sans.woff2', '/fonts/plex-mono-400.woff2', '/fonts/plex-mono-500.woff2',
  '/icons/icon-192.png', '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  // One missing file must not block installing, so add them one by one.
  event.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;
  // Video uses Range requests (206 partial responses), which the Cache API cannot store: let the browser fetch them.
  if (req.headers.has('range')) return;
  event.respondWith(fetch(req).then((res) => {
    if (res.status === 200 && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  }).catch(async () => (await caches.match(req)) || (req.mode === 'navigate' ? caches.match('/index.html') : Response.error())));
});
