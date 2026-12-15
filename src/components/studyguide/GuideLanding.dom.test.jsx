// @vitest-environment jsdom
//
// Landing (06-spec §4.2; studyguide-next spec §8.2 S2): with `programmes` in
// the index (studyguideProgrammes on) a "Programmes" list sits above the
// tracks, one row per programme (name · degree · EC) linking to its page;
// without the key the landing is exactly today's.

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

import { resetLocaleToEnglish, setLocale } from "../../lib/i18n.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { GuideLanding } from "./GuideLanding.jsx";
import { ROWS, renderGuide, TENANT } from "./guideTestUtils.jsx";

const PROGRAMMES = [
  { slug: "dfi", name: "MSc Design for Interaction", degree: "MSc", ectsTotal: 120 },
  { slug: "ipd", name: "MSc Integrated Product Design", degree: null, ectsTotal: null },
];

const index = (data) => ({ status: "ready", data, retry: vi.fn() });

beforeAll(() => {
  hydrateTenantConfig({
    slug: "tudelft-ide",
    name: "TU Delft IDE",
    featureFlags: { studyguide: true },
    displayConfig: { studyguide: { academicYear: "2026-27" } },
    rulesConfig: { minTotalEC: 120 },
  });
});

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
});

describe("GuideLanding", () => {
  it("without programmes in the index: no Programmes section, the tracks as before", () => {
    renderGuide(<GuideLanding />, { ctx: { index: index({ courses: ROWS }) } });
    expect(screen.queryByRole("region", { name: "Programmes" })).toBeNull();
    expect(screen.getByRole("region", { name: "Tracks" })).toBeTruthy();
  });

  it("lists the programmes above the tracks, each linking to its page", () => {
    const { container } = renderGuide(<GuideLanding />, {
      ctx: { index: index({ courses: ROWS, programmes: PROGRAMMES }) },
    });
    const section = screen.getByRole("region", { name: "Programmes" });
    const rows = within(section).getAllByRole("link");
    expect(rows.map((a) => a.getAttribute("href"))).toEqual([
      "/tudelft-ide/guide/programme/dfi",
      "/tudelft-ide/guide/programme/ipd",
    ]);
    expect(rows[0].textContent).toContain("MSc · 120 EC");
    expect(rows[1].textContent).not.toContain("EC");
    const headings = [...container.querySelectorAll("h2")].map((el) => el.textContent);
    expect(headings.indexOf("Programmes")).toBeLessThan(headings.indexOf("Tracks"));
  });

  // Review #218: with S2 on, an old track URL in legacyTrackRedirects only
  // leads to its programme page, which the Programmes list already links.
  it("with programmes, a track whose old URL redirects is not listed again under Tracks", () => {
    const tenant = {
      ...TENANT,
      displayConfig: {
        ...TENANT.displayConfig,
        studyguide: { academicYear: "2026-27", legacyTrackRedirects: { DFI: "programme/dfi" } },
      },
    };
    renderGuide(<GuideLanding />, { ctx: { tenant, index: index({ courses: ROWS, programmes: PROGRAMMES }) } });
    const links = within(screen.getByRole("region", { name: "Tracks" })).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/tudelft-ide/guide/track/IPD"]);
    cleanup();
    // without programmes (S2 off) the redirect map is not in force: every track stays
    renderGuide(<GuideLanding />, { ctx: { tenant, index: index({ courses: ROWS }) } });
    expect(within(screen.getByRole("region", { name: "Tracks" })).getAllByRole("link")).toHaveLength(2);
  });

  it("an empty programme list renders no section", () => {
    renderGuide(<GuideLanding />, { ctx: { index: index({ courses: ROWS, programmes: [] }) } });
    expect(screen.queryByRole("region", { name: "Programmes" })).toBeNull();
  });

  it("German heading", () => {
    setLocale("de");
    renderGuide(<GuideLanding />, { ctx: { index: index({ courses: ROWS, programmes: PROGRAMMES }) } });
    expect(screen.getByRole("heading", { level: 2, name: "Studiengänge" })).toBeTruthy();
  });
});
