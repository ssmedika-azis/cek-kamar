const CACHE_NAME = 'cek-kamar-v8.5';
const CORE_ASSETS = [
  './',
  './index.html',
  './app.js?v=8.5',
  './manifest.json',
  './192x192.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(CORE_ASSETS.map((asset) => cache.add(asset)))
    )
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
  const url = new URL(event.request.url);
  if (url.hostname.includes('supabase.co')) return;

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});

// Menerima Background Web Push saat aplikasi ditutup / layar HP terkunci
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Cek Kesiapan Kamar',
    body: 'Ada tugas atau pembaruan status kamar baru.',
    spokenText: '',
    url: './',
    tag: 'cek-kamar-push-' + Date.now()
  };

  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = Object.assign(payload, parsed);
    }
  } catch (e) {
    if (event.data) payload.body = event.data.text();
  }

  // Susun kalimat natural Bahasa Indonesia agar dibacakan jelas oleh sistem Android / Audify / ByVoice
  const roomPart = payload.unit_name ? `Kamar ${payload.unit_name}` : '';
  const floorPart = payload.floor ? ` ${payload.floor}` : '';
  const techPart = payload.teknisi_items ? `. Tugas teknisi: ${payload.teknisi_items}` : '';
  const finalTitle = payload.title || (roomPart ? `Siapkan ${roomPart}${floorPart}` : 'Tugas Kesiapan Kamar');
  const finalBody = payload.body || (roomPart
    ? `Perhatian petugas, siapkan ${roomPart}${floorPart}${techPart}.`
    : 'Segera cek aplikasi Cek Kesiapan Kamar.');
  const textToSpeak = payload.spokenText || `${finalTitle}. ${finalBody}`;

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(finalTitle, {
        body: finalBody,
        icon: './192x192.png',
        badge: './192x192.png',
        tag: payload.tag,
        renotify: true,
        requireInteraction: true,
        silent: false,
        vibrate: [400, 150, 400, 150, 600],
        data: { url: payload.url || './' }
      }),
      // Kirim perintah suara ke tab aplikasi jika masih terbuka di latar belakang
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
        windowClients.forEach((client) => {
          client.postMessage({
            type: 'SPEAK_NOTIFICATION',
            text: textToSpeak,
            title: finalTitle,
            body: finalBody
          });
        });
      })
    ])
  );
});

// Pesan langsung dari halaman foreground ke Service Worker
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SHOW_ALERT') {
    event.waitUntil(
      self.registration.showNotification(data.title || 'Cek Kesiapan Kamar', {
        body: data.body || '',
        icon: './192x192.png',
        badge: './192x192.png',
        tag: data.tag || 'cek-kamar-alert',
        renotify: true,
        requireInteraction: true,
        silent: false,
        vibrate: [400, 150, 400, 150, 600],
        data: { url: data.url || './' }
      })
    );
  }
});

// Membuka atau memfokuskan tab aplikasi saat notifikasi diketuk
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});
