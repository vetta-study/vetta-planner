// @vitest-environment jsdom
//
// hideProfileFilter (docs/plans/2026-09-18-tudelft-smoothing.md, A5). 14 TU
// Delft students switched "My profile" off 27 times and 52 of 75 zero-result
// searches had it on; the tenant flag removes the toggle. The flag is a live
// binding on tenantFlags.js, so it is mocked with a getter and flipped per test.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ hide: false }));

vi.mock("../../lib/tenantFlags.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get _hideProfileFilter() {
      return h.hide;
    },
  };
});

import { FilterBar } from "./FilterBar.jsx";

function renderBar(props = {}) {
  render(
    <FilterBar
      search=""
      setSearch={() => {}}
      _isTUDelft={true}
      _isTUM={false}
      filterPPD={false}
      setFilterPPD={() => {}}
      filterME={false}
      setFilterME={() => {}}
      filterProfile={true}
      onFilterProfileToggle={() => {}}
      filterAerospace={false}
      setFilterAerospace={() => {}}
      filtersOpen={false}
      setFiltersOpen={() => {}}
      activeHiddenFilterCount={0}
      hasAnyActiveFilter={false}
      resetAllFilters={() => {}}
      fQ={0}
      setFQ={() => {}}
      categoryOptions={[]}
      fCat=""
      setFCat={() => {}}
      _columns={[]}
      fCol=""
      setFCol={() => {}}
      ecOptions={[0]}
      fEC={0}
      setFEC={() => {}}
      fAssess=""
      setFAssess={() => {}}
      planConstraints={null}
      markFilter={() => {}}
      {...props}
    />
  );
}

afterEach(() => {
  cleanup();
  h.hide = false;
});

describe("FilterBar — profile toggle behind hideProfileFilter", () => {
  it("renders the toggle for a non-TUM tenant by default", () => {
    renderBar();
    expect(screen.getByRole("button", { name: "My profile" })).toBeTruthy();
  });

  it("removes the toggle entirely when the tenant hides it", () => {
    h.hide = true;
    renderBar();
    expect(screen.queryByRole("button", { name: "My profile" })).toBeNull();
    expect(screen.queryByRole("button", { name: "All profiles" })).toBeNull();
  });
});
