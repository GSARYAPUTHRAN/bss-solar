import { afterEach, describe, expect, it, vi } from "vitest";
import { createServerClient } from "@supabase/ssr";
import { verifiedUserId, type SessionReader } from "./verified-user";

/*
 * Production signs session tokens with ES256 and getClaims() verifies them
 * locally; a stack that signs HS256 never runs that code, because getClaims()
 * then asks the Auth server instead. So these tests sign real ES256 tokens with
 * a real WebCrypto key, put them in the session cookie exactly as
 * @supabase/ssr stores it, and serve the key set from a fake Auth server that
 * records every call — proving a good token costs no Auth round trip and a bad
 * one is never admitted.
 */

const SUPABASE_URL = "https://claims-test.supabase.co";
const USER_ID = "4f5b2c1e-0000-4000-8000-000000000001";

const b64url = (data: string | Uint8Array) => Buffer.from(data).toString("base64url");
const nowSeconds = () => Math.floor(Date.now() / 1000);

interface SigningKey {
  privateKey: CryptoKey;
  jwk: JsonWebKey & { kid: string };
}

async function es256Key(kid: string): Promise<SigningKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { privateKey: pair.privateKey, jwk: { ...jwk, kid, alg: "ES256", use: "sig" } };
}

function claims(overrides: Record<string, unknown> = {}) {
  return {
    sub: USER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: "coordinator@bss.example",
    session_id: "5a6b7c8d-0000-4000-8000-000000000002",
    iat: nowSeconds() - 60,
    exp: nowSeconds() + 3600,
    ...overrides,
  };
}

async function signEs256(key: SigningKey, payload: object, kid = key.jwk.kid): Promise<string> {
  const input = `${b64url(JSON.stringify({ alg: "ES256", kid, typ: "JWT" }))}.${b64url(JSON.stringify(payload))}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key.privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(signature))}`;
}

/** A token whose header and payload say anything, with a made-up signature. */
function unsigned(header: object, payload: object): string {
  return `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}.${b64url("not-a-signature")}`;
}

/** The access token's payload, read without checking it (test bookkeeping only). */
function payloadOf(token: string): { exp: number; sub: string } {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}

/**
 * A fake Auth server. It publishes `keys`, says who a token belongs to only
 * when `vouchFor` accepts it, and refuses every refresh.
 */
