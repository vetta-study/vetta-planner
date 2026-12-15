// @vitest-environment jsdom
//
// Programme and regulation pages (studyguide-next spec §8.2, §10 S2): the
// programme header, the current-regulation card, every regulation (retired
// marked), the tracks; the regulation's groups with role pills; the 404
// cards; the German strings ("Sie" form, §8.5).

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetchGuideProgramme: vi.fn(), fetchGuideRegulation: vi.fn() }));

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/studyguide/api.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGuideProgramme: h.fetchGuideProgramme,
  fetchGuideRegulation: h.fetchGuideRegulation,
}));
vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({ user: null }),
  useClerk: () => ({ signOut: vi.fn() }),
}));

import { HTTPError } from "../../lib/apiFetch.js";
import { resetLocaleToEnglish, setLocale } from "../../lib/i18n.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { GuideProgrammePage } from "./GuideProgrammePage.jsx";
import { GuideRegulationPage } from "./GuideRegulationPage.jsx";
import { ROWS, renderGuide, SLUG, TENANT } from "./guideTestUtils.jsx";

const PROGRAMME = {
  v: "1",
  programme: { slug: "spd", name: "MSc Strategic Product Design", i18n: null, degree: "MSc", ectsTotal: 120 },
  currentRegulation: "TER-2026-27",
  regulations: [
    {
      code: "TER-2026-27",
      intakes: { from: { academicYear: 2026, slot: 1, label: "2026-27" }, to: null },
      status: "active",
      sourceUrl: "https://www.tudelft.nl/ter-2026",
      verifiedAt: "2026-09-30",
    },
    {
      code: "TER-2026-27-SPD2024",
      intakes: {
        from: { academicYear: 2024, slot: 1, label: "2024-25" },
        to: { academicYear: 2025, slot: 4, label: "2025-26" },
      },
      status: "active",
      sourceUrl: null,
      verifiedAt: null,
    },
    {
      code: "TER-2023-24",
      intakes: {
        from: { academicYear: 2023, slot: 1, label: "2023-24" },
        to: { academicYear: 2023, slot: 4, label: "2023-24" },
      },
      status: "retired",
      sourceUrl: null,
      verifiedAt: null,
    },
  ],
  tracks: [{ code: "SPD", name: "MSc Strategic Product Design" }],
};

const REGULATION = {
  v: "1",
  programme: { slug: "spd", name: "MSc Strategic Product Design", i18n: null },
  regulation: {
    code: "TER-2026-27-SPD2024",
    intakes: PROGRAMME.regulations[1].intakes,
    status: "active",
    sourceUrl: "https://www.tudelft.nl/ter-2024",
    verifiedAt: "2026-09-30",
    totalEc: 120,
  },
  groups: [
    {
      key: "core",
      label: "Compulsory courses",
      minEc: null,
      maxEc: null,
      kind: "compulsory",
      courses: [{ ...ROWS[1], role: "core", groups: [] }],
    },
    {
      key: "theme_spd",
      label: "SPD theme courses (choose 3)",
      minEc: 15,
      maxEc: null,
      kind: "elective",
      courses: [
        { ...ROWS[0], role: "elective", groups: ["THEME"] },
        { ...ROWS[2], role: "profile", groups: [] },
      ],
    },
  ],
};

const openProgramme = (p = "spd") =>
  renderGuide(<GuideProgrammePage />, {
    path: `/${SLUG}/guide/programme/${p}`,
    pattern: "/:tenant/guide/programme/:programme",
  });

const openRegulation = (r = "TER-2026-27-SPD2024") =>
  renderGuide(<GuideRegulationPage />, {
    path: `/${SLUG}/guide/programme/spd/regulation/${r}`,
    pattern: "/:tenant/guide/programme/:programme/regulation/:regulation",
  });

beforeAll(() => {
  hydrateTenantConfig(TENANT);
});

beforeEach(() => {
  h.fetchGuideProgramme.mockReset();
  h.fetchGuideRegulation.mockReset();
});

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
});

