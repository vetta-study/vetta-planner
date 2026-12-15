// Tests for the client analytics queue (docs/archive/analytics-coverage-plan.md
// W6 / §8). Covers the three flush triggers (count, timer, visibilitychange),
// no double-send, the retry bound, overflow, the localhost skip, and the
// transport decision that the endpoint's header-only auth forces.
//
// Runs in the node environment (vitest.config.js only maps *.dom.test.* to
// jsdom), so document/window/navigator/fetch are stubbed the way
// sessionId.test.js and apiFetch.test.js stub their globals. Fake timers drive
// the 3000 ms interval.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetClerkToken = vi.fn(() => Promise.resolve("tok-123"));
vi.mock("./apiFetch.js", () => ({ getClerkToken: () => mockGetClerkToken() }));

import {
  enqueue,
  FLUSH_AT,
  FLUSH_MS,
  MAX_QUEUE,
  MAX_TRIES,
  queueDepth,
  resetQueue,
  setBeforeTeardown,
} from "./eventQueue.js";

let fetchMock;
let beaconMock;
let visibilityHandlers;
let pagehideHandlers;
let doc;

function ok(status = 202) {
  return { ok: status >= 200 && status < 300, status };
}

function hidePage() {
  doc.visibilityState = "hidden";
  for (const fn of visibilityHandlers) fn();
}

function stubBrowser({ hostname = "app.example.com" } = {}) {
  visibilityHandlers = [];
  pagehideHandlers = [];
  doc = {
    visibilityState: "visible",
    addEventListener: (ev, fn) => {
      if (ev === "visibilitychange") visibilityHandlers.push(fn);
    },
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", {
    location: { hostname },
    addEventListener: (ev, fn) => {
      if (ev === "pagehide") pagehideHandlers.push(fn);
    },
  });
  beaconMock = vi.fn(() => true);
  vi.stubGlobal("navigator", { sendBeacon: beaconMock });
  vi.stubGlobal(
    "Blob",
    class {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type;
      }
    }
  );
  fetchMock = vi.fn(() => Promise.resolve(ok()));
  vi.stubGlobal("fetch", fetchMock);
}

// Lets the un-awaited flush() started inside enqueue() settle.
async function settle() {
  await vi.advanceTimersByTimeAsync(0);
}

function bodyOf(call) {
  return JSON.parse(call[1].body);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mockGetClerkToken.mockImplementation(() => Promise.resolve("tok-123"));
  stubBrowser();
  resetQueue();
});

