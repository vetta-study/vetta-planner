// @vitest-environment jsdom
//
// The 75s submission poll, and which tenants it costs anything.
//
// Kept out of useSubmissions.dom.test.jsx because these cases need
// tenantFlags.js mocked per-tenant, and vi.mock is file-scoped — mocking it
// there would silently change the flag values every other case in that file
// runs under.
//
// What this pins: TUM hides BOTH the submit button (_hideSubmit) and the inbox
// (_hideInbox), yet every signed-in student still sent api.submissionStatus
// every 75 s. refreshInbox had always self-skipped on _hideInbox; the
// submissionStatus call never had a guard at all. At the October pilot's ~300
// students that is a steady ~4 req/s of uncacheable, DB-hitting traffic for UI
// nobody can see, against a Neon compute pinned at 1 CU.

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = { _hideInbox: false, _hideSubmit: false, _hideReviewDecisions: false, _prereqsEnforced: true };
vi.mock("../lib/tenantFlags.js", () => ({
  get _hideInbox() {
    return flags._hideInbox;
  },
  get _hideSubmit() {
    return flags._hideSubmit;
  },
  get _hideReviewDecisions() {
    return flags._hideReviewDecisions;
  },
  get _prereqsEnforced() {
    return flags._prereqsEnforced;
  },
}));

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("../lib/tenant.js", () => ({ getActiveTenantSlug: () => "tum" }));

vi.mock("../lib/api.js", () => ({
  api: {
    backendEnabled: true,
    createSubmission: vi.fn(async () => ({ submission: { id: 1, status: "pending" } })),
    submissionStatus: vi.fn(async () => ({ pending: null })),
    inbox: vi.fn(async () => ({ messages: [], unreadCount: 0 })),
    mySubmissions: vi.fn(async () => ({ submissions: [] })),
  },
}));

import { api } from "../lib/api.js";
import { useSubmissions } from "./useSubmissions.js";

function Harness() {
  useSubmissions({
    clerkUser: { id: "u1" },
    _remoteId: { current: "plan-1" },
    planA: [],
    planB: null,
    activePlan: "A",
    track: "T1",
    profile: null,
    getRulesConfig: () => ({}),
    setToast: () => {},
  });
  return null;
}

const POLL_MS = 75000;

beforeEach(() => {
  vi.clearAllMocks();
  flags._hideInbox = false;
  flags._hideSubmit = false;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSubmissions — the 75s poll", () => {
  // A tenant that actually uses review: the poll is how a student sees the
  // admin's decision without reloading, so it must keep running.
  it("keeps polling on a tenant that shows the submit button", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Harness />);
    await waitFor(() => expect(api.submissionStatus).toHaveBeenCalledTimes(1)); // sign-in fetch
    await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    expect(api.submissionStatus.mock.calls.length).toBeGreaterThan(1);
    expect(api.inbox).toHaveBeenCalled();
  });

  it("does not arm the timer when both the submit button and the inbox are hidden", async () => {
    flags._hideSubmit = true;
    flags._hideInbox = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Harness />);
    // The sign-in read still happens — see below for why that one stays.
    await waitFor(() => expect(api.submissionStatus).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(POLL_MS * 4);
    expect(api.submissionStatus).toHaveBeenCalledTimes(1);
    // _hideInbox already guarded this one; assert it stays guarded.
    expect(api.inbox).not.toHaveBeenCalled();
  });

  // The sign-in read populates pendingSubmission, which still drives the "Plan
  // submitted — is your programme office using this?" prompt at
  // src/App.jsx:2532 — and THAT one is not behind _hideSubmit. Skipping the
  // initial read would silently remove a visible panel from any student
  // holding a submission row created before the flag existed. Polling it is
  // the useless part: with no submit button the value cannot change mid-session.
  it("still performs the one-shot sign-in read on a hidden-submit tenant", async () => {
    flags._hideSubmit = true;
    flags._hideInbox = true;
    render(<Harness />);
    await waitFor(() => expect(api.submissionStatus).toHaveBeenCalledWith("tum"));
  });

  // Half-hidden is not the case being optimised: a tenant that hides the submit
  // button but keeps the inbox still needs the inbox refreshed on a timer.
  it("keeps polling when only the submit button is hidden", async () => {
    flags._hideSubmit = true;
    flags._hideInbox = false;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Harness />);
    await waitFor(() => expect(api.submissionStatus).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(POLL_MS + 100);
    expect(api.inbox).toHaveBeenCalled();
  });
});
