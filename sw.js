// Shell: answer from cache at once, refresh it in the background. The timetable is cached by app.js.
const CACHE = 'shell-2'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(Promise.all([self.clients.claim(), caches.delete('shell')])))
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.endsWith('/timetable.json')) return
  const key = url.origin + url.pathname
  const fresh = fetch(e.request, { cache: 'no-cache' }).then(async r => {
    if (r.ok && !r.redirected) await (await caches.open(CACHE)).put(key, r.clone())
    return r
  })
  e.waitUntil(fresh.catch(() => {}))
  e.respondWith(caches.open(CACHE).then(c => c.match(key)).then(hit => hit ?? fresh))
})
