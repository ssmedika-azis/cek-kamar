// Service Worker v9.0 — Cek Kesiapan Kamar (RS Khusus Bedah SS Medika)
const CACHE_NAME = 'cek-kamar-v9.5';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './app.js?v=9.5',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS_TO_CACHE).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});

// Menerima Web Push saat aplikasi tertutup / layar HP terkunci
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Cek Kesiapan Kamar',
    body: 'Ada pembaruan status kamar.',
    target_roles: [],
    event_id: String(Date.now()),
    speak_text: ''
  };

  if (event.data) {
    try {
      payload = Object.assign(payload, event.data.json());
    } catch (e) {
      payload.body = event.data.text();
    }
  }

  const options = {
    body: payload.body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: 'cek-kamar-' + (payload.event_id || Date.now()),
    renotify: false,
    data: payload
  };

  event.waitUntil(
    self.registration.showNotification(payload.title, options).then(async () => {
      const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of clientList) {
        client.postMessage({
          type: 'SPEAK_NOTIFICATION',
          payload: payload
        });
      }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./');
    })
  );
});
