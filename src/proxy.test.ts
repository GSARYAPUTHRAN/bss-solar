import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { config } from "./proxy";
import { isSessionlessPath } from "@/lib/supabase/middleware";

/*
 * The proxy's getUser() is the check that refuses a session signed out or
 * revoked elsewhere; the pages behind it only verify the token locally
 * (lib/auth.ts → lib/supabase/verified-user.ts). So the proxy must run for
 * every page, route handler and server action (actions are POSTs to a page's
 * URL, so covering every page URL covers them). These tests compile the
 * matcher with Next's own code, exactly as `next build` does, and hold every
 * route in src/app to it — including dynamic segments whose value ends in an
 * image extension, which an "any path ending in .png" exclusion skipped.
 */

interface CompiledMatcher {
  regexp: string;
}
const require = createRequire(import.meta.url);
const { getMiddlewareMatchers } = require("next/dist/build/analysis/get-page-static-info") as {
  getMiddlewareMatchers: (matcher: unknown, nextConfig: Record<string, unknown>) => CompiledMatcher[];
};
const { getMiddlewareRouteMatcher } = require(
  "next/dist/shared/lib/router/utils/middleware-route-matcher",
) as {
  getMiddlewareRouteMatcher: (
    matchers: CompiledMatcher[],
  ) => (pathname: string, req: { headers: Record<string, string> }, query: Record<string, string>) => boolean;
};

const matches = getMiddlewareRouteMatcher(getMiddlewareMatchers(config.matcher, {}));
const proxyRunsFor = (pathname: string) => matches(pathname, { headers: {} }, {});

const SRC = fileURLToPath(new URL(".", import.meta.url));
const APP = path.join(SRC, "app");
const PUBLIC = path.join(SRC, "..", "public");

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

/** Values a dynamic segment is tried with: a real id, and every shape the matcher excludes. */
const SEGMENT_VALUES = [
  "10000000-0000-0000-0000-000000000021",
  "x.png",
  "x.svg",
  "x.jpg",
  "x.jpeg",
  "x.gif",
  "x.webp",
  "favicon.ico",
  "_next",
];

interface Route {
  file: string;
  urls: string[];
}

/** Every page and route handler under src/app, with the URLs that reach it. */
function appRoutes(): Route[] {
  return filesUnder(APP)
    .filter((file) => /^(page|route)\.(tsx?|jsx?)$/.test(path.basename(file)))
    .flatMap((file) => {
      const segments = path.relative(APP, path.dirname(file)).split(path.sep).filter(Boolean);
      // A private folder (_x) is not routable.
      if (segments.some((s) => s.startsWith("_"))) return [];
      for (const s of segments) {
        // Parallel or intercepting routes would need their own cases here.
        if (s.startsWith("@") || /^\(\.+\)/.test(s)) {
          throw new Error(`proxy.test.ts does not know how to reach ${file}: add it`);
        }
      }
      const routed = segments.filter((s) => !/^\(.+\)$/.test(s)); // route groups
      const dynamic = routed.some((s) => s.startsWith("["));
      const urls = (dynamic ? SEGMENT_VALUES : [null]).map(
        (value) =>
          "/" +
          routed
            .map((s) => (s.startsWith("[") ? value : s))
            .join("/"),
      );
      return [{ file: path.relative(SRC, file).split(path.sep).join("/"), urls }];
    });
}

const ROUTES = appRoutes();

/** Route handlers the proxy lets through without a session: each checks its own secret. */
const SESSIONLESS_ROUTES = ["app/api/cron/daily/route.ts"];

describe("the proxy runs for every route (so its Auth check covers the local token check)", () => {
  it("finds the app's routes", () => {
    // A sanity floor: the walk really saw the app, not an empty folder.
    expect(ROUTES.length).toBeGreaterThan(25);
    expect(ROUTES.map((r) => r.file)).toEqual(
      expect.arrayContaining([
        "app/(app)/page.tsx",
        "app/(app)/projects/[id]/page.tsx",
        "app/(app)/team/page.tsx",
        "app/login/page.tsx",
        "app/api/cron/daily/route.ts",
      ]),
    );
  });

  it.each(ROUTES.map((r) => [r.file, r] as const))("%s", (_file, route) => {
    for (const url of route.urls) {
      expect(proxyRunsFor(url), url).toBe(true);
      // An RSC navigation can arrive in Next's transport form.
      expect(proxyRunsFor(url === "/" ? "/index.rsc" : `${url}.rsc`), `${url}.rsc`).toBe(true);
    }
  });

  it("checks a session on every page: only the listed route handlers skip it, and they never read one", () => {
    for (const { file, urls } of ROUTES) {
      const sessionless = urls.some(isSessionlessPath);
      expect(sessionless, file).toBe(SESSIONLESS_ROUTES.includes(file));
      if (sessionless) {
        const source = readFileSync(path.join(SRC, file), "utf8");
        expect(source, file).not.toMatch(/@\/lib\/auth|@\/lib\/supabase\/server/);
      }
    }
  });

  it("covers a dynamic segment that ends in an image extension (the old rule let these skip it)", () => {
    for (const url of [
      "/projects/x.png",
      "/work-orders/abc.svg",
      "/tickets/a.webp/edit",
      "/projects/service-plants/p.jpg",
      "/projects/brand/x.png",
    ]) {
      expect(proxyRunsFor(url), url).toBe(true);
    }
  });
});

describe("the proxy stays off static files", () => {
  it("skips Next's own assets and the favicon", () => {
    for (const url of ["/_next/static/chunks/app.js", "/_next/image", "/favicon.ico"]) {
      expect(proxyRunsFor(url), url).toBe(false);
    }
  });

  it("never asks for a session for a file in public/ (no Auth round trip per image; next/image fetches them without cookies)", () => {
    const files = filesUnder(PUBLIC).map((file) => "/" + path.relative(PUBLIC, file).split(path.sep).join("/"));
    expect(files).toEqual(expect.arrayContaining(["/brand/bss-logo.png", "/icons/icon-192.png", "/sw.js"]));
    for (const url of files) {
      // Either the proxy is not run at all, or it lets the file through untouched.
      expect(!proxyRunsFor(url) || isSessionlessPath(url), url).toBe(true);
      if (/\.(svg|png|jpe?g|gif|webp)$/.test(url)) expect(proxyRunsFor(url), url).toBe(false);
    }
  });
});
