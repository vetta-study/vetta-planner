// @vitest-environment jsdom
// The requirements panel used to print the plannable total ("Total EC: 48.0 EC
// (min: 60)") directly above a stats tile reading "108.0 / 120 TOTAL EC" — two
// different numbers under nearly the same label, on the same screen. Every
// total-EC row now counts the whole degree via _fixedExtraEC, which is 60 on
// TU Delft (a Year 2 nobody plans) and 0 everywhere else.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ extra: 0 }));

vi.mock("../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _fixedExtraEC() {
      return h.extra;
    },
  };
});

import { PlanChecklist } from "./PlanChecklist.jsx";

afterEach(() => {
  h.extra = 0;
  cleanup();
});

function withFinding(finding) {
  return { findings: [finding] };
}

describe("PlanChecklist — total EC counts the whole degree", () => {
  it("TU Delft: the too-low row adds the fixed Year 2 to both sides", () => {
    h.extra = 60;
    render(
      <PlanChecklist
        liveValidation={withFinding({
          type: "total_ec_low",
          severity: "error",
          blocking: true,
          data: { total: 48, required: 60 },
        })}
      />
    );
    expect(screen.getByText("Total EC: 108.0 EC (min: 120)")).toBeTruthy();
    expect(screen.queryByText("Total EC: 48.0 EC (min: 60)")).toBeNull();
  });

  it("a tenant with no fixed years is untouched", () => {
    render(
      <PlanChecklist
        liveValidation={withFinding({
          type: "total_ec_low",
          severity: "error",
          blocking: true,
          data: { total: 90, required: 120 },
        })}
      />
    );
    expect(screen.getByText("Total EC: 90.0 EC (min: 120)")).toBeTruthy();
  });

  it("TU Delft: the too-high row shifts its maximum too", () => {
    h.extra = 60;
    render(
      <PlanChecklist
        liveValidation={withFinding({
          type: "total_ec_high",
          severity: "error",
          blocking: true,
          data: { total: 70, max: 65 },
        })}
      />
    );
    expect(screen.getByText("Total EC: 130.0 EC (max: 125)")).toBeTruthy();
  });

  it("TU Delft: the plain in-range total shifts as well", () => {
    h.extra = 60;
    render(
      <PlanChecklist
        liveValidation={withFinding({
          type: "ec_summary",
          severity: "info",
          blocking: false,
          data: { total: 60, quarters: [], categories: [] },
        })}
      />
    );
    expect(screen.getByText("Total EC: 120.0 EC")).toBeTruthy();
  });

  it("a missing bound still renders ? rather than a number", () => {
    h.extra = 60;
    render(
      <PlanChecklist
        liveValidation={withFinding({
          type: "total_ec_low",
          severity: "error",
          blocking: true,
          data: { total: 48 },
        })}
      />
    );
    expect(screen.getByText("Total EC: 108.0 EC (min: ?)")).toBeTruthy();
  });
});
