// @vitest-environment jsdom
//
// Course page (06-spec §4.2, §10.2; AC-33, AC-36, AC-40, AC-41): the no-text
// state, the alias redirect, rail vs phone bar, the Lecturers row, the
// academic-year line, and "Add to my plan" → /<slug>?add=<code>.

import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetchGuideCourse: vi.fn(), trackEvent: vi.fn() }));

vi.mock("../../lib/track.js", () => ({ trackEvent: h.trackEvent }));
vi.mock("../../lib/studyguide/api.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGuideCourse: h.fetchGuideCourse,
}));
vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({ user: { primaryEmailAddress: { emailAddress: "someone@example.com" } } }),
  useClerk: () => ({ signOut: vi.fn() }),
}));

import { HTTPError } from "../../lib/apiFetch.js";
import { resetLocaleToEnglish, setLocale } from "../../lib/i18n.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { GuideCoursePage } from "./GuideCoursePage.jsx";
import { makeShortlist, renderGuide, SLUG, TENANT } from "./guideTestUtils.jsx";

const P_BLOCKS = (text) => ({ blocks: [{ type: "p", c: [{ t: "text", v: text }] }] });

const COURSE = {
  code: "IDEM305",
  name: "Designing Responsible AI",
  ec: 5,
  runsIn: [1],
  type: "elective",
  category: "theme_dfi",
  tracks: [{ code: "DFI", name: "MSc Design for Interaction" }],
  languages: ["en"],
  assessmentTypes: ["project"],
  lecturers: [
    { name: "Dr. R. Bendor", role: null },
    { name: "Dr. S. Colombo", role: "responsible" },
  ],
  regRequired: true,
  discontinued: false,
  replacedBy: [],
  prereqs: [],
  sections: {
    description: P_BLOCKS("What responsible AI means for designers."),
    objectives: P_BLOCKS("Explain trade-offs."),
  },
  officialUrl: "https://studyguide.tudelft.nl/courses/IDEM305",
};

function openCourse(code = "IDEM305", ctx = {}) {
  return renderGuide(<GuideCoursePage />, {
    path: `/${SLUG}/guide/course/${code}`,
    pattern: "/:tenant/guide/course/:code",
    ctx,
  });
}

beforeAll(() => {
  hydrateTenantConfig(TENANT);
});

beforeEach(() => {
  h.fetchGuideCourse.mockReset();
  h.trackEvent.mockClear();
});

afterEach(cleanup);

describe("GuideCoursePage", () => {
  it("renders the header, the academic year, the sections in order, and records the view", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    openCourse();
    const h1 = await screen.findByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("Designing Responsible AI");
    expect(screen.getByText("Academic year 2026-27")).toBeTruthy();
    const h2s = screen.getAllByRole("heading", { level: 2 }).map((el) => el.textContent);
    expect(h2s.indexOf("Description")).toBeLessThan(h2s.indexOf("Learning objectives"));
    expect(document.getElementById("description")).toBeTruthy();
    // The view is recorded in useGuideView's passive effect, which React 18
    // flushes in a later scheduler task than the commit that puts the h1 in the
    // DOM. findByRole resolves on the DOM mutation, so under load the effect
    // has not run yet — wait for it instead of asserting synchronously.
    await waitFor(() =>
      expect(h.trackEvent).toHaveBeenCalledWith("studyguide_viewed", { page_kind: "course", course_code: "IDEM305" })
    );
  });

  it("At a glance lists lecturers, responsible first, names only", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    openCourse();
    await screen.findByText("At a glance");
    expect(screen.getByText("Lecturers")).toBeTruthy();
    expect(screen.getByText("Dr. S. Colombo (responsible), Dr. R. Bendor")).toBeTruthy();
  });

  it("no lecturers → no Lecturers row", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, lecturers: undefined } });
    openCourse();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText("Lecturers")).toBeNull();
    expect(screen.queryByText("Lecturer")).toBeNull();
  });

  it("no text: exactly one notice + the Official page link, no section heading or anchor (AC-33)", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, sections: {} } });
    openCourse();
    await screen.findByText(/has not published a description for this course yet\./);
    expect(screen.getAllByText(/has not published a description/).length).toBe(1);
    expect(screen.queryByRole("heading", { name: "Description" })).toBeNull();
    expect(document.getElementById("description")).toBeNull();
    const official = screen.getAllByRole("link", { name: /Official page/ });
    expect(official[0].getAttribute("href")).toBe(COURSE.officialUrl);
  });

  it("an old code redirects (replace) to the current one", async () => {
    h.fetchGuideCourse.mockImplementation(async (_slug, code) =>
      code === "OLD1" ? { redirect: { code: "IDEM305" } } : { v: "1", course: COURSE }
    );
    openCourse("OLD1");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe(`/${SLUG}/guide/course/IDEM305`));
    await screen.findByRole("heading", { level: 1, name: "Designing Responsible AI" });
  });

  it("the rail holds the desktop actions; the phone bar holds Add + Shortlist", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    const { container } = openCourse();
    await screen.findByRole("heading", { level: 1 });
    const rail = container.querySelector(".sg-rail");
    const bar = container.querySelector(".sg-mobile-bar");
    expect(rail.querySelector(".sg-desktop-only").textContent).toContain("Add to my plan");
    expect(bar.classList.contains("sg-course-mobile-only")).toBe(true);
    expect(bar.textContent).toContain("Add to my plan");
    expect(bar.textContent).toContain("Shortlist");
  });

  it("Add to my plan opens the planner with ?add=<code> and records the action (AC-36)", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    openCourse();
    await screen.findByRole("heading", { level: 1 });
    fireEvent.click(screen.getAllByRole("button", { name: "Add to my plan" })[0]);
    expect(screen.getByTestId("where").textContent).toBe(`/${SLUG}?add=IDEM305`);
    expect(h.trackEvent).toHaveBeenCalledWith("studyguide_action", { kind: "add", course_code: "IDEM305" });
  });

  it("☆ Shortlist toggles through the shared shortlist", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    const shortlist = makeShortlist(["IDEM305"]);
    openCourse("IDEM305", { shortlist });
    await screen.findByRole("heading", { level: 1 });
    const star = screen.getAllByRole("button", { name: /Shortlist/ })[0];
    expect(star.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(star);
    expect(shortlist.toggle).toHaveBeenCalledWith("IDEM305");
  });

  it("404 shows 'Course not found' with a search box", async () => {
    h.fetchGuideCourse.mockRejectedValue(new HTTPError("nf", 404));
    openCourse("NOPE1");
    await screen.findByText("Course not found");
    expect(screen.getByText("No course with code NOPE1 in this study guide.")).toBeTruthy();
    expect(screen.getByRole("searchbox")).toBeTruthy();
  });

  it("429 shows the rate-limit card; a network error offers Retry", async () => {
    h.fetchGuideCourse.mockRejectedValueOnce(new HTTPError("slow", 429));
    openCourse();
    await screen.findByText("Too many requests. Try again in a minute.");
    cleanup();
    h.fetchGuideCourse.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ v: "1", course: COURSE });
    openCourse();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { level: 1, name: "Designing Responsible AI" });
  });
});

