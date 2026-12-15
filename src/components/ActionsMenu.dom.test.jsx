// @vitest-environment jsdom
//
// hidePlanB (docs/plans/2026-09-18-tudelft-smoothing.md, A5): one student in
// fifty opened Plan B. `canPlanB={false}` removes every Plan B entry point;
// leaving the prop out is byte-identical to before, and in TUM's split mode the
// plain "Actions ▾" trigger takes over so Export PDF stays reachable.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActionsMenu } from "./ActionsMenu.jsx";

function renderMenu(props = {}) {
  render(
    <ActionsMenu
      open={true}
      onToggle={() => {}}
      onPlanB={() => {}}
      planBLabel="Build Plan B"
      onExportPdf={() => {}}
      canExportPdf={true}
      isCorporate={false}
      hdrCtl={{}}
      menuItemStyle={{}}
      splitPrimary={false}
      {...props}
    />
  );
}

afterEach(cleanup);

describe("ActionsMenu — Plan B entry points", () => {
  it("shows Plan B by default (prop omitted)", () => {
    renderMenu();
    expect(screen.getByRole("menuitem", { name: "Build Plan B" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Export PDF" })).toBeTruthy();
  });

  it("hides the Plan B item but keeps Export PDF when canPlanB is false", () => {
    renderMenu({ canPlanB: false });
    expect(screen.queryByRole("menuitem", { name: "Build Plan B" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Export PDF" })).toBeTruthy();
  });

  it("falls back from the split Plan B trigger to the plain Actions trigger when Plan B is hidden", () => {
    renderMenu({ splitPrimary: true, canPlanB: false });
    expect(screen.queryByRole("button", { name: "Build Plan B" })).toBeNull();
    expect(screen.getByRole("button", { name: /Actions/ })).toBeTruthy();
    // Export PDF now lives in the ordinary menu, not the phone-only block.
    expect(screen.getByRole("menuitem", { name: "Export PDF" })).toBeTruthy();
  });

  it("keeps the split trigger when Plan B is allowed", () => {
    renderMenu({ splitPrimary: true });
    expect(screen.getByRole("button", { name: "Build Plan B" })).toBeTruthy();
  });
});
