const CACHE = "queueless-offline-v4";
const OFFLINE = "/offline.html";

async function cacheOfflinePage() {
  const response = await fetch(OFFLINE, { cache: "reload" });
  if (!response.ok || new URL(response.url).origin !== self.location.origin) {
    throw new Error("Offline page unavailable");
  }

  // A redirected response cannot satisfy a navigation whose redirect mode is manual.
  const headers = new Headers(response.headers);
  headers.delete("Content-Encoding");
  headers.delete("Content-Length");
  const fallback = new Response(response.body, { headers });
  const cache = await caches.open(CACHE);
  await cache.put(OFFLINE, fallback);
  await self.skipWaiting();
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheOfflinePage());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith("queueless-offline-") && key !== CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (event) => {
  if (
    event.request.mode === "navigate" &&
    event.request.method === "GET" &&
    new URL(event.request.url).origin === self.location.origin
  ) {
    event.respondWith(
      fetch(event.request).catch(() =>
        caches
          .match(OFFLINE, { cacheName: CACHE })
          .then((response) => response || Response.error()),
      ),
    );
  }
});
