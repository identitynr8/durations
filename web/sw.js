// Service worker: lets the page load offline, and makes sure that, when online,
// the page's own files are always checked with the server so a new version
// shows up right after it is deployed (GitHub Pages otherwise lets browsers
// reuse cached files for 10 minutes).
//
// Bump CACHE when changing the list of files below.
const CACHE = "durations-v1";

const PAGE_FILES = [
  "./",
  "index.html",
  "app.js",
  "logic.js",
  "metronome.js",
  "favicon.svg",
  "manifest.webmanifest",
  "icon-192.png",
  "icon-512.png",
];

// Libraries are loaded from CDNs at fixed versions, so a cached copy never
// goes out of date.
const LIBRARIES = [
  "https://cdn.jsdelivr.net/npm/@picocss/pico@2.1.1/css/pico.min.css",
  "https://cdn.jsdelivr.net/npm/webmidi@3.1.14/dist/iife/webmidi.iife.js",
  "https://cdn.plot.ly/plotly-basic-3.3.1.min.js",
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll([...PAGE_FILES, ...LIBRARIES]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  if (LIBRARIES.includes(request.url)) {
    // Cache first: these never change.
    event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
    return;
  }

  if (new URL(request.url).origin === self.location.origin) {
    // Network first, asking the server whether the file changed (a cheap
    // request when it hasn't), and falling back to the cache when offline.
    event.respondWith(
      fetch(request, {cache: "no-cache"})
        .then(response => {
          if (response.ok) {
            // Keep the service worker alive until the copy is stored.
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, copy)));
          }
          return response;
        })
        .catch(() => caches.match(request, {ignoreSearch: true})
          .then(cached => cached || (request.mode === "navigate" ? caches.match("./") : undefined))
          .then(cached => cached || Response.error())),
    );
  }
});
