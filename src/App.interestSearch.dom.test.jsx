// @vitest-environment jsdom
// ai_interest_search (docs/analytics-spec.md §5.6, §8 AI-adoption thresholds).
//
// The "+ Other: describe your career goal" box on step 2 is the one AI-backed
// search a student runs before any plan exists: "my career is not on your
// list". It was the only genuinely uninstrumented AI surface left — every
// other one either fires its own event or is covered server-side by an
// `ai_call` row.
//
// Tested through the REAL App for the same reason as App.signout.dom.test.jsx:
// the wiring IS the thing that was missing, so a component-level test would
// pass whether or not App.jsx ever fired the event.
//
// Two properties matter beyond "it fires":
//   1. It fires at the CLICK, not in .then — otherwise every failed lookup
//      vanishes from the denominator and the success rate quietly inflates.
//   2. It carries a length, never the typed text. The career goal is free text
//      that already lives server-side in the professions cache; copying it into
//      an events row the admin activity page renders adds a second place to
//      leak it and answers no question the length doesn't.
//
// Harness mirrors App.signout.dom.test.jsx, at step 2 instead of step 3.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./lib/api.js";
import { trackEvent } from "./lib/track.js";

vi.mock("./lib/track.js", () => ({ trackEvent: vi.fn() }));

vi.mock("./lib/api.js", () => ({
  api: {
    backendEnabled: false,
    lookupProfession: vi.fn(),
    getProfessionByCode: vi.fn(() => Promise.resolve(null)),
    logEvent: vi.fn(),
    fetchPeerStats: vi.fn(() => Promise.resolve(null)),
  },
}));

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

async function mountStep2() {
  vi.resetModules();
  const App = (await import("./App.jsx")).default;
  const utils = render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  await waitFor(() => expect(screen.getByRole("button", { name: /Other: describe your career goal/ })).toBeTruthy());
  return utils;
}

// Opens the box and types `name`, without clicking Look up.
async function typeGoal(name) {
  fireEvent.click(screen.getByRole("button", { name: /Other: describe your career goal/ }));
  const input = screen.getByPlaceholderText(/Astronaut/);
  fireEvent.change(input, { target: { value: name } });
  return input;
}

const searches = () =>
  vi
    .mocked(trackEvent)
    .mock.calls.filter((c) => c[0] === "ai_interest_search")
    .map((c) => c[1]);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  // Shaped like api/professions-lookup.js's shapeRow, which guarantees
  // `skills` is always an array — ProfessionSkillsCard renders it unguarded
  // and relies on that contract.
  vi.mocked(api.lookupProfession).mockResolvedValue({
    code: "custom_astronaut",
    name: "Astronaut",
    category: "custom",
    desc: "",
    skills: [],
    source: "agent",
    sourceUrls: null,
    skillsMeta: null,
    i18n: null,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
});

describe("ai_interest_search", () => {
  it("does not fire merely because the box is open or text is typed", async () => {
    await mountStep2();
    await typeGoal("Astronaut");
    expect(searches()).toHaveLength(0);
  });

  it("fires once on Look up, carrying the length of the typed goal", async () => {
    await mountStep2();
    await typeGoal("Astronaut");
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(searches()).toEqual([{ name_len: 9 }]);
  });

  it("never carries the typed career goal itself", async () => {
    await mountStep2();
    await typeGoal("Astronaut at ESA");
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    const payload = searches()[0];
    expect(Object.keys(payload)).toEqual(["name_len"]);
    expect(JSON.stringify(payload)).not.toContain("Astronaut");
    expect(JSON.stringify(payload)).not.toContain("ESA");
  });

  it("measures the trimmed goal, matching what is actually sent", async () => {
    await mountStep2();
    await typeGoal("   Pilot   ");
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(searches()).toEqual([{ name_len: 5 }]);
    expect(vi.mocked(api.lookupProfession).mock.calls[0][1]).toBe("Pilot");
  });

  it("fires before the lookup request, so a failed lookup stays in the denominator", async () => {
    // The point of the event is adoption, not success. Firing in .then would
    // silently drop every failure and inflate the success rate.
    vi.mocked(api.lookupProfession).mockRejectedValue(new Error("502"));
    await mountStep2();
    await typeGoal("Astronaut");
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(searches()).toEqual([{ name_len: 9 }]);
    await waitFor(() => expect(screen.getByText(/Couldn't look that up/)).toBeTruthy());
    // Still exactly one — the failure path must not fire a second.
    expect(searches()).toHaveLength(1);
    const trackOrder = vi.mocked(trackEvent).mock.invocationCallOrder;
    const idx = vi.mocked(trackEvent).mock.calls.findIndex((c) => c[0] === "ai_interest_search");
    expect(trackOrder[idx]).toBeLessThan(vi.mocked(api.lookupProfession).mock.invocationCallOrder[0]);
  });

  it("does not fire on an empty or whitespace-only goal", async () => {
    // The button is disabled, and the handler guards again — neither should
    // produce a search with name_len 0, which the server rejects anyway.
    await mountStep2();
    await typeGoal("   ");
    const btn = screen.getByRole("button", { name: "Look up" });
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(searches()).toHaveLength(0);
    expect(api.lookupProfession).not.toHaveBeenCalled();
  });

  it("stays within the length the server accepts", async () => {
    // The input caps at 80 chars (maxLength) and api/analytics.js enforces the
    // same bound, so a legitimate search can never be rejected for length.
    await mountStep2();
    const input = await typeGoal("x".repeat(80));
    expect(input.maxLength).toBe(80);
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(searches()[0].name_len).toBe(80);
  });
});
