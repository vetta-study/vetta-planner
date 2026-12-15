// Tests for the dual-sink event dispatcher (docs/archive/analytics-coverage-plan.md
// W3/W6). track.js was the only module in the analytics set with no test of its
// own, and it holds the three rules that are not obvious from reading a call
// site: the session_started mint-and-fire, the session_ended exclusion from it,
// and the "never overwrite a session_id the caller already set" precedence.
//
// Every .dom.test.jsx in the W2/W3/W5 set does `vi.mock("./lib/track.js")`, so
// without this file nothing anywhere executes trackEvent's body.
//
// Runs in the node environment (vitest.config.js maps only *.dom.test.* to
// jsdom). Both sinks and the session manager are mocked: this file is about the
// dispatch rules, not about the queue or PostHog.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./eventQueue.js", () => ({ enqueue: vi.fn() }));
vi.mock("./posthog.js", () => ({ phCapture: vi.fn() }));
vi.mock("./tenant.js", () => ({ getActiveTenantSlug: vi.fn(() => "tum") }));
vi.mock("./sessionId.js", () => ({
  getSession: vi.fn(),
  sessionStartProps: vi.fn(() => ({ entry_path: "/tum" })),
}));

import { enqueue } from "./eventQueue.js";
import { phCapture } from "./posthog.js";
import { getSession } from "./sessionId.js";
import { getActiveTenantSlug } from "./tenant.js";
import { trackEvent } from "./track.js";

const SID = "11111111-2222-3333-4444-555555555555";

/** Event types, in call order, as they reached the first-party sink. */
function enqueuedTypes() {
  return enqueue.mock.calls.map(([, type]) => type);
}

/** The payload of the enqueue call at `i`. */
function enqueuedPayload(i) {
  return enqueue.mock.calls[i][2];
}

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockReturnValue({ id: SID, isNew: false });
});

describe("session_started mint-and-fire", () => {
  it("fires session_started BEFORE the triggering event, exactly once", () => {
    getSession.mockReturnValue({ id: SID, isNew: true });

    trackEvent("browse_opened", { panel: "electives" });

    // Order matters: session_started must be the session's first row, or a
    // funnel query anchored on it silently starts one event late.
    expect(enqueuedTypes()).toEqual(["session_started", "browse_opened"]);
  });

  it("does not re-fire on a later event once the session is no longer new", () => {
    getSession.mockReturnValue({ id: SID, isNew: true });
    trackEvent("browse_opened", {});
    vi.clearAllMocks();

    // A remount re-enters trackEvent, but the session was already minted.
    getSession.mockReturnValue({ id: SID, isNew: false });
    trackEvent("browse_opened", {});

    expect(enqueuedTypes()).toEqual(["browse_opened"]);
  });

  it("does not recurse when session_started is itself the tracked type", () => {
    getSession.mockReturnValue({ id: SID, isNew: true });

    trackEvent("session_started", { entry_path: "/tum" });

    expect(enqueuedTypes()).toEqual(["session_started"]);
  });

  it("never mints-and-fires for session_ended", () => {
    // session_ended only ever runs during page teardown. A session minted there
    // is a phantom — nothing will happen in it — so announcing its start is
    // pure noise on every single session exit.
    getSession.mockReturnValue({ id: SID, isNew: true });

    trackEvent("session_ended", { duration_ms: 1000 });

    expect(enqueuedTypes()).toEqual(["session_ended"]);
  });
});

describe("session_id precedence", () => {
  it("stamps the current session id when the caller supplies none", () => {
    trackEvent("browse_opened", { panel: "electives" });

    expect(enqueuedPayload(0)).toEqual({ panel: "electives", session_id: SID });
  });

  it("never overwrites a session_id the caller already set", () => {
    // This is the takeSessionEnd case: a tab hidden past the 30-minute window
    // brings session A's own id, while getSession has just minted session B
    // underneath it. Overwriting would stamp A's exit with B's id.
    const OWN = "99999999-8888-7777-6666-555555555555";
    getSession.mockReturnValue({ id: SID, isNew: false });

    trackEvent("session_ended", { session_id: OWN, duration_ms: 42 });

    expect(enqueuedPayload(0).session_id).toBe(OWN);
  });

  it("omits session_id entirely when there is no session to stamp", () => {
    getSession.mockReturnValue({ id: null, isNew: false });

    trackEvent("browse_opened", {});

    expect(enqueuedPayload(0)).not.toHaveProperty("session_id");
  });

  it("does not mutate the caller's payload object", () => {
    const payload = { panel: "electives" };

    trackEvent("browse_opened", payload);

    expect(payload).toEqual({ panel: "electives" });
  });

  it("tolerates a missing payload", () => {
    expect(() => trackEvent("browse_opened")).not.toThrow();
    expect(enqueuedPayload(0)).toEqual({ session_id: SID });
  });
});

describe("dual sink", () => {
  it("sends the same type and payload to both sinks, with the tenant on the first", () => {
    trackEvent("browse_opened", { panel: "electives" });

    const expected = { panel: "electives", session_id: SID };
    expect(enqueue).toHaveBeenCalledWith("tum", "browse_opened", expected);
    expect(phCapture).toHaveBeenCalledWith("browse_opened", expected);
    expect(getActiveTenantSlug).toHaveBeenCalled();
  });

  it("still reaches PostHog when the first-party sink throws", () => {
    // Fire-and-forget: an analytics failure must never reach the UI, and one
    // dead sink must not take the other down with it.
    enqueue.mockImplementationOnce(() => {
      throw new Error("queue exploded");
    });

    expect(() => trackEvent("browse_opened", {})).not.toThrow();
    expect(phCapture).toHaveBeenCalledTimes(1);
  });

  it("does not throw when PostHog throws", () => {
    phCapture.mockImplementationOnce(() => {
      throw new Error("posthog exploded");
    });

    expect(() => trackEvent("browse_opened", {})).not.toThrow();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
