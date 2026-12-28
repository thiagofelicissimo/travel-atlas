// Saved copy first. A version takes over on the Update button or once the app is closed, so files of two versions
// never mix. A change only reaches devices if CACHE is bumped.
// Map tiles are not cached.
const CACHE = 'travel-map-v119';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'sync.js', 'manifest.webmanifest'];
// Big files that seldom change, each with the start of its SHA-256. A copy already on the device is reused
// when it matches, so an update only downloads what changed. After changing one of these, put its new value
// here (sha256sum <file> | cut -c1-16), or devices keep the old copy.
const KEPT = {
  'cities.json': '849dc133dac80153',
  'countries.json': '0428706bbaafd394',
  'flags.json': '79b891a0933ef384',
  'leaflet.js': 'db49d009c841f5ca',
  'leaflet.css': 'a783710282418482',
  'icon-192.png': '30d4848464cd836c',
  'icon-512.png': '79780540b0c73909'
};
const fresh = file => new Request(file, { cache: 'reload' });
const matches = async (response, hash) => response?.ok && [...new Uint8Array(await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer()))]
  .map(b => b.toString(16).padStart(2, '0')).join('').startsWith(hash);
async function install() {
  const cache = await caches.open(CACHE);
  await Promise.all([cache.addAll(FILES.map(fresh)), ...Object.entries(KEPT).map(async ([file, hash]) => {
    let copy = await caches.match(file);
    if (!await matches(copy, hash)) copy = await fetch(fresh(file));
    // A server still handing out the old file fails the install, which is tried again later
    if (!await matches(copy, hash)) throw new Error(`${file} is not the expected version`);
    await cache.put(file, copy);
  })]);
}
self.addEventListener('install', e => e.waitUntil(install()));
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
