// @vitest-environment jsdom
// The empty-semester "+ Browse electives" button must do something visible
// even when Browse is ALREADY open. On TUM it nearly always is, so the old
// setBrowse(true) was a no-op state write, the scroll effect never re-ran, and
// PostHog logged 35 dead clicks from ~13 pilot students (2026-10-11).
//
// Harness mirrors App.friction.dom.test.jsx: heavy hooks mocked at their seam,
// the planner entered directly with a plan seeded through localStorage.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTenantSlug } from "./lib/tenant.js";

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

function course(code, name) {
  return {
    code,
    name,
    ec: 5,
    quarters: [1, 3],
    span: 1,
    type: "elective",
    category: "elective",
    prereqs: [],
    tracks: ["ASM"],
    profiles: ["MM"],
  };
}

const AE1 = course("AE1", "Fatigue of Structures");
const AE2 = course("AE2", "Composite Design");

// One course in Q1 only, so Q2-Q4 render the empty-semester button.
// `tenant` runs the REAL hydrateTenantConfig on the same fresh module instance
// App.jsx imports (pattern from App.multiSemester.dom.test.jsx), so every
// consumer agrees on _isTUM and the browse flags.
async function mountPlanner(tenant) {
  h.courses = [AE1, AE2];
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      step: 3,
      track: "ASM",
      profile: "MM",
      activePlan: "A",
      planA: [{ course: AE1, assignedQ: 1 }],
      planB: [{ course: AE2, assignedQ: 1 }],
    })
  );
  vi.resetModules();
  if (tenant) (await import("./lib/tenantFlags.js")).hydrateTenantConfig(tenant);
  const App = (await import("./App.jsx")).default;
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

// The reveal scroll runs on a 60 ms timer.
const settle = () => new Promise((resolve) => setTimeout(resolve, 120));

const isBrowseSearch = (el, panelId) => el?.hasAttribute("data-browse-search") && el.closest(`#${panelId}`) !== null;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }))
  );
  window.scrollTo = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete window.matchMedia;
});

describe("empty-semester '+ Browse electives' with Browse already open", () => {
  it("Plan A: scrolls to the panel again and focuses its search box", async () => {
    await mountPlanner();
    fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
    await settle();
    expect(document.getElementById("browse-panel")).not.toBeNull();

    window.scrollTo.mockClear();
    fireEvent.click(screen.getAllByRole("button", { name: "+ Browse electives" })[0]);
    await settle();

    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
    expect(isBrowseSearch(document.activeElement, "browse-panel")).toBe(true);
  });

  it("Plan A: a second click scrolls again (every click, not just the first)", async () => {
    await mountPlanner();
    fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
    await settle();
    const btn = () => screen.getAllByRole("button", { name: "+ Browse electives" })[0];
    fireEvent.click(btn());
    await settle();
    window.scrollTo.mockClear();
    fireEvent.click(btn());
    await settle();
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("Plan A: touch screens scroll but skip the focus, so no keyboard covers the list", async () => {
    window.matchMedia = vi.fn((q) => ({
      matches: q === "(pointer: coarse)",
      addEventListener() {},
      removeEventListener() {},
    }));
    await mountPlanner();
    fireEvent.click(screen.getByRole("button", { name: "Browse Electives" }));
    await settle();
    window.scrollTo.mockClear();
    fireEvent.click(screen.getAllByRole("button", { name: "+ Browse electives" })[0]);
    await settle();
    expect(window.scrollTo).toHaveBeenCalled();
    expect(document.activeElement?.hasAttribute("data-browse-search")).toBe(false);
  });

  it("Plan B overlay: scrolls its own Browse panel into view and focuses its search box", async () => {
    await mountPlanner();
    fireEvent.click(screen.getByRole("button", { name: "Actions ▾" }));
    fireEvent.click(screen.getAllByRole("menuitem", { name: /^Plan B$/ })[0]);
    const dialog = screen.getByRole("dialog", { name: "Plan B" });
    // The overlay's own toggle opens Browse first, so the empty-semester click
    // below is the already-open case.
    fireEvent.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Browse Electives"));
    await settle();
    expect(document.getElementById("browse-panel-b")).not.toBeNull();

    Element.prototype.scrollIntoView.mockClear();
    window.scrollTo.mockClear();
    const emptyBtn = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "+ Browse electives");
    fireEvent.click(emptyBtn);
    await settle();

    const panel = document.getElementById("browse-panel-b");
    expect(Element.prototype.scrollIntoView.mock.contexts).toContain(panel);
    // Never the page behind the overlay.
    expect(window.scrollTo).not.toHaveBeenCalled();
    expect(isBrowseSearch(document.activeElement, "browse-panel-b")).toBe(true);
  });
});

// The pilot path: on TUM Browse opens by itself (browseDefaultOpen +
// browseAlwaysOpen, scripts/catalogues/tum.config.json), so the student's
// first "+ Browse electives" click always lands on an open panel.
describe("TUM: Browse auto-opened on arrival, then the empty-semester click", () => {
  const advance = (ms) =>
    act(async () => {
      vi.advanceTimersByTime(ms);
    });
  let realRaf;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"],
    });
    // planHydrated flips on the Clerk poll's first tick (~500 ms).
    window.Clerk = { loaded: true, user: null };
    // animateScrollTo's frames, on the fake clock.
    realRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
  });

  afterEach(() => {
    vi.useRealTimers();
    window.requestAnimationFrame = realRaf;
    delete window.Clerk;
  });

  it("the auto-open focuses nothing; a later click takes the fast path and focuses search", async () => {
    await mountPlanner({
      slug: "tum",
      featureFlags: { browseDefaultOpen: true, browseAlwaysOpen: true },
    });

    // Past the poll tick, the 700 ms arrival hold and the 1000 ms glide.
    // One act() per 100 ms: React only commits state set inside fake timers
    // when the act scope exits, so a single 3000 ms act renders the poll-tick
    // planHydrated (backend on) at t=3000 and the glide never gets its time.
    for (let i = 0; i < 30; i++) await advance(100);
    expect(document.getElementById("browse-panel")).not.toBeNull();
    // The arrival is the glide (every frame "auto"), never the click path.
    // More than the one top-of-plan jump proves the glide actually ran.
    expect(window.scrollTo.mock.calls.length).toBeGreaterThan(1);
    expect(window.scrollTo.mock.calls.some(([o]) => o.behavior === "smooth")).toBe(false);
    expect(document.activeElement?.hasAttribute("data-browse-search")).toBe(false);

    window.scrollTo.mockClear();
    fireEvent.click(screen.getAllByRole("button", { name: "+ Browse electives" })[0]);
    // The 60 ms fast path, nowhere near the 700 ms hold.
    await advance(100);

    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
    expect(isBrowseSearch(document.activeElement, "browse-panel")).toBe(true);
  });
});
