// Mon Wi-Fi : l'écran de l'application s'ouvre même si le réseau est lent (les données viennent toujours du serveur).
const C = 'monwifi-v11', FILES = ['./', 'index.html', 'client.css', 'client.js', 'icon.svg', 'icon-192.png', '/tokens.css',
  '/fonts/barlow-condensed-latin-500-normal.woff2', '/fonts/barlow-condensed-latin-700-normal.woff2'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== C).map((x) => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !(u.pathname.startsWith('/client/') || u.pathname === '/tokens.css' || u.pathname.startsWith('/fonts/')) || u.pathname.endsWith('.apk')) return;
  // réseau d'abord (toujours la dernière version), copie locale si le réseau ne répond pas
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const x = r.clone(); caches.open(C).then((c) => c.put(e.request, x)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
