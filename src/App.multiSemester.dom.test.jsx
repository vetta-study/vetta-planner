// @vitest-environment jsdom
// Multi-semester plan structure (docs/archive/multi-semester-structure-plan.md) —
// App-level coverage for the UI surfaces Lane B owns: the structure picker's
// first-run gate, generalized year tabs at n=8, the PDF export's Sem 5-8
// content, move-chip labels beyond semester 4, and the flag-off overflow
// band / byte-identical regression contract.
//
// tenantFlags.js is deliberately NOT mocked: labelForPeriod/bandFor/
// getPlanStructureConfig/qLabel/qN all close over that module's OWN internal
// state, which only the real hydrateTenantConfig() can set consistently for
// every consumer (App.jsx, PlanCard.jsx, SemesterGrid.jsx) at once — see the
// comment on mountPlanner below. Everything else follows App.aiMove.dom.test.jsx's
// established seam-mocking pattern.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenantSlug } from "./lib/tenant.js";

const h = vi.hoisted(() => ({ courses: [], syncArgs: null }));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: () => {} }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    if (h.courses.length > 0) applyCourses(h.courses);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "TUM Sandbox" };
  },
}));

vi.mock("./hooks/usePlanSync.js", () => ({
  // Records its arguments so the IDE block below can read structureChoicePending
  // (the first-save gate) without changing what any other test sees.
  usePlanSync: (args) => {
    h.syncArgs = args;
    return { _remoteId: { current: null }, hasRemoteId: false, setHasRemoteId: () => {} };
  },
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

// Stateful refinePrompt + a spy on askAI: the restructure pre-seed writes into
// the refine box and must NOT send anything, and a fully static mock could
// observe neither.
const aiSpies = vi.hoisted(() => ({ askAI: vi.fn(), setRefinePrompt: vi.fn() }));
vi.mock("./hooks/usePlanAI.js", async () => {
  const { useState } = await import("react");
  return {
    AI_MONTHLY_CAP: 25,
    usePlanAI: () => {
      const [refinePrompt, setRefinePrompt] = useState("");
      return {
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
        refinePrompt,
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
        setRefinePrompt: (v) => {
          aiSpies.setRefinePrompt(v);
          setRefinePrompt(v);
        },
        askAI: (...a) => aiSpies.askAI(...a),
        fetchColumnSuggestions: () => {},
        reconcileAfterAccept: () => {},
        dismissSuggestion: () => {},
      };
    },
  };
});

const STORAGE_KEY = `aePlanner.${getActiveTenantSlug()}.v1`;

function course(overrides) {
  return {
    code: "X",
    name: "Course",
    ec: 5,
    quarters: [1, 2, 3, 4],
    span: 1,
    type: "elective",
    category: "elective",
    prereqs: [],
    tracks: ["ASM"],
    profiles: ["MM"],
    ...overrides,
  };
}

const THESIS = course({
  code: "THESIS",
  name: "MSc Thesis",
  ec: 30,
  quarters: [4],
  type: "core",
  category: "thesis",
  tracks: ["ASM"],
});
// The real TUM thesis is offered in every slot (scripts/catalogues/tum.json:
// THESIS quarters [1,2,3,4]); the narrow [4]-only THESIS above is what a
// single-slot catalogue looks like, and the two split differently.
const THESIS_ANY = course({
  code: "THESIS",
  name: "MSc Thesis",
  ec: 30,
  quarters: [1, 2, 3, 4],
  type: "core",
  category: "thesis",
  tracks: ["ASM"],
});
const AE1 = course({ code: "AE1", name: "Fatigue of Structures", quarters: [1, 3] });
const CATALOGUE = [THESIS, AE1];

var MULTI_SEMESTER_RULES = {
  minTotalEC: 120,
  quarterOverloadEC: 35,
  quarterUnderloadEC: 25,
  baseCount: 4,
  planStructure: {
    modes: ["fullTime", "partTime", "custom"],
    baseCount: 4,
    partTimeCount: 8,
    customMin: 4,
    customMax: 12,
    splittableCourseCodes: ["THESIS"],
  },
};

// Real hydrateTenantConfig (not mocked) sets tenantFlags.js's OWN internal
// state — the only way every consumer (App.jsx + PlanCard.jsx + SemesterGrid.jsx)
// agrees on _isTUM/_multiSemester/qN/_hydratedRulesConfig at once. Both the
// tenantFlags module and App.jsx are (re-)imported dynamically after
// resetModules so they resolve to the same fresh module instance.
async function mountPlanner({ rulesConfig, featureFlags, storage, courses, slug, displayConfig } = {}) {
  h.courses = courses ?? CATALOGUE;
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ step: 3, track: "ASM", profile: "MM", activePlan: "A", planB: [], yv: 1, ...storage })
  );
  vi.resetModules();
  const tenantFlags = await import("./lib/tenantFlags.js");
  tenantFlags.hydrateTenantConfig({
    slug: slug ?? "tum-sandbox",
    rulesConfig: rulesConfig ?? MULTI_SEMESTER_RULES,
    featureFlags: featureFlags ?? { multiSemester: true },
    displayConfig: displayConfig ?? {},
  });
  const App = (await import("./App.jsx")).default;
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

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

describe("Structure picker — first-run gate", () => {
  it("shows the picker on an empty plan (compulsory-only) when the flag is on and config is present", async () => {
    await mountPlanner({
      storage: { planA: [{ course: THESIS, assignedQ: 4, compulsory: true }] },
    });
    expect(screen.getByText("Choose your plan structure")).toBeTruthy();
  });

  it("never shows the picker once the plan has a student-placed course", async () => {
    await mountPlanner({
      storage: {
        planA: [
          { course: THESIS, assignedQ: 4, compulsory: true },
          { course: AE1, assignedQ: 1, compulsory: false },
        ],
      },
    });
    expect(screen.queryByText("Choose your plan structure")).toBeNull();
  });

  it("stays hidden when the tenant carries no rulesConfig.planStructure block, even with the flag on", async () => {
    await mountPlanner({
      rulesConfig: { minTotalEC: 120 }, // no planStructure key
      featureFlags: { multiSemester: true },
      storage: { planA: [{ course: THESIS, assignedQ: 4, compulsory: true }] },
    });
    expect(screen.queryByText("Choose your plan structure")).toBeNull();
  });

  it("stays hidden when the flag is off, regardless of config", async () => {
    await mountPlanner({
      rulesConfig: MULTI_SEMESTER_RULES,
      featureFlags: { multiSemester: false },
      storage: { planA: [{ course: THESIS, assignedQ: 4, compulsory: true }] },
    });
    expect(screen.queryByText("Choose your plan structure")).toBeNull();
  });
});

describe("Year tabs — n=8 generalization", () => {
  it("renders 4 year tabs (n/periodsPerYear = 8/2) with tablist semantics", async () => {
    await mountPlanner({
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        planA: [{ course: THESIS, assignedQ: 4, compulsory: true }],
      },
    });
    const tablist = screen.getByRole("tablist", { name: "Year" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((b) => b.textContent)).toEqual(["Year 1", "Year 2", "Year 3", "Year 4"]);
  });
});

describe("Move chips — labels beyond semester 4", () => {
  it("offers a chip labeled for semester 5 on an n=8 plan", async () => {
    await mountPlanner({
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        yv: 1,
        planA: [
          { course: THESIS, assignedQ: 4, compulsory: true },
          { course: AE1, assignedQ: 1, compulsory: false },
        ],
      },
    });
    // AE1 runs in [1,3] -> allowed periods at n=8 are 1,3,5,7. Its move
    // chips (excluding the current placement, Sem 1) must include Sem 5.
    expect(screen.getByRole("button", { name: "Move to WS (Sem 5)" })).toBeTruthy();
  });
});

