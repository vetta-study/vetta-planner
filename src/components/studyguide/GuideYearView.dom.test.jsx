// @vitest-environment jsdom
//
// The academic-year view (studyguide-next spec §8.3, §10 S3): the year switcher
// on the course, programme and regulation pages, the past-year banner, every
// missing-data card, the hidden actions in a past year, and the German strings
// (§8.5). The server's `asOf` / `years` drive everything; with neither (flag
// off) the pages are exactly today's.

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fetchGuideCourse: vi.fn(),
  fetchGuideProgramme: vi.fn(),
  fetchGuideRegulation: vi.fn(),
}));

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/studyguide/api.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGuideCourse: h.fetchGuideCourse,
  fetchGuideProgramme: h.fetchGuideProgramme,
  fetchGuideRegulation: h.fetchGuideRegulation,
}));
vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({ user: null }),
  useClerk: () => ({ signOut: vi.fn() }),
}));

import { resetLocaleToEnglish, setLocale } from "../../lib/i18n.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { GuideCoursePage } from "./GuideCoursePage.jsx";
import { GuideProgrammePage } from "./GuideProgrammePage.jsx";
import { GuideRegulationPage } from "./GuideRegulationPage.jsx";
import { renderGuide, SLUG, TENANT } from "./guideTestUtils.jsx";

const P_BLOCKS = (text) => ({ blocks: [{ type: "p", c: [{ t: "text", v: text }] }] });

const COURSE = {
  code: "IDEM305",
  name: "Designing Responsible AI",
  ec: 5,
  runsIn: [1],
  type: "elective",
  tracks: [],
  regRequired: false,
  discontinued: false,
  replacedBy: [],
  prereqs: [],
  sections: { description: P_BLOCKS("What responsible AI means for designers.") },
  officialUrl: null,
};

const COVERAGE = { texts: true, offerings: true, regulations: false };
const asOf = (over = {}) => ({
  year: "2026-27",
  cutoff: "2027-07-10T23:59:59.000Z",
  status: "current",
  changedSince: false,
  codeThen: null,
  coverage: COVERAGE,
  ...over,
});
const YEARS = ["2026-27", "2025-26"];
const PAST = asOf({ year: "2025-26", status: "reconstructed", changedSince: true, codeThen: "IDEM300" });

const openCourse = (search = "", code = "IDEM305") =>
  renderGuide(<GuideCoursePage />, {
    path: `/${SLUG}/guide/course/${code}${search}`,
    pattern: "/:tenant/guide/course/:code",
  });

const openProgramme = (search = "") =>
  renderGuide(<GuideProgrammePage />, {
    path: `/${SLUG}/guide/programme/spd${search}`,
    pattern: "/:tenant/guide/programme/:programme",
  });

const openRegulation = (search = "") =>
  renderGuide(<GuideRegulationPage />, {
    path: `/${SLUG}/guide/programme/spd/regulation/TER-2026-27${search}`,
    pattern: "/:tenant/guide/programme/:programme/regulation/:regulation",
  });

beforeAll(() => {
  hydrateTenantConfig(TENANT);
});

beforeEach(() => {
  h.fetchGuideCourse.mockReset();
  h.fetchGuideProgramme.mockReset();
  h.fetchGuideRegulation.mockReset();
});

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
});

