// Tests for the client session manager (docs/archive/analytics-coverage-plan.md
// W1 / §8). Covers the 30-minute rolling inactivity window at 29:59 and at
// exactly 30:00, the 24-hour hard cap across a continuously active session, the
// blocked-storage fallback, session_started firing once per session rather than
// once per mount, and the referrer/entry_path sanitising.
//
// Runs in the node environment (vitest.config.js only maps *.dom.test.* to
// jsdom), so sessionStorage/localStorage/document/window are stubbed the
// usual way (a stubbed localStorage). Rollover uses fake timers so the
// module's own Date.now() is what moves.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getSession,
  INACTIVITY_MS,
  MAX_SESSION_MS,
  peekSessionId,
  resetSessionEndGuard,
  sessionStartProps,
  takeSessionEnd,
} from "./sessionId.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeStorage() {
  const store = {};
  return {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
  };
}

function stubBrowser({ referrer = "", pathname = "/tum" } = {}) {
  vi.stubGlobal("sessionStorage", makeStorage());
  vi.stubGlobal("localStorage", makeStorage());
  vi.stubGlobal("document", { referrer });
  vi.stubGlobal("window", { location: { pathname } });
}

describe("getSession — minting and rolling activity", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T09:00:00Z"));
    stubBrowser();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("mints a UUID on the first call and reports isNew once", () => {
    const first = getSession();
    expect(first.id).toMatch(UUID_RE);
    expect(first.isNew).toBe(true);

    const second = getSession();
    expect(second.id).toBe(first.id);
    expect(second.isNew).toBe(false);
  });

  it("keeps the same session at 29:59 of inactivity", () => {
    const first = getSession();
    vi.advanceTimersByTime(INACTIVITY_MS - 1000); // 29:59
    const later = getSession();
    expect(later.id).toBe(first.id);
    expect(later.isNew).toBe(false);
  });

  it("rolls over at exactly 30:00 of inactivity", () => {
    const first = getSession();
    vi.advanceTimersByTime(INACTIVITY_MS); // 30:00 exactly
    const later = getSession();
    expect(later.id).toMatch(UUID_RE);
    expect(later.id).not.toBe(first.id);
    expect(later.isNew).toBe(true);
  });

  // The window is *rolling*: activity resets it. 29 minutes of idling, one
  // event, then another 29 minutes is 58 minutes of wall clock inside one
  // session — this is the property that makes calling getSession() on every
  // tracked event load-bearing rather than incidental.
  it("extends the window on every call rather than expiring at 30 minutes of wall clock", () => {
    const first = getSession();
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(INACTIVITY_MS - 60_000); // 29 min
      expect(getSession().id).toBe(first.id);
    }
  });
});

// peekSessionId exists ONLY because getSession() has side effects: it refreshes
// `lastAt` and increments the event counter that session_ended.event_count is
// read from. A once-per-session guard calling getSession() would therefore keep
// a dead session alive and inflate the counter once per SUPPRESSED call — it
// would corrupt the number it never meant to touch. These cases pin that.
describe("peekSessionId — side-effect-free read", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T09:00:00Z"));
    stubBrowser();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("returns null before any session exists, and mints nothing", () => {
    expect(peekSessionId()).toBeNull();
    // Had it minted one, this would report isNew:false.
    expect(getSession().isNew).toBe(true);
  });

  it("reports the live session id", () => {
    const s = getSession();
    expect(peekSessionId()).toBe(s.id);
  });

  it("does not refresh the inactivity window", () => {
    const first = getSession();
    vi.advanceTimersByTime(INACTIVITY_MS - 1000); // 29:59
    // Peeking here would, via getSession, have reset the clock to 0:00 and kept
    // the session alive past the window below.
    expect(peekSessionId()).toBe(first.id);
    vi.advanceTimersByTime(2000); // 30:01 since the last REAL event
    expect(getSession().id).not.toBe(first.id);
  });

  it("does not consume the event counter session_ended reports", () => {
    getSession(); // n = 1
    for (let i = 0; i < 10; i++) peekSessionId();
    resetSessionEndGuard();
    expect(takeSessionEnd().event_count).toBe(1);
  });

  it("returns null for an expired session rather than the stale id", () => {
    getSession();
    vi.advanceTimersByTime(INACTIVITY_MS + 1000);
    expect(peekSessionId()).toBeNull();
  });

  it("returns null when storage throws", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("SecurityError: sessionStorage blocked");
      },
      setItem: () => {},
    });
    expect(peekSessionId()).toBeNull();
  });
});

