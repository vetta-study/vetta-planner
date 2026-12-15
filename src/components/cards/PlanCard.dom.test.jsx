// @vitest-environment jsdom
//
// browse_course_inspected from the PLAN side (docs/archive/analytics-coverage-plan.md W3).
// The Browse-side fire site is covered in src/components/BrowseElectives.dom.test.jsx;
// this file exists because PlanCard is a second, independent detail surface with
// five render sites (src/App.jsx x4 and src/components/SemesterGrid.jsx), and the
// `source` property is the only thing that tells the two apart in the table.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { P } from "../../lib/theme.js";
import { trackEvent } from "../../lib/track.js";
import { PlanCard } from "./PlanCard.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

const ENTRY = {
  course: {
    code: "AE4130",
    name: "Aeroelasticity",
    ec: 5,
    category: "ppd",
    quarters: [1, 2],
    tags: [],
    type: "elective",
  },
  assignedQ: 1,
  displayType: "elective",
};

function renderCard(extra = {}) {
  return render(<PlanCard entry={ENTRY} conflicts={[]} onRemove={() => {}} onChangeQ={() => {}} {...extra} />);
}

function inspections() {
  return trackEvent.mock.calls.filter((c) => c[0] === "browse_course_inspected");
}

beforeEach(() => {
  trackEvent.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("browse_course_inspected — from a plan card", () => {
  it("fires on open with the course code and source 'plan'", () => {
    renderCard();
    fireEvent.click(screen.getByLabelText("Toggle course details"));
    const calls = inspections();
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ course_code: "AE4130", source: "plan" });
  });

  it("does not fire on collapse", () => {
    renderCard();
    const btn = screen.getByLabelText("Toggle course details");
    fireEvent.click(btn); // open
    fireEvent.click(btn); // collapse
    expect(inspections()).toHaveLength(1);
  });

  it("fires again on a genuine re-open", () => {
    renderCard();
    const btn = screen.getByLabelText("Toggle course details");
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(inspections()).toHaveLength(2);
  });

  it("does not fire on mount", () => {
    renderCard();
    expect(inspections()).toHaveLength(0);
  });

  // The two surfaces must stay distinguishable — a plan-side inspection must
  // never be labelled "browse".
  it("never reports source 'browse'", () => {
    renderCard();
    fireEvent.click(screen.getByLabelText("Toggle course details"));
    expect(inspections()[0][1].source).not.toBe("browse");
  });
});

