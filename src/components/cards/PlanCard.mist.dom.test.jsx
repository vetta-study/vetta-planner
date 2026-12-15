// @vitest-environment jsdom
//
// Cool mist reshapes the module card (DESIGN.md → "Module card — three
// signals"): the coloured left stripe is dropped and the category moves into a
// chip, a conflict gets a red ring AND a red chip, and a Plan B accent tints
// its own chip. The rule this file protects is that each fact keeps its own
// channel — a conflict that only shows as a red border is invisible to a
// student who cannot separate red from grey, and the stripe plus the chip
// saying the same thing twice is what made the old card look busy.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, _themeVariant: "mist", _isCorporate: false, _isTUM: false, _isTUDelft: true };
});

const { PlanCard } = await import("./PlanCard.jsx");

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

// Shape produced by getConflicts() in src/lib/validation.js.
const CONFLICT = [
  {
    code: "AE4130",
    name: "Aeroelasticity",
    missing: ["AE2135 (missing from plan)"],
    unmet: [{ req: "AE2135", reason: "missing", satisfiable: true, remediable: true }],
  },
];

function card(container) {
  return container.querySelector(".plan-card");
}

// The stripe is the only absolutely-positioned full-height child of the card.
function stripe(container) {
  return Array.from(card(container).children).find(
    (el) => el.style.position === "absolute" && el.style.top === "0px" && el.style.bottom === "0px"
  );
}

function chipTexts(container) {
  return Array.from(container.querySelectorAll("span"))
    .filter((el) => el.style.borderRadius === "var(--r-pill)")
    .map((el) => el.textContent);
}

afterEach(() => {
  cleanup();
});

describe("PlanCard under Cool mist — one channel per signal", () => {
  it("drops the category stripe and says the category in a chip instead", () => {
    const { container } = render(<PlanCard entry={ENTRY} conflicts={[]} onRemove={() => {}} onChangeQ={() => {}} />);
    expect(stripe(container)).toBeUndefined();
    expect(chipTexts(container).length).toBeGreaterThan(0);
  });

  it("reads its radius from the card token, never a literal", () => {
    const { container } = render(<PlanCard entry={ENTRY} conflicts={[]} onRemove={() => {}} onChangeQ={() => {}} />);
    expect(card(container).style.borderRadius).toBe("var(--r-card)");
  });

  it("gives a conflict both a ring and a chip, so colour is never the only cue", () => {
    const { container } = render(
      <PlanCard entry={ENTRY} conflicts={CONFLICT} onRemove={() => {}} onChangeQ={() => {}} />
    );
    expect(card(container).style.border).toContain("1.5px");
    expect(chipTexts(container)).toContain("Conflict");
  });

  it("says nothing about a conflict on a clean card", () => {
    const { container } = render(<PlanCard entry={ENTRY} conflicts={[]} onRemove={() => {}} onChangeQ={() => {}} />);
    expect(card(container).style.border).not.toContain("1.5px");
    expect(chipTexts(container)).not.toContain("Conflict");
  });

  // W4 (docs/design/friction-reduction-plan-2026-09-22.md): the face carries the
  // provenance pill plus exactly ONE status chip, and Conflict is the top of the
  // priority list — Conflict > No longer offered > Reg. required > n parts >
  // Passed. This is the variant where the Conflict chip actually renders, so the
  // top of the ordering can only be proved here.
  it("gives the conflict the single status-chip slot, ahead of every other status", () => {
    const loud = {
      course: {
        code: "AE4010",
        regRequired: true,
        name: "Everything At Once",
        ec: 15,
        category: "ppd",
        quarters: [1, 2],
        tags: [],
        type: "elective",
        discontinued: true,
        replaces: ["AE4ASM002", "AE4ASM003"],
      },
      assignedQ: 1,
      displayType: "elective",
    };
    const catalogue = [
      { code: "AE4ASM002", name: "Designing Materials", ec: 3, tags: [], desc: "d" },
      { code: "AE4ASM003", name: "Linear Modelling", ec: 3, tags: [], desc: "d" },
    ];
    const { container } = render(
      <PlanCard
        entry={loud}
        conflicts={[{ code: "AE4010", name: "Everything At Once", missing: ["AE2135 (missing from plan)"], unmet: [] }]}
        completed={true}
        catalogue={catalogue}
        onRemove={() => {}}
        onChangeQ={() => {}}
      />
    );
    const face = Array.from(container.querySelector('[data-testid="plan-card-chips"]').children);
    expect(face).toHaveLength(2);
    expect(face[1].textContent).toBe("Conflict");
    // The ring is untouched — colour is still never the only cue.
    expect(card(container).style.border).toContain("1.5px");
  });

  it("tints the category chip with a Plan B accent when one is passed", () => {
    const accent = "#7B3FA0";
    const { container } = render(
      <PlanCard entry={ENTRY} conflicts={[]} accent={accent} onRemove={() => {}} onChangeQ={() => {}} />
    );
    const tinted = Array.from(container.querySelectorAll("span")).filter(
      (el) => el.style.borderRadius === "var(--r-pill)" && el.style.color.toLowerCase().includes("123")
    );
    // rgb(123, 63, 160) is #7B3FA0 — jsdom normalises the hex to rgb().
    expect(tinted.length).toBeGreaterThan(0);
  });
});
