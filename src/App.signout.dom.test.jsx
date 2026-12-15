// @vitest-environment jsdom
// auth_sign_out (docs/analytics-spec.md §5.1).
//
// Tested through the REAL App rather than against AccountMenu, because
// AccountMenu is purely presentational — it forwards an `onSignOut` prop and
// contains no Clerk code — so a test of the component would pass whether or not
// App.jsx ever wired the event. The wiring IS the thing that was missing, so
// the test has to exercise the wiring.
//
// The ordering matters as much as the firing: the handler calls
// window.Clerk.signOut() and then reloads the page. An event enqueued after the
// reload has begun is lost, so the assertion below pins that trackEvent runs
// BEFORE signOut is called.
//
// Harness mirrors App.friction.dom.test.jsx: heavy hooks mocked at their seam,
// planner entered directly via a localStorage-seeded plan (App snapshots
// localStorage at module load, hence resetModules + dynamic import).

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phIdentify } from "./lib/posthog.js";
import { getActiveTenantSlug } from "./lib/tenant.js";
import { trackEvent } from "./lib/track.js";

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

// phIdentify is mocked so the traits App.jsx sends can be asserted directly.
// The identify payload is a privacy boundary, not a detail: it carried the
// student's email and full name until 2026-09-10, under a consent dialog that
// promises we send neither.
vi.mock("./lib/posthog.js", () => ({ phIdentify: vi.fn() }));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: () => {} }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: () => ({
    catalogueReady: true,
    catalogueLoading: false,
    catalogueError: null,
    tenantName: "TU Delft",
  }),
}));

vi.mock("./hooks/usePlanSync.js", () => ({
  usePlanSync: () => ({ _remoteId: { current: null }, hasRemoteId: false, setHasRemoteId: () => {} }),
}));

vi.mock("./hooks/useSubmissions.js", () => ({
  useSubmissions: () => ({
    pendingSubmission: null,
    submitModalOpen: false,
    submitLoading: false,
    submitValidation: null,
    justSubmitted: false,
    inboxOpen: false,
    inboxMessages: [],
    unreadCount: 0,
    approvedSubmissions: [],
    setPendingSubmission: () => {},
    setSubmitModalOpen: () => {},
    setSubmitValidation: () => {},
    setJustSubmitted: () => {},
    setInboxOpen: () => {},
    refreshInbox: () => {},
    doCreateSubmission: () => {},
    handleSubmit: () => {},
  }),
}));

vi.mock("./hooks/usePlanAI.js", () => ({
  AI_MONTHLY_CAP: 25,
  usePlanAI: () => ({
    colSug: {},
    colSugLoading: false,
    colSugError: "",
    aiSug: [],
    aiR: "",
    aiReasonings: {},
    aiTargetQ: {},
    aiProvenance: {},
    aiQuality: {},
    aiRemoveSug: [],
    aiMoveSug: [],
    loading: false,
    aiProgress: "",
    aiError: "",
    refinePrompt: "",
    aiCallsLeft: 25,
    aiCourseStats: null,
    aiNotice: "",
    aiPromptVersion: null,
    setColSug: () => {},
    setAiSug: () => {},
    setAiR: () => {},
    setAiReasonings: () => {},
    setAiTargetQ: () => {},
    setAiRemoveSug: () => {},
    setAiMoveSug: () => {},
    setAiNotice: () => {},
    setAiError: () => {},
    setRefinePrompt: () => {},
    askAI: () => {},
    fetchColumnSuggestions: () => {},
    reconcileAfterAccept: () => {},
    dismissSuggestion: () => {},
  }),
}));

const STORAGE_KEY = `aePlanner.${getActiveTenantSlug()}.v1`;

// signOut never settles, so the `.then(reload)` that follows it can't run —
// jsdom has no navigation to reload into, and the assertions are all about what
// happened before that point anyway.
let signOut;

