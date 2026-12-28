'use strict';
// Only the recorder shell. Audio belongs in IndexedDB and is never queued for upload.
const cacheName = 'spool-recorder-v26';
const shell = ['/record/', '/record/app.webmanifest', '/record/icon-192.png', '/record/icon-512.png',
  '/record/device.js', '/record/capture.js', '/record/record.css', '/record/record.js',
  '/record/words.js', '/record/captions.js', '/record/backup.js', '/record/story.js',
  '/coast.js', '/thread.js', '/night.js', '/stage.css', '/daylight.webp', '/evening.webp', '/daylight-map.png',
  '/sunlight.webp', '/twilight.webp', '/sunlight-map.png',
  '/record/shore.webp', '/record/moonbay.webp', '/shore-map.png',
  '/surface.css', '/surface.js', '/onest.woff2', '/poltawski.woff2', '/spool.svg'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(shell.map(path => new Request(path, {cache:'reload', redirect:'error'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('spool-recorder-') && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
      url.search || !shell.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(event.request)) || fetch(event.request);
  })());
});
