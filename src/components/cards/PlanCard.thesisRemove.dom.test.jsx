// @vitest-environment jsdom
//
// IDE pilot spec S6 (docs/plans/2026-09-23-ide-tenant.md): a graduation
// project added from another programme (compulsory:false) shows a remove
// control; a compulsory one — every thesis on every tenant today — does not.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanCard } from "./PlanCard.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

afterEach(cleanup);

const THESIS = {
  code: "IDEM2001",
  name: "Graduation Project IPD",
  ec: 30,
  category: "thesis",
  quarters: [1, 2, 3, 4],
  span: 2,
  tags: [],
  type: "core",
  tracks: ["IPD"],
};

function renderThesis(entryExtra) {
  const onRemove = vi.fn();
  render(
    <PlanCard
      entry={{ course: THESIS, assignedQ: 7, displayType: "core", ...entryExtra }}
      conflicts={[]}
      onRemove={onRemove}
      onChangeQ={() => {}}
    />
  );
  return onRemove;
}

describe("PlanCard — thesis removal", () => {
  it("a compulsory thesis has no remove button, and Delete does nothing", () => {
    const onRemove = renderThesis({ compulsory: true });
    expect(screen.queryByLabelText("Remove course")).toBeNull();
    fireEvent.keyDown(document.getElementById("plan-card-IDEM2001"), { key: "Delete" });
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("zero change: a thesis entry with no compulsory field stays locked", () => {
    renderThesis({});
    expect(screen.queryByLabelText("Remove course")).toBeNull();
  });

  it("a non-compulsory thesis (added from another programme) can be removed", () => {
    const onRemove = renderThesis({ compulsory: false, displayType: "elective" });
    fireEvent.click(screen.getByLabelText("Remove course"));
    expect(onRemove).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.getElementById("plan-card-IDEM2001"), { key: "Delete" });
    expect(onRemove).toHaveBeenCalledTimes(2);
  });
});
