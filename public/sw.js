const CACHE = "queueless-offline-v1";
self.addEventListener("push", (event) => {
  const tag = event.data?.json()?.tag;
  event.waitUntil(self.registration.showNotification("QueueLess update", {
    body: "Open your activity to see your queue or service order update.",
    tag: typeof tag === "string" ? tag : undefined,
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/activity/"));
});
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.add("/offline.html")),
  );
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
          .match("/offline.html")
          .then((response) => response || Response.error()),
      ),
    );
  }
});