// Gap 2 (2026-09-10): a course with no legal column under the student's start
// term looks completely normal on the card — the quarter picker just renders
// empty — so nothing tells them why it cannot be moved anywhere. Warned, not
// blocked: the student keeps the course and decides for themselves.
describe("no-legal-column warning (spring intake)", () => {
  // span 2, offered only in calendar Q2. At offset 2 the columns map
  // 1→Q3, 2→Q4, 3→Q1, 4→Q2, so it can only start in column 4 and its second
  // half falls past the end of a 4-column plan.
  const STRANDED = {
    course: {
      code: "AE4321-15",
      name: "Air Traffic Management",
      ec: 10,
      category: null,
      quarters: [2],
      span: 2,
      tags: [],
      type: "elective",
    },
    assignedQ: 4,
    displayType: "elective",
  };
  const WARNING = /run past the end of your plan/i;

  it("warns on a course with no legal column at a spring offset", () => {
    renderCard({ entry: STRANDED, offset: 2, periodCount: 4 });
    expect(screen.getByText(WARNING)).toBeTruthy();
  });

  it("stays silent for the same course at offset 0 — an autumn student can place it", () => {
    renderCard({ entry: STRANDED, offset: 0, periodCount: 4 });
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("stays silent for an ordinary course at a spring offset", () => {
    renderCard({ offset: 2, periodCount: 4 });
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});

// Provenance pills (core/profile/elective) collapse to one brand hue told
// apart by weight (DESIGN.md → "Module card — three signals"); PPD/ME are
// rule buckets, not provenance, and keep their own distinct hue.
describe("provenance pill weight — core/profile/elective share one hue by weight", () => {
  function pillByText(container, text) {
    return Array.from(container.querySelectorAll("span")).find((el) => el.textContent === text);
  }

  // jsdom normalises any hex colour it renders back out of inline style to
  // rgb() — compare against that form rather than the hex literal.
  function rgb(hex) {
    const h = hex.replace("#", "");
    const n = parseInt(h, 16);
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
  }

  it("core is filled: solid P.brandFill background, white text, no visible border", () => {
    const entry = {
      course: { code: "C1", name: "Core Course", ec: 5, category: null, quarters: [1], tags: [], type: "core" },
      assignedQ: 1,
      displayType: "core",
      compulsory: true,
    };
    const { container } = renderCard({ entry });
    const pill = pillByText(container, "core");
    expect(pill).toBeTruthy();
    expect(pill.style.background).toBe(rgb(P.brandFill));
    expect(pill.style.color).toBe(rgb("#FFFFFF"));
  });

  it("profile is outlined: P.cyanLt tint, 1px P.cyanDk border, P.cyanDk text — no solid fill", () => {
    const entry = {
      course: { code: "C2", name: "Profile Course", ec: 5, category: null, quarters: [1], tags: [], type: "profile" },
      assignedQ: 1,
      displayType: "profile",
      compulsory: true,
    };
    const { container } = renderCard({ entry });
    const pill = pillByText(container, "profile");
    expect(pill).toBeTruthy();
    expect(pill.style.background).toBe(rgb(P.cyanLt));
    expect(pill.style.color).toBe(rgb(P.cyanDk));
    expect(pill.style.border).toBe(`1px solid ${rgb(P.cyanDk)}`);
  });

  it("elective is a plain tint: P.cyanLt background, P.cyanDk text, no border", () => {
    const entry = {
      course: { code: "C3", name: "Elective Course", ec: 5, category: null, quarters: [1], tags: [], type: "elective" },
      assignedQ: 1,
      displayType: "elective",
      compulsory: false,
    };
    const { container } = renderCard({ entry });
    const pill = pillByText(container, "elective");
    expect(pill).toBeTruthy();
    expect(pill.style.background).toBe(rgb(P.cyanLt));
    expect(pill.style.color).toBe(rgb(P.cyanDk));
    expect(pill.style.borderStyle).toBe("none");
  });

  it("PPD and ME pills never use the brand provenance tokens — they keep their own hue", () => {
    const ppdEntry = {
      course: { code: "PPD1", name: "PPD Course", ec: 5, category: "ppd", quarters: [1], tags: [], type: "elective" },
      assignedQ: 1,
      displayType: "elective",
      compulsory: false,
    };
    const { container: ppdContainer } = renderCard({ entry: ppdEntry });
    const ppdPill = pillByText(ppdContainer, "PPD");
    expect(ppdPill).toBeTruthy();
    expect(ppdPill.style.color).toBe(rgb(P.ppd));
    expect(ppdPill.style.background).not.toBe(rgb(P.brandFill));
    expect(ppdPill.style.background).not.toBe(rgb(P.cyanLt));
    expect(ppdPill.style.color).not.toBe(rgb(P.cyanDk));

    const meEntry = {
      course: { code: "ME1", name: "ME Course", ec: 5, category: "me", quarters: [1], tags: [], type: "elective" },
      assignedQ: 1,
      displayType: "elective",
      compulsory: false,
    };
    const { container: meContainer } = renderCard({ entry: meEntry });
    const mePill = pillByText(meContainer, "ME");
    expect(mePill).toBeTruthy();
    expect(mePill.style.color).toBe(rgb(P.me));
    expect(mePill.style.background).not.toBe(rgb(P.brandFill));
    expect(mePill.style.background).not.toBe(rgb(P.cyanLt));
    expect(mePill.style.color).not.toBe(rgb(P.cyanDk));
  });
});

// Study Guide link moved off the card face into Details
// (docs/plans/2026-09-18-tudelft-smoothing.md) — the card face itself must
// never show it, only the expanded Details box.
describe("Study Guide link lives inside Details, not on the card face", () => {
  it("is absent before Details is opened and appears with the right href once it is", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    renderCard();
    expect(screen.queryByRole("link", { name: /Study Guide/ })).toBeNull();
    fireEvent.click(screen.getByLabelText("Toggle course details"));
    const link = screen.getByRole("link", { name: /Study Guide/ });
    expect(link.getAttribute("href")).toBe("https://studyguide.tudelft.nl/courses/study-guide?q=AE4130&lang=en");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });
});

// ── Retired-course badge on the card face ────────────────────────────────────
// Inside Details is not enough. A student whose plan already holds a course TU
// Delft retired for 2026-2027 never opens Details on a course they chose months
// ago, so the only place the fact can reach them is the face of the card.
describe("PlanCard discontinued badge", () => {
  const retiredEntry = {
    ...ENTRY,
    course: { ...ENTRY.course, code: "AE4ASM002", name: "Designing Materials", discontinued: true },
  };

  it("shows nothing for a course still on offer", () => {
    renderCard();
    expect(screen.queryByTestId("plan-card-discontinued")).toBeNull();
  });

  it("flags a retired course without removing it from the plan", () => {
    renderCard({ entry: retiredEntry });
    expect(screen.getByTestId("plan-card-discontinued").textContent).toMatch(/No longer offered/);
    // The card still renders its EC: the credits keep counting, which is the
    // whole reason the row was kept in the catalogue instead of deleted.
    expect(screen.getByText(/5 EC/)).toBeTruthy();
    expect(screen.getByText("Designing Materials")).toBeTruthy();
  });
});

// ── Parts chip on the card face ──────────────────────────────────────────────
// 15 EC — a fifth of the degree — sitting in one quarter under one generic
// name. The chip is the only thing on the face telling the student there is a
// breakdown worth opening.
describe("PlanCard merged-parts chip", () => {
  const CATALOGUE = [
    { code: "AE4ASM010", name: "ASM Core", ec: 15, tags: [], replaces: ["AE4ASM002", "AE4ASM003"] },
    { code: "AE4ASM002", name: "Designing Materials", ec: 3, tags: [], desc: "d" },
    { code: "AE4ASM003", name: "Linear Modelling", ec: 3, tags: [], desc: "d" },
  ];
  const mergedEntry = {
    course: { ...CATALOGUE[0], category: "ppd", quarters: [1], type: "core" },
    assignedQ: 1,
    displayType: "core",
  };

  it("counts the parts on the face", () => {
    renderCard({ entry: mergedEntry, catalogue: CATALOGUE });
    expect(screen.getByTestId("plan-card-parts").textContent).toMatch(/2 parts/);
  });

  it("shows no chip on an ordinary course", () => {
    renderCard({ catalogue: CATALOGUE });
    expect(screen.queryByTestId("plan-card-parts")).toBeNull();
  });

  it("shows no chip when the card gets no catalogue", () => {
    renderCard({ entry: mergedEntry });
    expect(screen.queryByTestId("plan-card-parts")).toBeNull();
  });
});

// Reclaim red for conflicts only (DESIGN.md W3, docs/design/attrito-report-2026-09-22.md):
// the delete "x" used to be Btn's `danger` red on every card, so a 9-course
// plan showed 9 red marks and red stopped signalling a genuine prerequisite/
// rule conflict (the card's red ring + red chip, PlanCard.jsx:622-624/676).
// jsdom normalises hex colours written via inline style back out as rgb().
function rgb(hex) {
  const h = hex.replace("#", "");
  const n = parseInt(h, 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

// ── W4 · cap the chip row at two ─────────────────────────────────────────────
// (docs/design/friction-reduction-plan-2026-09-22.md). This face could render
// SEVEN chips at once on a 9px-padded card; hue variety is the dominant term in
// Rosenholtz's Feature Congestion measure and the categorical-hue ceiling is
// 6-8, a budget TUM already spends entirely on course categories. The face now
// carries the provenance pill plus ONE status chip, by the strict priority
// Conflict > No longer offered > Reg. required > n parts > Passed. Everything
// below the winner — and the TUM category pill, which is a third always-on chip
// saying what the provenance pill already says — moves into the Details
// disclosure that was already on this card. A demotion is a MOVE: the same chip
// element renders inside Details, so no fact leaves the accessibility tree.
//
// The Conflict chip is mist-only, as it always has been, so the top of the
// ordering is pinned in PlanCard.mist.dom.test.jsx, which locks the variant with
// a module mock. The cases below pass `conflicts: []` wherever the expected
// winner sits below Conflict, so they assert the same thing under either
// variant rather than silently depending on which one this file resolves to.
describe("PlanCard chip cap — provenance pill + at most one status chip", () => {
  // AE4010 carries regRequired (the catalogue row field) and `replaces` two rows
  // that are in this catalogue, so one course can satisfy every status condition.
  const CATALOGUE = [
    { code: "AE4ASM002", name: "Designing Materials", ec: 3, tags: [], desc: "d" },
    { code: "AE4ASM003", name: "Linear Modelling", ec: 3, tags: [], desc: "d" },
  ];

  // Every one of the seven chip conditions true at once.
  function loudEntry(over = {}) {
    return {
      course: {
        code: "AE4010",
        name: "Everything At Once",
        ec: 15,
        category: "mastermodule",
        quarters: [1, 2],
        span: 1,
        tags: [],
        type: "elective",
        regRequired: true,
        discontinued: true,
        replaces: ["AE4ASM002", "AE4ASM003"],
        ...over,
      },
      assignedQ: 1,
      displayType: "elective",
      compulsory: true,
    };
  }

  const CONFLICT = [{ code: "AE4010", name: "Everything At Once", missing: ["AE2135 (missing from plan)"], unmet: [] }];

  function faceChips() {
    return Array.from(screen.getByTestId("plan-card-chips").children).map((el) => el.textContent);
  }

  function detailsChips() {
    const row = screen.queryByTestId("plan-card-details-chips");
    return row ? Array.from(row.children).map((el) => el.textContent) : [];
  }

  function openDetails() {
    fireEvent.click(screen.getByLabelText("Toggle course details"));
  }

  it("shows the provenance pill and nothing else on a card with no status at all", () => {
    renderCard();
    expect(faceChips()).toHaveLength(1);
  });

  it("never renders more than two chips at rest, even with all seven conditions true", () => {
    renderCard({ entry: loudEntry(), conflicts: CONFLICT, completed: true, catalogue: CATALOGUE });
    expect(faceChips()).toHaveLength(2);
  });

  it("picks 'No longer offered' over Reg. required, n parts and Passed", () => {
    renderCard({ entry: loudEntry(), conflicts: [], completed: true, catalogue: CATALOGUE });
    expect(faceChips()).toHaveLength(2);
    expect(faceChips()[1]).toMatch(/No longer offered/);
    expect(screen.queryByTestId("plan-card-reg")).toBeNull();
    expect(screen.queryByTestId("plan-card-parts")).toBeNull();
    expect(screen.queryByTestId("plan-card-passed")).toBeNull();
  });

  it("picks 'Reg. required' once the course is back on offer", () => {
    renderCard({
      entry: loudEntry({ discontinued: false }),
      conflicts: [],
      completed: true,
      catalogue: CATALOGUE,
    });
    expect(faceChips()).toHaveLength(2);
    expect(faceChips()[1]).toMatch(/Reg. required/);
    expect(screen.queryByTestId("plan-card-discontinued")).toBeNull();
    expect(screen.queryByTestId("plan-card-parts")).toBeNull();
  });

  it("picks 'n parts' once registration is not required", () => {
    renderCard({
      entry: loudEntry({ code: "AE4ASM010", regRequired: false, discontinued: false }),
      conflicts: [],
      completed: true,
      catalogue: CATALOGUE,
    });
    expect(faceChips()).toHaveLength(2);
    expect(faceChips()[1]).toMatch(/2 parts/);
    expect(screen.queryByTestId("plan-card-passed")).toBeNull();
  });

  it("picks 'Passed' when it is the only status left", () => {
    renderCard({
      entry: loudEntry({ code: "AE4ASM010", regRequired: false, discontinued: false, replaces: [] }),
      conflicts: [],
      completed: true,
      catalogue: CATALOGUE,
    });
    expect(faceChips()).toHaveLength(2);
    expect(faceChips()[1]).toMatch(/Passed/);
  });

  // The demotion must be a move, not a deletion — every fact stays one
  // keyboard-reachable button (Details) away from the student.
  it("puts every demoted chip inside Details, none of them on the face", () => {
    renderCard({ entry: loudEntry(), conflicts: [], completed: true, catalogue: CATALOGUE });
    expect(detailsChips()).toEqual([]);
    openDetails();
    const demoted = detailsChips();
    expect(demoted).toHaveLength(4);
    expect(demoted[0]).toMatch(/Master|Column/); // the TUM category pill
    expect(demoted.join("|")).toMatch(/Reg. required/);
    expect(demoted.join("|")).toMatch(/2 parts/);
    expect(demoted.join("|")).toMatch(/Passed/);
    // …and the face is still exactly two chips while Details is open.
    expect(faceChips()).toHaveLength(2);
  });

  it("renders no demoted-chip row at all on a card that never had extra chips", () => {
    renderCard();
    openDetails();
    expect(screen.queryByTestId("plan-card-details-chips")).toBeNull();
  });
});

// "Move to:" stays on the card face. It was demoted into Details on 2026-09-22
// and reverted the same day: on a real 12-course plan only ONE card was movable
// at all, so a student would have had to open every disclosure to find it.
// WCAG 2.5.7 (Dragging Movements): moving a course must stay a single-pointer
// path, so these have to remain real <button>s that a click or a keyboard
// activation moves the course with — drag-and-drop is never the only route.
describe("PlanCard Move-to targets sit on the card face and need no drag", () => {
  const MOVABLE = {
    course: {
      code: "AE4130",
      name: "Aeroelasticity",
      ec: 5,
      category: "ppd",
      quarters: [1, 2],
      span: 1,
      tags: [],
      type: "elective",
    },
    assignedQ: 1,
    displayType: "elective",
  };

  it("is visible on the card face without opening Details", () => {
    renderCard({ entry: MOVABLE });
    expect(screen.getByText("Move to:")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move to Q2" })).toBeTruthy();
    // And it is NOT duplicated into the disclosure.
    fireEvent.click(screen.getByLabelText("Toggle course details"));
    expect(screen.queryByTestId("details-footer")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Move to Q2" })).toHaveLength(1);
  });

  it("moves the course on a single click — a real button, enabled and focusable", () => {
    const onChangeQ = vi.fn();
    renderCard({ entry: MOVABLE, onChangeQ });

    const target = screen.getByRole("button", { name: "Move to Q2" });
    expect(target.tagName).toBe("BUTTON");
    expect(target.getAttribute("type")).toBe("button");
    expect(target.disabled).toBe(false);
    // Focusable without a tabindex override, so Tab reaches it and Enter/Space
    // fire the same onClick the pointer does.
    expect(target.getAttribute("tabindex")).toBeNull();

    target.focus();
    expect(document.activeElement).toBe(target);
    fireEvent.click(target);
    expect(onChangeQ).toHaveBeenCalledWith(2);
  });
});

describe("PlanCard delete control — neutral, not red", () => {
  it("carries no red token or colour: card surface, hairline border, secondary ink", () => {
    renderCard();
    const btn = screen.getByLabelText("Remove course");
    expect(btn.style.background).toBe(rgb(P.card));
    expect(btn.style.color).toBe(rgb(P.textSub));
    expect(btn.style.border).toBe(`1px solid ${rgb(P.border)}`);
    // Explicit negative check on top of the positive one above: none of the
    // conflict-red tokens may appear anywhere on the control.
    expect(btn.style.background).not.toBe(rgb(P.red));
    expect(btn.style.background).not.toBe(rgb(P.redLt));
    expect(btn.style.color).not.toBe(rgb(P.red));
    expect(btn.style.color).not.toBe(rgb(P.redDk));
    expect(btn.style.border).not.toContain(rgb(P.redBd));
  });
});
