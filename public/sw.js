/*
 * BSS Ops service worker — Web Push, and an offline page for the installed app.
 *
 * The app is always online-first and must never serve stale business data from
 * a cache: pages always come from the network. The one thing cached is
 * /offline.html (static, no data), shown only when a page cannot be loaded at
 * all. That fetch handler is also what lets Chrome offer the one-click "Install
 * app" prompt (the install button on the sign-in screen).
 *
 * It shows pushes sent by src/server/notifications/push.ts ({ title, body,
 * url, tag }) and opens the in-app page when one is tapped. Served with
 * no-cache headers (next.config.ts) and registered with updateViaCache "none",
 * so changes reach phones promptly.
 */

const FALLBACK_URL = "/notifications";
const ICON = "/icons/icon-192.png";
const BADGE = "/icons/badge-72.png";

/** Bump the version when offline.html changes, so the old copy is replaced. */
const OFFLINE_CACHE = "bss-offline-v2";
const OFFLINE_URL = "/offline.html";

/**
 * Cache the offline page. Best effort: a failure here must never stop the
 * worker installing, or push notifications would break with it.
 */
async function cacheOfflinePage() {
  try {
    const response = await fetch(OFFLINE_URL, { cache: "reload" });
    // Never cache a redirect (e.g. to the sign-in page) or an error as "offline".
    if (!response.ok || response.redirected) return;
    const cache = await caches.open(OFFLINE_CACHE);
    await cache.put(OFFLINE_URL, response);
  } catch {
    // Offline while installing: the next page that loads from the network
    // caches it instead (see the fetch handler).
  }
}

/** Whether this version's offline page is cached. */
async function hasOfflinePage() {
  return Boolean(await caches.match(OFFLINE_URL, { cacheName: OFFLINE_CACHE }));
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(cacheOfflinePage());
});

/**
 * Drop offline caches of earlier versions; never touch anything else. Only once
 * this version's copy is in place, so a failed fetch never leaves none at all.
 */
async function removeOldCaches() {
  if (!(await hasOfflinePage())) return;
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith("bss-offline-") && name !== OFFLINE_CACHE)
      .map((name) => caches.delete(name)),
  );
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Lets the browser start loading a page while the worker boots, so
      // routing pages through it costs no time.
      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable();
      }
      await removeOldCaches();
      await self.clients.claim();
    })(),
  );
});

/**
 * Pages: straight from the network, always. Only when that fails (no
 * connection) is the cached offline page shown instead. Everything else —
 * data requests, server actions, scripts, images — is left to the browser.
 */
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.mode !== "navigate" || request.method !== "GET") return;

  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        const response = preloaded || (await fetch(request));
        // Online now: cache the offline page if installing could not.
        event.waitUntil(
          (async () => {
            if (!(await hasOfflinePage())) {
              await cacheOfflinePage();
              await removeOldCaches();
            }
          })(),
        );
        return response;
      } catch {
        const offline = await caches.match(OFFLINE_URL, { cacheName: OFFLINE_CACHE });
        return offline || Response.error();
      }
    })(),
  );
});

/** Only ever navigate within this app: "/path", never "//host" or a full URL. */
function safePath(value) {
  if (typeof value !== "string") return FALLBACK_URL;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return FALLBACK_URL;
  }
  const url = new URL(value, self.location.origin);
  return url.origin === self.location.origin ? url.pathname + url.search + url.hash : FALLBACK_URL;
}

function readPayload(event) {
  if (!event.data) return {};
  try {
    return event.data.json();
  } catch {
    return { body: event.data.text() };
  }
}

self.addEventListener("push", (event) => {
  const payload = readPayload(event);
  const title =
    typeof payload.title === "string" && payload.title ? payload.title : "BSS Solar";
  const tag = typeof payload.tag === "string" && payload.tag ? payload.tag : undefined;

  const options = {
    body: typeof payload.body === "string" ? payload.body : "",
    icon: ICON,
    badge: BADGE,
    data: { url: safePath(payload.url) },
  };
  if (tag) {
    // Same alert again (e.g. a re-sent reminder) replaces the old one but
    // still buzzes.
    options.tag = tag;
    options.renotify = true;
  }
  if (payload.urgent === true) {
    // An urgent alert (a feasibility about to expire) stays on screen until
    // the person taps or dismisses it.
    options.requireInteraction = true;
  }

  event.waitUntil(self.registration.showNotification(title, options));
});

/**
 * `client` showing `target`, or null when it cannot be navigated there (e.g. a
 * window this worker no longer controls).
 */
async function navigated(client, target) {
  if (client.url === target) return client;
  try {
    return (await client.navigate(target)) || client;
  } catch {
    return null;
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = safePath(event.notification.data && event.notification.data.url);
  const target = new URL(path, self.location.origin).href;

  // A click allows exactly one window to be focused OR opened (Chromium spends
  // the same allowance on focus() and openWindow()). So navigate first and
  // focus only once that worked; otherwise the allowance is still unspent for
  // openWindow().
  event.waitUntil(
    (async () => {
      // Only windows this worker controls can be navigated (a hard-reloaded
      // tab is uncontrolled), so those are the only ones worth reusing.
      const windows = await self.clients.matchAll({ type: "window" });
      const existing = windows.find(
        (client) => new URL(client.url).origin === self.location.origin,
      );
      const client = existing && (await navigated(existing, target));
      if (client) {
        await client.focus();
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
