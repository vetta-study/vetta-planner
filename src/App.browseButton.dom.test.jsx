// @vitest-environment jsdom
//
// The header "Browse Electives" button was coloured for a chrome bar that no
// longer exists. Its two overrides — white ink on a translucent overlay — were
// written when TUM's bar was navy and TU Delft's was cyan; since both student
// surfaces moved to Cool mist (2026-09-11) that bar is white glass, so the
// signed-in state rendered near-white ink on a near-white bar and the
// signed-out state overrode Btn's own cyan primary with navy.
//
// jsdom keeps inline styles verbatim and never resolves `var(--…)`, so these
// read the style attribute. They pin BOTH sides: the mist branch and the flat
// one, because an assertion on mist alone would pass just as happily if the
// on-dark treatment had been deleted outright.
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contrastOnWhite } from "./lib/theme.js";

const h = vi.hoisted(() => {
  // App.jsx snapshots persisted state once at module load — a beforeEach is far
  // too late, and without a track the planner short-circuits before the header.
  localStorage.setItem("aePlanner.tudelft.v1", JSON.stringify({ step: 3, track: "ASM", profile: "MM" }));
  return { variant: "mist", isTUM: false, hasRemoteId: true };
});

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./lib/api.js", () => ({
  api: {
    backendEnabled: true,
    getPlan: vi.fn(() => Promise.resolve(null)),
    listPlans: vi.fn(() => Promise.resolve([])),
    deletePlan: vi.fn(),
    markRead: vi.fn(),
    lookupProfession: vi.fn(),
    getProfessionByCode: vi.fn(() => Promise.resolve(null)),
    fetchPeerStats: vi.fn(() => Promise.resolve({ courses: [] })),
  },
}));

vi.mock("./hooks/useStepNav.js", () => ({
  useStepNav: () => ({ step: 3, navStep: vi.fn() }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses([{ code: "AE1", name: "Fatigue", ec: 5, category: "ppd", tracks: ["ASM"], quarters: [1], tags: [] }]);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "Test Uni" };
  },
}));

vi.mock("./hooks/usePlanSync.js", () => ({
  usePlanSync: () => ({
    _remoteId: { current: h.hasRemoteId ? "p1" : null },
    hasRemoteId: h.hasRemoteId,
    setHasRemoteId: () => {},
  }),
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
    setAiError: () => {},
    setRefinePrompt: () => {},
    askAI: vi.fn(),
    fetchColumnSuggestions: vi.fn(),
    reconcileAfterAccept: () => {},
    dismissSuggestion: () => {},
  }),
}));

vi.mock("./lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _themeVariant() {
      return h.variant;
    },
    get _isCorporate() {
      return h.variant === "flat";
    },
    get _isTUM() {
      return h.isTUM;
    },
    get _isTUDelft() {
      return !h.isTUM;
    },
  };
});

import App from "./App.jsx";

function browseBtn() {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  return screen.getByRole("button", { name: "Browse Electives" });
}

beforeEach(() => {
  h.variant = "mist";
  h.isTUM = false;
  h.hasRemoteId = true;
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

// jsdom serialises an inline colour as "rgb(r, g, b)"; contrastOnWhite takes hex.
function rgbToHex(value) {
  const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(value || "");
  if (!m) return "#000000";
  return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")}`;
}

describe('header "Browse Electives" — the toolbar\'s one filled button', () => {
  // It used to drop to a tint whenever a plan was saved, because Submit was
  // filled too and only one fill was allowed on the bar. Submit and Export are
  // ghosts now, so the rule resolves the other way: Browse is always the fill,
  // and the tint became the panel-open toggle state.
  it("stays filled while a plan is saved, and carries the mist glow", () => {
    const el = browseBtn();
    expect(el.style.boxShadow).toBe("var(--shadow-primary)");
  });

  it("fills with a brand tone whose white label clears WCAG AA", () => {
    const el = browseBtn();
    expect(el.style.color).toBe("rgb(255, 255, 255)");
    expect(contrastOnWhite(rgbToHex(el.style.backgroundColor))).toBeGreaterThanOrEqual(4.5);
    // P.cyan (#00A6D6) carries white at 2.83:1 — the fill must not be it.
    expect(el.style.backgroundColor).not.toBe("rgb(0, 166, 214)");
  });

  it("still fills with the tenant colour under the flat variant, without the mist glow", () => {
    h.variant = "flat";
    h.isTUM = true;
    const el = browseBtn();
    expect(el.style.boxShadow).toBe("");
    expect(el.style.backgroundColor).not.toBe("");
  });
});

describe("the toolbar's other controls are ghosts", () => {
  it("gives Submit a card background and a hairline, never a green or amber fill", () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    const el = screen.getByRole("button", { name: /Submit the Plan/i });
    expect(el.style.backgroundColor).toBe("rgb(255, 255, 255)"); // P.card
    expect(el.style.border).toContain("1px solid");
    // P.greenLt / P.warnLt — the two tinted fills this button used to carry.
    expect(el.style.backgroundColor).not.toBe("rgb(240, 253, 244)");
  });

  it("puts no literal hex on the planner toolbar — every colour comes from a token", () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>
    );
    // #16A34A was hardcoded on "Give feedback" and is in no palette.
    expect(document.body.innerHTML).not.toContain("#16A34A");
    expect(document.body.innerHTML.toLowerCase()).not.toContain("rgb(22, 163, 74)");
  });
});
