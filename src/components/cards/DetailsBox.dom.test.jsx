// @vitest-environment jsdom
//
// Course descriptions became the official TU Delft study-guide text on
// 2026-09-10 (median ~900 chars, longest 4076) where they used to be
// hand-written one-liners of ~150. DetailsBox renders them inline above the
// assessment block and the action buttons, so an unclamped description pushes
// everything a student needs to act on off a phone screen. These cases pin the
// clamp, the toggle, and the fact that short descriptions keep no toggle at all.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { officialHref } from "../../lib/courseLinks.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { DetailsBox } from "./DetailsBox.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

const SHORT = "Introduces key theories and concepts in the ethics of technology.";
// Representative of the real thing: the study guide's AE4ASM003 text is 763
// characters across three paragraphs.
const LONG = `${"Learn how to model real life engineering problems using Finite Element Methods. ".repeat(6)}\n\nComputational methods in structural analysis are of prime importance in industry.`;

function renderBox(desc) {
  return render(
    <DetailsBox course={{ code: "AE4ASM003", name: "Linear Modelling (incl. F.E.M)", ec: 3, tags: [], desc }} />
  );
}

afterEach(() => {
  cleanup();
});

describe("DetailsBox description", () => {
  it("clamps a study-guide-length description and offers a toggle", () => {
    renderBox(LONG);
    const body = screen.getByTestId("course-desc");
    expect(body.style.WebkitLineClamp).toBe("6");
    expect(body.style.overflow).toBe("hidden");
    expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
  });

  it("expands to the full text and back", () => {
    renderBox(LONG);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    const expanded = screen.getByTestId("course-desc");
    expect(expanded.style.WebkitLineClamp).toBe("");
    expect(expanded.style.overflow).toBe("");
    // The whole text is present either way — the clamp is visual only, so a
    // student copying the description or a screen reader never loses half of it.
    expect(expanded.textContent).toBe(LONG);

    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.getByTestId("course-desc").style.WebkitLineClamp).toBe("6");
  });

  it("leaves a short description unclamped and without a toggle", () => {
    renderBox(SHORT);
    const body = screen.getByTestId("course-desc");
    expect(body.style.WebkitLineClamp).toBe("");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("preserves paragraph breaks and bullet lists from the study guide", () => {
    renderBox(LONG);
    // Without pre-line the source's \n\n collapses and multi-topic descriptions
    // render as one run-on block.
    expect(screen.getByTestId("course-desc").style.whiteSpace).toBe("pre-line");
  });
});

// Study Guide link — moved off the card face into Details
// (docs/plans/2026-09-18-tudelft-smoothing.md). DetailsBox is now the single
// place that builds and renders it, for both PlanCard and BrowseCard.
describe("DetailsBox Study Guide link", () => {
  it("renders a TU Delft study-guide link by internal id, ignoring the code", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    render(<DetailsBox course={{ code: "AE4130", id: "42", name: "Aeroelasticity", ec: 5, tags: [] }} />);
    const link = screen.getByRole("link", { name: /Study Guide/ });
    expect(link.getAttribute("href")).toBe("https://studyguide.tudelft.nl/courses/study-guide/educations/42");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("falls back to a code search when the course has no internal id", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    render(<DetailsBox course={{ code: "AE4130", name: "Aeroelasticity", ec: 5, tags: [] }} />);
    const link = screen.getByRole("link", { name: /Study Guide/ });
    expect(link.getAttribute("href")).toBe("https://studyguide.tudelft.nl/courses/study-guide?q=AE4130&lang=en");
  });

  it("prefers an admin-added customLink over the TU Delft study-guide URL", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    render(
      <DetailsBox
        course={{
          code: "CUSTOM1",
          id: "99",
          name: "Custom Elective",
          ec: 5,
          tags: [],
          customLink: "https://example.com/syllabus",
        }}
      />
    );
    const link = screen.getByRole("link", { name: /Study Guide/ });
    expect(link.getAttribute("href")).toBe("https://example.com/syllabus");
  });

  it("renders no link on a TUM course with no customLink", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    render(<DetailsBox course={{ code: "MA9999", name: "Some Module", ec: 5, tags: [] }} />);
    expect(screen.queryByRole("link", { name: /Study Guide/ })).toBeNull();
  });

  it("still honours a customLink on a TUM course", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    render(
      <DetailsBox
        course={{
          code: "MA9999",
          name: "Some Module",
          ec: 5,
          tags: [],
          customLink: "https://example.com/tum-syllabus",
        }}
      />
    );
    const link = screen.getByRole("link", { name: /Study Guide/ });
    expect(link.getAttribute("href")).toBe("https://example.com/tum-syllabus");
    // Restore TU Delft so later-running test files see the same
    // pre-hydration default they would in a fresh module load.
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
  });

  it("officialHref matches what DetailsBox renders", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    var course = { code: "AE4130", id: "42" };
    expect(officialHref(course)).toBe("https://studyguide.tudelft.nl/courses/study-guide/educations/42");
  });
});

