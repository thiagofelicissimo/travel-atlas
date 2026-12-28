// Saved copy first. Each version is downloaded whole and takes over on the Update button or once the app is closed,
// so files of two versions never mix. A change only reaches devices if CACHE is bumped.
// Map tiles are not cached.
const CACHE = 'travel-map-v110';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'sync.js', 'leaflet.js', 'leaflet.css', 'cities.json', 'countries.json', 'flags.json', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
// The Update button in the app
self.addEventListener('message', e => { if (e.data === 'update') self.skipWaiting(); });
// Delete earlier versions. Other apps on this address keep their caches.
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => k.startsWith('travel-map-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE)
    .then(c => c.match(e.request, { ignoreSearch: e.request.mode === 'navigate' }))
    .then(hit => hit || fetch(e.request)));
});
