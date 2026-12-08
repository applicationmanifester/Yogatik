// Yogatik Service Worker — cache-first static shell, network-first API,
// lazy image hints, and aggressive cache versioning.
// Bump CACHE_NAME on every release to invalidate old shells.
const CACHE_NAME = 'yogatik-v47.2.0';
const CACHE_PREFIX = 'yogatik-';
// Shell assets cached on install (immutable hashed chunks handled by fetch handler).
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/platforms.html',
  '/browser.html',
  '/mobile.html',
  '/guide.html',
  '/tools.html',
  '/how-it-works.html',
  '/faq.html',
  '/privacy.html',
  '/terms.html',
  '/settings.html',
  '/pricing.html',
  '/refunds.html',
  '/checkout.html',
  '/icon-192.svg',
  '/icon-512.svg',
  '/manifest.json',
  '/site.css',
];

// API origins allowed for network-first caching (same-origin only via fetch handler).
const API_PREFIX = '/api/';

self.addEventListener('install', (e) => {
  // Skip waiting immediately so the release activates ASAP.
  // The release-specific cache name invalidates any older cached app shell.
  e.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.enable(); } catch { /* unsupported */ }
    }
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
        .map((k) => caches.delete(k)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;

  // Non-GETs (LLM POSTs, SSE, cross-origin) go straight to network.
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return;
  if (url.origin !== self.location.origin) return;
  if (!url.protocol.startsWith('http')) return;
  // Never cache SSE, tokenised requests, or source maps.
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/src/') || url.pathname.startsWith('/@') || url.search.includes('token=')) return;
  if (req.headers.get('accept')?.includes('text/event-stream')) return;

  // ── HTML navigation: network-first, cache as offline fallback ──
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const resp = (await e.preloadResponse) || await fetch(req);
        if (resp && resp.ok) {
          const clone = resp.clone();
          // Keep the app shell available to the generic offline fallback while
          // also caching a specifically requested route under its own URL.
          const cacheKey = url.pathname === '/' ? '/index.html' : req;
          caches.open(CACHE_NAME).then((c) => c.put(cacheKey, clone)).catch(() => {});
        }
        return resp;
      } catch {
        // Try to serve the exact page from cache, fall back to index.html
        return (await caches.match(req)) || (await caches.match('/index.html')) || Response.error();
      }
    })());
    return;
  }

  // ── Same-origin assets: stale-while-revalidate ──
  e.respondWith(
    (async () => {
      const cached = await caches.match(req);
      const network = fetch(req)
        .then((resp) => {
          if (resp.ok) {
            const ct = resp.headers.get('content-type') || '';
            const isScript = url.pathname.endsWith('.js') || url.pathname.endsWith('.mjs') || url.pathname.endsWith('.wasm');
            if (isScript && ct.includes('text/html')) {
              return new Response('Asset Not Found', { status: 404, statusText: 'Not Found' });
            }
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        })
        .catch((err) => {
          if (cached) return cached;
          throw err;
        });
      // Return cache immediately if available, otherwise wait for network.
      return cached || network;
    })()
  );
});