afterEach(() => {
  resetQueue();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("enqueue — flush triggers", () => {
  it("does not send before either threshold is reached", async () => {
    enqueue("tum", "page_view", { a: 1 });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(queueDepth()).toBe(1);
  });

  it("flushes as soon as FLUSH_AT events are queued, in one request", async () => {
    for (let i = 0; i < FLUSH_AT; i++) enqueue("tum", "page_view", { i });
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = bodyOf(fetchMock.mock.calls[0]);
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(FLUSH_AT);
    expect(body[0]).toEqual({ tenant: "tum", type: "page_view", payload: { i: 0 } });
    expect(queueDepth()).toBe(0);
  });

  it("flushes a partial queue after FLUSH_MS", async () => {
    enqueue("tum", "course_added", { code: "IN2028" });
    enqueue("tum", "course_removed", { code: "IN2028" });
    await vi.advanceTimersByTimeAsync(FLUSH_MS - 1);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetchMock.mock.calls[0])).toHaveLength(2);
    expect(queueDepth()).toBe(0);
  });

  it("does not re-send an already-flushed batch when the timer later fires", async () => {
    for (let i = 0; i < FLUSH_AT; i++) enqueue("tum", "page_view", { i });
    await settle();
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends the Clerk bearer token and no anon-id header on a normal flush", async () => {
    enqueue("tum", "course_added", {});
    await vi.advanceTimersByTimeAsync(FLUSH_MS);

    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers.Authorization).toBe("Bearer tok-123");
    expect(headers["X-Anon-Id"]).toBeUndefined();
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("omits Authorization for a signed-out visitor rather than sending an empty bearer", async () => {
    mockGetClerkToken.mockImplementation(() => Promise.resolve(null));
    enqueue("tum", "page_view", {});
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it("sends a signed-in public-demo visitor's events without the token, so they count as the demo's", async () => {
    const { setPublicVisitor } = await import("./publicPlanner.js");
    setPublicVisitor(true);
    try {
      enqueue("tudelft-ide", "course_added", {});
      await vi.advanceTimersByTimeAsync(FLUSH_MS);
      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBeUndefined();
    } finally {
      setPublicVisitor(false);
    }
  });

  it("skips everything on localhost, matching api.logEvent", async () => {
    resetQueue();
    stubBrowser({ hostname: "localhost" });
    enqueue("tum", "page_view", {});
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 2);
    expect(queueDepth()).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("teardown flush", () => {
  it("drains the queue on visibilitychange -> hidden using keepalive, not a plain fetch", async () => {
    enqueue("tum", "course_added", { code: "IN2028" });
    await settle(); // let warmToken() cache a token

    hidePage();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/analytics");
    expect(init.keepalive).toBe(true);
    expect(queueDepth()).toBe(0);
  });

  it("keeps the Authorization header sendBeacon could not carry", async () => {
    enqueue("tum", "course_added", {});
    await settle();
    hidePage();
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer tok-123");
  });

  it("falls back to sendBeacon when fetch is unavailable", async () => {
    enqueue("tum", "page_view", {});
    await settle();
    vi.stubGlobal("fetch", undefined);

    hidePage();
    expect(beaconMock).toHaveBeenCalledTimes(1);
    const [url, blob] = beaconMock.mock.calls[0];
    expect(url).toBe("/api/analytics");
    expect(blob.type).toBe("application/json");
    expect(JSON.parse(blob.parts[0])[0].type).toBe("page_view");
  });

  it("does not fire a second request when pagehide follows visibilitychange", async () => {
    enqueue("tum", "page_view", {});
    await settle();
    hidePage();
    for (const fn of pagehideHandlers) fn();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(beaconMock).not.toHaveBeenCalled();
  });

  it("is a no-op when the queue is already empty", async () => {
    hidePage();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(beaconMock).not.toHaveBeenCalled();
  });
});

describe("failure handling", () => {
  it("re-queues a batch a 500 lost instead of dropping it", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok(500)));
    enqueue("tum", "course_added", { code: "IN2028" });
    await vi.advanceTimersByTimeAsync(FLUSH_MS);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(queueDepth()).toBe(1);
  });

  it("re-queues on a network error", async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error("offline")));
    enqueue("tum", "course_added", {});
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(queueDepth()).toBe(1);
  });

  it("gives up after MAX_TRIES and does not retry-loop forever", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok(500)));
    enqueue("tum", "course_added", {});

    for (let i = 0; i < MAX_TRIES; i++) await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_TRIES);
    expect(queueDepth()).toBe(0);

    // No timer left armed — the queue is genuinely idle, not spinning.
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 10);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_TRIES);
  });

  it("does not retry a 4xx — the batch would be exactly as invalid next time", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok(400)));
    enqueue("tum", "course_added", {});
    await vi.advanceTimersByTimeAsync(FLUSH_MS);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(queueDepth()).toBe(0);
    await vi.advanceTimersByTimeAsync(FLUSH_MS * 5);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("preserves the retried events' contents across a re-queue", async () => {
    fetchMock.mockImplementationOnce(() => Promise.resolve(ok(500)));
    enqueue("tum", "course_added", { code: "IN2028" });
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    await vi.advanceTimersByTimeAsync(FLUSH_MS);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(fetchMock.mock.calls[1])[0]).toEqual({
      tenant: "tum",
      type: "course_added",
      payload: { code: "IN2028" },
    });
  });
});

describe("overflow", () => {
  it("never grows past MAX_QUEUE, dropping the oldest events", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok(500)));
    for (let i = 0; i < MAX_QUEUE + FLUSH_AT + 5; i++) enqueue("tum", "page_view", { i });
    await settle();
    expect(queueDepth()).toBeLessThanOrEqual(MAX_QUEUE);
  });

  it("keeps the queue bounded by the server's own batch cap", () => {
    // api/analytics.js pins MAX_BATCH_EVENTS to min(one identity's 10-min event
    // budget, a 512 KB body) = 128; a deeper client queue could only produce
    // undeliverable batches. 30 is deliberately well under that ceiling.
    expect(MAX_QUEUE).toBeLessThanOrEqual(128);
  });
});

