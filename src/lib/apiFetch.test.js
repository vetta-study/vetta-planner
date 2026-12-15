// Tests for the unified HTTP client — auth header wiring, JSON body handling,
// HTTPError shape, 204 handling, and the fire-and-forget quality_api_error
// capture folded in from the old lib/api.js request().

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./posthog.js", () => ({ phCapture: vi.fn() }));

import { apiFetch, getClerkToken, HTTPError, parseRetryAfter } from "./apiFetch.js";
import { phCapture } from "./posthog.js";

function jsonResponse(body, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

describe("apiFetch", () => {
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn(() => Promise.resolve(jsonResponse({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", {
      location: { search: "?tenant=tud", hostname: "tud.example.com" },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("sends Authorization when getToken resolves a token", async () => {
    await apiFetch("/api/plans", { getToken: () => Promise.resolve("tok-1") });
    const [, opts] = fetchMock.mock.calls[0];
    expect(opts.headers.Authorization).toBe("Bearer tok-1");
  });

  it("omits Authorization when getToken is absent or returns null", async () => {
    await apiFetch("/api/plans");
    await apiFetch("/api/plans", { getToken: () => Promise.resolve(null) });
    for (const [, opts] of fetchMock.mock.calls) {
      expect(opts.headers.Authorization).toBeUndefined();
    }
  });

  it("JSON-stringifies body and sets Content-Type only when body is present", async () => {
    await apiFetch("/api/plans", { method: "POST", body: { a: 1 } });
    let [, opts] = fetchMock.mock.calls[0];
    expect(opts.body).toBe(JSON.stringify({ a: 1 }));
    expect(opts.headers["Content-Type"]).toBe("application/json");

    await apiFetch("/api/plans");
    [, opts] = fetchMock.mock.calls[1];
    expect(opts.body).toBeUndefined();
    expect(opts.headers["Content-Type"]).toBeUndefined();
  });

  it("returns parsed JSON on success", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ plans: [1, 2] }));
    await expect(apiFetch("/api/plans")).resolves.toEqual({ plans: [1, 2] });
  });

  it("returns null on 204 No Content without calling json()", async () => {
    const json = vi.fn();
    fetchMock.mockResolvedValueOnce({ ok: true, status: 204, json });
    await expect(apiFetch("/api/plans", { method: "DELETE" })).resolves.toBeNull();
    expect(json).not.toHaveBeenCalled();
  });

  it("throws HTTPError with the server's error message and status", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "nope" }, { status: 403 }));
    const err = await apiFetch("/api/plans").catch((e) => e);
    expect(err).toBeInstanceOf(HTTPError);
    expect(err.message).toBe("nope");
    expect(err.status).toBe(403);
  });

  it("carries the server's Retry-After on the HTTPError (null when absent)", async () => {
    fetchMock.mockResolvedValueOnce({
      ...jsonResponse({ error: "Too many requests" }, { status: 429 }),
      headers: { get: (k) => (k === "Retry-After" ? "7" : null) },
    });
    const err = await apiFetch("/api/plans").catch((e) => e);
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(7000);

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "nope" }, { status: 403 }));
    const plain = await apiFetch("/api/plans").catch((e) => e);
    expect(plain.retryAfterMs).toBeNull();
  });

  it("falls back to HTTP <status> when the error body is not JSON", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.reject(new SyntaxError("bad json")),
    });
    const err = await apiFetch("/api/plans").catch((e) => e);
    expect(err).toBeInstanceOf(HTTPError);
    expect(err.message).toBe("HTTP 500");
    expect(err.status).toBe(500);
  });

  it("captures quality_api_error (PostHog + analytics mirror) on failure", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "boom" }, { status: 500 }));
    await apiFetch("/api/plans?tenant=tud").catch(() => {});
    expect(phCapture).toHaveBeenCalledWith("quality_api_error", {
      route: "/api/plans",
      status_code: 500,
      tenant: "tud",
    });
    const mirror = fetchMock.mock.calls.find(([url]) => url === "/api/analytics");
    expect(mirror).toBeTruthy();
    expect(mirror[1].headers["X-Anon-Id"]).toBeUndefined();
    expect(JSON.parse(mirror[1].body)).toEqual({
      tenant: "tud",
      type: "quality_api_error",
      payload: { route: "/api/plans", status_code: 500 },
    });
  });

  // The ID-account refusal (api/_lib/studentContext.js) is an expected state
  // the App renders as a notice, not a quality failure: it must not fire
  // quality_api_error from every hook still polling behind that notice.
  it("does not capture the pseudonymous_tenant 403, but still throws it", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: "pseudonymous_tenant", reason: "join_required" }, { status: 403 })
    );
    const err = await apiFetch("/api/plans?tenant=tud").catch((e) => e);
    expect(err).toBeInstanceOf(HTTPError);
    expect(err.status).toBe(403);
    expect(err.message).toBe("pseudonymous_tenant");
    expect(phCapture).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/analytics")).toBe(false);
  });

  it("does not capture the studyguide 400 invalid_year, but still throws it", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "invalid_year" }, { status: 400 }));
    const err = await apiFetch("/api/studyguide/course?tenant=tud&year=oops").catch((e) => e);
    expect(err).toBeInstanceOf(HTTPError);
    expect(err.status).toBe(400);
    expect(err.message).toBe("invalid_year");
    expect(phCapture).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/analytics")).toBe(false);
  });

  it("still captures every other 400", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "bad_request" }, { status: 400 }));
    await apiFetch("/api/studyguide/course?tenant=tud").catch(() => {});
    expect(phCapture).toHaveBeenCalledWith("quality_api_error", {
      route: "/api/studyguide/course",
      status_code: 400,
      tenant: "tud",
    });
  });

  it("still captures every other 403", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Not a member of this tenant" }, { status: 403 }));
    await apiFetch("/api/peer-stats?tenant=tud").catch(() => {});
    expect(phCapture).toHaveBeenCalledWith("quality_api_error", {
      route: "/api/peer-stats",
      status_code: 403,
      tenant: "tud",
    });
  });

  it("does not capture the professions-lookup cache-miss 404, but still throws it", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Not found" }, { status: 404 }));
    const err = await apiFetch("/api/professions-lookup?tenant=tum&code=ENG").catch((e) => e);
    expect(err).toBeInstanceOf(HTTPError);
    expect(err.status).toBe(404);
    expect(phCapture).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/analytics")).toBe(false);
  });

  it("still captures a professions-lookup 5xx and 404s on other routes", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "boom" }, { status: 502 }));
    await apiFetch("/api/professions-lookup?tenant=tum&code=ENG").catch(() => {});
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Not found" }, { status: 404 }));
    await apiFetch("/api/studyguide/course?tenant=tum").catch(() => {});
    expect(phCapture).toHaveBeenCalledWith("quality_api_error", expect.objectContaining({ status_code: 502 }));
    expect(phCapture).toHaveBeenCalledWith(
      "quality_api_error",
      expect.objectContaining({ route: "/api/studyguide/course", status_code: 404 })
    );
  });

  it("skips the analytics mirror on localhost but still captures to PostHog", async () => {
    vi.stubGlobal("window", { location: { search: "", hostname: "localhost" } });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "boom" }, { status: 500 }));
    await apiFetch("/api/plans").catch(() => {});
    expect(phCapture).toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/analytics")).toBe(false);
  });
});

