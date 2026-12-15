// Platform JWKS fetch + cache (spec §I5.5): cached keys are reused, an
// unknown kid triggers at most one refetch per platform per 60 s (rotation),
// and the fetch refuses anything but a small https JSON keyset.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The shared Upstash cache must never hold or serve a platform's keyset (the
// launch trust anchor): it is shared with preview deployments (register OPEN-25).
const store = new Map();
const cacheReads = vi.fn();
vi.mock("../cache.js", () => ({
  cacheGet: async (k) => {
    cacheReads(k);
    return store.get(k) ?? null;
  },
  cacheSet: async (k, v) => {
    store.set(k, v);
  },
}));

// DNS for the private-address refusal; a public address unless a test says otherwise.
const mockLookup = vi.fn();
vi.mock("node:dns/promises", () => ({ lookup: (...a) => mockLookup(...a) }));

// The production send path (no injected fetch): the real blocklist and lookup,
// a spy in place of the network.
const httpsSendSpy = vi.fn();
vi.mock("../integrations/safeHttp.js", async (importOriginal) => ({
  ...(await importOriginal()),
  httpsSend: (...a) => httpsSendSpy(...a),
}));

import { _resetPlatformKeyCache, fetchJwks, getPlatformKey, jwksCacheKey } from "./platformKeys.js";
import { makePlatformKeys } from "./testing/fixturePlatform.js";

let a;
let b;
beforeAll(() => {
  a = makePlatformKeys();
  b = makePlatformKeys();
});

beforeEach(() => {
  store.clear();
  cacheReads.mockClear();
  _resetPlatformKeyCache();
  mockLookup.mockReset();
  mockLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
});

const platform = { id: 7, jwksUrl: "https://moodle.example.test/mod/lti/certs.php" };

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), text: async () => text };
}

describe("getPlatformKey", () => {
  it("fetches once, then serves the cached key", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ keys: [a.jwk] }));
    const k1 = await getPlatformKey(platform, a.kid, { fetchImpl, now: 1_000_000 });
    const k2 = await getPlatformKey(platform, a.kid, { fetchImpl, now: 1_000_500 });
    expect(k1.asymmetricKeyType).toBe("rsa");
    expect(k2).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].redirect).toBe("error");
  });

  it("never reads or writes the shared cache: a keyset planted there is not believed", async () => {
    // Anyone who can write the shared Redis plants their own key for this platform.
    store.set(jwksCacheKey(platform), { keys: [b.jwk], at: Date.now() + 10 * 365 * 86_400_000 });
    const fetchImpl = vi.fn(async () => jsonResponse({ keys: [a.jwk] }));
    expect(await getPlatformKey(platform, b.kid, { fetchImpl, now: 1_000_000 })).toBeNull();
    expect(await getPlatformKey(platform, a.kid, { fetchImpl, now: 1_000_100 })).toBeTruthy();
    expect(cacheReads).not.toHaveBeenCalled();
    expect(store.get(jwksCacheKey(platform)).keys).toEqual([b.jwk]); // untouched, never overwritten either
  });

  it("the per-instance copy expires after 1 h even if the clock steps backwards first", async () => {
    let served = [a.jwk];
    const fetchImpl = vi.fn(async () => jsonResponse({ keys: served }));
    await getPlatformKey(platform, a.kid, { fetchImpl, now: 5_000_000 });
    served = [b.jwk]; // the platform dropped key a
    await getPlatformKey(platform, a.kid, { fetchImpl, now: 4_000_000 }); // clock stepped back: cached
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await getPlatformKey(platform, b.kid, { fetchImpl, now: 5_000_000 + 3_601_000 })).toBeTruthy();
    expect(await getPlatformKey(platform, a.kid, { fetchImpl, now: 5_000_000 + 3_602_000 })).toBeNull();
  });

  it("an unknown kid refetches (platform rotated) — at most once per 60 s", async () => {
    let served = [a.jwk];
    const fetchImpl = vi.fn(async () => jsonResponse({ keys: served }));
    await getPlatformKey(platform, a.kid, { fetchImpl, now: 1_000_000 });
    served = [a.jwk, b.jwk];
    expect(await getPlatformKey(platform, b.kid, { fetchImpl, now: 1_000_000 + 30_000 })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await getPlatformKey(platform, b.kid, { fetchImpl, now: 1_000_000 + 61_000 })).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("a kid the platform never publishes stays null", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ keys: [a.jwk] }));
    expect(await getPlatformKey(platform, "nope", { fetchImpl, now: 5_000_000 })).toBeNull();
  });

  it("the cache key changes with the jwks_url", () => {
    expect(jwksCacheKey(platform)).not.toBe(jwksCacheKey({ ...platform, jwksUrl: "https://other.example/jwks" }));
  });
});