async function mountSignedIn() {
  signOut = vi.fn(() => new Promise(() => {}));
  window.Clerk = {
    user: {
      id: "user_1",
      fullName: "Alice Smith",
      primaryEmailAddress: { emailAddress: "alice@tudelft.nl" },
      createdAt: new Date("2026-01-01").getTime(),
    },
    signOut,
  };
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ step: 3, track: "ASM", profile: "MM", activePlan: "A", planA: [], planB: [] })
  );
  vi.resetModules();
  const App = (await import("./App.jsx")).default;
  const utils = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  // The Clerk user arrives via a 500 ms poll, so the avatar is not there on the
  // first paint.
  await waitFor(() => expect(screen.getByRole("button", { name: /Account menu/ })).toBeTruthy(), { timeout: 4000 });
  return utils;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  delete window.Clerk;
});

const signOuts = () =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter((c) => c[0] === "auth_sign_out")
    .map((c) => c[1]);

describe("auth_sign_out", () => {
  it("does not fire merely because the account menu is open", async () => {
    await mountSignedIn();
    fireEvent.click(screen.getByRole("button", { name: /Account menu/ }));
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(signOuts()).toHaveLength(0);
  });

  it("fires once on the sign-out click, with the tenant", async () => {
    await mountSignedIn();
    fireEvent.click(screen.getByRole("button", { name: /Account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOuts()).toEqual([{ tenant: getActiveTenantSlug() }]);
  });

  // The page reloads the moment signOut resolves. An event enqueued after that
  // point never reaches the queue's teardown flush.
  it("fires before Clerk signs the user out", async () => {
    await mountSignedIn();
    fireEvent.click(screen.getByRole("button", { name: /Account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledTimes(1);
    const trackOrder = vi.mocked(trackEvent).mock.invocationCallOrder;
    const trackIdx = vi.mocked(trackEvent).mock.calls.findIndex((c) => c[0] === "auth_sign_out");
    expect(trackOrder[trackIdx]).toBeLessThan(signOut.mock.invocationCallOrder[0]);
  });

  it("still signs the user out", async () => {
    await mountSignedIn();
    fireEvent.click(screen.getByRole("button", { name: /Account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  // docs/plans/2026-09-27-signout-clears-planner.md: the next person on this
  // computer must not find the plan, and the still-mounted planner must not
  // write it back before the reload lands.
  it("leaves no plan on the device", async () => {
    await mountSignedIn();
    fireEvent.click(screen.getByRole("button", { name: /Account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    await new Promise((r) => setTimeout(r, 1000));
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("carries no account identity", async () => {
    await mountSignedIn();
    fireEvent.click(screen.getByRole("button", { name: /Account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(Object.keys(signOuts()[0])).toEqual(["tenant"]);
    const serialised = JSON.stringify(signOuts()[0]);
    expect(serialised).not.toContain("alice");
    expect(serialised).not.toContain("Alice");
    expect(serialised).not.toContain("user_1");
  });

  // Deleting an account also signs the user out (src/App.jsx handleDeleteAccount),
  // but that is an erasure, not a sign-out: conflating them would both distort
  // the metric and write a fresh events row for a user being deleted.
  it("does not fire from the delete-account entry point", async () => {
    await mountSignedIn();
    fireEvent.click(screen.getByRole("button", { name: /Account menu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(signOuts()).toHaveLength(0);
  });
});

// Regression guard for the 2026-09-10 privacy fix. The harness above stubs a
// Clerk user carrying both a full name and an email address, so if App.jsx ever
// forwards them again this fails on the real wiring rather than on a comment.
describe("PostHog identify carries no personal data", () => {
  it("identifies by Clerk id alone — no email, no name", async () => {
    await mountSignedIn();
    await waitFor(() => expect(vi.mocked(phIdentify).mock.calls.length).toBeGreaterThan(0), { timeout: 4000 });
    const traits = vi.mocked(phIdentify).mock.calls[0][1];
    expect(traits.email).toBeUndefined();
    expect(traits.name).toBeUndefined();
    expect(Object.keys(traits).sort()).toEqual(["signup_at", "tenant"]);
    expect(JSON.stringify(traits)).not.toContain("alice@tudelft.nl");
    expect(JSON.stringify(traits)).not.toContain("Alice Smith");
  });

  it("still passes the Clerk user id, so one person's sessions still join up", async () => {
    await mountSignedIn();
    await waitFor(() => expect(vi.mocked(phIdentify).mock.calls.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(vi.mocked(phIdentify).mock.calls[0][0]).toBe("user_1");
  });
});