describe("getClerkToken", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the Clerk session token when a session exists", async () => {
    vi.stubGlobal("window", {
      Clerk: { loaded: true, session: { getToken: () => Promise.resolve("clerk-tok") } },
    });
    await expect(getClerkToken()).resolves.toBe("clerk-tok");
  });

  it("returns null when Clerk is loaded without a session", async () => {
    vi.stubGlobal("window", { Clerk: { loaded: true, session: null } });
    await expect(getClerkToken()).resolves.toBeNull();
  });

  it("returns null when window.Clerk is absent", async () => {
    vi.stubGlobal("window", {});
    await expect(getClerkToken()).resolves.toBeNull();
  });

  it("returns null when getToken throws", async () => {
    vi.stubGlobal("window", {
      Clerk: { loaded: true, session: { getToken: () => Promise.reject(new Error("x")) } },
    });
    await expect(getClerkToken()).resolves.toBeNull();
  });
});

describe("parseRetryAfter", () => {
  it("reads delta-seconds and HTTP dates; anything else is absent", () => {
    const now = Date.parse("2026-10-16T09:00:00Z");
    expect(parseRetryAfter("3", now)).toBe(3000);
    expect(parseRetryAfter("Fri, 16 Oct 2026 09:00:05 GMT", now)).toBe(5000);
    expect(parseRetryAfter("Fri, 16 Oct 2026 08:59:00 GMT", now)).toBeNull();
    expect(parseRetryAfter("soon", now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter("", now)).toBeNull();
  });
});
