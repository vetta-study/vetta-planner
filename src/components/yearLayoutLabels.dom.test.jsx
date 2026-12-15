// @vitest-environment jsdom
// IDE pilot spec S3.4 (docs/plans/2026-09-23-ide-tenant.md), round-2 rule I2:
// a PERIOD shown without a year tab around it reads "Y{y} Q{q}"; a calendar
// SLOT (Browse and AI-card chips) keeps "Q{n}". Real tenantFlags hydrated with
// an inline IDE-shaped fixture; the TU Delft case pins zero change.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { CustomCourseDialog } from "./browse/CustomCourseDialog.jsx";
import { BrowseCard } from "./cards/BrowseCard.jsx";
import { QuarterEcStrip } from "./QuarterEcStrip.jsx";

vi.mock("../lib/track.js", () => ({ trackEvent: vi.fn() }));

const IDE_TENANT = {
  slug: "ide-fixture",
  rulesConfig: {
    quarterLabel: "Q",
    planStructure: { modes: ["fullTime"], baseCount: 8, customMin: 8, customMax: 8, periodsPerYear: 4 },
  },
  featureFlags: { multiSemester: true },
  displayConfig: { termScheme: { count: 4, labels: ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"] } },
};
const TUDELFT = { slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} };

const COURSE = {
  code: "IDEM1",
  name: "Elective",
  ec: 5,
  quarters: [1, 2],
  category: "elective",
  tags: [],
  type: "elective",
};
const band = { ok: true, warn: false, heavy: false, overCap: false };

afterEach(cleanup);

describe("BrowseCard under the year layout", () => {
  it("confirms the real period with its year, while the chips stay slots", () => {
    hydrateTenantConfig(IDE_TENANT);
    const onAdd = vi.fn(() => ({ period: 5, undo: vi.fn() }));
    render(<BrowseCard course={COURSE} inPlan={false} onAdd={onAdd} catalogue={[COURSE]} periodCount={8} offset={0} />);
    expect(screen.getByRole("button", { name: "Will be added to Q1" })).toBeTruthy();
    fireEvent.click(screen.getByText("+ Add"));
    expect(screen.getByText(/Added → Y2 Q1 ✓/)).toBeTruthy();
  });

  it("zero change: TU Delft still confirms Q{n}", () => {
    hydrateTenantConfig(TUDELFT);
    const onAdd = vi.fn(() => ({ period: 2, undo: vi.fn() }));
    render(<BrowseCard course={COURSE} inPlan={false} onAdd={onAdd} catalogue={[COURSE]} periodCount={4} offset={0} />);
    fireEvent.click(screen.getByText("+ Add"));
    expect(screen.getByText(/Added → Q2 ✓/)).toBeTruthy();
  });
});

describe("QuarterEcStrip under the year layout", () => {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((q) => ({ q, ec: 0, band }));

  it("names every period with its year", () => {
    hydrateTenantConfig(IDE_TENANT);
    render(<QuarterEcStrip rows={rows} n={8} offset={0} />);
    expect(screen.getByText("Y1 Q1")).toBeTruthy();
    expect(screen.getByText("Y2 Q4")).toBeTruthy();
  });

  it("zero change: TU Delft keeps its term labels", () => {
    hydrateTenantConfig(TUDELFT);
    render(<QuarterEcStrip rows={rows.slice(0, 4)} n={4} offset={0} />);
    expect(screen.getByText("Sep-Nov")).toBeTruthy();
    expect(screen.queryByText("Y1 Q1")).toBeNull();
  });
});

describe("CustomCourseDialog under the year layout", () => {
  it("offers every period by year and quarter", () => {
    hydrateTenantConfig(IDE_TENANT);
    render(<CustomCourseDialog open onClose={() => {}} onAdd={() => {}} plan={[]} periodCount={8} offset={0} />);
    const options = Array.from(screen.getByLabelText("Starts in").querySelectorAll("option")).map((o) => o.textContent);
    expect(options).toEqual(["Y1 Q1", "Y1 Q2", "Y1 Q3", "Y1 Q4", "Y2 Q1", "Y2 Q2", "Y2 Q3", "Y2 Q4"]);
  });

  it("zero change: TU Delft keeps its term labels", () => {
    hydrateTenantConfig(TUDELFT);
    render(<CustomCourseDialog open onClose={() => {}} onAdd={() => {}} plan={[]} periodCount={4} offset={0} />);
    const options = Array.from(screen.getByLabelText("Starts in").querySelectorAll("option")).map((o) => o.textContent);
    expect(options).toEqual(["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"]);
  });
});