describe("Thesis split toggle", () => {
  it("keeps the split disabled when the thesis is not offered across the last two semesters", async () => {
    // The [4]-only THESIS fixture: at n=8 a 2-period split can legally start
    // only at Sem 4, so offering the toggle would silently drag the thesis
    // back four semesters. Disabled, with the reason stated.
    await mountPlanner({
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        yv: 4,
        planA: [{ course: THESIS, assignedQ: 8, compulsory: true }],
      },
    });
    const btn = screen.getByRole("button", { name: /Split across two semesters/ });
    expect(btn.disabled).toBe(true);
    expect(screen.getByText(/Not offered across the plan.s last two semesters/)).toBeTruthy();
  });

  it("offers the split on a pinned thesis in the last semester and slides it back to make room", async () => {
    // Before the pin rule (2026-08-22) a thesis in the last semester had no
    // room for a second half, so the toggle rendered permanently disabled.
    // Now the thesis is ALWAYS in the last semester, so that would make the
    // split unreachable — toggling moves it from Sem 8 to Sem 7 instead.
    await mountPlanner({
      courses: [THESIS_ANY, AE1],
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        yv: 4, // Year 4 = semesters 7, 8
        planA: [{ course: THESIS_ANY, assignedQ: 8, compulsory: true }],
      },
    });
    const btn = screen.getByRole("button", { name: /Split across two semesters/ });
    expect(btn.disabled).toBe(false);

    fireEvent.click(btn);

    expect(screen.getByText(/Sem 7-8/)).toBeTruthy();
    expect(screen.getByText(/15\.0 EC\/Sem/)).toBeTruthy();
  });

  it("never offers move chips on the thesis — it follows the structure, it is not placed by hand", async () => {
    await mountPlanner({
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        yv: 4,
        planA: [{ course: THESIS, assignedQ: 8, compulsory: true }],
      },
    });
    expect(screen.queryByText("Move to:")).toBeNull();
    expect(screen.queryByRole("button", { name: /Move to / })).toBeNull();
  });

  it('labels the split span in the tenant\'s own period word, not a hardcoded "Q"', async () => {
    await mountPlanner({
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        yv: 4,
        splitCourseCodes: [THESIS.code],
        planA: [{ course: THESIS, assignedQ: 7, compulsory: true, spanOverride: 2 }],
      },
    });
    // Live QA on /tum-sandbox showed "15.0 EC/Q · Q7-Q8" on a tenant whose
    // every other label says "Sem".
    expect(screen.getByText(/EC\/Sem/)).toBeTruthy();
    expect(screen.getByText(/Sem 7-8/)).toBeTruthy();
    expect(screen.queryByText(/EC\/Q\b/)).toBeNull();
  });
});

