// @vitest-environment jsdom
// Tests for useTableSort — shared sort-column/sort-order toggle for admin
// tables. Matches the click-to-toggle semantics in AdminUsers.jsx,
// AdminPlans.jsx and adminCoursesCatalog/CatalogueTab.jsx: clicking the active
// column flips its order; clicking a different column switches to it and
// resets to the specified resetOrder (default: ascending).

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useTableSort } from "./useTableSort.js";

afterEach(() => {
  cleanup();
});

function Harness({ defaultCol, defaultOrder, resetOrder }) {
  const { sortCol, sortOrder, toggle } = useTableSort(defaultCol, defaultOrder, resetOrder);
  return (
    <div>
      <div data-testid="col">{sortCol}</div>
      <div data-testid="order">{sortOrder}</div>
      <button type="button" onClick={() => toggle("email")}>
        sortEmail
      </button>
      <button type="button" onClick={() => toggle("name")}>
        sortName
      </button>
    </div>
  );
}

describe("useTableSort", () => {
  it("starts at the given default column and order", () => {
    render(<Harness defaultCol="email" defaultOrder="asc" />);
    expect(screen.getByTestId("col").textContent).toBe("email");
    expect(screen.getByTestId("order").textContent).toBe("asc");
  });

  it("defaults order to asc when none is given", () => {
    render(<Harness defaultCol="code" />);
    expect(screen.getByTestId("order").textContent).toBe("asc");
  });

  it("flips order on repeated clicks of the active column", () => {
    render(<Harness defaultCol="email" defaultOrder="asc" />);
    fireEvent.click(screen.getByText("sortEmail"));
    expect(screen.getByTestId("col").textContent).toBe("email");
    expect(screen.getByTestId("order").textContent).toBe("desc");
    fireEvent.click(screen.getByText("sortEmail"));
    expect(screen.getByTestId("order").textContent).toBe("asc");
  });

  it("switches to a new column and resets to asc, even from a desc default", () => {
    render(<Harness defaultCol="submittedAt" defaultOrder="desc" />);
    expect(screen.getByTestId("order").textContent).toBe("desc");
    fireEvent.click(screen.getByText("sortName"));
    expect(screen.getByTestId("col").textContent).toBe("name");
    expect(screen.getByTestId("order").textContent).toBe("asc");
  });

  it("switches to a new column and resets to the specified resetOrder", () => {
    render(<Harness defaultCol="submittedAt" defaultOrder="desc" resetOrder="desc" />);
    expect(screen.getByTestId("order").textContent).toBe("desc");
    fireEvent.click(screen.getByText("sortName"));
    expect(screen.getByTestId("col").textContent).toBe("name");
    expect(screen.getByTestId("order").textContent).toBe("desc");
  });
});
