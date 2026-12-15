// @vitest-environment jsdom
//
// IDE pilot spec S4.1: two rules on one category (IDE's two theme_spd
// minimums) render as two rows, with no duplicate React key.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CategoryCoverage } from "./coveragePanels.jsx";

afterEach(cleanup);

const row = (over) => ({
  category: "theme_spd",
  min: 10,
  max: null,
  avgEc: 5,
  medianEc: 5,
  planCount: 2,
  meetingMin: 1,
  pctMeetingMin: 50,
  overMax: null,
  ...over,
});

describe("CategoryCoverage — one row per rule", () => {
  it("renders both theme_spd rules without a duplicate-key warning, naming each rule's tracks", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <CategoryCoverage
        coverage={{
          planCount: 3,
          unmappedCategories: [],
          categories: [
            row({ label: "SPD theme (choose 2)", tracks: ["SPD"] }),
            row({ label: "SPD theme (choose 3)", min: 15, planCount: 1, tracks: ["SPD24"] }),
          ],
        }}
      />
    );
    expect(screen.getByText("SPD theme (choose 2)")).toBeTruthy();
    expect(screen.getByText("SPD theme (choose 3)")).toBeTruthy();
    expect(screen.getByText(/1 student\(s\) on SPD24/)).toBeTruthy();
    expect(err.mock.calls.some((c) => String(c[0]).includes("same key"))).toBe(false);
    err.mockRestore();
  });
});
