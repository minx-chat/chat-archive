
const scope = self.registration.scope;
const prefix = 'minx-archive-shell:' + scope + ':';
const key = prefix + "archive-620a77bc6f6dc608";
const urls = ["assets/App-35fWVtEK.css","assets/App-xt-ZUmJi.js","assets/archive.js","assets/embed.js","brand/Bodoni-Moda-OFL.txt","brand/DM-Sans-OFL.txt","brand/README.md","brand/bodoni-moda-italic.woff2","brand/dm-sans.woff2","brand/hero.webp","brand/logo.svg","brand/runtime-licenses.txt","candy-chat-saver/index.html","candy-chat-saver/install.css","index.html"].map(path => new URL(path, scope).href);
const home = new URL('index.html', scope).href;
self.addEventListener('install', event => event.waitUntil(caches.open(key).then(cache => cache.addAll(urls)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(prefix) && k !== key).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const r = event.request;
  if (r.method !== 'GET') return;
  if (r.mode === 'navigate' && new URL(r.url).pathname === new URL(scope).pathname) {
    event.respondWith(caches.open(key).then(cache => cache.match(home)).then(found => found || Response.error()));
  } else if (urls.includes(r.url)) {
    event.respondWith(caches.open(key).then(cache => cache.match(r.url)).then(found => found || Response.error()));
  }
});
