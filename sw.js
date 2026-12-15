const CACHE_NAME = "cbt-tka-pro-v1";
const STATIC_ASSETS = ["./", "config.js", "manifest.json", "icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  // Jangan pernah cache request POST atau panggilan API Google Apps Script
  if (req.method !== "GET" || req.url.includes("script.google.com")) {
    return;
  }
  event.respondWith(
    fetch(req).catch(() => caches.match(req))
  );
});
