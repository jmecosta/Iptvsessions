"use strict";
/* Kanalisto app-shell service worker (scope: site root when served by the backend).
   Caches ONLY the static shell allowlist below. Auth/API responses,
   playlists, credentials, tokens, and video are never cached: anything
   not on the allowlist goes straight to the network untouched. */
const CACHE = "kanalisto-shell-v6";
const SHELL = [
  "./",
  "./index.html",
  "./install.js",
  "./js/config.js",
  "./js/crypto-relay.js",
  "./js/poster.js",
  "./js/qr.js",
  "./js/pairing-state.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png"
];
// Path suffixes that make up the shell; everything else bypasses the cache.
const SHELL_PATHS = ["/", "/index.html", "/install.js", "/js/config.js", "/js/crypto-relay.js", "/js/poster.js", "/js/qr.js", "/js/pairing-state.js", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];
// Defence in depth: never intercept API/auth traffic even if same-origin.
const NEVER_CACHE = /\/(auth|devices|pairing|catalogues|health|trending)(\/|$)/;

function isShellRequest(url) {
  if (NEVER_CACHE.test(url.pathname)) return false;
  return SHELL_PATHS.some((p) => url.pathname === p || url.pathname.endsWith(p));
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  if (req.headers && req.headers.get("authorization")) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // backend/streams: network only
  if (!isShellRequest(url)) return; // same-origin API etc.: network only, never cached
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      const network = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => hit || caches.match("./index.html"));
      // Stale-while-revalidate for the shell, cache fallback offline.
      return hit || network;
    })
  );
});
