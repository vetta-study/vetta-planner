// Shared fixtures for the study-guide DOM tests (not shipped: only *.test.*
// files import it). An IDE-like tenant, a small index, and a renderer that
// provides GuideContext inside a MemoryRouter at a real guide URL.

import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { vi } from "vitest";
import { GuideContext } from "./GuideParts.jsx";

export const SLUG = "tudelft-ide";

export const TENANT = {
  slug: SLUG,
  name: "TU Delft IDE",
  featureFlags: { studyguide: true, softTheme: true },
  displayConfig: {
    termScheme: { count: 4, label: "Q", labels: ["Q1", "Q2", "Q3", "Q4"] },
    categoryLabels: { theme_dfi: "DfI theme" },
    studyguide: { academicYear: "2026-27" },
  },
  rulesConfig: { minTotalEC: 120 },
  tracks: [
    { code: "DFI", name: "MSc Design for Interaction" },
    { code: "IPD", name: "MSc Integrated Product Design" },
  ],
};

export const ROWS = [
  {
    code: "IDEM305",
    name: "Designing Responsible AI",
    ec: 5,
    runsIn: [1],
    type: "elective",
    category: "theme_dfi",
    tracks: ["DFI"],
    languages: ["en"],
    assessmentTypes: ["project"],
    lecturers: ["Dr. S. Colombo"],
    // Until fields.js indexes `lecturers` (S-25, shared search), the name is
    // also in the summary so the engine finds the row.
    desc: "Ethics of machine learning in design practice, with Colombo.",
    tags: [],
  },
  {
    code: "IDEM101",
    name: "Interaction Design Studio",
    ec: 10,
    runsIn: [1, 2],
    type: "core",
    tracks: ["DFI", "IPD"],
    languages: ["en"],
    assessmentTypes: ["project"],
    desc: "Studio course on prototyping interactive products.",
    tags: [],
  },
  {
    code: "IDEM210",
    name: "Product Dynamics",
    ec: 5,
    runsIn: [3],
    type: "elective",
    tracks: ["IPD"],
    languages: ["nl"],
    assessmentTypes: ["written_exam"],
    desc: "Mechanics of consumer products.",
    tags: [],
  },
];

/** Prints the current router location, for navigation assertions. */
function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}

export function makeShortlist(codes = []) {
  return { codes, persisted: true, toggle: vi.fn(), remove: vi.fn() };
}

function readyIndex(rows = ROWS) {
  return { status: "ready", data: { courses: rows }, retry: vi.fn() };
}

/**
 * Renders `element` at `path` under a route pattern (default: the guide
 * splat), with GuideContext filled from TENANT / ROWS unless overridden.
 */
export function renderGuide(element, { path = `/${SLUG}/guide`, pattern = "/:tenant/guide/*", ctx = {} } = {}) {
  window.history.pushState({}, "", path);
  const value = {
    slug: SLUG,
    tenant: TENANT,
    index: readyIndex(),
    shortlist: makeShortlist(),
    showToast: vi.fn(),
    ...ctx,
  };
  const utils = render(
    <MemoryRouter initialEntries={[path]}>
      <GuideContext.Provider value={value}>
        <Routes>
          <Route path={pattern} element={element} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </GuideContext.Provider>
    </MemoryRouter>
  );
  return { ...utils, ctx: value };
}
