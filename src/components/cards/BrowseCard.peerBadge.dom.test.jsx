// @vitest-environment jsdom
//
// "Popular in your track" badge — GitHub issue #124 W6.
//
// The whole feature is one decision made twice: show the count, or show
// nothing. There is no third rendering. api/_lib/peerElectives.js drops every
// course under MIN_STUDENTS = 3 before /api/peer-stats answers, and App.jsx
// filters again on the way into Browse, so a card should only ever receive a
// count that has already cleared the floor — these cases prove the component
// does not depend on that being true.
//
// The failure mode being tested against is a badge reading "0 students". In a
// pre-pilot cohort that is nearly every course, and it reads to a student as
// "nobody wants this" when it means "we have no data". An absent badge makes no
// claim; a zero makes a false one.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { P } from "../../lib/theme.js";
import { BrowseCard } from "./BrowseCard.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

const COURSE = {
  code: "AE4000",
  name: "Aerodynamics",
  ec: 5,
  quarters: [1],
  category: "ppd",
  tags: [],
  type: "elective",
};

function renderCard(extra = {}) {
  return render(<BrowseCard course={COURSE} inPlan={false} onAdd={() => {}} catalogue={[COURSE]} {...extra} />);
}

// Matches the badge by its stable prefix rather than the whole sentence, so a
// wording change does not silently turn these into no-op assertions.
const badge = () => screen.queryByText(/Popular in your track/);

afterEach(() => {
  cleanup();
});

describe("BrowseCard — peer badge renders at the anonymity floor", () => {
  it("renders at exactly 3, the smallest cohort the endpoint will ever return", () => {
    renderCard({ peerCount: 3 });
    expect(badge()).not.toBeNull();
    expect(badge().textContent).toContain("3 students");
  });

  it("renders the real count above the floor", () => {
    renderCard({ peerCount: 17 });
    expect(badge().textContent).toContain("17 students");
  });
});

describe("BrowseCard — peer badge renders NOTHING below the floor", () => {
  // 2 is the case that matters: it is a real count, and rendering it would
  // de-anonymise a two-person cohort to anyone who knows who is on their track.
  it("renders nothing at 2", () => {
    renderCard({ peerCount: 2 });
    expect(badge()).toBeNull();
  });

  it("renders nothing at 1", () => {
    renderCard({ peerCount: 1 });
    expect(badge()).toBeNull();
  });

  it("renders nothing — not a zero — at 0", () => {
    renderCard({ peerCount: 0 });
    expect(badge()).toBeNull();
    expect(screen.queryByText(/0 students/)).toBeNull();
  });

  it("renders nothing when the prop is absent, which is the anonymous-student case", () => {
    renderCard();
    expect(badge()).toBeNull();
  });

  it("renders nothing for null, undefined or NaN rather than printing them", () => {
    for (const value of [null, undefined, Number.NaN]) {
      cleanup();
      renderCard({ peerCount: value });
      expect(badge()).toBeNull();
      expect(screen.queryByText(/NaN/)).toBeNull();
    }
  });

  it("renders nothing for a non-numeric count", () => {
    // A caller that hands in the peer row object instead of its count must not
    // produce "[object Object] students".
    renderCard({ peerCount: { studentCount: 9 } });
    expect(badge()).toBeNull();
  });

  it("renders nothing for a negative count", () => {
    renderCard({ peerCount: -3 });
    expect(badge()).toBeNull();
  });
});

describe("BrowseCard — peer badge does not disturb the rest of the card", () => {
  it("leaves the card's existing content intact when the badge is absent", () => {
    renderCard();
    expect(screen.getByText("Aerodynamics")).toBeTruthy();
    expect(screen.getByText("5 EC")).toBeTruthy();
    expect(screen.getByText("+ Add")).toBeTruthy();
  });

  // The card already has Add, the quarter chips and Details competing for thumb
  // room at 390px. The badge is static text, not a control, so it adds no tap
  // target to that contest.
  it("is not a focusable control", () => {
    const { container } = renderCard({ peerCount: 5 });
    const buttonsWithBadgeText = Array.from(container.querySelectorAll("button, a, input, select")).filter((el) =>
      /Popular in your track/.test(el.textContent || "")
    );
    expect(buttonsWithBadgeText).toHaveLength(0);
  });
});

// Provenance pill weight (DESIGN.md → "Module card — three signals"): Browse
// Electives never shows an in-plan compulsory course, so every non-category
// course pill here is the "elective" plain tint; PPD keeps its own hue.
describe("BrowseCard — provenance pill weight", () => {
  function rgb(hex) {
    const h = hex.replace("#", "");
    const n = parseInt(h, 16);
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
  }

  function pillByText(container, text) {
    return Array.from(container.querySelectorAll("span")).find((el) => el.textContent === text);
  }

  it("an elective (no category) course pill is a plain P.cyanLt/P.cyanDk tint", () => {
    const { container } = renderCard({ course: { ...COURSE, category: null } });
    const pill = pillByText(container, "elective");
    expect(pill).toBeTruthy();
    expect(pill.style.background).toBe(rgb(P.cyanLt));
    expect(pill.style.color).toBe(rgb(P.cyanDk));
  });

  it("a PPD course pill keeps its own hue, not the brand cyanDk ink", () => {
    const { container } = renderCard(); // default COURSE fixture is category: "ppd"
    const pill = pillByText(container, "PPD");
    expect(pill).toBeTruthy();
    expect(pill.style.color).toBe(rgb(P.ppd));
    expect(pill.style.color).not.toBe(rgb(P.cyanDk));
  });
});

// Study Guide link moved off the card face into Details
// (docs/plans/2026-09-18-tudelft-smoothing.md) — the card face itself must
// never show it, only the expanded Details box.
describe("BrowseCard — Study Guide link lives inside Details, not on the card face", () => {
  afterEach(() => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
  });

  it("is absent before Details is opened and appears with the right href once it is", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    renderCard();
    expect(screen.queryByRole("link", { name: /Study Guide/ })).toBeNull();
    fireEvent.click(screen.getByText("Details"));
    const link = screen.getByRole("link", { name: /Study Guide/ });
    expect(link.getAttribute("href")).toBe("https://studyguide.tudelft.nl/courses/study-guide?q=AE4000&lang=en");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("uses the course's customLink when set", () => {
    hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    renderCard({ course: { ...COURSE, customLink: "https://example.com/syllabus" } });
    fireEvent.click(screen.getByText("Details"));
    expect(screen.getByRole("link", { name: /Study Guide/ }).getAttribute("href")).toBe("https://example.com/syllabus");
  });

  it("shows no Study Guide link on a TUM course without a customLink, even after opening Details", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    renderCard();
    fireEvent.click(screen.getByText("Details"));
    expect(screen.queryByRole("link", { name: /Study Guide/ })).toBeNull();
  });
});