// docs/archive/analytics-coverage-plan.md W2. session_ended has to be IN the
// queue by the time teardown drains it. These cases exist because the obvious
// implementation — a second visibilitychange/pagehide listener that calls
// enqueue — is ordering-dependent: teardown() splices synchronously, so a
// listener registered after the queue's own would push into a queue that had
// already been emptied and the event would never be sent.
describe("setBeforeTeardown — the session_ended ordering hook", () => {
  it("sends an event enqueued by the hook in the same teardown request", async () => {
    setBeforeTeardown(() => enqueue("tum", "session_ended", { duration_s: 42 }));
    enqueue("tum", "page_view", {});
    await settle();

    hidePage();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = bodyOf(fetchMock.mock.calls[0]);
    expect(body.map((e) => e.type)).toEqual(["page_view", "session_ended"]);
    expect(body[1].payload).toEqual({ duration_s: 42 });
    // The queue is genuinely empty afterwards — nothing stranded.
    expect(queueDepth()).toBe(0);
  });

  // The case a naive implementation loses outright: teardown() returns early
  // when the queue is empty, so a hook invoked after that check would be the
  // one and only event and would never be sent.
  it("still sends when the hook's event is the only thing in the queue", async () => {
    // listen() is installed on first enqueue, so the page has to have queued
    // something at some point for teardown to be wired at all.
    enqueue("tum", "page_view", {});
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    expect(queueDepth()).toBe(0);
    fetchMock.mockClear();

    setBeforeTeardown(() => enqueue("tum", "session_ended", { duration_s: 7 }));
    hidePage();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetchMock.mock.calls[0]).map((e) => e.type)).toEqual(["session_ended"]);
  });

  it("uses the keepalive transport for the hook's event, not an ordinary fetch", async () => {
    setBeforeTeardown(() => enqueue("tum", "session_ended", {}));
    enqueue("tum", "page_view", {});
    await settle();

    hidePage();
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
  });

  // A hook that pushes the FLUSH_AT-th event must not start an ordinary
  // non-keepalive fetch on a page that is already going away.
  it("does not trigger a count-based flush from inside teardown", async () => {
    setBeforeTeardown(() => enqueue("tum", "session_ended", {}));
    for (let i = 0; i < FLUSH_AT - 1; i++) enqueue("tum", "page_view", { i });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();

    hidePage();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
    expect(bodyOf(fetchMock.mock.calls[0])).toHaveLength(FLUSH_AT);
  });

  it("fires the hook on pagehide as well as visibilitychange", async () => {
    const hook = vi.fn();
    setBeforeTeardown(hook);
    enqueue("tum", "page_view", {});
    await settle();

    for (const fn of pagehideHandlers) fn();
    expect(hook).toHaveBeenCalledTimes(1);
  });

  // Both listeners firing is the normal case, so the hook is called twice —
  // the once-per-session-id guard lives in lib/sessionId.js's takeSessionEnd,
  // not here, because only it knows what "the same session" means.
  it("calls the hook again on the second teardown, leaving deduplication to the caller", async () => {
    let calls = 0;
    setBeforeTeardown(() => {
      calls++;
      if (calls === 1) enqueue("tum", "session_ended", {});
    });
    enqueue("tum", "page_view", {});
    await settle();

    hidePage();
    for (const fn of pagehideHandlers) fn();

    expect(calls).toBe(2);
    // Only one request, because the second teardown found an empty queue.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("drains the queue anyway when the hook throws", async () => {
    setBeforeTeardown(() => {
      throw new Error("snapshot unavailable");
    });
    enqueue("tum", "page_view", {});
    await settle();

    expect(() => hidePage()).not.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodyOf(fetchMock.mock.calls[0]).map((e) => e.type)).toEqual(["page_view"]);
  });

  it("ignores a non-function registration rather than throwing at teardown", async () => {
    setBeforeTeardown(null);
    enqueue("tum", "page_view", {});
    await settle();
    expect(() => hidePage()).not.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