// The static src/data maps (ASSESSMENTS, EK, REG_REQUIRED) are retired
// (06-spec S-08): every fact comes from the catalogue row /api/courses serves.
describe("DetailsBox reads the course row, not static side maps", () => {
  it("shows the registration row only when the row says regRequired", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    // AE4010 is in the old REG_REQUIRED map; without the row field it no longer counts.
    const { unmount } = render(<DetailsBox course={{ code: "AE4010", name: "Synthesis", ec: 15, tags: [] }} />);
    expect(screen.queryByText(/Registration required/)).toBeNull();
    unmount();
    render(<DetailsBox course={{ code: "AE4010", name: "Synthesis", ec: 15, tags: [], regRequired: true }} />);
    expect(screen.getByText(/Registration required/)).toBeTruthy();
  });

  it("reads assessment and expected knowledge straight off the row", () => {
    render(
      <DetailsBox
        course={{ code: "X1", name: "X", ec: 5, tags: [], assessment: "Oral exam", expectedKnowledge: "Calculus" }}
      />
    );
    expect(screen.getByText("Oral exam")).toBeTruthy();
    expect(screen.getByText("Calculus")).toBeTruthy();
  });

  it("does not fall back to the retired ASSESSMENTS map by code", () => {
    // WM0324LR's text used to come from src/data/assessments.js.
    render(<DetailsBox course={{ code: "WM0324LR", name: "Ethics", ec: 3, tags: [] }} />);
    expect(screen.getByText("Not specified in database.")).toBeTruthy();
  });
});

// ── Curriculum change note ───────────────────────────────────────────────────
// The 2026-2027 TU Delft reform merged AE4ASM002 + AE4ASM003 + AE4ASM004 into
// one 15 EC AE4ASM010 core. A student who had the three saw three cards become
// one box overnight and was told nothing. These pin what the card now says —
// and, just as importantly, that an unaffected course says nothing at all.
describe("DetailsBox curriculum change note", () => {
  const CATALOGUE = [
    { code: "AE4ASM010", name: "Aerospace Structures and Materials Core", ec: 15, tags: [], replaces: ["AE4ASM002"] },
    { code: "AE4ASM001", name: "Design of Lightweight Structures I", ec: 3, tags: [], discontinued: true },
  ];

  it("says nothing for a course the reform did not touch", () => {
    render(<DetailsBox course={{ code: "AE4130", name: "Aircraft Aerodynamics", ec: 4, tags: [] }} />);
    expect(screen.queryByText(/Curriculum change/i)).toBeNull();
    expect(screen.queryByTestId("course-discontinued")).toBeNull();
    expect(screen.queryByTestId("course-replaces")).toBeNull();
  });

  it("names what a merged course replaces", () => {
    render(<DetailsBox course={CATALOGUE[0]} catalogue={CATALOGUE} />);
    expect(screen.getByTestId("course-replaces").textContent).toMatch(/Replaces AE4ASM002/);
    expect(screen.queryByTestId("course-discontinued")).toBeNull();
  });

  it("names the successor on a retired course, read back out of the catalogue", () => {
    render(
      <DetailsBox
        course={{ code: "AE4ASM002", name: "Designing Materials", ec: 3, tags: [], discontinued: true }}
        catalogue={CATALOGUE}
      />
    );
    const note = screen.getByTestId("course-discontinued").textContent;
    expect(note).toMatch(/No longer offered/);
    expect(note).toMatch(/AE4ASM010/);
  });

  it("says the course still counts when TU Delft dropped it with no successor", () => {
    // Half the 2026-2027 retirements have none. Telling a student their course
    // is gone without saying it still counts would read as lost credit.
    render(<DetailsBox course={CATALOGUE[1]} catalogue={CATALOGUE} />);
    const note = screen.getByTestId("course-discontinued").textContent;
    expect(note).toMatch(/still counts in your plan/);
    expect(note).not.toMatch(/Replaced by/);
  });

  it("does not crash when no catalogue is passed", () => {
    // BrowseCard renders DetailsBox without one on some paths.
    render(
      <DetailsBox course={{ code: "AE4ASM002", name: "Designing Materials", ec: 3, tags: [], discontinued: true }} />
    );
    expect(screen.getByTestId("course-discontinued").textContent).toMatch(/still counts in your plan/);
  });
});