describe("getSession — 24 hour hard cap", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T09:00:00Z"));
    stubBrowser();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("ends a continuously active session once 24 hours have passed since it started", () => {
    const first = getSession();

    // Stay active every 20 minutes so the inactivity window never expires.
    // 24 h / 20 min = 72 steps; stop one short of the cap.
    const step = 20 * 60 * 1000;
    const stepsUnderCap = MAX_SESSION_MS / step - 1; // 71
    for (let i = 0; i < stepsUnderCap; i++) {
      vi.advanceTimersByTime(step);
      expect(getSession().id).toBe(first.id);
    }

    // One more step crosses 24 h since startedAt, with activity 20 min ago.
    vi.advanceTimersByTime(step);
    const capped = getSession();
    expect(capped.id).not.toBe(first.id);
    expect(capped.isNew).toBe(true);
  });
});

describe("getSession — storage blocked (private browsing)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // The dangerous failure mode: with no persistence, a naive implementation
  // would mint a fresh session on every call and re-fire session_started
  // forever. The in-memory fallback has to hold the session for the page.
  it("still returns one stable session id when sessionStorage throws", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T09:00:00Z"));
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("SecurityError: sessionStorage blocked");
      },
      setItem: () => {
        throw new Error("SecurityError: sessionStorage blocked");
      },
    });
    vi.stubGlobal("localStorage", makeStorage());

    // Fresh module instance so the in-memory fallback starts empty.
    vi.resetModules();
    const mod = await import("./sessionId.js");

    const first = mod.getSession();
    expect(first.id).toMatch(UUID_RE);
    expect(first.isNew).toBe(true);

    const second = mod.getSession();
    expect(second.id).toBe(first.id);
    expect(second.isNew).toBe(false);

    // And the rollover rules still apply against the in-memory copy.
    vi.advanceTimersByTime(INACTIVITY_MS);
    expect(mod.getSession().id).not.toBe(first.id);
  });
});

// Mirrors the guard in src/App.jsx's trackEvent(). The property under test is
// the one that matters — session_started is emitted once per session, not once
// per component mount and not once per event.
describe("session_started firing discipline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T09:00:00Z"));
    stubBrowser();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function makeTracker() {
    const fired = [];
    function trackEvent(type) {
      const s = getSession();
      if (s.isNew && type !== "session_started") trackEvent("session_started");
      fired.push(type);
    }
    return { fired, trackEvent };
  }

  it("fires session_started once, no matter how many events or mounts follow", () => {
    const { fired, trackEvent } = makeTracker();
    trackEvent("planner_opened"); // first mount
    trackEvent("planner_opened"); // remount
    trackEvent("course_added");
    trackEvent("browse_opened");

    expect(fired.filter((t) => t === "session_started")).toHaveLength(1);
    // And it is the session's first row, not an afterthought appended later.
    expect(fired[0]).toBe("session_started");
  });

  it("fires it again after a rollover, but only once for the new session", () => {
    const { fired, trackEvent } = makeTracker();
    trackEvent("planner_opened");
    vi.advanceTimersByTime(INACTIVITY_MS);
    trackEvent("planner_opened");
    trackEvent("course_added");

    expect(fired.filter((t) => t === "session_started")).toHaveLength(2);
  });
});

describe("sessionStartProps", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports the entry path without the query string", () => {
    stubBrowser({ pathname: "/tum" });
    expect(sessionStartProps().entry_path).toBe("/tum");
  });

  // A referrer can carry personal data in its query string — a portal link with
  // a student number, a search URL with the query terms. Origin + path only.
  it("strips the query string and hash from the referrer", () => {
    stubBrowser({ referrer: "https://portal.example.edu/redirect?student=123456&token=abc#frag" });
    expect(sessionStartProps().referrer).toBe("https://portal.example.edu/redirect");
  });

  it("reports a null referrer for a direct visit", () => {
    stubBrowser({ referrer: "" });
    expect(sessionStartProps().referrer).toBeNull();
  });

  it("reports a null referrer rather than throwing on an unparseable value", () => {
    stubBrowser({ referrer: "not a url" });
    expect(sessionStartProps().referrer).toBeNull();
  });

  it("is_returning is false for a browser's first session and true afterwards", () => {
    stubBrowser();
    expect(sessionStartProps().is_returning).toBe(false);
    expect(sessionStartProps().is_returning).toBe(true);
  });

  it("degrades to is_returning false when localStorage is blocked", () => {
    stubBrowser();
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError: localStorage blocked");
      },
      setItem: () => {},
    });
    expect(sessionStartProps().is_returning).toBe(false);
  });
});

