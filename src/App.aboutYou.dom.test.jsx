// @vitest-environment jsdom
// W7 — "About You" (step 2), exercised through the REAL App.
//
// The failure this file is here to catch is a profession silently vanishing
// from the picker. The 21 roles used to render from one flat `PROFESSIONS.map`
// inside a `maxHeight:320` scroller; they now render family by family from
// PROFESSION_FAMILIES, so a role whose `family` does not match any family key
// renders nowhere at all — with no error, no warning, and a screen that still
// looks complete. Only counting what is actually on screen catches that.
//
// Harness mirrors App.friction.dom.test.jsx: the heavy hooks are mocked at
// their seam and the wizard is entered directly with track/profile seeded
// through localStorage (App snapshots it at module load, hence resetModules +
// a dynamic import).
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFESSION_FAMILIES, PROFESSIONS } from "./data/index.js";
import { getActiveTenantSlug } from "./lib/tenant.js";

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 2, navStep: () => {} }),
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

async function mountAboutYou({ track = "ASM", profile = "MM", ambitionCode } = {}) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ step: 2, track, profile, ...(ambitionCode ? { ambitionCode } : {}) })
  );
  vi.resetModules();
  const App = (await import("./App.jsx")).default;
  return render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
}

const radios = () => screen.getAllByRole("radio");
const radioNamed = (name) => screen.getByRole("radio", { name: new RegExp(`^${name}`) });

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

describe("About You — the 21 professions", () => {
  it("assigns every profession to exactly one declared family", () => {
    const keys = new Set(PROFESSION_FAMILIES.map((f) => f.key));
    expect(PROFESSIONS).toHaveLength(21);
    for (const p of PROFESSIONS) expect(keys.has(p.family)).toBe(true);
    // 4 + 4 + 3 + 5 + 5 — the founder-approved membership, summed from the data
    // rather than restated, so a role moved between families still has to land.
    const sizes = PROFESSION_FAMILIES.map((f) => PROFESSIONS.filter((p) => p.family === f.key).length);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(21);
    expect(sizes.every((n) => n >= 3)).toBe(true);
  });

  it("renders all 21 of them on screen", async () => {
    await mountAboutYou();
    const names = radios().map((el) => el.textContent.replace("✓", "").trim());
    for (const p of PROFESSIONS) expect(names).toContain(p.name);
    expect(radios()).toHaveLength(21);
  });

  it("renders the five family headings", async () => {
    await mountAboutYou();
    for (const f of PROFESSION_FAMILIES) {
      // The heading, plus the group it labels.
      expect(screen.getByRole("heading", { name: f.label })).toBeTruthy();
      expect(screen.getByRole("radiogroup", { name: f.label })).toBeTruthy();
    }
  });

  it("does not wrap the list in a fixed-height inner scroller", async () => {
    await mountAboutYou();
    for (let el = radios()[0]; el && el !== document.body; el = el.parentElement) {
      expect(el.style.maxHeight).toBe("");
      expect(["", "visible"]).toContain(el.style.overflowY);
    }
  });
});

describe("About You — preselected career target", () => {
  it("preselects the mapped profession for the chosen track + profile", async () => {
    await mountAboutYou({ track: "ASM", profile: "MM" });
    expect(radioNamed("Materials & Composites Engineer").getAttribute("aria-checked")).toBe("true");
    expect(radios().filter((el) => el.getAttribute("aria-checked") === "true")).toHaveLength(1);
  });

  it("follows the profile, not just the track", async () => {
    await mountAboutYou({ track: "AWE", profile: "WE" });
    expect(radioNamed("Wind Energy Engineer").getAttribute("aria-checked")).toBe("true");
  });

  it("leaves a track with no mapping unselected", async () => {
    await mountAboutYou({ track: "", profile: "" });
    expect(radios().filter((el) => el.getAttribute("aria-checked") === "true")).toHaveLength(0);
  });

  it("never overwrites a choice the student already made", async () => {
    await mountAboutYou({ track: "ASM", profile: "MM", ambitionCode: "DATA_ML" });
    expect(radioNamed("Data Science / ML Engineer").getAttribute("aria-checked")).toBe("true");
    expect(radioNamed("Materials & Composites Engineer").getAttribute("aria-checked")).toBe("false");
  });
});

describe("About You — one forward control", () => {
  it("offers Continue and nothing else that moves forward", async () => {
    await mountAboutYou();
    expect(screen.getAllByRole("button", { name: "Continue" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Skip AI suggestions/i })).toBeNull();
    // Back is the only other navigation control in the footer row.
    expect(screen.getAllByRole("button", { name: /^Back$/ })).toHaveLength(1);
  });
});
