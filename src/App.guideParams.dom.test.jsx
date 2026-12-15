// @vitest-environment jsdom
//
// Links back from the study guide into the planner (06-spec §4.4, S-16):
// ?add, ?shortlist, ?view=timetable&course, ?restoreBrowse. Each is read once
// when the catalogue is ready, unknown codes are dropped, the params are
// stripped from the URL, and ?add never adds anything by itself (AC-36).
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ step: 3, ttAvailable: false }));

const mk = (code, name) => ({
  code,
  name,
  ec: 3,
  category: "elective",
  tracks: ["ASM"],
  quarters: [1],
  tags: [],
  type: "elective",
  prereqs: [],
});
const COURSES = [mk("AE1", "Gas Dynamics"), mk("AE2", "Rocket Motors"), mk("AE3", "Wind Tunnels")];

vi.hoisted(() => {
  localStorage.setItem(
    "aePlanner.tudelft.v1",
    JSON.stringify({
      step: 3,
      track: "ASM",
      profile: "MM",
      planA: [
        {
          course: {
            code: "AE1",
            name: "Gas Dynamics",
            ec: 3,
            category: "elective",
            tracks: ["ASM"],
            quarters: [1],
            tags: [],
            type: "elective",
            prereqs: [],
          },
          assignedQ: 1,
          displayType: "elective",
          compulsory: false,
        },
      ],
    })
  );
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
  useStepNav: () => ({ step: h.step, navStep: vi.fn(), entryHadStep: true }),
}));

vi.mock("./hooks/useCatalogue.js", () => ({
  useCatalogue: ({ applyCourses }) => {
    applyCourses(COURSES);
    return { catalogueReady: true, catalogueLoading: false, catalogueError: null, tenantName: "Test Uni" };
  },
}));

vi.mock("./hooks/usePlanSync.js", () => ({
  usePlanSync: () => ({ _remoteId: { current: "p1" }, hasRemoteId: true, setHasRemoteId: () => {} }),
}));

vi.mock("./hooks/useTimetable.js", () => ({
  useTimetable: () => ({ available: h.ttAvailable, clashCodes: new Map(), clashList: [] }),
}));

vi.mock("./components/timetable/TimetableView.jsx", () => ({
  TimetableView: ({ highlightCode }) => <div data-testid="timetable">{String(highlightCode)}</div>,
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
    _themeVariant: "mist",
    _isCorporate: false,
    _isTUM: false,
    _isTUDelft: true,
    _prereqsEnforced: false,
    _hideInbox: true,
    _exportAdvisoryOnly: true,
    _hidePlanB: true,
    _hidePrereqStrip: true,
    _guideAutoOpen: false,
    _hideProfileFilter: true,
    _browseDefaultOpen: false,
    _browseAlwaysOpen: false,
    _aiInBrowse: false,
    _timetable: true,
  };
});

import App from "./App.jsx";

let lastLocation = "";
function LocationProbe() {
  const loc = useLocation();
  lastLocation = loc.pathname + loc.search;
  return null;
}

function mountAt(url) {
  window.history.pushState({}, "", "/tudelft");
  return render(
    <MemoryRouter initialEntries={[url]}>
      <App />
      <LocationProbe />
    </MemoryRouter>
  );
}

const browsePanel = () => document.getElementById("browse-panel");
const searchBox = () => document.querySelector("#browse-panel .browse-filterbar input");
const planCodes = () =>
  JSON.parse(localStorage.getItem("aePlanner.tudelft.v1") || "{}").planA?.map((e) => e.course.code);

beforeEach(() => {
  h.step = 3;
  h.ttAvailable = false;
  sessionStorage.clear();
  window.Clerk = { loaded: true, user: null };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete window.Clerk;
  window.history.pushState({}, "", "/");
});

describe("?add=<code>", () => {
  it("opens Browse searched to the code, adds nothing, and strips the param", async () => {
    mountAt("/tudelft?step=3&add=AE2");
    await waitFor(() => expect(searchBox()?.value).toBe("AE2"));
    expect(lastLocation).not.toContain("add=");
    expect(planCodes()).toEqual(["AE1"]);
  });

  it("ignores a code that is not in the catalogue", async () => {
    mountAt("/tudelft?add=ZZ999");
    await waitFor(() => expect(lastLocation).not.toContain("add="));
    expect(browsePanel()).toBeNull();
  });

  it("before the planner step: waits in sessionStorage", async () => {
    h.step = 1;
    mountAt("/tudelft?add=AE2");
    await waitFor(() => expect(sessionStorage.getItem("aePlanner.pendingAdd.tudelft")).toBe("AE2"));
    expect(browsePanel()).toBeNull();
  });
});

describe("?shortlist=", () => {
  it("opens Browse restricted to the known codes with a removable chip", async () => {
    mountAt("/tudelft?shortlist=AE2,AE3,ZZ999");
    const chip = await screen.findByRole("button", { name: /Shortlist \(2\)/ });
    expect(chip).toBeTruthy();
    expect(lastLocation).not.toContain("shortlist=");
    expect(browsePanel().textContent).toContain("Rocket Motors");
    expect(browsePanel().textContent).not.toContain("Gas Dynamics");
  });
});

describe("?view=timetable&course=", () => {
  it("switches to the timetable and highlights the course when the timetable is available", async () => {
    h.ttAvailable = true;
    mountAt("/tudelft?view=timetable&course=AE1");
    expect((await screen.findByTestId("timetable")).textContent).toBe("AE1");
    expect(lastLocation).not.toContain("course=");
  });

  it("does nothing when the timetable is not available", async () => {
    mountAt("/tudelft?view=timetable&course=AE1");
    await waitFor(() => expect(lastLocation).not.toContain("course="));
    expect(screen.queryByTestId("timetable")).toBeNull();
  });
});

describe("?restoreBrowse=1", () => {
  it("reopens Browse with the saved search", async () => {
    sessionStorage.setItem(
      "aePlanner.browseState.tudelft",
      JSON.stringify({ search: "Rocket", filters: { fQ: 0 }, scrollY: 0 })
    );
    mountAt("/tudelft?restoreBrowse=1");
    await waitFor(() => expect(searchBox()?.value).toBe("Rocket"));
    expect(lastLocation).not.toContain("restoreBrowse");
    expect(sessionStorage.getItem("aePlanner.browseState.tudelft")).toBeNull();
  });

  it("with nothing saved still opens an empty Browse", async () => {
    mountAt("/tudelft?restoreBrowse=1");
    await waitFor(() => expect(browsePanel()).not.toBeNull());
    expect(searchBox()?.value).toBe("");
  });
});