function authServer(opts: { keys: JsonWebKey[]; vouchFor?: (token: string) => boolean; keysDown?: boolean }) {
  const calls: { path: string; token: string | null }[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const auth = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get(
      "authorization",
    );
    const token = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null;
    calls.push({ path: url.pathname, token });
    switch (url.pathname) {
      case "/auth/v1/.well-known/jwks.json":
        return opts.keysDown ? json({ message: "unavailable" }, 503) : json({ keys: opts.keys });
      case "/auth/v1/user":
        if (token && opts.vouchFor?.(token)) {
          return json({
            id: payloadOf(token).sub,
            aud: "authenticated",
            role: "authenticated",
            email: "coordinator@bss.example",
            app_metadata: {},
            user_metadata: {},
            created_at: "2026-01-01T00:00:00Z",
          });
        }
        return json({ code: 403, error_code: "bad_jwt", msg: "invalid JWT" }, 403);
      case "/auth/v1/token":
        return json({ code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" }, 400);
      default:
        return json({ message: "not found" }, 404);
    }
  });
  const paths = () => calls.map((c) => c.path);
  return { fetch, calls, paths };
}

let project = 0;

/**
 * A real @supabase/ssr server client (as lib/supabase/server.ts makes one)
 * whose request carries a session cookie holding `accessToken`, or none. Each
 * client gets its own storage key, so auth-js's in-memory key cache (shared
 * per key across clients) never carries over between tests.
 */
function clientWith(accessToken: string | null, server: ReturnType<typeof authServer>): SessionReader {
  const name = `sb-claims${++project}-auth-token`;
  const cookies: { name: string; value: string }[] = [];
  if (accessToken) {
    const expiresAt = payloadOf(accessToken).exp;
    const session = {
      access_token: accessToken,
      refresh_token: "refresh-token-1",
      token_type: "bearer",
      expires_in: expiresAt - nowSeconds(),
      expires_at: expiresAt,
      user: { id: payloadOf(accessToken).sub, aud: "authenticated", app_metadata: {}, user_metadata: {} },
    };
    // @supabase/ssr's cookie format: "base64-" + base64url(JSON of the session).
    cookies.push({ name, value: `base64-${b64url(JSON.stringify(session))}` });
  }
  return createServerClient(SUPABASE_URL, "anon-key", {
    cookieOptions: { name },
    cookies: { getAll: () => cookies, setAll: () => {} },
    global: { fetch: server.fetch },
  });
}

afterEach(() => vi.restoreAllMocks());

describe("verifiedUserId with a real ES256 session token", () => {
  it("verifies a good token locally: the user's id, and no call to the Auth server's /user", async () => {
    const key = await es256Key("key-good");
    const server = authServer({ keys: [key.jwk] });
    const token = await signEs256(key, claims());

    await expect(verifiedUserId(clientWith(token, server))).resolves.toBe(USER_ID);
    // Only the published keys were fetched — once, then kept in memory.
    expect(server.paths()).toEqual(["/auth/v1/.well-known/jwks.json"]);
  });

  it("refuses a token whose payload was changed after signing", async () => {
    const key = await es256Key("key-tamper");
    const server = authServer({ keys: [key.jwk] });
    const [header, , signature] = (await signEs256(key, claims())).split(".");
    const forged = `${header}.${b64url(JSON.stringify(claims({ sub: "4f5b2c1e-0000-4000-8000-0000000000ad" })))}.${signature}`;

    await expect(verifiedUserId(clientWith(forged, server))).resolves.toBeNull();
    // The session was read and the local check refused it; the Auth server had the last word.
    expect(server.calls).toContainEqual({ path: "/auth/v1/user", token: forged });
  });

  it("refuses a token signed with someone else's key under the project's key id", async () => {
    const published = await es256Key("key-shared-kid");
    const attacker = await es256Key("key-shared-kid");
    const server = authServer({ keys: [published.jwk] });
    const forged = await signEs256(attacker, claims());

    await expect(verifiedUserId(clientWith(forged, server))).resolves.toBeNull();
    expect(server.paths()).toContain("/auth/v1/user");
  });

  it('refuses a token that claims alg "none"', async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const key = await es256Key("key-none");
    const server = authServer({ keys: [key.jwk] });
    const forged = unsigned({ alg: "none", kid: "key-none", typ: "JWT" }, claims());

    await expect(verifiedUserId(clientWith(forged, server))).resolves.toBeNull();
  });

  it("refuses an expired session whose refresh the Auth server refuses", async () => {
    const key = await es256Key("key-expired");
    const server = authServer({ keys: [key.jwk] });
    const token = await signEs256(key, claims({ iat: nowSeconds() - 7200, exp: nowSeconds() - 3600 }));

    await expect(verifiedUserId(clientWith(token, server))).resolves.toBeNull();
    expect(server.paths()).toContain("/auth/v1/token");
  });

  it("is null, asking nobody, when the request carries no session", async () => {
    const server = authServer({ keys: [] });
    await expect(verifiedUserId(clientWith(null, server))).resolves.toBeNull();
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it("asks the Auth server about a symmetric (HS256) token: it cannot be checked locally", async () => {
    const token = unsigned({ alg: "HS256", typ: "JWT" }, claims());
    const vouched = authServer({ keys: [], vouchFor: (t) => t === token });
    await expect(verifiedUserId(clientWith(token, vouched))).resolves.toBe(USER_ID);
    expect(vouched.paths()).toEqual(["/auth/v1/user"]);

    const refused = authServer({ keys: [] });
    await expect(verifiedUserId(clientWith(token, refused))).resolves.toBeNull();
  });

  it("asks the Auth server when the signing keys cannot be fetched, rather than sign everyone out", async () => {
    const key = await es256Key("key-outage");
    const token = await signEs256(key, claims());
    const server = authServer({ keys: [key.jwk], keysDown: true, vouchFor: (t) => t === token });

    await expect(verifiedUserId(clientWith(token, server))).resolves.toBe(USER_ID);
    expect(server.paths()).toEqual(["/auth/v1/.well-known/jwks.json", "/auth/v1/user"]);
  });
});

describe("verifiedUserId (its own branches)", () => {
  const reader = (getClaims: () => Promise<unknown>, user: { id: string } | null = null) => {
    const getUser = vi.fn(async () => ({ data: { user } }));
    return { client: { auth: { getClaims, getUser } } as unknown as SessionReader, getUser };
  };

  it("never asks the Auth server on a token that verifies", async () => {
    const { client, getUser } = reader(async () => ({ data: { claims: { sub: "u1" } }, error: null }));
    await expect(verifiedUserId(client)).resolves.toBe("u1");
    expect(getUser).not.toHaveBeenCalled();
  });

  it("is null for claims without a subject", async () => {
    const { client, getUser } = reader(async () => ({ data: { claims: { role: "anon" } }, error: null }));
    await expect(verifiedUserId(client)).resolves.toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("falls back to the Auth server when the local check throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { client, getUser } = reader(async () => {
      throw new TypeError("crypto.subtle is not available");
    }, { id: "u1" });
    await expect(verifiedUserId(client)).resolves.toBe("u1");
    expect(getUser).toHaveBeenCalledTimes(1);
  });
});