describe("PDF export — n=8 prints every semester", () => {
  it("includes semester 5-8 labels in the hidden print-plan container", async () => {
    await mountPlanner({
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        planA: [{ course: THESIS, assignedQ: 4, compulsory: true }],
      },
    });
    expect(screen.getByText(/WS \(Sem 5\)/)).toBeTruthy();
    expect(screen.getByText(/SS \(Sem 6\)/)).toBeTruthy();
    expect(screen.getByText(/WS \(Sem 7\)/)).toBeTruthy();
    expect(screen.getByText(/SS \(Sem 8\)/)).toBeTruthy();
    // Same disclaimer renders once on-screen and once in the PDF section.
    expect(screen.getAllByText(/Advisory plan/).length).toBe(2);
  });
});

describe("Flag-off overflow band (rollback scenario)", () => {
  it("renders a course with assignedQ>4 in a labeled overflow band instead of hiding it", async () => {
    await mountPlanner({
      rulesConfig: MULTI_SEMESTER_RULES,
      featureFlags: { multiSemester: false }, // flag OFF
      storage: {
        planA: [
          { course: THESIS, assignedQ: 4, compulsory: true },
          { course: AE1, assignedQ: 7, compulsory: false }, // stale n=8 placement
        ],
      },
    });
    expect(screen.getByText("Beyond semester 4")).toBeTruthy();
    // The overflow band actually renders the course, not just the heading.
    const band = screen.getByText("Beyond semester 4").closest("div");
    expect(within(band.parentElement).getByText(/Fatigue of Structures/)).toBeTruthy();
  });
});

