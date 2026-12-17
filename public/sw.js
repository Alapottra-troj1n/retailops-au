// Renamed with the RetailOps AU rebrand. The name change is also what ships the
// new icons: they are served cache-first, and `activate` deletes every cache
// that is not this one, so installed apps drop the old artwork on next launch.
const CACHE_NAME = 'retailops-au-cache-v1';
const ASSETS_TO_CACHE = [
  '/manifest.json',
  '/icons/icon-192x192.png',
  '/icons/icon-512x512.png'
];

self.addEventListener('install', (event) => {
  // Skip waiting immediately so this SW activates without requiring all tabs to close
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
});

self.addEventListener('activate', (event) => {
  // Immediately take control of all open clients
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      // Clean up old caches from previous versions
      caches.keys().then((cacheNames) => {
        return Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        );
      }),
    ])
  );
});

self.addEventListener('fetch', (event) => {
  // Only cache GET requests and skip API calls, auth requests, and cross-origin requests
  const url = new URL(event.request.url);
  const isApiCall = url.pathname.startsWith('/api/');
  const isNonGet = event.request.method !== 'GET';
  const isCrossOrigin = url.origin !== self.location.origin;

  if (isApiCall || isNonGet || isCrossOrigin) {
    // Pass through directly - never cache these
    return;
  }

  event.respondWith(
    caches.match(event.request).then((response) => {
      return response || fetch(event.request);
    })
  );
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  try {
    const data = event.data.json();
    const options = {
      body: data.body || 'New notification from RetailOps AU',
      icon: '/icons/icon-192x192.png',
      badge: '/icons/icon-192x192.png',
      vibrate: [100, 50, 100],
      data: {
        url: data.url || '/'
      }
    };

    event.waitUntil(
      self.registration.showNotification(data.title || 'RetailOps AU', options)
    );
  } catch (err) {
    console.error('Push event error:', err);
    // Fallback for non-JSON data
    const text = event.data.text();
    event.waitUntil(
      self.registration.showNotification('RetailOps AU', {
        body: text,
        icon: '/icons/icon-192x192.png'
      })
    );
  }
});

/*
 * The browser renewed (or dropped) this device's push subscription. Without
 * this handler the server kept pushing to the dead endpoint, the push service
 * answered 410, the row was deleted, and the device got nothing until someone
 * pressed Enable again. Re-subscribe with the same key and tell the server,
 * naming the old endpoint so it is removed. If this fails, the app re-syncs
 * the next time it is opened (PushNotificationManager).
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const previous = event.oldSubscription;
      let next = event.newSubscription;
      if (!next) {
        const key = previous && previous.options && previous.options.applicationServerKey;
        if (!key) return;
        next = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      await fetch('/api/notifications/subscribe', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: next.toJSON(), previous_endpoint: previous ? previous.endpoint : null }),
      });
    } catch (err) {
      console.error('pushsubscriptionchange failed:', err);
    }
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      const target = new URL(url, self.location.origin).href;
      for (const client of clientList) {
        if (client.url === target && 'focus' in client) return client.focus();
      }
      // An app window is open on another page: bring it forward on this link.
      const open = clientList.find((c) => 'navigate' in c && 'focus' in c);
      if (open) return open.focus().then((c) => (c || open).navigate(target));
      if (clients.openWindow) return clients.openWindow(target);
    })
  );
});