// ── S2 (studyguide-next §8.2): "Part of", "Offered", programme breadcrumb ────

const PART_OF = [
  {
    programme: { slug: "dfi", name: "MSc Design for Interaction" },
    regulation: { code: "TER-2026-27", current: true },
    role: "elective",
    category: "theme_dfi",
    groups: ["THEME"],
  },
];

const OFFERINGS = [
  {
    term: { academicYear: 2026, slot: 2, label: "Q2 2026-27" },
    status: "confirmed",
    language: "en",
    lecturers: ["Dr. S. Colombo", "Dr. R. Bendor"],
  },
  { term: { academicYear: 2027, slot: 1, label: "Q1 2027-28" }, status: "planned", language: null, lecturers: [] },
];

describe("GuideCoursePage S2 blocks", () => {
  afterEach(resetLocaleToEnglish);

  it("without partOf/offerings (flag off) there is no Part of or Offered block, and the track breadcrumb stays", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: COURSE });
    openCourse();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("region", { name: "Part of" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Offered" })).toBeNull();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("link");
    expect(crumbs.map((a) => a.getAttribute("href"))).toEqual([`/${SLUG}/guide`, `/${SLUG}/guide/track/DFI`]);
  });

  it("Part of: one line per regulation, programme and regulation linked, role and category", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, partOf: PART_OF, offerings: OFFERINGS } });
    openCourse();
    const block = await screen.findByRole("region", { name: "Part of" });
    const line = within(block).getByRole("listitem");
    expect(line.textContent).toBe("MSc Design for Interaction · TER-2026-27 — Elective · DfI theme");
    expect(
      within(line)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href"))
    ).toEqual([`/${SLUG}/guide/programme/dfi`, `/${SLUG}/guide/programme/dfi/regulation/TER-2026-27`]);
  });

  it("Offered: one row per offering with status, language and lecturer names", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, partOf: PART_OF, offerings: OFFERINGS } });
    openCourse();
    const block = await screen.findByRole("region", { name: "Offered" });
    expect(
      within(block)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual([
      "Q2 2026-27 · Confirmed · Taught in English · Lecturers: Dr. S. Colombo, Dr. R. Bendor",
      "Q1 2027-28 · Planned",
    ]);
  });

  it("no offering → the calm empty line", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, partOf: [], offerings: [] } });
    openCourse();
    const block = await screen.findByRole("region", { name: "Offered" });
    expect(block.textContent).toContain("No offering recorded for the coming terms.");
    expect(screen.queryByRole("region", { name: "Part of" })).toBeNull();
  });

  it("exactly one current programme → Tenant › Programme › Course", async () => {
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, partOf: PART_OF, offerings: [] } });
    openCourse();
    const nav = await screen.findByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href"))
    ).toEqual([`/${SLUG}/guide`, `/${SLUG}/guide/programme/dfi`]);
  });

  it("two programmes → today's track breadcrumb", async () => {
    const two = [
      ...PART_OF,
      { ...PART_OF[0], programme: { slug: "ipd", name: "MSc Integrated Product Design" }, role: "core" },
    ];
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, partOf: two, offerings: [] } });
    openCourse();
    const nav = await screen.findByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href"))
    ).toEqual([`/${SLUG}/guide`, `/${SLUG}/guide/track/DFI`]);
  });

  it("German strings", async () => {
    setLocale("de");
    h.fetchGuideCourse.mockResolvedValue({ v: "1", course: { ...COURSE, partOf: PART_OF, offerings: OFFERINGS } });
    openCourse();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByRole("heading", { level: 2, name: "Teil von" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Angeboten" })).toBeTruthy();
    expect(screen.getByText(/Bestätigt · Unterrichtssprache: Englisch/)).toBeTruthy();
    expect(screen.getByText(/· Geplant$/)).toBeTruthy();
  });
});
