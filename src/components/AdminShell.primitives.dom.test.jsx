// @vitest-environment jsdom
// Tests for the shared table/badge primitives added to AdminShell.jsx in the
// 2026-09-24 cleanup: TableHead (the six identical AdminCurriculum.jsx thead
// copies) and SubmissionStatusBadge (the AdminPlanDetail.jsx / AdminPlans.jsx
// copies). Kept separate from AdminShell.dom.test.jsx, which covers the shell
// nav/analytics behavior and mocks apiFetch — these primitives need neither.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SubmissionStatusBadge, TableHead } from "./AdminShell.jsx";

afterEach(cleanup);

describe("TableHead", () => {
  it("renders one <th> per column label, in order", () => {
    render(
      <table>
        <TableHead cols={["Column", "Elective", "Category", "Students"]} />
      </table>
    );
    const headers = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(headers).toEqual(["Column", "Elective", "Category", "Students"]);
  });

  it("renders nothing for an empty column list", () => {
    render(
      <table>
        <TableHead cols={[]} />
      </table>
    );
    expect(screen.queryAllByRole("columnheader")).toHaveLength(0);
  });
});

describe("SubmissionStatusBadge", () => {
  it.each(["pending", "approved", "rejected"])("renders the %s status as its own label", (status) => {
    render(<SubmissionStatusBadge status={status} />);
    expect(screen.getByText(status)).toBeTruthy();
  });

  it("falls back to the neutral variant for an unknown status", () => {
    render(<SubmissionStatusBadge status="withdrawn" />);
    expect(screen.getByText("withdrawn")).toBeTruthy();
  });
});
