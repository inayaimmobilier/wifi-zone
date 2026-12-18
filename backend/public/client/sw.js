// Mon Wi-Fi : l'écran de l'application s'ouvre même si le réseau est lent (les données viennent toujours du serveur).
const C = 'monwifi-v24', FILES = ['./', 'index.html', 'client.css', 'client.js', 'icon.svg', 'icon-192.png', '/tokens.css',
  '/fonts/barlow-condensed-latin-500-normal.woff2', '/fonts/barlow-condensed-latin-700-normal.woff2'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(C).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== C).map((x) => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !(u.pathname.startsWith('/client/') || u.pathname === '/tokens.css' || u.pathname.startsWith('/fonts/')) || u.pathname.endsWith('.apk')) return;
  // réseau d'abord (toujours la dernière version) ; si le réseau met plus de 2,5 s (ou ne répond pas) : copie locale
  // tout de suite, la version du réseau est gardée pour la prochaine ouverture
  const net = fetch(e.request).then((r) => { if (r.ok) { const x = r.clone(); caches.open(C).then((c) => c.put(e.request, x)); } return r; });
  e.waitUntil(net.catch(() => {}));
  e.respondWith(new Promise((ok) => {
    let done = false;
    const local = () => caches.match(e.request, { ignoreSearch: true });
    const t = setTimeout(() => local().then((m) => { if (m && !done) { done = true; ok(m); } }), 2500);
    net.then((r) => { if (!done) { done = true; clearTimeout(t); ok(r); } })
      .catch(() => local().then((m) => { if (!done) { done = true; clearTimeout(t); ok(m || Response.error()); } }));
  }));
});
