// @vitest-environment jsdom
// W5 friction + intent instrumentation, exercised through the REAL App.
//
// src/lib/friction.test.js already proves the episode algebra in isolation.
// This file exists because the dangerous part of W5 is not the algebra, it is
// the WIRING: `ec_cap` and `prereq_conflict` are states recomputed on every
// render, so an effect wired to the wrong thing emits per render per quarter —
// thousands of events a session, straight through the identity rate limit
// (api/analytics.js, 772 / 10 min), evicting session_ended and course_added.
// A unit test on a pure function cannot catch that; only mounting the component
// and re-rendering it can.
//
// The harness mirrors App.aiMove.dom.test.jsx: the heavy hooks are mocked at
// their seam and the planner is entered directly with a plan seeded through
// localStorage (App snapshots it at module load, hence resetModules + a dynamic
// import).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenantSlug } from "./lib/tenant.js";
import { trackEvent } from "./lib/track.js";

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

const h = vi.hoisted(() => ({ courses: [] }));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: () => {} }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    if (h.courses.length > 0) applyCourses(h.courses);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "TU Delft" };
  },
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

function course(code, name, quarters, prereqs = []) {
  return {
    code,
    name,
    ec: 5,
    quarters,
    span: 1,
    type: "elective",
    category: "elective",
    prereqs,
    tracks: ["ASM"],
    profiles: ["MM"],
  };
}

// Four 5 EC electives, all offered in Q1 and Q3. Four of them in one quarter is
// 20 EC against the non-TUM 19 EC cap — one EC over, which is the smallest
// input that trips bandFor().overCap.
const AE1 = course("AE1", "Fatigue of Structures", [1, 3]);
const AE2 = course("AE2", "Composite Design", [1, 3]);
const AE3 = course("AE3", "Flight Dynamics", [1, 3]);
const AE4 = course("AE4", "Wind Energy", [1, 3]);
// Depends on a course that is not in the catalogue at all, so getConflicts
// always reports it as an unmet "missing" prerequisite.
const AE5 = course("AE5", "Rotorcraft", [1, 3], ["AE9"]);
const CATALOGUE = [AE1, AE2, AE3, AE4, AE5];

async function mountPlanner(planEntries, planBEntries = []) {
  h.courses = CATALOGUE;
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      step: 3,
      track: "ASM",
      profile: "MM",
      activePlan: "A",
      planA: planEntries,
      planB: planBEntries,
    })
  );
  vi.resetModules();
  const App = (await import("./App.jsx")).default;
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

const eventsOf = (type) =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter((c) => c[0] === type)
    .map((c) => c[1]);
const friction = (kind) => eventsOf("friction_encountered").filter((p) => p.kind === kind);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("App — friction_encountered: ec_cap", () => {
  it("emits nothing for a plan inside the cap", async () => {
    await mountPlanner([
      { course: AE1, assignedQ: 1 },
      { course: AE2, assignedQ: 1 },
    ]);
    expect(friction("ec_cap")).toEqual([]);
  });

  it("emits exactly ONE onset for an over-cap quarter, flagged at_load", async () => {
    await mountPlanner([
      { course: AE1, assignedQ: 1 },
      { course: AE2, assignedQ: 1 },
      { course: AE3, assignedQ: 1 },
      { course: AE4, assignedQ: 1 },
    ]);
    // The banner the student sees, and the event, agree.
    expect(screen.getByText("Exceeds 19 EC cap")).toBeTruthy();

    const rows = friction("ec_cap");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "ec_cap",
      phase: "encountered",
      // Rehydrated from localStorage: this friction was inherited from an
      // earlier session, not created in this one.
      at_load: true,
      context: { quarter: 1, ec: 20 },
    });
    expect(rows[0]).not.toHaveProperty("resolved_within_s");
  });

  it("does NOT re-emit on re-render — the render-loop guard, on the real component", async () => {
    await mountPlanner([
      { course: AE1, assignedQ: 1 },
      { course: AE2, assignedQ: 1 },
      { course: AE3, assignedQ: 1 },
      { course: AE4, assignedQ: 1 },
    ]);
    expect(friction("ec_cap")).toHaveLength(1);

    // Force a pile of re-renders that leave the over-cap state exactly as it
    // was. Naive fire-on-render instrumentation emits once per render per
    // quarter here; this must stay at one.
    for (let i = 0; i < 20; i++) {
      fireEvent.click(screen.getAllByRole("button", { name: /Browse Electives/i })[0]);
    }
    expect(friction("ec_cap")).toHaveLength(1);
  });

  it("closes the episode with resolved_within_s once the quarter is back under the cap", async () => {
    await mountPlanner([
      { course: AE1, assignedQ: 1 },
      { course: AE2, assignedQ: 1 },
      { course: AE3, assignedQ: 1 },
      { course: AE4, assignedQ: 1 },
    ]);
    expect(friction("ec_cap")).toHaveLength(1);

    // Move one 5 EC course to Q3: Q1 drops to 15 EC, Q3 rises to 5.
    fireEvent.click(screen.getAllByRole("button", { name: "Move to Q3" })[0]);

    const rows = friction("ec_cap");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ kind: "ec_cap", phase: "resolved", context: { quarter: 1, ec: 20 } });
    expect(typeof rows[1].resolved_within_s).toBe("number");
    expect(rows[1].resolved_within_s).toBeGreaterThanOrEqual(0);
    // And nothing new opened in the destination quarter.
    expect(screen.queryByText("Exceeds 19 EC cap")).toBeNull();
  });
});