describe("course page: the switcher", () => {
  it("flag off (no asOf, no years): today's plain line, no select, no banner", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    openCourse();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText("Academic year 2026-27")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(h.fetchGuideCourse).toHaveBeenCalledWith(SLUG, "IDEM305");
  });

  it("flag on, current year: a labelled select with the listed years, no banner, actions present", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE, asOf: asOf(), years: YEARS });
    openCourse();
    const select = await screen.findByRole("combobox", { name: "Academic year" });
    expect(select.value).toBe("2026-27");
    expect([...select.options].map((o) => o.value)).toEqual(YEARS);
    expect(screen.queryByText(/You are viewing/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Add to my plan" }).length).toBeGreaterThan(0);
  });

  it("picking a past year sets ?year= and asks the server for it; picking the current one removes it", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE, asOf: asOf(), years: YEARS });
    openCourse();
    const select = await screen.findByRole("combobox", { name: "Academic year" });
    fireEvent.change(select, { target: { value: "2025-26" } });
    expect(screen.getByTestId("where").textContent).toBe(`/${SLUG}/guide/course/IDEM305?year=2025-26`);
    await vi.waitFor(() => expect(h.fetchGuideCourse).toHaveBeenCalledWith(SLUG, "IDEM305", "2025-26"));
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE, asOf: PAST, years: YEARS });
    fireEvent.change(await screen.findByRole("combobox", { name: "Academic year" }), {
      target: { value: "2026-27" },
    });
    expect(screen.getByTestId("where").textContent).toBe(`/${SLUG}/guide/course/IDEM305`);
  });

  it("ignores a malformed ?year= in the URL (never sent to the server)", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    openCourse("?year=nonsense");
    await screen.findByRole("heading", { level: 1 });
    expect(h.fetchGuideCourse).toHaveBeenCalledWith(SLUG, "IDEM305");
  });

  it("an old code redirects and keeps ?year=", async () => {
    h.fetchGuideCourse.mockImplementation(async (_s, code) =>
      code === "IDEM300" ? { redirect: { code: "IDEM305" } } : { v: "1", course: COURSE, asOf: PAST, years: YEARS }
    );
    openCourse("?year=2025-26", "IDEM300");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByTestId("where").textContent).toBe(`/${SLUG}/guide/course/IDEM305?year=2025-26`);
  });
});

describe("course page: a past year", () => {
  const openPast = (course = COURSE, a = PAST) => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course, asOf: a, years: YEARS });
    return openCourse("?year=2025-26");
  };

  it("banner: the year, what changed, the code then, and a way back to the current year", async () => {
    openPast();
    const banner = await screen.findByRole("region", { name: "Academic year" });
    expect(within(banner).getByText("You are viewing 2025-26.")).toBeTruthy();
    expect(within(banner).getByText("This course has changed since then.")).toBeTruthy();
    expect(within(banner).getByText("In 2025-26 this course was listed as IDEM300.")).toBeTruthy();
    const back = within(banner).getByRole("link", { name: "Show 2026-27 (current)" });
    expect(back.getAttribute("href")).toBe(`/${SLUG}/guide/course/IDEM305`);
    expect(screen.getByRole("combobox", { name: "Academic year" }).value).toBe("2025-26");
  });

  it("no change since and no rename: the banner says only which year", async () => {
    openPast(COURSE, asOf({ year: "2025-26", status: "reconstructed" }));
    const banner = await screen.findByRole("region", { name: "Academic year" });
    expect(within(banner).queryByText(/changed since/)).toBeNull();
    expect(within(banner).queryByText(/was listed as/)).toBeNull();
  });

  // Archive A3: a bulk import logs long texts as digests — such a text has no
  // value for the year, the server leaves it out and names it in `unrecorded`.
  it("texts logged only as digests: the banner says some texts are not shown", async () => {
    openPast(COURSE, asOf({ year: "2025-26", status: "reconstructed", unrecorded: ["description"] }));
    const banner = await screen.findByRole("region", { name: "Academic year" });
    expect(within(banner).getByText("Some texts from 2025-26 were not recorded and are not shown.")).toBeTruthy();
    cleanup();
    openPast();
    const plain = await screen.findByRole("region", { name: "Academic year" });
    expect(within(plain).queryByText(/were not recorded/)).toBeNull();
  });

  it("never shows Add to my plan or the shortlist, on the rail or the phone bar", async () => {
    const { container } = openPast();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: "Add to my plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Shortlist/ })).toBeNull();
    expect(container.querySelector(".sg-mobile-bar")).toBeNull();
  });

  it("shows the reconstructed text", async () => {
    openPast();
    await screen.findByText("What responsible AI means for designers.");
  });

  it("no_record: one calm card instead of the text, offerings 'not recorded', the way back", async () => {
    const bare = { code: "IDEM305", name: "Designing Responsible AI", sections: {}, offerings: [] };
    openPast(bare, asOf({ year: "2024-25", status: "no_record", coverage: { ...COVERAGE, offerings: false } }));
    await screen.findByText("We have no record of how this course was described in 2024-25.");
    expect(screen.getByText("Offerings for 2024-25 were not recorded.")).toBeTruthy();
    expect(screen.queryByText(/has not published a description/)).toBeNull();
    expect(screen.getByRole("link", { name: "Show 2026-27 (current)" })).toBeTruthy();
  });

  it("no_record with offerings on file still lists them", async () => {
    const bare = {
      code: "IDEM305",
      name: "Designing Responsible AI",
      sections: {},
      offerings: [{ term: { academicYear: 2024, slot: 2, label: "Q2 2024-25" }, status: "confirmed", lecturers: [] }],
    };
    openPast(bare, asOf({ year: "2024-25", status: "no_record" }));
    const block = await screen.findByRole("region", { name: "Offered" });
    expect(block.textContent).toContain("Q2 2024-25 · Confirmed");
  });

  it("not_in_catalogue: names the code and the year", async () => {
    const bare = { code: "IDEM305", name: "Designing Responsible AI", sections: {}, offerings: [] };
    openPast(bare, asOf({ year: "2025-26", status: "not_in_catalogue" }));
    await screen.findByText("IDEM305 was not in the catalogue in 2025-26.");
  });

  it("a recorded year without an offering says 'Not offered in {year}.'", async () => {
    openPast({ ...COURSE, offerings: [] });
    const block = await screen.findByRole("region", { name: "Offered" });
    expect(block.textContent).toContain("Not offered in 2025-26.");
  });

  it("speaks German (§8.5)", async () => {
    setLocale("de");
    const bare = { code: "IDEM305", name: "Designing Responsible AI", sections: {}, offerings: [] };
    openPast(bare, asOf({ ...PAST, status: "no_record", coverage: { ...COVERAGE, offerings: false } }));
    await screen.findByText("Für 2025-26 liegt uns keine Beschreibung dieses Kurses vor.");
    expect(screen.getByText("Sie sehen das Studienjahr 2025-26.")).toBeTruthy();
    expect(screen.getByText("Dieser Kurs hat sich seitdem geändert.")).toBeTruthy();
    expect(screen.getByText("Im Studienjahr 2025-26 wurde dieser Kurs als IDEM300 geführt.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "2026-27 anzeigen (aktuell)" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Studienjahr" })).toBeTruthy();
    expect(screen.getByText("Das Angebot für 2025-26 ist nicht erfasst.")).toBeTruthy();
    cleanup();
    openPast(COURSE, asOf({ ...PAST, unrecorded: ["objectives"] }));
    await screen.findByText("Einige Texte aus 2025-26 wurden nicht erfasst und werden nicht angezeigt.");
  });
});