describe("Flag-off snapshot — unchanged planner surfaces", () => {
  it("renders the legacy 2-tab year bar with no structure UI when the flag is off", async () => {
    await mountPlanner({
      rulesConfig: MULTI_SEMESTER_RULES,
      featureFlags: { multiSemester: false },
      storage: {
        planA: [
          { course: THESIS, assignedQ: 4, compulsory: true },
          { course: AE1, assignedQ: 1, compulsory: false },
        ],
      },
    });
    const tablist = screen.getByRole("tablist", { name: "Year" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((b) => b.textContent)).toEqual(["Year 1", "Year 2"]);
    expect(screen.queryByText("Change structure")).toBeNull();
    expect(screen.queryByText("Choose your plan structure")).toBeNull();
    expect(screen.queryByText(/Advisory plan/)).toBeNull();
  });
});

// Owner decision 2026-08-22: a student who is not full-time gets no EC target
// at all — complete freedom, less drag. The semester card drops the
// "Target ~ N EC" line and the band colour; a full-time plan is unchanged.
describe("No EC target on a stretched plan", () => {
  it("hides the per-semester target on an n=8 plan", async () => {
    await mountPlanner({
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        planA: [{ course: THESIS, assignedQ: 8, compulsory: true }],
      },
    });
    expect(screen.queryByText(/Target ≈/)).toBeNull();
  });

  it("still shows it on a full-time n=4 plan", async () => {
    await mountPlanner({
      storage: {
        structureMode: "fullTime",
        periodCount: 4,
        planA: [{ course: THESIS, assignedQ: 4, compulsory: true }],
      },
    });
    expect(screen.getAllByText(/Target ≈/).length).toBeGreaterThan(0);
  });
});

