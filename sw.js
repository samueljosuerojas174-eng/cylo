/* ============================================================================
   Cylo Service Worker â€” Offline-First App Shell Caching (GitHub Pages & iOS Safe)
   Strictly relative ./ asset paths; excludes optional private seed data and
   never caches Supabase Auth, PostgREST, or Realtime endpoints.
   ============================================================================ */

const CACHE_NAME = 'cylo-shell-v8';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './assets/icon.svg',
  './assets/logo.svg',
  './assets/apple-touch-icon.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './css/tokens.css',
  './css/base.css',
  './css/views.css',
  './js/1-config.js',
  './js/2-store-sync.js',
  './js/3-prediction.js',
  './js/4-calendar.js',
  './js/5-ui-sheets.js',
  './js/6-app.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

function isSupabaseRequest(url) {
  return (
    url.hostname.endsWith('.supabase.co') ||
    url.hostname.endsWith('.supabase.in') ||
    url.pathname.includes('/rest/v1/') ||
    url.pathname.includes('/auth/v1/') ||
    url.pathname.includes('/realtime/v1/')
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never cache or intercept Supabase Auth, REST, or Realtime traffic
  if (isSupabaseRequest(url)) return;

  // Only handle same-origin static requests
  if (url.origin !== self.location.origin) return;

  // HTML navigation requests: serve cached shell immediately when offline, revalidate in background
  const isHtmlNav =
    req.mode === 'navigate' &&
    (url.pathname.endsWith('/') || url.pathname.endsWith('.html') || !/\.[a-z0-9]+$/i.test(url.pathname));

  if (isHtmlNav) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cachedNav =
          (await cache.match(req, { ignoreSearch: true })) ||
          (await cache.match('./index.html')) ||
          (await cache.match('./'));

        const networkPromise = fetch(req)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              cache.put('./index.html', res.clone());
            }
            return res;
          })
          .catch(() => null);

        if (cachedNav) {
          event.waitUntil(networkPromise);
          return cachedNav;
        }

        const liveRes = await networkPromise;
        return (
          liveRes ||
          new Response('Offline', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          })
        );
      })
    );
    return;
  }

  // Optional seed JSON: network-first when online, graceful 404/503 without breaking offline boot
  if (url.pathname.endsWith('/data/initial-seed.json')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const cachedSeed = await caches.match(req);
          return (
            cachedSeed ||
            new Response(JSON.stringify({ missing: true }), {
              status: 404,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        })
    );
    return;
  }

  // App shell static assets: stale-while-revalidate with guaranteed Response fallback
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const networkPromise = fetch(req)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            cache.put(req, response.clone());
          }
          return response;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const live = await networkPromise;
      return (
        live ||
        new Response('', {
          status: 503,
          statusText: 'Offline',
        })
      );
    })
  );
});
