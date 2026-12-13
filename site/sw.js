/* Fair Catch: the page always comes fresh from the network when online (stored copy for offline), except the switch between football and basketball,
   which opens the stored copy at once and refreshes it in the background; data files open from the device and refresh in the background.
   Only this site's own files are kept. The admin page and anything from other sites (Sleeper, Yahoo, the account server) are never stored here. */
const CACHE = 'fc-v1';
// replacing an older version: once active, tell open screens to refresh so they show the new one
let UPGRADE = false;
self.addEventListener('install', () => { UPGRADE = !!self.registration.active; self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
  if (UPGRADE) for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'fc-updated' });
})()));
const stamp = (r) => r && (r.headers.get('etag') || r.headers.get('last-modified') || '');
// the app says which page the sport switch opens next (path → when it asked)
const FAST = new Map();
self.addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'fc-fast') return;
  try { const u = new URL(e.data.url, self.registration.scope); if (u.origin === location.origin) FAST.set(u.pathname, { t: Date.now(), build: String(e.data.build || '') }); } catch (err) {}
  if (e.ports && e.ports[0]) e.ports[0].postMessage(1);
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (/admin\.html$/.test(url.pathname) || url.pathname.endsWith('/sw.js') || url.pathname.endsWith('/version.json')) return;
  const page = req.mode === 'navigate';
  const key = page ? url.origin + url.pathname : req;
  // the page itself: newest from the network first (up to 4 seconds), the stored copy only when offline or slow
  if (page) {
    const asked = FAST.get(url.pathname); if (asked) FAST.delete(url.pathname);
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      // switching between football and basketball: open the stored copy at once (only if it is the same version as the page
      // the switch came from, so an old copy never shows up) and refresh it in the background
      if (asked && Date.now() - asked.t < 6000) {
        let hit = await cache.match(key, { ignoreSearch: true });
        const age = hit ? Date.now() - Date.parse(hit.headers.get('date') || '') : NaN;
        if (hit && asked.build) { const m = /name="fc-build" content="([^"]*)"/.exec((await hit.clone().text()).slice(0, 6000)); if (!m || m[1] !== asked.build) hit = null; }
        if (hit && age >= -6e4 && age < 12 * 3600e3) {
          e.waitUntil(fetch(url.origin + url.pathname, { cache: 'no-cache', credentials: 'same-origin' }).then(async (res) => {
            if (!res || !res.ok || res.type !== 'basic') return;
            const was = stamp(hit); await cache.put(key, res.clone());
            // a newer version was there: tell that screen (it refreshes itself at a quiet moment)
            if (was && stamp(res) !== was && e.resultingClientId) { const c = await self.clients.get(e.resultingClientId); if (c) c.postMessage({ type: 'fc-updated' }); }
          }).catch(() => {}));
          return hit;
        }
      }
      const net = fetch(url.origin + url.pathname + url.search, { cache: 'no-cache', credentials: 'same-origin' }).then(async (res) => {
        if (res && res.ok && res.type === 'basic') await cache.put(key, res.clone());
        return res;
      }).catch(() => null);
      const res = await Promise.race([net, new Promise((r) => setTimeout(() => r('slow'), 4000))]);
      if (res && res !== 'slow' && res.ok) return res;
      const hit = await cache.match(key, { ignoreSearch: true });
      if (hit) { e.waitUntil(net); return hit; }
      return (await net) || new Response('You are offline. Open Fair Catch again when you are back online.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    })());
    return;
  }
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(key, { ignoreSearch: page });
    const fresh = fetch(req, page ? { cache: 'no-cache' } : {}).then(async (res) => {
      if (res && res.ok && res.type === 'basic') {
        await cache.put(key, res.clone());
        if (page && hit && stamp(hit) && stamp(res) !== stamp(hit)) {
          for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'fc-updated' });
        }
      }
      return res;
    }).catch(() => null);
    if (hit) { e.waitUntil(fresh); return hit; }
    return (await fresh) || new Response('You are offline. Open Fair Catch again when you are back online.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
  })());
});

// the app asks this when it comes back to the screen: compare the page with the stored one and say if it changed
self.addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'fc-check') return;
  e.waitUntil((async () => {
    const key = new URL('./', self.registration.scope).href;
    const cache = await caches.open(CACHE), hit = await cache.match(key, { ignoreSearch: true });
    const res = await fetch(key, { cache: 'no-cache' }).catch(() => null);
    if (!res || !res.ok || res.type !== 'basic') return;
    await cache.put(key, res.clone());
    if (hit && stamp(hit) && stamp(res) !== stamp(hit)) for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'fc-updated' });
  })());
});

// phone alerts from the fair-catch-push server: show them, and open the right screen when tapped
self.addEventListener('push', (e) => {
  let m = {}; try { m = e.data ? e.data.json() : {}; } catch (err) { m = { title: 'Fair Catch', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Fair Catch', { body: m.body || '', icon: 'icon-192.png', badge: 'icon-192.png', data: { url: m.url || './' }, tag: m.tag || undefined }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || './', go = (url.split('#')[1] || '');
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of wins) { if (c.url.startsWith(self.registration.scope)) { await c.focus(); if (go) c.postMessage({ type: 'fc-open', go }); return; } }
    await self.clients.openWindow(url);
  })());
});