// Mitigation 4 (plan §6): a confirmed restructure builds a ready-made question
// about the placements the student did not choose. PRE-FILL only — askAI()
// spends one of the 50 monthly calls.
//
// 2026-09-22: this used to be asserted through the Plan A refine box, which
// lived in the deleted "AI Recommendations" accordion. 2026-09-25: the
// question now lands in the Browse search box, which IS the prompt for ✦
// Suggest for me (AiSuggestButton.jsx), so a student can read it, edit it and
// send it exactly as they could before. refinePrompt is still seeded too, for
// Plan B's own box.
describe("Restructure pre-seeds the AI prompt", () => {
  const SEARCH_PLACEHOLDER = "Search names, codes, tags, descriptions...";

  async function shrinkTo4(featureFlags) {
    await mountPlanner({
      featureFlags,
      storage: {
        structureMode: "partTime",
        periodCount: 8,
        // AE1 sits in Sem 7; shrinking to 4 folds it back to Sem 3.
        planA: [
          { course: THESIS, assignedQ: 8, compulsory: true },
          { course: AE1, assignedQ: 7 },
        ],
      },
    });
    fireEvent.click(screen.getByText("Change structure"));
    const input = screen.getByLabelText("New semester count");
    fireEvent.change(input, { target: { value: "4" } });
    fireEvent.click(screen.getByText("Confirm"));
  }

  it("seeds a prompt naming the fold, without sending it", async () => {
    aiSpies.askAI.mockClear();
    aiSpies.setRefinePrompt.mockClear();
    await shrinkTo4();
    await vi.waitFor(() => {
      expect(aiSpies.setRefinePrompt).toHaveBeenCalledWith(expect.stringMatching(/shortened my plan from 8 to 4/));
    });
    const seeded = aiSpies.setRefinePrompt.mock.calls.at(-1)[0];
    expect(seeded).toMatch(/prerequisite/i);
    expect(seeded).toContain("Fatigue of Structures (Sem 7 → Sem 3)");
    // Pre-filled, never auto-sent: askAI spends one of the monthly calls.
    expect(aiSpies.askAI).not.toHaveBeenCalled();
  });

  it("drops the question into the Browse search box, and ✦ sends exactly that text", async () => {
    aiSpies.askAI.mockClear();
    await shrinkTo4();
    let box;
    await vi.waitFor(() => {
      box = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
      expect(box.value).toMatch(/shortened my plan from 8 to 4/);
    });
    expect(box.value).toContain("Fatigue of Structures (Sem 7 → Sem 3)");
    expect(aiSpies.askAI).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Suggest for me/ }));
    expect(aiSpies.askAI).toHaveBeenCalledTimes(1);
    expect(aiSpies.askAI.mock.calls[0][0]).toBe(box.value);
  });

  // No ✦ button without aiInBrowse, so a paragraph in the catalogue filter
  // would be a question nobody can send.
  it("leaves the Browse search box alone when aiInBrowse is off", async () => {
    await shrinkTo4({ multiSemester: true, aiInBrowse: false });
    await vi.waitFor(() => {
      expect(screen.getByText(/Structure updated\. \d+ courses moved\./)).toBeTruthy();
    });
    const box = screen.queryByPlaceholderText(SEARCH_PLACEHOLDER);
    expect(box ? box.value : "").toBe("");
  });

  // "Ready below" pointed at the deleted accordion; the announcement now names
  // the box the question is actually in.
  it("announces the move count and where the question is waiting", async () => {
    await shrinkTo4();
    await vi.waitFor(() => {
      expect(screen.getByText(/Structure updated\. \d+ courses moved\./)).toBeTruthy();
    });
    expect(screen.queryByText(/ready below/i)).toBeNull();
    expect(screen.getByText(/ready in the Browse search box/)).toBeTruthy();
  });
});

