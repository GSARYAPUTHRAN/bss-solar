import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

/**
 * public/sw.js is plain JS served as-is, so it is exercised here by running the
 * file against a fake ServiceWorkerGlobalScope.
 */
const SOURCE = readFileSync(join(process.cwd(), "public", "sw.js"), "utf8");
const ORIGIN = "https://ops.bsssolar.test";

type Handler = (event: Record<string, unknown>) => void;

interface FakeWindowClient {
  url: string;
  focus: () => Promise<FakeWindowClient>;
  navigate: (url: string) => Promise<unknown>;
}

interface FakeWindow {
  url: string;
  /** Controlled by this worker (default). A hard-reloaded tab is not. */
  controlled?: boolean;
  navigate?: () => Promise<unknown>;
}

/** What Chromium throws once the click's one window interaction is spent. */
function notAllowed(): Error {
  return Object.assign(new Error("Not allowed to open a window."), {
    name: "InvalidAccessError",
  });
}

/** A minimal Cache Storage: cache name → (url → response). */
function fakeCaches(initial: Record<string, Record<string, Response>> = {}) {
  const store = new Map<string, Map<string, Response>>(
    Object.entries(initial).map(([name, entries]) => [name, new Map(Object.entries(entries))]),
  );
  const open = (name: string) => {
    if (!store.has(name)) store.set(name, new Map());
    const cache = store.get(name)!;
    return {
      put: vi.fn(async (url: string, response: Response) => {
        cache.set(url, response);
      }),
      match: vi.fn(async (url: string) => cache.get(url)),
    };
  };
  return {
    store,
    open: vi.fn(async (name: string) => open(name)),
    keys: vi.fn(async () => [...store.keys()]),
    delete: vi.fn(async (name: string) => store.delete(name)),
    match: vi.fn(async (url: string, options: { cacheName?: string } = {}) => {
      const names = options.cacheName ? [options.cacheName] : [...store.keys()];
      for (const name of names) {
        const hit = store.get(name)?.get(url);
        if (hit) return hit;
      }
      return undefined;
    }),
  };
}

interface WorkerOptions {
  fetch?: (input: unknown, init?: unknown) => Promise<Response>;
  caches?: ReturnType<typeof fakeCaches>;
  /** Leave out navigationPreload, as in browsers without it. */
  noNavigationPreload?: boolean;
}

function loadWorker(windows: FakeWindow[] = [], options: WorkerOptions = {}) {
  const handlers: Record<string, Handler> = {};
  const fetchFn = vi.fn(options.fetch ?? (async () => new Response("online page")));
  const caches = options.caches ?? fakeCaches();
  const navigationPreload = { enable: vi.fn(async () => undefined) };
  const showNotification = vi.fn(async () => undefined);
  // As in Chromium, a notificationclick may focus OR open one window:
  // focus() and openWindow() spend the same single allowance.
  let interactionSpent = false;
  function spendInteraction() {
    if (interactionSpent) throw notAllowed();
    interactionSpent = true;
  }
  const openWindow = vi.fn(async () => {
    spendInteraction();
    return null;
  });
  const clientList = windows.map((w) => {
    const client = {
      url: w.url,
      controlled: w.controlled ?? true,
      focus: vi.fn(async (): Promise<FakeWindowClient> => {
        spendInteraction();
        return client;
      }),
      navigate: vi.fn(
        w.navigate ??
          (async (url: string): Promise<unknown> => {
            // Per spec, only a window this worker controls can be navigated.
            if (!client.controlled) throw new TypeError("Not controlled by this worker");
            client.url = url;
            return client;
          }),
      ),
    };
    return client;
  });
  const self = {
    location: { origin: ORIGIN },
    registration: options.noNavigationPreload
      ? { showNotification }
      : { showNotification, navigationPreload },
    clients: {
      claim: vi.fn(async () => undefined),
      matchAll: vi.fn(async (options: { includeUncontrolled?: boolean } = {}) =>
        clientList.filter((client) => client.controlled || options.includeUncontrolled),
      ),
      openWindow,
    },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, handler: Handler) => {
      handlers[type] = handler;
    },
  };
  runInNewContext(SOURCE, { self, URL, fetch: fetchFn, caches, Response });

  /** Dispatch an event and wait for whatever it passed to waitUntil(). */
  async function dispatch(type: string, event: Record<string, unknown> = {}) {
    let pending: Promise<unknown> = Promise.resolve();
    handlers[type]({
      ...event,
      waitUntil: (p: Promise<unknown>) => {
        pending = p;
      },
    });
    await pending;
  }

  /**
   * Dispatch a fetch event. `handled` is false when the worker left the request
   * to the browser (no respondWith); otherwise `response` is what it answered.
   */
  async function dispatchFetch(request: Partial<Request>, preloadResponse?: Promise<unknown>) {
    let answer: Promise<Response> | undefined;
    const background: Promise<unknown>[] = [];
    handlers.fetch({
      request,
      preloadResponse: preloadResponse ?? Promise.resolve(undefined),
      respondWith: (p: Promise<Response>) => {
        answer = p;
      },
      waitUntil: (p: Promise<unknown>) => {
        background.push(p);
      },
    });
    if (!answer) return { handled: false };
    const response = await answer;
    // Let whatever the worker keeps doing after answering (waitUntil) finish.
    await Promise.all(background);
    return { handled: true, response };
  }

  return {
    dispatch,
    dispatchFetch,
    showNotification,
    openWindow,
    clientList,
    fetch: fetchFn,
    caches,
    navigationPreload,
    skipWaiting: self.skipWaiting,
    claim: self.clients.claim,
  };
}

