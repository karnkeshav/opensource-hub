/* Offline cache & Android Web Share Target router for Open Source Hub */
const CACHE = 'oshub-v4-android';
const PRECACHE = [
  './',
  './index.html',
  './mobile-guide.html',
  './styles.css',
  './app.js',
  './config.js',
  './apps.json',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './guide-images/step1-install.png',
  './guide-images/step2-share.png',
  './guide-images/step3-docstudio.png',
  './guide-images/step4-pdfstudio.png',
  './guide-images/step5-sheetstudio.png',
  './guide-images/step6-slidestudio.png',
  './apps-web/pdfstudio-acrobat-pro/',
  './apps-web/pdfstudio-acrobat-pro/index.html',
  './apps-web/docstudio-word-pro/',
  './apps-web/docstudio-word-pro/index.html',
  './apps-web/sheetstudio-excel-pro/',
  './apps-web/sheetstudio-excel-pro/index.html',
  './apps-web/slidestudio-powerpoint-pro/',
  './apps-web/slidestudio-powerpoint-pro/index.html',
];

function routeApp(files) {
  if (!files.length) return './';
  const first = files[0];
  const name = (first.name || '').toLowerCase();
  const type = (first.type || '').toLowerCase();
  if (name.endsWith('.docx') || name.endsWith('.txt') || /\.html?$/.test(name) || type.includes('wordprocessingml')) return './apps-web/docstudio-word-pro/?shared=1';
  if (name.endsWith('.xlsx') || name.endsWith('.csv') || name.endsWith('.tsv') || type.includes('spreadsheetml') || type === 'text/csv') return './apps-web/sheetstudio-excel-pro/?shared=1';
  if (name.endsWith('.pptx') || type.includes('presentationml')) return './apps-web/slidestudio-powerpoint-pro/?shared=1';
  if (name.endsWith('.pdf') || type === 'application/pdf' || type.startsWith('image/')) return './apps-web/pdfstudio-acrobat-pro/?shared=1';
  return './apps-web/docstudio-word-pro/?shared=1';
}

function storeShared(items) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('oshub-shared', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('files')) req.result.createObjectStore('files');
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put({ items, at: Date.now() }, 'latest');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
    req.onerror = () => reject(req.error);
  });
}

async function handleShare(req) {
  try {
    const form = await req.formData();
    const raw = form.getAll('file').filter((f) => f && typeof f.arrayBuffer === 'function');
    if (!raw.length) return Response.redirect('./mobile-guide.html', 303);
    const items = await Promise.all(raw.map(async (f) => ({
      name: f.name || 'shared-file',
      type: f.type || 'application/octet-stream',
      bytes: await f.arrayBuffer(),
    })));
    await storeShared(items);
    return Response.redirect(routeApp(items), 303);
  } catch {
    return Response.redirect('./mobile-guide.html', 303);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE).catch(() => {})).then(() => self.skipWaiting())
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
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.method === 'POST' && url.pathname.endsWith('/share-receive')) {
    event.respondWith(handleShare(req));
    return;
  }
  if (req.method !== 'GET') return;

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