// IDE pilot spec S3 (docs/plans/2026-09-23-ide-tenant.md): the year layout.
// An inline IDE-shaped tenant — not TUM, multiSemester on, 8 periods with 4
// per year, one mode, customMin === customMax — stored with today's default
// periodCount 4, which the tenant's customMin snaps to 8.
describe("IDE year layout (non-TUM, periodsPerYear 4)", () => {
  const IDE_RULES = {
    minTotalEC: 120,
    quarterLabel: "Q",
    quarterOverloadEC: 20,
    quarterUnderloadEC: 10,
    planStructure: { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 },
  };
  const IDE_DISPLAY = { termScheme: { count: 4, labels: ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"] } };
  const GRAD = course({
    code: "GRAD",
    name: "Graduation project",
    ec: 30,
    quarters: [1, 2, 3, 4],
    span: 2,
    type: "core",
    category: "thesis",
  });
  const STUDIO = course({
    code: "STUDIO",
    name: "Design studio",
    ec: 10,
    quarters: [1],
    span: 2,
    type: "core",
    category: "core",
  });
  const EL = course({ code: "EL", name: "Faculty elective", quarters: [1, 3] });

  function mountIde(storage) {
    return mountPlanner({
      slug: "ide-fixture",
      rulesConfig: IDE_RULES,
      featureFlags: { multiSemester: true },
      displayConfig: IDE_DISPLAY,
      courses: [GRAD, STUDIO, EL],
      storage: { periodCount: 4, ...storage },
    });
  }

  it("renders 2 year tabs of 4 quarter columns, slot-labelled", async () => {
    const { container } = await mountIde({
      planA: [
        { course: STUDIO, assignedQ: 1, compulsory: true },
        { course: GRAD, assignedQ: 7, compulsory: true },
      ],
    });
    const tabs = within(screen.getByRole("tablist", { name: "Year" })).getAllByRole("tab");
    expect(tabs.map((b) => b.textContent)).toEqual(["Year 1", "Year 2"]);
    const grid = container.querySelector(".grid4");
    expect(grid).toBeTruthy();
    expect(grid.querySelectorAll(".q-card")).toHaveLength(4);
    expect(within(grid).getByText("Q3")).toBeTruthy();
    expect(within(grid).getByText("Feb-Apr")).toBeTruthy();
    expect(within(grid).queryByText("Q5")).toBeNull();

    // Year 2 is the same four-column grid holding periods 5-8, not the
    // one-year tenants' fixed Year 2 view.
    fireEvent.click(tabs[1]);
    const grid2 = container.querySelector(".grid4");
    expect(grid2.querySelectorAll(".q-card")).toHaveLength(4);
    expect(within(grid2).getByText("Graduation project")).toBeTruthy();
    expect(within(grid2).getByText("Apr-Jun")).toBeTruthy();
  });

  it("shows no structure picker, no Change structure, and does not gate the first save", async () => {
    await mountIde({ planA: [{ course: STUDIO, assignedQ: 1, compulsory: true }] });
    expect(screen.queryByText("Choose your plan structure")).toBeNull();
    expect(screen.queryByText("Change structure")).toBeNull();
    expect(h.syncArgs.structureChoicePending).toBe(false);
    // Stamped even on an all-compulsory plan, so the synced state carries a mode.
    await vi.waitFor(() => expect(h.syncArgs.structureMode).toBe("fullTime"));
  });

  it("shows a 10 EC span-2 studio as 5 + 5", async () => {
    await mountIde({ planA: [{ course: STUDIO, assignedQ: 1, compulsory: true }] });
    expect(screen.getByText("5.0 EC/Q")).toBeTruthy();
    expect(screen.getByText("-> STUDIO")).toBeTruthy();
    expect(screen.getByText(/Y1 Q1-2/)).toBeTruthy();
  });

  it("puts year 2 on the second tab and names its move chips by year", async () => {
    await mountIde({
      yv: 2,
      planA: [
        { course: GRAD, assignedQ: 7, compulsory: true },
        { course: EL, assignedQ: 5, compulsory: false },
      ],
    });
    expect(screen.getAllByText("Faculty elective").length).toBeGreaterThan(0);
    // EL runs in slots 1 and 3 -> periods 1, 3, 5, 7; it sits at 5.
    expect(screen.getByRole("button", { name: "Move to Y2 Q3" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move to Y1 Q1" })).toBeTruthy();
  });

  it("adds a quarters:[1] course from the Year 2 tab into period 5", async () => {
    const Q1 = course({ code: "Q1EL", name: "Autumn elective", quarters: [1] });
    await mountPlanner({
      slug: "ide-fixture",
      rulesConfig: IDE_RULES,
      featureFlags: { multiSemester: true },
      displayConfig: IDE_DISPLAY,
      courses: [GRAD, Q1],
      storage: { periodCount: 4, yv: 2, planA: [{ course: GRAD, assignedQ: 7, compulsory: true }] },
    });
    fireEvent.click(screen.getAllByText("+ Browse electives")[0]);
    expect((await screen.findAllByText("Autumn elective")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "+ Add" }));
    await vi.waitFor(() => expect(h.syncArgs.planA.find((p) => p.course.code === "Q1EL")?.assignedQ).toBe(5));
  });

  it("shows no advisory banner at n === baseCount", async () => {
    await mountIde({ planA: [{ course: STUDIO, assignedQ: 1, compulsory: true }] });
    expect(screen.queryByText(/Advisory plan/)).toBeNull();
    expect(screen.queryByText("Advisory: offering not guaranteed")).toBeNull();
  });
});