const PAGE = { mode: "navigate", method: "GET", url: `${ORIGIN}/work-orders` } as const;
const OFFLINE_PAGE = () => new Response("<h1>You're offline</h1>", { status: 200 });

describe("service worker: installing and the offline page", () => {
  it("caches the offline page when it installs, and activates straight away", async () => {
    const sw = loadWorker([], { fetch: async () => OFFLINE_PAGE() });
    await sw.dispatch("install");
    expect(sw.skipWaiting).toHaveBeenCalled();
    expect(sw.fetch).toHaveBeenCalledWith("/offline.html", { cache: "reload" });
    expect(await sw.caches.match("/offline.html", { cacheName: "bss-offline-v2" })).toBeDefined();
  });

  it("still installs when the offline page cannot be fetched (push must keep working)", async () => {
    const sw = loadWorker([], {
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(sw.dispatch("install")).resolves.toBeUndefined();
    expect(sw.skipWaiting).toHaveBeenCalled();
    expect(sw.caches.store.get("bss-offline-v2")?.size ?? 0).toBe(0);
  });

  it.each([
    ["an error", () => new Response("nope", { status: 500 })],
    [
      "a redirect (e.g. to the sign-in page)",
      () => Object.defineProperty(new Response("login"), "redirected", { value: true }),
    ],
  ])("never caches %s as the offline page", async (_what, answer) => {
    const sw = loadWorker([], { fetch: async () => answer() });
    await sw.dispatch("install");
    expect(sw.caches.store.get("bss-offline-v2")?.size ?? 0).toBe(0);
  });

  it("turns on navigation preload, drops older offline caches only, and takes control", async () => {
    const caches = fakeCaches({
      "bss-offline-v0": { "/offline.html": OFFLINE_PAGE() },
      "bss-offline-v2": { "/offline.html": OFFLINE_PAGE() },
      "someone-elses-cache": {},
    });
    const sw = loadWorker([], { caches });
    await sw.dispatch("activate");
    expect(sw.navigationPreload.enable).toHaveBeenCalled();
    expect([...caches.store.keys()].sort()).toEqual(["bss-offline-v2", "someone-elses-cache"]);
    expect(sw.claim).toHaveBeenCalled();
  });

  it("keeps an older copy when this version's page could not be cached yet", async () => {
    const caches = fakeCaches({ "bss-offline-v0": { "/offline.html": OFFLINE_PAGE() } });
    const sw = loadWorker([], { caches });
    await sw.dispatch("activate");
    expect([...caches.store.keys()]).toContain("bss-offline-v0");
  });

  it("caches the offline page on the next page load when installing could not", async () => {
    let online = false;
    const caches = fakeCaches({ "bss-offline-v0": { "/offline.html": OFFLINE_PAGE() } });
    const sw = loadWorker([], {
      caches,
      fetch: async (input) => {
        if (!online) throw new TypeError("Failed to fetch");
        return input === "/offline.html" ? OFFLINE_PAGE() : new Response("live page");
      },
    });
    await sw.dispatch("install");
    expect(await caches.match("/offline.html", { cacheName: "bss-offline-v2" })).toBeUndefined();

    online = true;
    const { response } = await sw.dispatchFetch(PAGE);
    expect(await response!.text()).toBe("live page");
    expect(await caches.match("/offline.html", { cacheName: "bss-offline-v2" })).toBeDefined();
    // With the new copy in place, the old one goes.
    expect([...caches.store.keys()]).toEqual(["bss-offline-v2"]);
  });

  it("does not fetch the offline page again once it is cached", async () => {
    const caches = fakeCaches({ "bss-offline-v2": { "/offline.html": OFFLINE_PAGE() } });
    const sw = loadWorker([], { caches, fetch: async () => new Response("live page") });
    await sw.dispatchFetch(PAGE);
    expect(sw.fetch).toHaveBeenCalledTimes(1);
    expect(sw.fetch).not.toHaveBeenCalledWith("/offline.html", expect.anything());
  });

  it("activates in a browser without navigation preload", async () => {
    const sw = loadWorker([], { noNavigationPreload: true });
    await expect(sw.dispatch("activate")).resolves.toBeUndefined();
    expect(sw.claim).toHaveBeenCalled();
  });
});

describe("service worker: fetch", () => {
  it("loads pages from the network, never from a cache", async () => {
    const caches = fakeCaches({ "bss-offline-v2": { "/offline.html": OFFLINE_PAGE() } });
    const sw = loadWorker([], { caches, fetch: async () => new Response("live page") });
    const { handled, response } = await sw.dispatchFetch(PAGE);
    expect(handled).toBe(true);
    expect(await response!.text()).toBe("live page");
    expect(sw.fetch).toHaveBeenCalledWith(PAGE);
  });

  it("uses the browser's preloaded page when there is one", async () => {
    const sw = loadWorker();
    const { response } = await sw.dispatchFetch(PAGE, Promise.resolve(new Response("preloaded")));
    expect(await response!.text()).toBe("preloaded");
    // The page is not fetched twice (only the offline page, which was not cached yet).
    expect(sw.fetch).not.toHaveBeenCalledWith(PAGE);
  });

  it("shows the offline page when a page cannot be loaded at all", async () => {
    const caches = fakeCaches({ "bss-offline-v2": { "/offline.html": OFFLINE_PAGE() } });
    const sw = loadWorker([], {
      caches,
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const { response } = await sw.dispatchFetch(PAGE);
    expect(await response!.text()).toContain("offline");
  });

  it("also falls back when the preload itself fails", async () => {
    const caches = fakeCaches({ "bss-offline-v2": { "/offline.html": OFFLINE_PAGE() } });
    const sw = loadWorker([], { caches });
    const { response } = await sw.dispatchFetch(
      PAGE,
      Promise.reject(new TypeError("Failed to fetch")),
    );
    expect(await response!.text()).toContain("offline");
  });

  it("answers with a network error when offline and nothing is cached yet", async () => {
    const sw = loadWorker([], {
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const { response } = await sw.dispatchFetch(PAGE);
    expect(response!.type).toBe("error");
  });

  it("passes a server error page through instead of hiding it behind 'offline'", async () => {
    const sw = loadWorker([], { fetch: async () => new Response("oops", { status: 500 }) });
    const { response } = await sw.dispatchFetch(PAGE);
    expect(response!.status).toBe(500);
  });

  it.each([
    ["data requests", { mode: "cors", method: "GET", url: `${ORIGIN}/rest/v1/work_orders` }],
    ["scripts and images", { mode: "no-cors", method: "GET", url: `${ORIGIN}/_next/static/x.js` }],
    ["form posts", { mode: "navigate", method: "POST", url: `${ORIGIN}/login` }],
  ])("leaves %s to the browser", async (_what, request) => {
    const sw = loadWorker();
    const { handled } = await sw.dispatchFetch(request as Partial<Request>);
    expect(handled).toBe(false);
    expect(sw.fetch).not.toHaveBeenCalled();
  });
});

function pushEvent(payload: unknown) {
  return {
    data: {
      json: () => (typeof payload === "string" ? JSON.parse(payload) : payload),
      text: () => String(payload),
    },
  };
}

function clickEvent(url: unknown) {
  return { notification: { close: vi.fn(), data: { url } } };
}

describe("service worker: push", () => {
  it("shows the pushed notification with the app icon and link", async () => {
    const sw = loadWorker();
    await sw.dispatch(
      "push",
      pushEvent({ title: "Payment received", body: "Anand — paid", url: "/projects/p1" }),
    );
    expect(sw.showNotification).toHaveBeenCalledWith("Payment received", {
      body: "Anand — paid",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-72.png",
      data: { url: "/projects/p1" },
    });
  });

  it("collapses repeats by tag but still re-alerts", async () => {
    const sw = loadWorker();
    await sw.dispatch("push", pushEvent({ title: "Feasibility", url: "/", tag: "f:p1" }));
    expect(sw.showNotification).toHaveBeenCalledWith(
      "Feasibility",
      expect.objectContaining({ tag: "f:p1", renotify: true }),
    );
  });

  it("keeps an urgent alert on screen until the person acts on it", async () => {
    const sw = loadWorker();
    await sw.dispatch(
      "push",
      pushEvent({ title: "Feasibility expired", url: "/projects/p1", tag: "f:p1", urgent: true }),
    );
    expect(sw.showNotification).toHaveBeenCalledWith(
      "Feasibility expired",
      expect.objectContaining({ tag: "f:p1", renotify: true, requireInteraction: true }),
    );
  });

  it("lets every other notification go as usual — only a real `urgent: true` sticks", async () => {
    const sw = loadWorker();
    await sw.dispatch("push", pushEvent({ title: "a", url: "/" }));
    await sw.dispatch("push", pushEvent({ title: "b", url: "/", urgent: "yes" }));
    for (const [, options] of sw.showNotification.mock.calls as unknown as [string, object][]) {
      expect(options).not.toHaveProperty("requireInteraction");
    }
  });

  it("never links off-site, whatever the payload says", async () => {
    const sw = loadWorker();
    for (const url of ["https://evil.example", "//evil.example", "/\\evil.example", 42]) {
      await sw.dispatch("push", pushEvent({ title: "x", url }));
    }
    for (const call of sw.showNotification.mock.calls as unknown as [string, { data: { url: string } }][]) {
      expect(call[1].data.url).toBe("/notifications");
    }
  });

  it("survives a non-JSON or empty push", async () => {
    const sw = loadWorker();
    await sw.dispatch("push", {
      data: {
        json: () => {
          throw new SyntaxError("bad");
        },
        text: () => "plain text",
      },
    });
    await sw.dispatch("push", {});
    expect(sw.showNotification).toHaveBeenNthCalledWith(
      1,
      "BSS Solar",
      expect.objectContaining({ body: "plain text" }),
    );
    expect(sw.showNotification).toHaveBeenNthCalledWith(
      2,
      "BSS Solar",
      expect.objectContaining({ data: { url: "/notifications" } }),
    );
  });
});

describe("service worker: notificationclick", () => {
  it("navigates an open app window, then focuses it", async () => {
    const sw = loadWorker([{ url: `${ORIGIN}/work-orders` }]);
    const event = clickEvent("/tickets/t1");
    await sw.dispatch("notificationclick", event);
    const [client] = sw.clientList;
    expect(event.notification.close).toHaveBeenCalled();
    expect(client.navigate).toHaveBeenCalledWith(`${ORIGIN}/tickets/t1`);
    expect(client.focus).toHaveBeenCalled();
    expect(client.navigate.mock.invocationCallOrder[0]).toBeLessThan(
      client.focus.mock.invocationCallOrder[0],
    );
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it("only focuses a window already showing the page", async () => {
    const sw = loadWorker([{ url: `${ORIGIN}/tickets/t1` }]);
    await sw.dispatch("notificationclick", clickEvent("/tickets/t1"));
    expect(sw.clientList[0].navigate).not.toHaveBeenCalled();
    expect(sw.clientList[0].focus).toHaveBeenCalled();
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it("opens a new window when the app is not open", async () => {
    const sw = loadWorker([{ url: "https://other.example/" }]);
    await sw.dispatch("notificationclick", clickEvent("/projects/p1"));
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/projects/p1`);
  });

  // In Chromium, openWindow() after focus() rejects ("Not allowed to open a
  // window"), which would leave the user on the old page.
  it("falls back to a new window when navigate() is refused, without focusing first", async () => {
    const sw = loadWorker([
      { url: `${ORIGIN}/`, navigate: async () => Promise.reject(new TypeError("uncontrolled")) },
    ]);
    await sw.dispatch("notificationclick", clickEvent("/projects/p1"));
    expect(sw.clientList[0].focus).not.toHaveBeenCalled();
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/projects/p1`);
    await expect(sw.openWindow.mock.results[0].value).resolves.toBeNull();
  });

  it("opens a new window rather than reuse a tab it does not control (hard reload)", async () => {
    const sw = loadWorker([{ url: `${ORIGIN}/work-orders`, controlled: false }]);
    await sw.dispatch("notificationclick", clickEvent("/work-orders/wo-1"));
    expect(sw.clientList[0].focus).not.toHaveBeenCalled();
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/work-orders/wo-1`);
  });

  it("reuses the window it controls when an uncontrolled one is also open", async () => {
    const sw = loadWorker([
      { url: `${ORIGIN}/`, controlled: false },
      { url: `${ORIGIN}/projects` },
    ]);
    await sw.dispatch("notificationclick", clickEvent("/projects/p1"));
    const [uncontrolled, controlled] = sw.clientList;
    expect(uncontrolled.focus).not.toHaveBeenCalled();
    expect(controlled.navigate).toHaveBeenCalledWith(`${ORIGIN}/projects/p1`);
    expect(controlled.focus).toHaveBeenCalled();
    expect(sw.openWindow).not.toHaveBeenCalled();
  });

  it("sends a tampered link to the inbox instead", async () => {
    const sw = loadWorker();
    await sw.dispatch("notificationclick", clickEvent("https://evil.example/phish"));
    expect(sw.openWindow).toHaveBeenCalledWith(`${ORIGIN}/notifications`);
  });
});
