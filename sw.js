/* Offline cache service worker for Open Source Hub + hosted offline web apps */
const CACHE = 'oshub-v3-android';
const PRECACHE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './config.js',
  './apps.json',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './apps-web/pdfstudio-acrobat-pro/',
  './apps-web/pdfstudio-acrobat-pro/index.html',
  './apps-web/docstudio-word-pro/',
  './apps-web/docstudio-word-pro/index.html',
  './apps-web/sheetstudio-excel-pro/',
  './apps-web/sheetstudio-excel-pro/index.html',
  './apps-web/slidestudio-powerpoint-pro/',
  './apps-web/slidestudio-powerpoint-pro/index.html',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-first with offline cache fallback so updates arrive when online and Airplane Mode still works.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html')))
  );
});
