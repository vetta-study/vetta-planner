// @vitest-environment jsdom
// docs/course-search-plan.md §8 — the "why this matched" line.
//
// The component decides almost nothing: matchSnippet() in rank.js picks the
// field, the window and the highlight offsets, and this renders them. So the
// cases worth covering are the three where a wrong render would show the
// student something false — a highlight over the wrong characters, a German
// quote under an English card, and a noisy line under a title match that
// explains itself.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { matchSnippet } from "../../lib/search/rank.js";
import { MatchWhy } from "./MatchWhy.jsx";

afterEach(() => {
  cleanup();
});

// A highlight is a <span> carrying the flat P.blueLL fill; the plain
// segments are spans with no inline style at all.
function highlightsIn(container) {
  return Array.from(container.querySelectorAll("span"))
    .filter((el) => el.style.backgroundColor !== "")
    .map((el) => el.textContent);
}

function lineOf(container) {
  return container.querySelector(".match-why")?.textContent ?? null;
}

describe("MatchWhy — rendering nothing", () => {
  it("renders nothing for a null snippet (the title-match case)", () => {
    const { container } = render(<MatchWhy snippet={null} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when the only match was the title", () => {
    // The real path: matchSnippet returns null because `name` is absent from
    // its field priority list, so no "is this the title" branch exists here.
    const course = { code: "AE1000", name: "Aerodynamics of Aircraft", desc: "Potential flow and airfoil theory." };
    const snippet = matchSnippet(course, { code: "AE1000", match: { aerodynamic: ["name"] } });
    expect(snippet).toBeNull();
    const { container } = render(<MatchWhy snippet={snippet} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing for a field it has no label for", () => {
    // A tenant-three field arriving before its translation must not print
    // its raw key at a student.
    const { container } = render(<MatchWhy snippet={{ field: "expectedOutcomes", text: "x", ranges: [[0, 1]] }} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("MatchWhy — highlight spans sit on the right characters", () => {
  it("wraps exactly the matched range and leaves the rest as plain text", () => {
    const { container } = render(<MatchWhy snippet={{ field: "desc", text: "abc TERM def", ranges: [[4, 8]] }} />);
    expect(highlightsIn(container)).toEqual(["TERM"]);
    // No leading field-label prefix — the quote is the whole line.
    expect(lineOf(container)).toBe('"abc TERM def"');
  });

  it("wraps every range when a term occurs more than once", () => {
    const { container } = render(
      <MatchWhy
        snippet={{
          field: "desc",
          text: "flow past flow",
          ranges: [
            [0, 4],
            [10, 14],
          ],
        }}
      />
    );
    expect(highlightsIn(container)).toEqual(["flow", "flow"]);
    expect(lineOf(container)).toBe('"flow past flow"');
  });

  it("never uses dangerouslySetInnerHTML — markup in course text renders as text", () => {
    const { container } = render(<MatchWhy snippet={{ field: "desc", text: "<b>drag</b> polar", ranges: [[3, 7]] }} />);
    expect(container.querySelector("b")).toBeNull();
    expect(lineOf(container)).toBe('"<b>drag</b> polar"');
  });

  it("caps highlighting at 3 matches per snippet — later ranges render as plain text", () => {
    const { container } = render(
      <MatchWhy
        snippet={{
          field: "desc",
          text: "a a a a a",
          ranges: [
            [0, 1],
            [2, 3],
            [4, 5],
            [6, 7],
            [8, 9],
          ],
        }}
      />
    );
    // 5 occurrences in the ranges, only the first 3 render as highlights.
    expect(highlightsIn(container)).toEqual(["a", "a", "a"]);
    // The text itself is untouched — nothing dropped or duplicated.
    expect(lineOf(container)).toBe('"a a a a a"');
  });

  it("honours the offsets matchSnippet computes over a real, ellipsis-clipped window", () => {
    // The offsets shift by one when the window opens mid-sentence and gains a
    // leading "…". Hardcoding the shift here would test the test, so the
    // snippet is produced by the real helper and the highlight is checked
    // against the term, not against a number.
    const course = {
      code: "AE4000",
      name: "Unmanned Aerial Systems",
      desc: `${"Introductory material that pads the front of this description so the window has to clip. ".repeat(2)}Design and operation of unmanned aerial vehicles for urban missions.`,
    };
    const snippet = matchSnippet(course, { code: "AE4000", match: { vehicles: ["desc"] } });
    expect(snippet.field).toBe("desc");
    expect(snippet.text.startsWith("…")).toBe(true);

    const { container } = render(<MatchWhy snippet={snippet} />);
    expect(highlightsIn(container)).toEqual(["vehicles"]);
    // The rendered line is the snippet text verbatim, quoted — the highlight
    // spans must not have dropped or duplicated a character.
    expect(lineOf(container)).toBe(`"${snippet.text}"`);
  });

  it("renders a tag match as the quoted text, no field-label prefix", () => {
    const { container } = render(<MatchWhy snippet={{ field: "tags", text: "uav", ranges: [[0, 3]] }} />);
    expect(lineOf(container)).toBe('"uav"');
    expect(highlightsIn(container)).toEqual(["uav"]);
  });

  it("renders an assessment and an expected-knowledge match, no field-label prefix", () => {
    const { container: a } = render(
      <MatchWhy snippet={{ field: "assessment", text: "oral exam", ranges: [[5, 9]] }} />
    );
    expect(lineOf(a)).toBe('"oral exam"');
    const { container: b } = render(
      <MatchWhy snippet={{ field: "expectedKnowledge", text: "Fluid Mechanics", ranges: [] }} />
    );
    expect(lineOf(b)).toBe('"Fluid Mechanics"');
  });
});

describe("MatchWhy — the cross-language case shows the label and no quote", () => {
  it("renders the field label alone when the term is absent from the displayed text", () => {
    // §8: the index matched desc_de, the student is reading English. Showing
    // the German sentence would be worse than showing nothing, so the line
    // names the field and stops.
    const course = { code: "AE1000", name: "Aerodynamics of Aircraft", desc: "Potential flow and airfoil theory." };
    const snippet = matchSnippet(course, { code: "AE1000", match: { profiltheorie: ["desc_de"] } });
    expect(snippet).toEqual({ field: "desc", text: null, ranges: [] });

    const { container } = render(<MatchWhy snippet={snippet} />);
    expect(lineOf(container)).toBe("Description");
    expect(lineOf(container)).not.toContain('"');
    expect(highlightsIn(container)).toEqual([]);
  });

  it("renders the label alone for an explicitly empty snippet text", () => {
    const { container } = render(<MatchWhy snippet={{ field: "tags", text: "", ranges: [] }} />);
    expect(lineOf(container)).toBe("Tags");
  });
});

describe("MatchWhy — malformed ranges degrade to plain text", () => {
  it("drops an out-of-order or overlapping range instead of duplicating characters", () => {
    const { container } = render(
      <MatchWhy
        snippet={{
          field: "desc",
          text: "alpha beta",
          ranges: [
            [6, 10],
            [0, 5],
          ],
        }}
      />
    );
    expect(lineOf(container)).toBe('"alpha beta"');
    expect(highlightsIn(container)).toEqual(["beta"]);
  });

  it("clamps a range that runs past the end of the text", () => {
    const { container } = render(<MatchWhy snippet={{ field: "desc", text: "alpha", ranges: [[0, 99]] }} />);
    expect(lineOf(container)).toBe('"alpha"');
    expect(highlightsIn(container)).toEqual(["alpha"]);
  });

  it("ignores a non-numeric range", () => {
    const { container } = render(<MatchWhy snippet={{ field: "desc", text: "alpha", ranges: [["a", "b"], null] }} />);
    expect(lineOf(container)).toBe('"alpha"');
    expect(highlightsIn(container)).toEqual([]);
  });
});

describe("MatchWhy — DESIGN.md conformance", () => {
  it("takes its radius from the token, never a literal, and stays a 12px body-font line", () => {
    const { container } = render(<MatchWhy snippet={{ field: "desc", text: "abc", ranges: [] }} />);
    const line = container.querySelector(".match-why");
    // The literal that used to be asserted here ("0px") was the flat variant's
    // value hardcoded into the component. Radius is now per-theme-variant
    // (DESIGN.md): the token resolves to 0px on TUM and 8px under Cool mist,
    // and what this file can prove in jsdom is that the component defers.
    expect(line.style.borderRadius).toBe("var(--r-sm)");
    expect(line.style.fontSize).toBe("12px");
    expect(line.style.boxShadow).toBe("");
    // Prose, so the body stack — IBM Plex Mono is reserved for credits and codes.
    expect(line.style.fontFamily).toContain("Inter");
    expect(line.style.fontFamily).not.toContain("Plex");
    // One line at 390px.
    expect(line.style.whiteSpace).toBe("nowrap");
    expect(line.style.textOverflow).toBe("ellipsis");
    expect(line.style.overflow).toBe("hidden");
    // 8px base, 4px sub-step.
    expect(line.style.marginTop).toBe("4px");
  });

  it("fills the highlight from the same token, with no shadow of its own", () => {
    const { container } = render(<MatchWhy snippet={{ field: "desc", text: "abc", ranges: [[0, 3]] }} />);
    const hit = Array.from(container.querySelectorAll("span")).find((el) => el.style.backgroundColor !== "");
    expect(hit.style.borderRadius).toBe("var(--r-sm)");
    expect(hit.style.boxShadow).toBe("");
  });

  it("carries no ink override — ONE highlight treatment (background tint only)", () => {
    // A second, visually distinct treatment used to also swap the hit span's
    // color away from the line's ambient P.text3. That override is gone: the
    // span sets no color of its own and inherits the line's ink.
    const { container } = render(<MatchWhy snippet={{ field: "desc", text: "abc", ranges: [[0, 3]] }} />);
    const hit = Array.from(container.querySelectorAll("span")).find((el) => el.style.backgroundColor !== "");
    expect(hit.style.color).toBe("");
  });
});
