// Service Worker v10.0 — Cek Kesiapan Kamar RS Khusus Bedah SS Medika
const CACHE_NAME = 'cek-kamar-ssmedika-v10.12.3';
const ROLE_META_URL = '/__ck_role.json';
const STATIC_ASSETS = [
  './',
  './index.html',
  './app.js?v=10.12.3',
  './manifest.json',
  './192x192.png',
  './512x512.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== 'ck-role-meta').map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.url.includes('supabase.co')) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req))
  );
});

async function getStoredDeviceRole() {
  try {
    const cache = await caches.open('ck-role-meta');
    const res = await cache.match(ROLE_META_URL);
    if (!res) return '';
    const data = await res.json();
    return String(data?.role || '').toLowerCase();
  } catch (e) {
    return '';
  }
}

// Push notification 1x saja sesuai role perangkat yang login
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = { title: 'Cek Kesiapan Kamar', body: event.data ? event.data.text() : 'Tugas baru masuk' };
  }

  const title = payload.title || 'Cek Kesiapan Kamar — SS Medika';
  const body = payload.body || 'Ada pembaruan status kamar.';
  const tag = payload.tag || ('ck-push-' + Date.now());
  const roles = Array.isArray(payload.roles) ? payload.roles.map(r => String(r).toLowerCase()) : [];

  event.waitUntil((async () => {
    const deviceRole = await getStoredDeviceRole();
    if (roles.length > 0 && deviceRole && !roles.includes(deviceRole)) {
      return; // Abaikan notifikasi yang bukan untuk role akun di perangkat ini
    }

    await Promise.all([
      self.registration.showNotification(title, {
        body,
        icon: './192x192.png',
        badge: './192x192.png',
        tag,
        renotify: true,
        requireInteraction: true,
        vibrate: [300, 100, 300, 100, 300],
        data: { url: payload.url || './', roles }
      }),
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => {
          client.postMessage({
            type: 'SPEAK_NOTIFICATION',
            text: payload.spokenText || body,
            roles,
            tag
          });
        });
      })
    ]);
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || './';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
