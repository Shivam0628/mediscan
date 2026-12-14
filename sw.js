// sw.js — service worker
// Keeps a copy of the app's own files so it opens instantly and even
// without a connection. It always asks the server first (skipping the
// browser's 10-minute cache), so updates you publish show up the next time
// the app is opened online.
// Requests to Gemini are never cached.

const CACHE = "mediscan-v7";
const APP_FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./js/app.js",
  "./js/config.js",
  "./js/gemini.js",
  "./js/icons.js",
  "./js/image.js",
  "./js/prompt.js",
  "./js/storage.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(APP_FILES)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Remove caches from older versions.
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Only our own files; never Gemini or anything else.
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith(
    // "no-cache" = always check with the server for a newer version
    // (cheap when nothing changed), instead of reusing a copy up to 10 min old.
    fetch(request, { cache: "no-cache" })
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || caches.match("./index.html"))),
  );
});
