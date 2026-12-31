/* Hält die App-Dateien für den Start ohne Netz bereit. Wetterdaten laufen nicht hierüber. */
const NAME = 'wetter-1', FILES = ['./', 'index.html', 'app.js', 'leaflet.js', 'leaflet.css', 'manifest.json', 'icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(NAME).then(x => x.put(e.request, c)) } return r }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
