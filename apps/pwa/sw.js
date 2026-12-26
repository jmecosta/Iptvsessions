"use strict";
/* Kanalisto app-shell service worker (scope: site root when served by the backend).
   HTML and the manifest are network-first so a deploy is visible on the
   next load instead of stale-while-revalidate serving yesterday's app.
   Only the static shell allowlist is cached. Auth/API responses,
   playlists, credentials, tokens, and video are never cached. */
const BUILD_VERSION = "2026.12.26.92";
const CACHE = "kanalisto-shell-v8-" + BUILD_VERSION;
const versioned = (path) => path + "?v=" + BUILD_VERSION;
const SHELL = [
  versioned("./"),
  versioned("./index.html"),
  versioned("./install.js"),
  versioned("./js/config.js"),
  versioned("./js/phone-store.js"),
  versioned("./js/crypto-relay.js"),
  versioned("./js/country.js"),
  versioned("./js/topics.js"),
  versioned("./js/channel-display.js"),
  versioned("./js/demo-art.js"),
  versioned("./js/poster.js"),
  versioned("./js/sample-data.js"),
  versioned("./js/qr.js"),
  versioned("./js/pairing-state.js"),
  versioned("./js/playlist-progress.js"),
  versioned("./js/device-sync.js"),
  versioned("./js/history-nav.js"),
  versioned("./manifest.webmanifest"),
  versioned("./icon-192.png"),
  versioned("./icon-512.png")
];
// Path suffixes that make up the shell; everything else bypasses the cache.
const SHELL_PATHS = ["/", "/index.html", "/install.js", "/js/config.js", "/js/phone-store.js", "/js/crypto-relay.js", "/js/country.js", "/js/topics.js", "/js/channel-display.js", "/js/demo-art.js", "/js/poster.js", "/js/sample-data.js", "/js/qr.js", "/js/pairing-state.js", "/js/playlist-progress.js", "/js/device-sync.js", "/js/history-nav.js", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];
// Defence in depth: never intercept API/auth traffic even if same-origin.
const NEVER_CACHE = /\/(auth|devices|pairing|health|trending)(\/|$)/;

function isShellRequest(url) {
  if (NEVER_CACHE.test(url.pathname)) return false;
  return SHELL_PATHS.some((p) => url.pathname === p || url.pathname.endsWith(p));
}

function isNetworkFirstRequest(request, url) {
  // Everything in the shell is network-first: stale-while-revalidate
  // with loose cache matching served last deploy's JS under this deploy's
  // HTML, and a missing/renamed global killed the whole app script
  // (dead tabs). Cache is offline fallback only, exact versioned key.
  return true;
}

async function cacheResponse(request, response) {
  if (!response || !response.ok) return response;
  const cache = await caches.open(CACHE);
  await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  try {
    // Navigation requests cannot carry a non-default cache mode; fetch
    // the URL directly with no-store, then cache under the original key.
    const networkRequest = request.mode === "navigate"
      ? new Request(request.url, { cache: "no-store", credentials: "same-origin" })
      : request;
    const response = await self.fetch(networkRequest, { cache: "no-store" });
    return await cacheResponse(request, response);
  } catch (error) {
    const cached = await caches.match(request) ||
      (request.mode === "navigate"
        ? await caches.match(versioned("./index.html")) : null);
    if (cached) return cached;
    throw error;
  }
}

async function staleWhileRevalidate(request) {
  const cached = await caches.match(request);
  const network = self.fetch(request, { cache: "no-cache" })
    .then((response) => cacheResponse(request, response))
    .catch(() => cached);
  return cached || network;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // Per-file: addAll is atomic, one 404 meant no SW at all.
      .then((cache) => Promise.all(SHELL.map((url) =>
        cache.add(new Request(url, { cache: "reload" })).catch(() => {}))))
      .then(() => self.skipWaiting())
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
  event.respondWith(isNetworkFirstRequest(req, url) ? networkFirst(req) : staleWhileRevalidate(req));
});