describe("fetchJwks", () => {
  const reject = async (p) => {
    try {
      await p;
    } catch (err) {
      return err.code === "jwks_unavailable" ? err.reason : `other:${err.message}`;
    }
    return "resolved";
  };

  it("refuses http, non-2xx, oversize, non-JSON and keyless bodies", async () => {
    const ok = (body, opts) => async () => jsonResponse(body, opts);
    expect(await reject(fetchJwks("http://moodle.example.test/jwks", { fetchImpl: ok({ keys: [] }) }))).toBe("scheme");
    expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl: ok({}, { status: 500 }) }))).toBe("status_500");
    expect(
      await reject(
        fetchJwks(platform.jwksUrl, { fetchImpl: ok({ keys: [] }, { headers: { "content-length": "999999" } }) })
      )
    ).toBe("size");
    expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl: ok("x".repeat(70_000)) }))).toBe("size");
    // Chunked, no content-length, never-ending: reading stops at the cap.
    let served = 0;
    const endless = new ReadableStream({
      pull(controller) {
        served += 1;
        controller.enqueue(new Uint8Array(16 * 1024));
      },
    });
    const streamed = async () => new Response(endless, { status: 200 });
    expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl: streamed }))).toBe("size");
    expect(served).toBeLessThan(10);
    expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl: ok("not json") }))).toBe("json");
    expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl: ok({ nokeys: 1 }) }))).toBe("shape");
    const boom = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl: boom }))).toBe("network");
  });

  it("refuses a host that resolves to a private, loopback, link-local or metadata address", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ keys: [a.jwk] }));
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.9",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
    ]) {
      mockLookup.mockResolvedValueOnce([
        { address: "93.184.216.34", family: 4 },
        { address, family: address.includes(":") ? 6 : 4 },
      ]);
      expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl })), address).toBe("address");
    }
    // CTL-51: forms this file's old private copy of the blocklist missed —
    // NAT64 of the metadata address, 6to4 of loopback, IPv4-compatible loopback.
    for (const address of ["64:ff9b::a9fe:a9fe", "2002:7f00:1::", "::7f00:1"]) {
      mockLookup.mockResolvedValueOnce([{ address, family: 6 }]);
      expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl })), address).toBe("address");
    }
    // An IP-literal URL is checked without DNS.
    expect(await reject(fetchJwks("https://169.254.169.254/jwks", { fetchImpl }))).toBe("address");
    expect(await reject(fetchJwks("https://[::1]/jwks", { fetchImpl }))).toBe("address");
    mockLookup.mockRejectedValueOnce(new Error("ENOTFOUND"));
    expect(await reject(fetchJwks(platform.jwksUrl, { fetchImpl }))).toBe("dns");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses an explicit port or userinfo in the keyset URL", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ keys: [a.jwk] }));
    expect(await reject(fetchJwks("https://moodle.example.test:8443/jwks", { fetchImpl }))).toBe("url");
    expect(await reject(fetchJwks("https://user:pw@moodle.example.test/jwks", { fetchImpl }))).toBe("url");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("without an injected fetch, goes through safeHttp's connect-time lookup with the caps", async () => {
    httpsSendSpy.mockResolvedValueOnce({ status: 200, headers: {}, body: JSON.stringify({ keys: [a.jwk] }) });
    const out = await fetchJwks(platform.jwksUrl);
    expect(out.map((k) => k.kid)).toEqual([a.kid]);
    const [url, opts] = httpsSendSpy.mock.calls[0];
    expect(String(url)).toBe(platform.jwksUrl);
    expect(opts).toMatchObject({ timeoutMs: 5000, maxBytes: 64 * 1024 });
    expect(typeof opts.lookup).toBe("function");
    expect(opts.headers["user-agent"]).toMatch(/vetta/);

    // A redirect is a refusal, never followed; safeHttp errors map to reasons.
    httpsSendSpy.mockResolvedValueOnce({ status: 302, headers: { location: "https://evil.test/" }, body: "" });
    expect(await reject(fetchJwks(platform.jwksUrl))).toBe("status_302");
    httpsSendSpy.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "blocked_address" }));
    expect(await reject(fetchJwks(platform.jwksUrl))).toBe("address");
    httpsSendSpy.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "body_too_large" }));
    expect(await reject(fetchJwks(platform.jwksUrl))).toBe("size");
    httpsSendSpy.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "timeout" }));
    expect(await reject(fetchJwks(platform.jwksUrl))).toBe("network");
  });

  it("keeps only RSA signing keys", async () => {
    const keys = [
      a.jwk,
      { ...b.jwk, use: "enc" },
      { ...b.jwk, alg: "RS512" },
      { kty: "EC", kid: "ec", crv: "P-256", x: "x", y: "y" },
    ];
    const out = await fetchJwks(platform.jwksUrl, { fetchImpl: async () => jsonResponse({ keys }) });
    expect(out.map((k) => k.kid)).toEqual([a.kid]);
  });
});