describe("GuideProgrammePage", () => {
  it("shows the programme, its EC, the academic year and the current regulation card", async () => {
    h.fetchGuideProgramme.mockResolvedValue(PROGRAMME);
    openProgramme();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("MSc Strategic Product Design");
    expect(h.fetchGuideProgramme).toHaveBeenCalledWith(SLUG, "spd");
    expect(screen.getByText("120 EC in total")).toBeTruthy();
    expect(screen.getByText("Academic year 2026-27")).toBeTruthy();
    const card = screen.getByRole("region", { name: "Current regulation" });
    expect(within(card).getByText("TER-2026-27")).toBeTruthy();
    expect(within(card).getByText("For students starting in 2026-27 or later")).toBeTruthy();
    const official = within(card).getByRole("link", { name: /Official regulation/ });
    expect(official.getAttribute("href")).toBe("https://www.tudelft.nl/ter-2026");
    expect(official.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(card).getByText("Checked against the official regulation on 2026-09-30")).toBeTruthy();
  });

  it("lists every regulation with its intake window, retired ones marked, and the tracks", async () => {
    h.fetchGuideProgramme.mockResolvedValue(PROGRAMME);
    openProgramme();
    const all = await screen.findByRole("region", { name: "All regulations" });
    const rows = within(all).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[1].textContent).toContain("For students starting 2024-25 – 2025-26");
    expect(within(rows[2]).getByText("Retired")).toBeTruthy();
    expect(within(rows[0]).queryByText("Retired")).toBeNull();
    const href = within(rows[1]).getByRole("link").getAttribute("href");
    expect(href).toBe(`/${SLUG}/guide/programme/spd/regulation/TER-2026-27-SPD2024`);
    const tracks = screen.getByRole("region", { name: "Tracks" });
    expect(within(tracks).getByRole("link").getAttribute("href")).toBe(`/${SLUG}/guide/track/SPD`);
  });

  it("no current regulation → no card; no source → no link or checked line", async () => {
    h.fetchGuideProgramme.mockResolvedValue({ ...PROGRAMME, currentRegulation: null });
    openProgramme();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText("Current regulation")).toBeNull();
    expect(screen.queryByRole("link", { name: /Official regulation/ })).toBeNull();
  });

  it("an unknown programme (or the flag off) shows the not-found card", async () => {
    h.fetchGuideProgramme.mockRejectedValue(new HTTPError("nf", 404));
    openProgramme("nope");
    expect(await screen.findByText("Programme not found")).toBeTruthy();
  });

  it("speaks German (§8.5)", async () => {
    setLocale("de");
    h.fetchGuideProgramme.mockResolvedValue(PROGRAMME);
    openProgramme();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText("Aktuelle Ordnung")).toBeTruthy();
    expect(screen.getByText("Alle Ordnungen")).toBeTruthy();
    expect(screen.getAllByText("Für Studienbeginn ab 2026-27")).toHaveLength(2);
    expect(screen.getByText("Für Studienbeginn 2024-25 – 2025-26")).toBeTruthy();
    expect(screen.getByText("Mit der offiziellen Ordnung abgeglichen am 2026-09-30")).toBeTruthy();
    expect(screen.getByText(/Offizielle Ordnung/)).toBeTruthy();
    expect(screen.getByText("Außer Kraft")).toBeTruthy();
  });
});

describe("GuideRegulationPage", () => {
  it("shows the header, then every group expanded with its badge and a role pill per row", async () => {
    h.fetchGuideRegulation.mockResolvedValue(REGULATION);
    openRegulation();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("TER-2026-27-SPD2024");
    expect(h.fetchGuideRegulation).toHaveBeenCalledWith(SLUG, "spd", "TER-2026-27-SPD2024");
    expect(screen.getByText("For students starting 2024-25 – 2025-26")).toBeTruthy();
    expect(screen.getByText("120 EC in total")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Official regulation/ }).getAttribute("href")).toBe(
      "https://www.tudelft.nl/ter-2024"
    );
    expect(screen.getByRole("heading", { level: 2, name: "Compulsory courses" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "SPD theme courses (choose 3)" })).toBeTruthy();
    expect(screen.getAllByText(/^min \d+ EC$/).map((el) => el.textContent)).toEqual(["min 15 EC"]);
    const pills = (code) => {
      const row = screen.getByText(code).closest("li");
      return within(row).getByText(/^(Compulsory|Elective|Profile module)$/).textContent;
    };
    expect(pills("IDEM101")).toBe("Compulsory");
    expect(pills("IDEM305")).toBe("Elective");
    expect(pills("IDEM210")).toBe("Profile module");
    expect(screen.queryByText(/Counts toward/)).toBeNull();
  });

  it("the breadcrumb leads back to the programme", async () => {
    h.fetchGuideRegulation.mockResolvedValue(REGULATION);
    openRegulation();
    const nav = await screen.findByRole("navigation", { name: "Breadcrumb" });
    const hrefs = within(nav)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual([`/${SLUG}/guide`, `/${SLUG}/guide/programme/spd`]);
  });

  it("an unknown regulation shows the not-found card", async () => {
    h.fetchGuideRegulation.mockRejectedValue(new HTTPError("nf", 404));
    openRegulation("TER-1999");
    expect(await screen.findByText("Regulation not found")).toBeTruthy();
  });

  it("role pills in German", async () => {
    setLocale("de");
    h.fetchGuideRegulation.mockResolvedValue(REGULATION);
    openRegulation();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText("Profilmodul")).toBeTruthy();
  });
});