const REG_CARD = {
  code: "TER-2026-27",
  intakes: { from: { academicYear: 2026, slot: 1, label: "2026-27" }, to: null },
  status: "active",
  sourceUrl: null,
  verifiedAt: null,
};
const PROGRAMME = {
  v: "1",
  programme: { slug: "spd", name: "MSc Strategic Product Design", i18n: null, degree: "MSc", ectsTotal: 120 },
  currentRegulation: "TER-2026-27",
  regulations: [REG_CARD],
  tracks: [],
};

describe("programme page: years", () => {
  it("current year: the switcher replaces the plain line; the card still says 'Current regulation'", async () => {
    h.fetchGuideProgramme.mockResolvedValue({ ...PROGRAMME, asOf: asOf({ regulation: "TER-2026-27" }), years: YEARS });
    openProgramme();
    await screen.findByRole("combobox", { name: "Academic year" });
    expect(screen.getByRole("region", { name: "Current regulation" })).toBeTruthy();
    expect(screen.queryByText(/You are viewing/)).toBeNull();
  });

  it("past year: asks the server for it and shows the regulation for that intake", async () => {
    const past = { year: "2025-26", status: "reconstructed", regulation: "TER-2026-27" };
    h.fetchGuideProgramme.mockResolvedValue({ ...PROGRAMME, asOf: asOf(past), years: YEARS });
    openProgramme("?year=2025-26");
    await screen.findByText("You are viewing 2025-26.");
    expect(h.fetchGuideProgramme).toHaveBeenCalledWith(SLUG, "spd", "2025-26");
    const card = screen.getByRole("region", { name: "TER-2026-27" });
    expect(within(card).queryByText("Current regulation")).toBeNull();
  });

  it("no regulation covers the year: the calm card, no regulation card", async () => {
    h.fetchGuideProgramme.mockResolvedValue({
      ...PROGRAMME,
      currentRegulation: null,
      asOf: asOf({ year: "2024-25", status: "no_record", regulation: null }),
      years: YEARS,
    });
    openProgramme("?year=2024-25");
    await screen.findByText("No regulation on record for students starting in 2024-25.");
    expect(screen.queryByRole("region", { name: "Current regulation" })).toBeNull();
    // the full list stays, so the student can still open any regulation
    expect(screen.getByText("All regulations")).toBeTruthy();
  });

  it("speaks German (§8.5)", async () => {
    setLocale("de");
    h.fetchGuideProgramme.mockResolvedValue({
      ...PROGRAMME,
      currentRegulation: null,
      asOf: asOf({ year: "2024-25", status: "no_record", regulation: null }),
      years: YEARS,
    });
    openProgramme("?year=2024-25");
    await screen.findByText("Für Studienbeginn 2024-25 ist keine Ordnung erfasst.");
  });
});

