// Rimozione della vecchia cache: l'app deve sempre caricarsi dal link.
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map(k => caches.delete(k)));
    await self.registration.unregister();
    const clients = await self.clients.matchAll({ type: 'window' });
    clients.forEach(c => c.navigate(c.url));
  })());
});

// Versione anti-cache 55 (doppio login email/codice tesserino): forza pulizia cache sui dispositivi.