// docs/archive/analytics-coverage-plan.md W2. The double-fire guard is the whole
// point: visibilitychange->hidden fires on every tab switch and pagehide can
// fire alongside it, so without this every tab switch would write an exit row.
describe("takeSessionEnd — the session_ended claim", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T09:00:00Z"));
    stubBrowser();
    resetSessionEndGuard();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("returns null when no session has ever started", () => {
    expect(takeSessionEnd()).toBeNull();
  });

  it("reports duration_s from the session's startedAt and the session's own id", () => {
    const { id } = getSession();
    vi.advanceTimersByTime(5 * 60 * 1000);

    const ended = takeSessionEnd();
    expect(ended.session_id).toBe(id);
    expect(ended.duration_s).toBe(300);
  });

  it("fires at most once per session id across repeated tab switches", () => {
    getSession();
    expect(takeSessionEnd()).not.toBeNull();
    // Second hide, and the pagehide that can arrive with it.
    expect(takeSessionEnd()).toBeNull();
    expect(takeSessionEnd()).toBeNull();
  });

  // The subtlety worth a test: the guard is per session ID, not per page. A
  // session that rolls over is a different session and gets its own exit row.
  it("re-arms once a new session id is minted after the inactivity rollover", () => {
    const first = getSession();
    expect(takeSessionEnd().session_id).toBe(first.id);

    vi.advanceTimersByTime(INACTIVITY_MS);
    const second = getSession();
    expect(second.id).not.toBe(first.id);

    const ended = takeSessionEnd();
    expect(ended).not.toBeNull();
    expect(ended.session_id).toBe(second.id);
  });

  it("re-arms after the 24-hour hard cap replaces the session", () => {
    const first = getSession();
    // Continuously active, so only MAX_SESSION_MS can end it.
    for (let i = 0; i < 48; i++) {
      vi.advanceTimersByTime(MAX_SESSION_MS / 48);
      getSession();
    }
    expect(getSession().id).not.toBe(first.id);
    expect(takeSessionEnd()).not.toBeNull();
  });

  // event_count counts trackEvent calls (each one calls getSession once), and
  // is read BEFORE session_ended is fired, so it never counts itself.
  it("counts the session's events, excluding session_ended itself", () => {
    getSession(); // session_started
    getSession(); // page_view
    getSession(); // course_added
    expect(takeSessionEnd().event_count).toBe(3);
  });

  it("keeps counting and timing across a reload, since both live in sessionStorage", () => {
    getSession();
    getSession();
    vi.advanceTimersByTime(60 * 1000);

    // A reload keeps sessionStorage but resets module state — which is exactly
    // what resetSessionEndGuard models here.
    resetSessionEndGuard();
    getSession();
    vi.advanceTimersByTime(30 * 1000);

    const ended = takeSessionEnd();
    expect(ended.event_count).toBe(3);
    expect(ended.duration_s).toBe(90);
  });

  it("treats a session blob written before the counter existed as zero, not as expired", () => {
    const started = Date.now();
    sessionStorage.setItem(
      "aePlanner.session",
      JSON.stringify({ id: "legacy-session-id", startedAt: started, lastAt: started })
    );
    const ended = takeSessionEnd();
    expect(ended.session_id).toBe("legacy-session-id");
    expect(ended.event_count).toBe(0);
  });

  it("returns null rather than throwing when sessionStorage is blocked", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("SecurityError: sessionStorage blocked");
      },
      setItem: () => {},
    });
    expect(takeSessionEnd()).toBeNull();
  });

  // The teardown path reads the session WITHOUT refreshing it. Going through
  // getSession() would mint a new session for a tab hidden past the 30-minute
  // window and stamp session A's exit with session B's id.
  it("does not refresh the activity stamp, and reports the expired session's own id", () => {
    const first = getSession();
    vi.advanceTimersByTime(INACTIVITY_MS + 1000);

    expect(takeSessionEnd().session_id).toBe(first.id);
    // Untouched by the read above, so the next real event still rolls over.
    expect(getSession().id).not.toBe(first.id);
  });
});
