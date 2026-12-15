import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockExecute = vi.fn(async () => [{ "?column?": 1 }]);
vi.mock("../db/client.js", () => ({
  getDb: () => ({ execute: (...a) => mockExecute(...a) }),
}));

function makeRes() {
  return {
    statusCode: null,
    body: undefined,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

const makeReq = (headers = {}) => ({ headers });

const ORIGINAL = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  mockExecute.mockResolvedValue([{ "?column?": 1 }]);
  process.env.CRON_SECRET = "test-cron-secret";
});

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe("/api/healthz liveness", () => {
  it("returns 200 and ok:true when the database round-trips", async () => {
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.db).toBe("ok");
  });

  it("returns 503 when the database ping fails", async () => {
    mockExecute.mockRejectedValueOnce(new Error("connection refused"));
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.statusCode).toBe(503);
    expect(res.body.db).toBe("down");
  });
});

describe("/api/healthz diagnostics gating", () => {
  it("omits diagnostics entirely for an unauthenticated caller", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "token";
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.diagnostics).toBeUndefined();
  });

  it("omits diagnostics for a caller presenting the wrong bearer", async () => {
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq({ authorization: "Bearer wrong-secret" }), res);
    expect(res.body.diagnostics).toBeUndefined();
  });

  it("omits diagnostics when CRON_SECRET is unconfigured server-side", async () => {
    process.env.CRON_SECRET = "";
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq({ authorization: "Bearer test-cron-secret" }), res);
    expect(res.body.diagnostics).toBeUndefined();
  });

  it("reports redis and on when Upstash and Sentry are configured", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "token";
    process.env.SENTRY_DSN = "https://example.ingest.sentry.io/1";
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq({ authorization: "Bearer test-cron-secret" }), res);
    expect(res.body.diagnostics).toEqual({
      limiterBackend: "redis",
      errorTracking: "on",
      clerkKeys: expect.any(String),
    });
  });

  it("reports memory and off when neither is configured", async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.SENTRY_DSN;
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq({ authorization: "Bearer test-cron-secret" }), res);
    expect(res.body.diagnostics).toEqual({
      limiterBackend: "memory",
      errorTracking: "off",
      clerkKeys: expect.any(String),
    });
  });

  it("reports memory when only one half of the Upstash pair is set", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq({ authorization: "Bearer test-cron-secret" }), res);
    expect(res.body.diagnostics.limiterBackend).toBe("memory");
  });

  it("still reports diagnostics when the database is down", async () => {
    mockExecute.mockRejectedValueOnce(new Error("connection refused"));
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "token";
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq({ authorization: "Bearer test-cron-secret" }), res);
    expect(res.statusCode).toBe(503);
    expect(res.body.diagnostics.limiterBackend).toBe("redis");
  });
});

// ── Clerk key parity ────────────────────────────────────────────────────────
// A frontend built against one Clerk instance and a backend holding another
// instance's secret key 401s every signed-in request while every
// unauthenticated probe stays green. This is the only place anything
// automated can see that, so it is worth pinning down precisely.
describe("clerkKeyParity", () => {
  it("reports ok when both keys come from the production instance", async () => {
    const { clerkKeyParity } = await import("./healthz.js");
    expect(clerkKeyParity({ VITE_CLERK_PUBLISHABLE_KEY: "pk_live_abc", CLERK_SECRET_KEY: "sk_live_def" })).toBe(
      "ok (production)"
    );
  });

  it("reports ok when both keys come from the development instance", async () => {
    const { clerkKeyParity } = await import("./healthz.js");
    expect(clerkKeyParity({ VITE_CLERK_PUBLISHABLE_KEY: "pk_test_abc", CLERK_SECRET_KEY: "sk_test_def" })).toBe(
      "ok (development)"
    );
  });

  it("names both sides when a preview frontend meets a production secret", async () => {
    const { clerkKeyParity } = await import("./healthz.js");
    expect(clerkKeyParity({ VITE_CLERK_PUBLISHABLE_KEY: "pk_test_abc", CLERK_SECRET_KEY: "sk_live_def" })).toBe(
      "mismatch (frontend=development, backend=production)"
    );
  });

  it("names both sides in the other direction too", async () => {
    const { clerkKeyParity } = await import("./healthz.js");
    expect(clerkKeyParity({ VITE_CLERK_PUBLISHABLE_KEY: "pk_live_abc", CLERK_SECRET_KEY: "sk_test_def" })).toBe(
      "mismatch (frontend=production, backend=development)"
    );
  });

  it("reports unset rather than a false mismatch when a key is missing", async () => {
    const { clerkKeyParity } = await import("./healthz.js");
    expect(clerkKeyParity({ CLERK_SECRET_KEY: "sk_live_def" })).toBe("unset");
    expect(clerkKeyParity({ VITE_CLERK_PUBLISHABLE_KEY: "pk_live_abc" })).toBe("unset");
    expect(clerkKeyParity({})).toBe("unset");
  });

  it("reports unset for a key shape it does not recognise", async () => {
    const { clerkKeyParity } = await import("./healthz.js");
    expect(clerkKeyParity({ VITE_CLERK_PUBLISHABLE_KEY: "pk_live_abc", CLERK_SECRET_KEY: "whatever" })).toBe("unset");
  });

  it("never echoes any part of a key", async () => {
    const { clerkKeyParity } = await import("./healthz.js");
    const verdict = clerkKeyParity({
      VITE_CLERK_PUBLISHABLE_KEY: "pk_test_SUPERSECRETFRONTEND",
      CLERK_SECRET_KEY: "sk_" + "live_SUPERSECRETBACKEND",
    });
    expect(verdict).not.toMatch(/SUPERSECRET/);
  });

  it("surfaces in the diagnostics block behind the cron secret", async () => {
    process.env.VITE_CLERK_PUBLISHABLE_KEY = "pk_test_abc";
    process.env.CLERK_SECRET_KEY = "sk_live_def";
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq({ authorization: "Bearer test-cron-secret" }), res);
    expect(res.body.diagnostics.clerkKeys).toBe("mismatch (frontend=development, backend=production)");
  });

  it("stays out of the public payload", async () => {
    process.env.VITE_CLERK_PUBLISHABLE_KEY = "pk_test_abc";
    process.env.CLERK_SECRET_KEY = "sk_live_def";
    const { default: handler } = await import("./healthz.js");
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.body.diagnostics).toBeUndefined();
  });
});
