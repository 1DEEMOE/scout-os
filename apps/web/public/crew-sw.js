/* Crew shell cache. Same-origin GET requests under /crew only. No third-party hosts. */
/* global self, caches, fetch, Response, URL */
const CACHE = "nodwright-crew-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.includes("/crew")) return;
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => undefined);
        return res;
      })
      .catch(() =>
        caches.match(event.request).then(
          (hit) => hit || new Response("Offline. Saved updates will sync when the connection returns.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } }),
        ),
      ),
  );
});
