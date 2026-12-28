self.addEventListener('install', event => {
  event.waitUntil(caches.open(name).then(cache => cache.addAll(
    ['index.html', ...assets].map(path => new Request(path, { cache: 'reload', credentials: 'omit' }))
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('sapphire-shell-') && key !== name)
    .map(key => caches.delete(key)))));
});

const scope = self.registration.scope;
const files = new Set(assets.map(path => new URL(path, scope).href));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (files.has(request.url)) {
    event.respondWith(caches.open(name).then(async cache => await cache.match(request) || fetch(request)));
  } else if (request.mode === 'navigate' && [scope, scope + 'index.html'].includes(request.url)) {
    event.respondWith(fetch(request).catch(async () => (await caches.open(name)).match('index.html')));
  }
});