const REGULATION = {
  v: "1",
  programme: { slug: "spd", name: "MSc Strategic Product Design", i18n: null },
  regulation: { ...REG_CARD, totalEc: 120 },
  groups: [],
};

describe("regulation page: years", () => {
  it("current year: switcher, no banner, no note", async () => {
    h.fetchGuideRegulation.mockResolvedValue({ ...REGULATION, asOf: asOf(), years: YEARS });
    openRegulation();
    await screen.findByRole("combobox", { name: "Academic year" });
    expect(screen.queryByText(/not tracked by year/)).toBeNull();
    expect(h.fetchGuideRegulation).toHaveBeenCalledWith(SLUG, "spd", "TER-2026-27");
  });

  it("past year: the banner and the 'not tracked by year' note", async () => {
    h.fetchGuideRegulation.mockResolvedValue({
      ...REGULATION,
      asOf: asOf({ year: "2025-26", status: "reconstructed" }),
      years: YEARS,
    });
    openRegulation("?year=2025-26");
    await screen.findByText("You are viewing 2025-26.");
    expect(h.fetchGuideRegulation).toHaveBeenCalledWith(SLUG, "spd", "TER-2026-27", "2025-26");
    expect(screen.getByText("Course list as recorded now; changes to this list are not tracked by year.")).toBeTruthy();
  });

  it("a year the regulation did not apply to: says so instead of the 'not tracked' note (EN + DE)", async () => {
    h.fetchGuideRegulation.mockResolvedValue({
      ...REGULATION,
      asOf: asOf({ year: "2018-19", status: "no_record" }),
      years: YEARS,
    });
    openRegulation("?year=2018-19");
    await screen.findByText("This regulation did not apply to students starting in 2018-19.");
    expect(screen.queryByText(/not tracked by year/)).toBeNull();
    cleanup();
    setLocale("de");
    openRegulation("?year=2018-19");
    await screen.findByText("Diese Ordnung galt nicht für Studienbeginn 2018-19.");
  });

  it("past year where the list is tracked: no note", async () => {
    h.fetchGuideRegulation.mockResolvedValue({
      ...REGULATION,
      asOf: asOf({ year: "2025-26", status: "reconstructed", coverage: { ...COVERAGE, regulations: true } }),
      years: YEARS,
    });
    openRegulation("?year=2025-26");
    await screen.findByText("You are viewing 2025-26.");
    expect(screen.queryByText(/not tracked by year/)).toBeNull();
  });

  it("speaks German (§8.5)", async () => {
    setLocale("de");
    h.fetchGuideRegulation.mockResolvedValue({
      ...REGULATION,
      asOf: asOf({ year: "2025-26", status: "reconstructed" }),
      years: YEARS,
    });
    openRegulation("?year=2025-26");
    await screen.findByText("Kursliste nach heutigem Stand; Änderungen werden nicht pro Jahr erfasst.");
  });
});

// Review #253: a ?year= the server rejects (400 invalid_year) left a dead end.
describe("bad year", () => {
  it("the card links back to the current year (EN + DE)", async () => {
    const { HTTPError } = await import("../../lib/apiFetch.js");
    h.fetchGuideCourse.mockRejectedValue(new HTTPError("invalid_year", 400));
    openCourse("?year=2027-28");
    await screen.findByText("That academic year is not available.");
    const back = screen.getByRole("link", { name: "Show 2026-27 (current)" });
    expect(back.getAttribute("href")).toBe(`/${SLUG}/guide/course/IDEM305`);
    cleanup();
    setLocale("de");
    openCourse("?year=2027-28");
    await screen.findByText("Dieses Studienjahr ist nicht verfügbar.");
    expect(screen.getByRole("link", { name: "2026-27 anzeigen (aktuell)" })).toBeTruthy();
  });
});
