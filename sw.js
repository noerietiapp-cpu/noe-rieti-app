// Service worker minimale: cache della sola interfaccia (mai dati personali).
// L'app funziona da link, senza installazione obbligatoria.
const CACHE = 'noe-rieti-210-v12';
const ASSETS = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/firebase-config.js',
  'manifest.webmanifest', 'assets/logo-noe.png', 'assets/logo-pc-lazio.png',
  'assets/logo-regione-lazio.png', 'assets/icon-192.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.match(e.request).then(cached => {
    const network = fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    });
    return cached || network;
  }));
});
