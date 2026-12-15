// @vitest-environment jsdom
//
// Advisory prerequisites (docs/plans/2026-09-18-tudelft-smoothing.md, A3).
// Where a tenant does not enforce prerequisites (TUM, and TU Delft since
// 2026-09-18) the compact card lines describe recommended prior knowledge in
// amber instead of a broken rule in red. Enforced tenants keep the old strings,
// which is why both branches are pinned here.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { P } from "../lib/theme.js";

const h = vi.hoisted(() => ({ enforced: true }));

vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _prereqsEnforced() {
      return h.enforced;
    },
  };
});

import { PrereqIssues } from "./PrereqIssues.jsx";

const ordering = { code: "AE4206", name: "Turbomachinery", unmet: [{ req: "AE4140", reason: "ordering" }] };
const missing = { code: "AE4206", name: "Turbomachinery", unmet: [{ req: "AE4140", reason: "missing" }] };
const catalogue = [{ code: "AE4140", name: "Gas Dynamics" }];

afterEach(() => {
  cleanup();
  h.enforced = true;
});

describe("PrereqIssues — enforced tenant (unchanged)", () => {
  it("keeps the rule wording and the red compact accent", () => {
    render(<PrereqIssues items={[ordering]} catalogue={catalogue} variant="compact" />);
    const line = screen.getByText("↳ needs AE4140 Gas Dynamics, must be scheduled before AE4206");
    expect(line.style.color).toBe(hex(P.red));
  });
});

describe("PrereqIssues — advisory tenant", () => {
  it("describes an ordering issue as recommended prior knowledge, in amber", () => {
    h.enforced = false;
    render(<PrereqIssues items={[ordering]} catalogue={catalogue} variant="compact" />);
    const line = screen.getByText("↳ recommended before AE4206: AE4140 Gas Dynamics");
    expect(line.style.color).toBe(hex(P.warn));
    expect(screen.queryByText(/must be scheduled/)).toBeNull();
  });

  it("describes a missing prerequisite as recommended prior knowledge", () => {
    h.enforced = false;
    render(<PrereqIssues items={[missing]} catalogue={catalogue} variant="full" />);
    expect(screen.getByText("↳ recommended prior knowledge: AE4140 Gas Dynamics")).toBeTruthy();
    expect(screen.queryByText(/not in your plan/)).toBeNull();
  });
});

// jsdom serialises inline colours to rgb(); normalise a theme hex for comparison.
function hex(c) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  if (!m) return c;
  return `rgb(${Number.parseInt(m[1], 16)}, ${Number.parseInt(m[2], 16)}, ${Number.parseInt(m[3], 16)})`;
}
