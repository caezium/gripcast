const CACHE = "gripcast-v2";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith("gripcast-") && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

async function remember(request, response) {
  if (response.ok || response.type === "opaque") {
    try {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    } catch { /* A full cache must not make an online request fail. */ }
  }
  return response;
}

async function networkFirst(request) {
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(15000) });
    if (response.ok) return remember(request, response);
    return await caches.match(request) || response;
  } catch {
    return await caches.match(request) || Response.error();
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  try { return await remember(request, await fetch(request)); }
  catch { return Response.error(); }
}

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const own = url.origin === self.location.origin;
  const isApi = /(^|\.)(open-meteo\.com|overpass-api\.de|photon\.komoot\.io|nominatim\.openstreetmap\.org)$/.test(url.hostname);
  if (url.pathname.startsWith("/api/") || event.request.headers.has("Authorization")) return;
  const staticHost = /(^|\.)(tile\.openstreetmap\.org|basemaps\.cartocdn\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(url.hostname);
  if (!own && !isApi && !staticHost) return;
  if (isApi) {
    // The app retains its last forecast and marks it stale when this fails.
    event.respondWith(fetch(event.request, { signal: AbortSignal.timeout(15000) }));
    return;
  }
  const immutableAsset = own && /\/assets\/.*-[\w-]+\.(js|css)$/.test(url.pathname);
  event.respondWith(own && !immutableAsset
    ? networkFirst(event.request)
    : cacheFirst(event.request));
});
