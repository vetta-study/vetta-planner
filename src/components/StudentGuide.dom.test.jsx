// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSeenGuide } from "../lib/guideSeen.js";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { P } from "../lib/theme.js";
import { StudentGuide } from "./StudentGuide.jsx";

// Idiom: jsdom pragma, explicit
// vitest imports, manual cleanup, no jest-dom matchers.
//
// The point of most of these tests is the guide's central design claim: the
// pill/column/category legend is DERIVED from the same tenant config the
// validator and the course cards read, so it cannot drift from what a student
// actually sees. If someone re-labels a column in tenant config and the legend
// keeps rendering the old name, these fail.

const TENANT = {
  slug: "tum",
  featureFlags: { moduleColumnsPage: true, prereqsEnforced: false },
  displayConfig: {
    categoryLabels: { mastermodule: "Master's modules", thesis: "Thesis" },
    categoryColors: { mastermodule: "cyan", thesis: "ppd" },
    termScheme: { labels: ["WS (Sem 1)", "SS (Sem 2)", "WS (Sem 3)", "SS (Sem 4)"] },
  },
  rulesConfig: {
    quarterLabel: "Sem",
    categoryMinimums: [
      { category: "mastermodule", label: "Master's modules", min: 60 },
      { category: "forschungspraxis", label: "Research practice", min: 11, max: 11 },
      { category: "thesis", label: "Thesis", min: 30, max: 30 },
    ],
    moduleColumns: [
      { key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System", min: 5, max: null },
      { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
    ],
  },
};

function renderGuide(overrides) {
  hydrateTenantConfig({ ...TENANT, ...(overrides || {}) });
  const onClose = vi.fn();
  render(<StudentGuide open={true} onClose={onClose} />);
  return onClose;
}

// Section rail buttons are the navigation; clicking swaps the content pane.
function goTo(label) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(label, "i") }));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("StudentGuide — shell", () => {
  it("renders nothing when closed", () => {
    hydrateTenantConfig(TENANT);
    const { container } = render(<StudentGuide open={false} onClose={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("is a modal dialog named by its own visible title", () => {
    renderGuide();
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    // aria-labelledby, not a separate aria-label: a mismatched accessible name
    // breaks voice-control users who speak the heading they can see.
    expect(dialog.getAttribute("aria-labelledby")).toBe("guide-title");
    expect(document.getElementById("guide-title").textContent).toBe("How to use the study planner");
  });

  it("closes on Escape even when focus is inside the dialog", () => {
    // Regression: the dialog used to blanket-stopPropagation keydown, which in
    // React 18 also stops the native event, so App.jsx's window-level Escape
    // listener never fired once focus was inside — i.e. after the very first
    // click on a section-rail button, which is the guide's own navigation.
    const onClose = renderGuide();
    const rail = screen.getByRole("button", { name: /Using the planner/i });
    fireEvent.click(rail);
    fireEvent.keyDown(rail, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("moves focus into the dialog on open", () => {
    // It auto-opens on first arrival at the planner, so focus must not be left
    // on <body> behind the scrim.
    renderGuide();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close guide" }));
  });

  it("closes from the × button", () => {
    const onClose = renderGuide();
    fireEvent.click(screen.getByRole("button", { name: "Close guide" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("closes on backdrop click but not on a click inside the dialog", () => {
    const onClose = renderGuide();
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("presentation"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not close on a text-selection drag that starts inside and ends on the backdrop", () => {
    // click fires at the common ancestor of mousedown and mouseup, so releasing
    // past the shell edge targets the backdrop and the shell's stopPropagation
    // is not in the path. Closing there throws away the student's selection.
    const onClose = renderGuide();
    fireEvent.mouseDown(screen.getByRole("dialog"));
    fireEvent.click(screen.getByRole("presentation"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the shell itself focusable so clicks on its chrome cannot drop focus to body", () => {
    // Focus on <body> means React's onKeyDown on the shell stops firing and Tab
    // walks out into the planner behind the scrim.
    renderGuide();
    expect(screen.getByRole("dialog").getAttribute("tabindex")).toBe("-1");
  });
});

describe("StudentGuide — the one-time flag is burned on mount, not on request", () => {
  // App.jsx's auto-open effect runs above its catalogueLoading / catalogueError
  // / no-track early returns, none of which render this component. Marking on
  // the open *request* consumed a student's only auto-open behind a "Loading
  // programme…" screen they then reloaded past.
  it("does not mark seen while closed", () => {
    hydrateTenantConfig(TENANT);
    render(<StudentGuide open={false} onClose={() => {}} />);
    expect(hasSeenGuide()).toBe(false);
  });

  it("marks seen once it actually renders", () => {
    expect(hasSeenGuide()).toBe(false);
    renderGuide();
    expect(hasSeenGuide()).toBe(true);
  });

  it("opens on the first section and switches panes from the rail", () => {
    renderGuide();
    expect(screen.getByRole("heading", { name: "What this tool does" })).toBeTruthy();
    goTo("How the AI works");
    expect(screen.getByRole("heading", { name: "What the AI actually does" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "What this tool does" })).toBeNull();
  });
});

describe("StudentGuide — legend is derived from tenant config, not transcribed", () => {
  it("renders a column pill per configured column, using the real card label format", () => {
    renderGuide();
    goTo("Using the planner");
    // pillLabel() builds "Column {n} · {label}"; Pill uppercases via CSS, so the
    // DOM text stays mixed-case and is what we assert on.
    expect(screen.getByText("Column 1 · Overall System")).toBeTruthy();
    expect(screen.getByText("Column 7 · Engineering Flexibilization")).toBeTruthy();
  });

  it("follows a renamed column instead of a hardcoded string", () => {
    renderGuide({
      rulesConfig: {
        ...TENANT.rulesConfig,
        moduleColumns: [{ key: "GESAMT", n: 1, track: "GESAMT", label: "Renamed Pillar", min: 5, max: null }],
      },
    });
    goTo("Using the planner");
    expect(screen.getByText("Column 1 · Renamed Pillar")).toBeTruthy();
    expect(screen.queryByText("Column 1 · Overall System")).toBeNull();
  });

  it("renders a category row per configured minimum with the checklist's EC bound format", () => {
    renderGuide();
    goTo("Using the planner");
    // min only -> "60+", min===max -> "11", max only -> "≤15"
    expect(screen.getByText("60+ EC")).toBeTruthy();
    expect(screen.getByText("11 EC")).toBeTruthy();
    expect(screen.getByText("≤15 EC")).toBeTruthy();
  });
});

describe("StudentGuide — the destructive Plan B warning", () => {
  // The callout boxes that used to carry restated-UI trivia (silent empty
  // semester, "picks not locked", per-screen column reporting) were removed
  // in the 2026-09-18 callout cleanup — that information was already visible
  // on screen. This one survives as plain prose because it is the one place
  // the guide describes an action that destroys data.

  it("warns that choosing Plan B overwrites Plan A", () => {
    renderGuide();
    goTo("Export & finish");
    expect(screen.getByText(/overwrites Plan A with Plan B/)).toBeTruthy();
  });
});

describe("StudentGuide — honesty about the AI", () => {
  it("states the AI never edits the plan itself", () => {
    renderGuide();
    goTo("How the AI works");
    expect(screen.getByText(/never changes your plan by itself/)).toBeTruthy();
  });

  it("states the AI never changes the plan by itself, without the trust essay", () => {
    renderGuide();
    goTo("How the AI works");
    expect(screen.getByText(/never changes your plan by itself/)).toBeTruthy();
    expect(screen.queryByText(/Why the numbers are trustworthy/)).toBeNull();
  });

  it("frames the tool as a pilot, not a system of record", () => {
    // What warrants the caution is the planner's own status — a pilot, not a
    // system of record — not a disclaimer that the course data is unreliable.
    renderGuide();
    expect(screen.getByText(/pilot, not a TUM system of record/)).toBeTruthy();
    expect(screen.getByText(/confirm modules, credits and registration in TUMonline/i)).toBeTruthy();
    expect(screen.queryByText(/built from public TUM material/)).toBeNull();
  });
});

describe("StudentGuide — planner section trimmed to essentials (2026-09-18 third pass)", () => {
  // "Reading the grid", "What is on a course card" and "Keyboard" were cut
  // entirely — mechanics a student sees on screen without help. The legend
  // and "Other markers" survive because they name things the screen does not
  // explain on its own (a pill's meaning, what a red border means).
  it("TUM: drops the three mechanics subsections but keeps Finding courses and the legend", () => {
    renderGuide();
    goTo("Using the planner");
    expect(screen.queryByRole("heading", { name: "Reading the grid" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "What is on a course card" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Keyboard" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Finding courses" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "What the pills mean" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Other markers" })).toBeTruthy();
  });

  it("TU Delft: drops the same three subsections", () => {
    renderDelftGuide();
    goTo("Using the planner");
    expect(screen.queryByRole("heading", { name: "Reading the grid" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "What is on a course card" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Keyboard" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Finding courses" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "What the pills mean" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Other markers" })).toBeTruthy();
  });
});

describe("StudentGuide — AI copy is flag-aware (_aiInBrowse)", () => {
  // tenantFlags._aiInBrowse is a live `var` binding (src/lib/tenantFlags.js),
  // hydrated straight off featureFlags.aiInBrowse — driving it through the
  // real hydrateTenantConfig(), the way every other flag in this file already
  // does, exercises the exact code path the component reads at render time.
  // (StudentGuide.dom.test.jsx never mocks src/lib/tenantFlags.js — unlike
  // App.tudelftSmoothing.dom.test.jsx, which mocks the whole module because
  // App's own tenant hydration runs behind an unmocked network fetch; here
  // hydrateTenantConfig() runs synchronously and deterministically in
  // renderGuide(), so overriding the fixture's featureFlags is the direct
  // path — a module-level mock would snapshot other live bindings like
  // _isTUM at mock-factory time and break the dynamic-rehydration test above.)
  // aiInBrowse defaults to ON since 2026-09-22. The accordion the "off" copy
  // used to describe is deleted, so with the flag off there is no Plan A AI
  // surface at all, and the guide has to say exactly that.
  it("TUM: says the AI is off, and points at nothing, when a tenant explicitly opts out", () => {
    renderGuide({ featureFlags: { ...TENANT.featureFlags, aiInBrowse: false } });
    goTo("Getting started");
    expect(screen.queryByText(/Suggest for me/)).toBeNull();
    goTo("How the AI works");
    expect(screen.getByText(/AI suggestions are switched off for your programme/)).toBeTruthy();
    expect(screen.queryByText(/Suggest for me/)).toBeNull();
  });

  it("TU Delft: same when a tenant explicitly opts out", () => {
    renderDelftGuide({ featureFlags: { ...TUDELFT.featureFlags, aiInBrowse: false } });
    goTo("How the AI works");
    expect(screen.getByText(/AI suggestions are switched off for your programme/)).toBeTruthy();
  });

  it("TUM: describes the Browse-integrated flow once aiInBrowse is on", () => {
    renderGuide({ featureFlags: { ...TENANT.featureFlags, aiInBrowse: true } });
    goTo("Getting started");
    expect(screen.getByText(/Ask the AI any time from Browse Electives via/)).toBeTruthy();
    goTo("How the AI works");
    expect(screen.getByText(/sits next to the search box in Browse Electives/)).toBeTruthy();
    expect(screen.getByText(/AI suggestions for you/)).toBeTruthy();
    expect(screen.getByText("Ask AI to fix this")).toBeTruthy();
    expect(screen.queryByText(/switched off/)).toBeNull();
  });

  it("TU Delft: describes the Browse-integrated flow once aiInBrowse is on", () => {
    renderDelftGuide({ featureFlags: { ...TUDELFT.featureFlags, aiInBrowse: true } });
    goTo("How the AI works");
    expect(screen.getByText(/sits next to the search box in Browse Electives/)).toBeTruthy();
    expect(screen.getByText("Ask AI to fix this")).toBeTruthy();
  });
});

describe("StudentGuide — direct contact replaces the toolbar feedback button", () => {
  // The toolbar "Give feedback" link is hidden on TU Delft (hideFeedback,
  // fix/tudelft-feedback-year2, not yet merged to this branch) — the guide
  // must not send a student looking for a button that is not there. Both
  // tenants point at the same mailto now, TUM included, for one consistent
  // path rather than a pointer that only works for one of them.
  it("TUM: emails the founder directly instead of pointing at the toolbar button", () => {
    renderGuide();
    goTo("Export & finish");
    expect(screen.queryByText(/Give feedback/)).toBeNull();
    expect(screen.queryByText(/next to the year tabs/)).toBeNull();
    const link = screen.getByRole("link", { name: "contact@example.com" });
    expect(link.getAttribute("href")).toBe("mailto:contact@example.com");
  });

  it("TU Delft: same direct-contact line", () => {
    renderDelftGuide();
    goTo("Export & finish");
    const link = screen.getByRole("link", { name: "contact@example.com" });
    expect(link.getAttribute("href")).toBe("mailto:contact@example.com");
  });
});

// ── TU Delft ────────────────────────────────────────────────────────────────
// Same shell, a different section set (components/guide/tudelftSections.jsx).
// These make the same point the TUM legend tests above do: every figure and
// every pill the TU Delft copy shows is derived from the hydrated tenant config
// and the real card helpers, so it cannot drift from what a student sees on the
// planner.

// Real prod flags for TU Delft as of the 2026-09-18 smoothing pass
// (scripts/catalogues/tudelft.config.json) — the fixture used to omit these,
// which let this file's Plan B/prerequisite-order tests stay green while the
// guide copy described features that were actually hidden or advisory.
const TUDELFT = {
  slug: "tudelft",
  featureFlags: {
    corporateTheme: true,
    hideSubmit: true,
    hideInbox: true,
    prereqsEnforced: false,
    exportAdvisoryOnly: true,
    hidePlanB: true,
    hidePrereqStrip: true,
    hideProfileFilter: true,
  },
  displayConfig: {
    termScheme: { labels: ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"] },
    aiPromptVocab: { termWord: "quarter", trackWord: "specialisation" },
  },
  rulesConfig: { quarterLabel: "Q", minTotalEC: 60, maxTotalEC: 65, ppdMin: 4, ppdMax: 12 },
};

function renderDelftGuide(overrides) {
  return renderGuide({ ...TUDELFT, ...(overrides || {}) });
}

describe("StudentGuide — TU Delft section set", () => {
  it("renders the TU Delft curriculum, not TUM's", () => {
    renderDelftGuide();
    expect(screen.getByText(/first year of your MSc Aerospace Engineering/)).toBeTruthy();
    expect(screen.queryByText(/SPO 2024 examination regulations/)).toBeNull();
  });

  it("switches back to the TUM set when the tenant rehydrates", () => {
    // sectionsForTenant() is a function precisely so a hydration that flips
    // _isTUM cannot leave the previous tenant's prose on screen.
    renderDelftGuide();
    expect(screen.getByText(/first year of your MSc Aerospace Engineering/)).toBeTruthy();
    cleanup();
    renderGuide();
    expect(screen.getByText(/120 EC across four semesters/)).toBeTruthy();
  });

  it("says up front that Year 2 is fixed and not laid out in the grid", () => {
    renderDelftGuide();
    expect(screen.getByText(/Year 2, thesis plus the 15 EC block before it, is fixed/)).toBeTruthy();
  });
});

describe("StudentGuide — TU Delft legend is derived, not transcribed", () => {
  it("renders the five pills a TU Delft card can actually show", () => {
    renderDelftGuide();
    goTo("Using the planner");
    for (const label of ["core", "profile", "elective", "PPD", "ME"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    // No SPO columns on this tenant — moduleColumns is unset, so pillLabel must
    // never reach its "Column {n} · …" branch here.
    expect(screen.queryByText(/^Column \d/)).toBeNull();
  });

  // Provenance pills (core/profile/elective) collapse to one brand hue told
  // apart by weight; PPD/ME are rule buckets and keep their own hue
  // (DESIGN.md → "Module card — three signals").
  it("shows core/profile/elective as one hue by weight, and PPD/ME with their own hue", () => {
    function rgb(hex) {
      const h = hex.replace("#", "");
      const n = parseInt(h, 16);
      return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
    }
    renderDelftGuide();
    goTo("Using the planner");
    const core = screen.getByText("core");
    const profile = screen.getByText("profile");
    const elective = screen.getByText("elective");
    const ppd = screen.getByText("PPD");
    const me = screen.getByText("ME");

    expect(core.style.background).toBe(rgb(P.brandFill));
    expect(core.style.color).toBe(rgb("#FFFFFF"));

    expect(profile.style.background).toBe(rgb(P.cyanLt));
    expect(profile.style.color).toBe(rgb(P.cyanDk));
    expect(profile.style.border).toBe(`1px solid ${rgb(P.cyanDk)}`);

    expect(elective.style.background).toBe(rgb(P.cyanLt));
    expect(elective.style.color).toBe(rgb(P.cyanDk));

    expect(ppd.style.color).toBe(rgb(P.ppd));
    expect(ppd.style.color).not.toBe(rgb(P.cyanDk));
    expect(me.style.color).toBe(rgb(P.me));
    expect(me.style.color).not.toBe(rgb(P.cyanDk));
  });
});

describe("StudentGuide — TU Delft bounds come from tenant rulesConfig", () => {
  it("quotes the configured total-EC and PPD ranges", () => {
    renderDelftGuide();
    goTo("Plan requirements");
    expect(screen.getByText(/Between 60 and 65 EC in the year/)).toBeTruthy();
    expect(screen.getByText(/Between 4 and 12 EC of PPD courses/)).toBeTruthy();
  });

  it("follows a changed bound instead of a hardcoded number", () => {
    renderDelftGuide({
      rulesConfig: { ...TUDELFT.rulesConfig, minTotalEC: 58, maxTotalEC: 70, ppdMin: 6, ppdMax: 10 },
    });
    goTo("Plan requirements");
    expect(screen.getByText(/Between 58 and 70 EC in the year/)).toBeTruthy();
    expect(screen.getByText(/Between 6 and 10 EC of PPD courses/)).toBeTruthy();
    expect(screen.queryByText(/Between 60 and 65 EC in the year/)).toBeNull();
  });

  it("quotes the same per-quarter band bandFor() colours the grid headers with", () => {
    renderDelftGuide();
    goTo("Plan requirements");
    expect(screen.getByText(/Between 12 and 19 EC per quarter/)).toBeTruthy();
  });
});

describe("StudentGuide — TU Delft honesty", () => {
  it("describes prerequisites as advisory, not blocking", () => {
    // Since the 2026-09-18 smoothing pass, App.jsx calls getSubmissionGate
    // with blockPrereqOrdering:_prereqsEnforced, and tudelft.config.json ships
    // prereqsEnforced:false — no prerequisite state blocks a TU Delft plan
    // any more. If that ever flips back, this copy is wrong.
    renderDelftGuide();
    goTo("Plan requirements");
    expect(screen.getByText(/Prerequisites are advisory and never block/)).toBeTruthy();
  });

  it("never mentions Plan B — hidden at TU Delft (hidePlanB)", () => {
    // tudelft.config.json ships hidePlanB:true; the guide used to still
    // describe "Choose Plan B" overwriting Plan A, a feature the student
    // cannot reach.
    renderDelftGuide();
    goTo("Export & finish");
    expect(screen.queryByText(/Plan B/)).toBeNull();
  });

  it("states the AI never changes the plan by itself, without the trust essay", () => {
    renderDelftGuide();
    goTo("How the AI works");
    expect(screen.getByText(/never changes your plan by itself/)).toBeTruthy();
    expect(screen.queryByText(/Why the numbers are trustworthy/)).toBeNull();
  });
});

// NEXT-STEPS item 5 (2026-09-25): both guides kept walking students through the
// "AI Recommendations" accordion for three days after f3b3271 deleted it.
// Every section, both tenants, flag on and off: none of the deleted panel's
// controls may be named. ("New request" and "Regenerate" still exist, but only
// in Plan B's own box, which the guide does not describe control by control.)
// Source-level twin: guide/guideLabels.test.js checks that every label the
// guide DOES cite still exists in a component.
describe("StudentGuide — never cites the deleted AI Recommendations accordion", () => {
  const RAIL = ["Getting started", "Using the planner", "How the AI works", "Plan requirements", "Export & finish"];
  const STALE = [/AI Recommendations/i, /Suggest courses for me/, /AI panel stays empty/, /New request/, /Regenerate/];

  function allSectionsText() {
    let text = "";
    for (const label of RAIL) {
      goTo(label);
      text += `\n${screen.getByRole("dialog").textContent}`;
    }
    return text;
  }

  for (const [name, fixture] of [
    ["TUM", () => TENANT],
    ["TU Delft", () => TUDELFT],
  ]) {
    for (const aiInBrowse of [true, false]) {
      it(`${name}, aiInBrowse ${aiInBrowse}: no section names a control of the deleted panel`, () => {
        const f = fixture();
        renderGuide({ ...f, featureFlags: { ...f.featureFlags, aiInBrowse } });
        const text = allSectionsText();
        for (const re of STALE) expect(text).not.toMatch(re);
      });
    }
  }
});

// ── Timetable section ───────────────────────────────────────────────────────
// Listed only while featureFlags.timetable is on (TUM in prod; TU Delft has it
// off). A guide section for a switch the student cannot see is the exact
// idealised-tool copy the header comment forbids.
describe("StudentGuide — timetable section follows the timetable flag", () => {
  const railButton = () => screen.queryByRole("button", { name: /Timetable & clashes/ });
  const withTimetable = { featureFlags: { ...TENANT.featureFlags, timetable: true } };

  it("TUM with the timetable on: lists the section and explains clashes and .ics export", () => {
    renderGuide(withTimetable);
    expect(railButton()).toBeTruthy();
    goTo("Timetable & clashes");
    expect(screen.getByRole("heading", { name: "Opening the timetable" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Time clashes" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Fixing a clash" })).toBeTruthy();
    expect(screen.getByText("⚠ Time clash")).toBeTruthy();
    expect(screen.getByText("Download .ics")).toBeTruthy();
    expect(screen.getByText(/never blocks your plan/)).toBeTruthy();
  });

  it("TUM with the timetable off: no section", () => {
    renderGuide();
    expect(railButton()).toBeNull();
  });

  it("drops the section when a rehydration turns the flag off", () => {
    renderGuide(withTimetable);
    expect(railButton()).toBeTruthy();
    cleanup();
    renderGuide();
    expect(railButton()).toBeNull();
  });

  it("TU Delft (timetable off in prod config): no section", () => {
    renderDelftGuide();
    expect(railButton()).toBeNull();
  });
});
