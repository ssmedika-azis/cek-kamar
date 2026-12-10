const CACHE_NAME = 'cek-kamar-v8.8';
const CORE_ASSETS = [
  './',
  './index.html',
  './app.js?v=8.8',
  './app_v86_patch.js?v=8.8',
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
    unit_name: '',
    floor: '',
    teknisi_items: '',
    url: './',
    tag: 'cek-kamar-panggilan'
  };

  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = Object.assign(payload, parsed);
    }
  } catch (e) {
    if (event.data) payload.body = event.data.text();
  }

  // Format kalimat natural Bahasa Indonesia agar dibacakan jelas oleh Android TTS / Audify / ByVoice
  const roomClean = String(payload.unit_name || '').replace(/^kamar\s*/i, '').trim();
  const floorClean = String(payload.floor || '').replace(/^lantai\s*/i, '').trim();
  const roomPart = roomClean ? `kamar ${roomClean}` : '';
  const floorPart = floorClean ? ` lantai ${floorClean}` : '';
  const techPart = payload.teknisi_items ? `. Tugas teknisi: ${payload.teknisi_items}` : '';

  const finalTitle = payload.title || (roomPart ? `Siapkan ${roomPart}${floorPart}` : 'Panggilan Tugas Kamar');
  const finalBody = payload.body || (roomPart
    ? `Perhatian, siapkan ${roomPart}${floorPart}${techPart}.`
    : 'Segera cek aplikasi Cek Kesiapan Kamar.');

  const textToSpeak = payload.spokenText || (roomPart
    ? `Perhatian, siapkan ${roomPart}${floorPart}${techPart}.`
    : `${finalTitle}. ${finalBody}`);

  // Gunakan tag unik per kamar agar setiap panggilan baru tetap bergetar & membangunkan layar
  const dynamicTag = roomClean ? `cek-kamar-panggilan-${roomClean}` : (payload.tag || 'cek-kamar-panggilan');

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(finalTitle, {
        body: finalBody,
        icon: './192x192.png',
        badge: './192x192.png',
        tag: dynamicTag,
        renotify: true,
        requireInteraction: true,
        silent: false,
        vibrate: [800, 300, 800, 300, 800, 300, 1000],
        actions: [
          { action: 'open_and_speak', title: '🔊 Buka & Bacakan Tugas' }
        ],
        data: {
          url: payload.url || './',
          spokenText: textToSpeak
        }
      }),
      // Kirim perintah suara TTS ke tab aplikasi jika masih terbuka di latar belakang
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
      self.registration.showNotification(data.title || 'Panggilan Tugas Kamar', {
        body: data.body || '',
        icon: './192x192.png',
        badge: './192x192.png',
        tag: data.tag || 'cek-kamar-panggilan',
        renotify: true,
        requireInteraction: true,
        silent: false,
        vibrate: [800, 300, 800, 300, 800, 300, 1000],
        actions: [
          { action: 'open_and_speak', title: '🔊 Buka & Bacakan Tugas' }
        ],
        data: {
          url: data.url || './',
          spokenText: data.spokenText || `${data.title || ''}. ${data.body || ''}`
        }
      })
    );
  }
});

// Membuka atau memfokuskan tab aplikasi saat notifikasi diketuk & otomatis membacakan tugasnya
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const baseUrl = (event.notification.data && event.notification.data.url) || './';
  const spokenText = (event.notification.data && event.notification.data.spokenText) || '';

  // Sisipkan parameter ?speak=... pada URL agar jika aplikasi baru dibuka dari keadaan mati total, halaman langsung membacakan tugasnya
  let targetUrl = baseUrl;
  if (spokenText) {
    const sep = baseUrl.includes('?') ? '&' : '?';
    targetUrl = `${baseUrl}${sep}speak=${encodeURIComponent(spokenText)}`;
  }

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          if (spokenText) {
            client.postMessage({ type: 'SPEAK_NOTIFICATION', text: spokenText });
          }
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl);
    })
  );
});
