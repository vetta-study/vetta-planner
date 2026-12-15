// @vitest-environment jsdom
// The ID-account notice (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md
// S6, S9): when the server refuses this account on this tenant — the
// pseudonymous_tenant 403, surfaced by apiFetch as HTTPError — App renders
// PseudonymousTenantNotice instead of the planner, works out the reason on the
// client, and hands the syncing hooks no signed-in user so they stop.
//
// The control case is the zero-change proof: any other hydration failure keeps
// today's behaviour (a console warning, the planner stays).
//
// Harness mirrors App.signout.dom.test.jsx: heavy hooks mocked at their seam,
// planner entered via a localStorage-seeded plan, the Clerk user via window.Clerk.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTPError } from "./lib/apiFetch.js";
import { getActiveTenantSlug } from "./lib/tenant.js";

const h = vi.hoisted(() => ({ listPlans: null, planSyncUsers: [], submissionUsers: [] }));

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("./lib/posthog.js", () => ({ phIdentify: vi.fn(), phCapture: vi.fn() }));

vi.mock("./lib/api.js", () => ({
  api: {
    backendEnabled: true,
    listPlans: (...a) => h.listPlans(...a),
    getPlan: vi.fn(),
    deletePlan: vi.fn(),
    markRead: vi.fn(),
    lookupProfession: vi.fn(),
    getProfessionByCode: vi.fn(() => Promise.resolve(null)),
    logEvent: vi.fn(),
    fetchPeerStats: vi.fn(() => Promise.resolve({ courses: [] })),
  },
}));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: () => {} }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: () => ({ catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "TU Delft" }),
}));

vi.mock("./hooks/usePlanSync.js", () => ({
  usePlanSync: (args) => {
    h.planSyncUsers.push(args.clerkUser);
    return { _remoteId: { current: null }, hasRemoteId: false, setHasRemoteId: () => {} };
  },
}));

vi.mock("./hooks/useSubmissions.js", () => ({
  useSubmissions: (args) => {
    h.submissionUsers.push(args.clerkUser);
    return {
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
    };
  },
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

async function mountAs(email) {
  window.Clerk = {
    user: {
      id: "user_1",
      fullName: null,
      primaryEmailAddress: { emailAddress: email },
      createdAt: new Date("2026-01-01").getTime(),
    },
    signOut: vi.fn(() => new Promise(() => {})),
  };
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ step: 3, track: "ASM", profile: "MM", activePlan: "A", planA: [], planB: [] })
  );
  vi.resetModules();
  const App = (await import("./App.jsx")).default;
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

const JOIN_TEXT =
  "This programme uses ID accounts (no name or email). Sign out, then join with the code from your course page.";
const WRONG_TEXT = "This ID account belongs to another programme on Vetta. Sign out to use a different account.";

beforeEach(() => {
  localStorage.clear();
  h.planSyncUsers = [];
  h.submissionUsers = [];
  h.listPlans = vi.fn(() => Promise.reject(new HTTPError("pseudonymous_tenant", 403)));
});

afterEach(() => {
  cleanup();
  vi.resetModules();
  localStorage.clear();
  delete window.Clerk;
});

describe("App — pseudonymous_tenant 403", () => {
  it("normal account: join_required notice replaces the planner; sync hooks get no user", async () => {
    await mountAs("alice@tudelft.nl");
    await waitFor(() => expect(screen.getByText(JOIN_TEXT)).toBeTruthy(), { timeout: 4000 });
    expect(screen.getByRole("button", { name: "Sign out and join" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Account menu/ })).toBeNull();
    expect(h.planSyncUsers.at(-1)).toBeNull();
    expect(h.submissionUsers.at(-1)).toBeNull();
  });

  it("ID account: wrong_tenant notice, never the join_required text", async () => {
    await mountAs("s-7kq4m9xp@anon.vetta.study");
    await waitFor(() => expect(screen.getByText(WRONG_TEXT)).toBeTruthy(), { timeout: 4000 });
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByText(JOIN_TEXT)).toBeNull();
    expect(screen.queryByRole("button", { name: /Account menu/ })).toBeNull();
  });

  it("any other hydration failure keeps today's behaviour: planner stays, no notice", async () => {
    h.listPlans = vi.fn(() => Promise.reject(new HTTPError("Internal server error", 500)));
    await mountAs("alice@tudelft.nl");
    await waitFor(() => expect(h.listPlans).toHaveBeenCalled(), { timeout: 4000 });
    await waitFor(() => expect(screen.getByRole("button", { name: /Account menu/ })).toBeTruthy(), { timeout: 4000 });
    expect(screen.queryByText(JOIN_TEXT)).toBeNull();
    expect(screen.queryByText(WRONG_TEXT)).toBeNull();
    // The hooks still see the signed-in user, exactly as before.
    expect(h.planSyncUsers.at(-1)).toEqual(expect.objectContaining({ id: "user_1" }));
  });
});

describe("App — Sign out from the account menu", () => {
  async function openMenuAndSignOut(email) {
    h.listPlans = vi.fn(() => Promise.resolve({ plans: [] }));
    localStorage.setItem("aePlanner.pseudoKey.tudelft", "ABCD-EFGH-JKMN-PQRS-TVWX");
    await mountAs(email);
    const menu = await screen.findByRole("button", { name: /Account menu/ }, { timeout: 4000 });
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  }

  it("normal account: Clerk signOut() with no arguments, exactly as before; storage untouched", async () => {
    await openMenuAndSignOut("alice@tudelft.nl");
    expect(window.Clerk.signOut).toHaveBeenCalledTimes(1);
    expect(window.Clerk.signOut.mock.calls[0]).toEqual([]);
    expect(localStorage.getItem("aePlanner.pseudoKey.tudelft")).not.toBeNull();
  });

  it("ID account: stored key forgotten, signed out straight to the join page", async () => {
    await openMenuAndSignOut("s-7kq4m9xp@anon.vetta.study");
    expect(window.Clerk.signOut).toHaveBeenCalledWith({ redirectUrl: `/${getActiveTenantSlug()}/join` });
    expect(localStorage.getItem("aePlanner.pseudoKey.tudelft")).toBeNull();
  });
});
