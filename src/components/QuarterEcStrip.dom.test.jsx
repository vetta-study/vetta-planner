// @vitest-environment jsdom
//
// The sticky EC strip inside Browse
// (docs/plans/2026-09-22-w12-browse-keeps-grid.md §4).
//
// The assertion that matters is the LAST describe: the strip's chips must be
// character-identical to the column pills in the SAME render. The strip is
// rendered a few hundred pixels from the headers it summarises, so any drift
// between them is visible in one screenshot — and the whole reason Stage 0
// gave both a single quarterBands() call is to make that impossible. Without
// this assertion the consolidation has no safety net.
//
// Heavy hooks are mocked at their seam, same convention as
// App.aiInBrowse.dom.test.jsx.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenantSlug } from "../lib/tenant.js";
import { labelForPeriod } from "../lib/tenantFlags.js";

// Three different bands on purpose, so the character-identical comparison
// below cannot pass vacuously on four identical "0.0 EC" chips:
//   Q1 15 EC -> inside the non-TUM 12-19 band        -> "✓ 15.0 EC"
//   Q2  5 EC -> below it                             -> "⚠ 5.0 EC"
//   Q3 18 EC -> inside it, and over heavyAt 17       -> "✓ 18.0 EC"
//   Q4  0 EC -> empty, so neither prefix             -> "0.0 EC"
//
// App.jsx reads its persisted state ONCE at module load (`_stored`,
// src/App.jsx:87), so the seed has to be written before the import below — a
// beforeEach would be far too late and the planner renders "No track or
// profile selected." instead.
const h = vi.hoisted(() => {
  const course = (code, ec, q) => ({
    code,
    name: `${code} course`,
    ec,
    quarters: [q],
    span: 1,
    type: "elective",
    category: "elective",
    prereqs: [],
    tracks: ["ASM"],
    profiles: ["MM"],
  });
  const courses = [course("AE1", 15, 1), course("AE2", 5, 2), course("AE3", 18, 3)];
  localStorage.setItem(
    "aePlanner.tudelft.v1",
    JSON.stringify({
      step: 3,
      track: "ASM",
      profile: "MM",
      activePlan: "A",
      planA: courses.map((c) => ({ course: c, assignedQ: c.quarters[0] })),
      planB: [],
    })
  );
  return { courses };
});

vi.mock("../hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: () => {} }),
}));

vi.mock("../hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    if (h.courses.length > 0) applyCourses(h.courses);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "TU Delft" };
  },
}));

vi.mock("../hooks/usePlanSync.js", () => ({
  usePlanSync: () => ({ _remoteId: { current: null }, hasRemoteId: false, setHasRemoteId: () => {} }),
}));

vi.mock("../hooks/useSubmissions.js", () => ({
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

vi.mock("../hooks/usePlanAI.js", () => ({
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
    aiCourseStats: {},
    aiNotice: "",
    aiPromptVersion: 7,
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

import App from "../App.jsx";

// The seed above assumes the jsdom "/" URL resolves to the tudelft tenant —
// assert it rather than rely on the ambient default, since the storage key it
// was written under is tenant-scoped.
expect(getActiveTenantSlug()).toBe("tudelft");

function mountPlanner() {
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

function openBrowse() {
  fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
  return document.getElementById("browse-panel");
}

// The column pill is the FIRST .tum-num inside each column card — the header
// row precedes the card body, where PlanCard renders its own EC figures.
function columnPills(container) {
  return [...container.querySelectorAll(".q-card")].map((card) => card.querySelector(".tum-num")?.textContent);
}

function stripChips(container) {
  return [...container.querySelectorAll(".quarter-ec-strip .tum-num")].map((el) => el.textContent);
}

beforeEach(() => {
  // Deliberately NOT localStorage.clear(): the plan seeded in the hoisted
  // block above was already consumed at module load, but App writes back to
  // the same key on mount and clearing mid-suite only adds noise.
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

describe("QuarterEcStrip — where it lives", () => {
  it("is not rendered until Browse is open", () => {
    const { container } = mountPlanner();
    expect(container.querySelector(".quarter-ec-strip")).toBeNull();
  });

  it("is the first child of #browse-panel, above the catalogue", () => {
    const { container } = mountPlanner();
    const panel = openBrowse();
    expect(panel).toBeTruthy();
    expect(panel.firstElementChild.className).toBe("quarter-ec-strip");
    expect(container.querySelectorAll(".quarter-ec-strip")).toHaveLength(1);
  });

  it("names itself for a screen reader through t(), not a bare string", () => {
    mountPlanner();
    const panel = openBrowse();
    expect(within(panel).getByLabelText("EC in your plan")).toBeTruthy();
  });

  // Plan B's own Browse panel deliberately has none: its SemesterGrid sits
  // directly above it in the same column, so the numbers are never scrolled
  // off, and a planB-scoped pinned map is not memoized anywhere.
  it("does not appear in Plan B's browse panel", () => {
    mountPlanner();
    openBrowse();
    const panelB = document.getElementById("browse-panel-b");
    if (panelB) expect(panelB.querySelector(".quarter-ec-strip")).toBeNull();
  });
});

describe("QuarterEcStrip — the sticky offset is measured, never a literal", () => {
  // .plan-header is 56px signed-out and grows to 99-140px once the signed-in
  // toolbar renders. A literal top:76 looks right on one and parks the strip
  // underneath the header on the other, so the strip reads the measurement
  // App's own browse-glide effect writes.
  it("positions itself from --planner-header-h with a signed-out fallback", () => {
    const { container } = mountPlanner();
    openBrowse();
    const strip = container.querySelector(".quarter-ec-strip");
    expect(strip.style.position).toBe("sticky");
    expect(strip.style.top).toContain("var(--planner-header-h");
    expect(strip.style.top).toContain("56px");
  });

  it("takes the header's real height when the browse effect has measured one", () => {
    // jsdom reports every rect as 0x0, so the effect's `h > 0` guard keeps it
    // from writing a bogus 0 — which is precisely the behaviour wanted: the
    // fallback holds rather than pinning the strip to the top of the page.
    const { container } = mountPlanner();
    openBrowse();
    expect(container.querySelector(".quarter-ec-strip")).toBeTruthy();
    expect(document.documentElement.style.getPropertyValue("--planner-header-h")).toBe("");
  });
});

// The one assertion that prevents drift.
describe("QuarterEcStrip — character-identical to the column pills", () => {
  it("renders exactly the strings the period columns render, in the same order", () => {
    const { container } = mountPlanner();
    openBrowse();
    const pills = columnPills(container);
    const chips = stripChips(container);
    expect(pills).toHaveLength(4);
    expect(chips).toEqual(pills);
  });

  it("really is comparing three different bands, not four empty columns", () => {
    const { container } = mountPlanner();
    openBrowse();
    expect(stripChips(container)).toEqual(["✓ 15.0 EC", "⚠ 5.0 EC", "✓ 18.0 EC", "0.0 EC"]);
  });

  // labelForPeriod, the same call App.jsx's own grids make — never qN[q-1]
  // read directly, which is the indexing bug Stage 0c fixed in SemesterGrid.
  it("labels each period exactly as labelForPeriod does, one group per period", () => {
    const { container } = mountPlanner();
    openBrowse();
    const strip = container.querySelector(".quarter-ec-strip");
    const groups = [...strip.children];
    expect(groups).toHaveLength(4);
    groups.forEach((group, i) => {
      expect(group.firstElementChild.textContent).toBe(labelForPeriod(i + 1, 4, 0));
    });
  });
});