// ── What this course is made of ──────────────────────────────────────────────
// The founder asked for the 15 EC ASM box to become "each course with its own
// box with its own information". It cannot become separate PLAN boxes —
// AE4ASM010 is one code, one registration, one combined assessment — so each
// part gets its own box inside the card, built from the predecessor rows that
// are still in the catalogue. These pin that the parts are real and that the
// card never implies they can be taken separately.
describe("DetailsBox merged-course parts", () => {
  const MERGED = [
    { code: "AE4ASM010", name: "ASM Core", ec: 15, tags: [], replaces: ["AE4ASM002", "AE4ASM003", "AE4ASM004"] },
    { code: "AE4ASM002", name: "Designing Materials", ec: 3, tags: [], desc: "Reverse material engineering." },
    { code: "AE4ASM003", name: "Linear Modelling", ec: 3, tags: [], desc: "Finite element analysis fundamentals." },
    { code: "AE4ASM004", name: "Manufacturing", ec: 3, tags: [], desc: "Manufacturing processes for parts." },
  ];
  const RENAMED = [
    { code: "AE4W32", name: "Wind Resource Assessment", ec: 3, tags: [], replaces: ["AE4W13"] },
    { code: "AE4W13", name: "Site Conditions", ec: 3, tags: [], desc: "Old text." },
  ];

  it("gives each part its own box, with its own name, code and description", () => {
    render(<DetailsBox course={MERGED[0]} catalogue={MERGED} />);
    const boxes = screen.getAllByTestId("course-part");
    expect(boxes).toHaveLength(3);
    expect(boxes[0].textContent).toMatch(/Designing Materials/);
    expect(boxes[0].textContent).toMatch(/AE4ASM002/);
    expect(boxes[0].textContent).toMatch(/Reverse material engineering/);
    expect(boxes[2].textContent).toMatch(/Manufacturing processes for parts/);
  });

  it("never shows a per-part EC", () => {
    // The three predecessors were 3+3+3=9 EC; the merged course is 15. Any
    // split would be fabricated, so the parts carry no credit figure at all.
    render(<DetailsBox course={MERGED[0]} catalogue={MERGED} />);
    expect(screen.getByTestId("course-parts").textContent).not.toMatch(/\d+\s*EC/);
  });

  it("says the parts are one course, so nobody plans them separately", () => {
    render(<DetailsBox course={MERGED[0]} catalogue={MERGED} />);
    expect(screen.getByTestId("course-parts").textContent).toMatch(/register once and get one grade/);
  });

  it("shows no breakdown for a single-predecessor rename", () => {
    render(<DetailsBox course={RENAMED[0]} catalogue={RENAMED} />);
    expect(screen.queryByTestId("course-parts")).toBeNull();
    // ...but the plain provenance line still appears.
    expect(screen.getByTestId("course-replaces").textContent).toMatch(/AE4W13/);
  });

  it("falls back to the plain note when a part is missing from the catalogue", () => {
    render(<DetailsBox course={MERGED[0]} catalogue={[MERGED[0], MERGED[1]]} />);
    expect(screen.queryByTestId("course-parts")).toBeNull();
    expect(screen.getByTestId("course-replaces")).toBeTruthy();
  });

  it("shows nothing for an ordinary course", () => {
    render(<DetailsBox course={{ code: "AE4130", name: "Aero", ec: 4, tags: [] }} catalogue={MERGED} />);
    expect(screen.queryByTestId("course-parts")).toBeNull();
  });
});

// 06-spec §4.4 / AC-37: with the study guide on, "Course info" opens the
// in-app guide in the same tab and saves Browse first; the university page
// becomes the secondary "Official page". With it off, nothing changes.
describe("DetailsBox study guide link", () => {
  afterEach(() => {
    sessionStorage.clear();
    window.history.pushState({}, "", "/");
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
  });

  it("flag on: same-tab Course info + Official page, and saves Browse state on click", () => {
    window.history.pushState({}, "", "/tudelft");
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: { studyguide: true }, displayConfig: {} });
    render(<DetailsBox course={{ code: "AE4130", name: "Aero", ec: 4, tags: [], id: "42" }} />);
    const guide = screen.getByRole("link", { name: "Course info" });
    expect(guide.getAttribute("href")).toBe("/tudelft/guide/course/AE4130?from=planner");
    expect(guide.getAttribute("target")).toBeNull();
    const official = screen.getByRole("link", { name: /Official page/ });
    expect(official.getAttribute("href")).toBe("https://studyguide.tudelft.nl/courses/study-guide/educations/42");
    expect(official.getAttribute("target")).toBe("_blank");
    guide.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(guide);
    expect(JSON.parse(sessionStorage.getItem("aePlanner.browseState.tudelft"))).toHaveProperty("scrollY");
  });

  it("flag off: the single Study Guide link exactly as before", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    render(<DetailsBox course={{ code: "AE4130", name: "Aero", ec: 4, tags: [], id: "42" }} />);
    expect(screen.queryByRole("link", { name: "Course info" })).toBeNull();
    expect(screen.getByRole("link", { name: /Study Guide/ }).getAttribute("target")).toBe("_blank");
  });
});