describe("App — friction_encountered: prereq_conflict", () => {
  it("opens one episode per conflicted course and carries no course NAME", async () => {
    await mountPlanner([
      { course: AE5, assignedQ: 1 },
      { course: AE1, assignedQ: 1 },
    ]);
    const rows = friction("prereq_conflict");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      phase: "encountered",
      at_load: true,
      context: { course_code: "AE5", unmet_count: 1, reason: "missing" },
    });
    expect(JSON.stringify(rows[0])).not.toContain("Rotorcraft");
  });

  it("does not re-emit while the conflict persists across plan edits", async () => {
    await mountPlanner([
      { course: AE5, assignedQ: 1 },
      { course: AE1, assignedQ: 1 },
    ]);
    expect(friction("prereq_conflict")).toHaveLength(1);

    // Edit the plan in a way that leaves AE5's unmet prerequisite untouched.
    fireEvent.click(screen.getAllByRole("button", { name: "Move to Q3" })[0]);
    expect(friction("prereq_conflict")).toHaveLength(1);
  });
});

describe("App — course_moved (W5 intent)", () => {
  it("fires once per manual quarter change with the real from/to", async () => {
    await mountPlanner([
      { course: AE1, assignedQ: 1 },
      { course: AE2, assignedQ: 1 },
    ]);
    expect(eventsOf("course_moved")).toEqual([]);

    fireEvent.click(screen.getAllByRole("button", { name: "Move to Q3" })[0]);

    const rows = eventsOf("course_moved");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ from_q: 1, to_q: 3, trigger: "manual", plan_variant: "A" });
    expect(typeof rows[0].course_code).toBe("string");
    // Only codes and ordinals — the payload must never carry the course title.
    expect(JSON.stringify(rows[0])).not.toContain("Fatigue");
  });
});

describe("App — plan_b_compared (W5 intent)", () => {
  // Open the Plan-B overlay from the header ActionsMenu, optionally visit the
  // Compare tab, then take the "Which plan do you want to keep?" decision.
  async function decide({ visitCompare, keep }) {
    await mountPlanner(
      [
        { course: AE1, assignedQ: 1 },
        { course: AE2, assignedQ: 1 },
      ],
      // The choose-strip only renders once Plan B actually has courses in it.
      [
        { course: AE3, assignedQ: 1 },
        { course: AE4, assignedQ: 3 },
      ]
    );
    // On TU Delft the Plan-B entry point lives behind the header's Actions menu.
    fireEvent.click(screen.getByRole("button", { name: "Actions ▾" }));
    fireEvent.click(screen.getAllByRole("menuitem", { name: /^Plan B$/ })[0]);
    if (visitCompare) fireEvent.click(screen.getByRole("tab", { name: "Compare" }));
    fireEvent.click(screen.getByRole("button", { name: `Choose Plan ${keep}` }));
    fireEvent.click(screen.getByRole("button", { name: `Keep Plan ${keep}` }));
  }

  it("records the chosen variant and that Compare was opened", async () => {
    await decide({ visitCompare: true, keep: "B" });
    expect(eventsOf("plan_b_compared")).toEqual([{ variant_chosen: "B", compared: true }]);
  });

  it("records a decision taken WITHOUT opening the Compare tab", async () => {
    // Otherwise "did the side-by-side view change the outcome" is unanswerable:
    // every decision would look like a compared one.
    await decide({ visitCompare: false, keep: "A" });
    expect(eventsOf("plan_b_compared")).toEqual([{ variant_chosen: "A", compared: false }]);
  });

  it("does not carry Compare over from an ABANDONED earlier visit", async () => {
    // tenant-guard, 2026-08-29: the flag was reset only in chooseA/chooseB, so
    // open -> Compare -> close WITHOUT choosing -> reopen -> choose reported
    // compared:true for a decision Compare was never part of. It is now reset
    // when the overlay opens, which is the one path every exit must come back
    // through.
    await mountPlanner(
      [
        { course: AE1, assignedQ: 1 },
        { course: AE2, assignedQ: 1 },
      ],
      [
        { course: AE3, assignedQ: 1 },
        { course: AE4, assignedQ: 3 },
      ]
    );
    const openOverlay = () => {
      fireEvent.click(screen.getByRole("button", { name: "Actions ▾" }));
      fireEvent.click(screen.getAllByRole("menuitem", { name: /^Plan B$/ })[0]);
    };

    openOverlay();
    fireEvent.click(screen.getByRole("tab", { name: "Compare" }));
    fireEvent.click(screen.getByRole("button", { name: /^Close/ }));
    expect(eventsOf("plan_b_compared")).toEqual([]);

    openOverlay();
    fireEvent.click(screen.getByRole("button", { name: "Choose Plan A" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep Plan A" }));

    expect(eventsOf("plan_b_compared")).toEqual([{ variant_chosen: "A", compared: false }]);
  });
});
