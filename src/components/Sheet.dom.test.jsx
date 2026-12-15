// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "./Sheet.jsx";

afterEach(cleanup);

function renderSheet() {
  const onClose = vi.fn();
  render(
    <Sheet title="Details" onClose={onClose}>
      <button type="button">One</button>
      <button type="button">Two</button>
    </Sheet>
  );
  return onClose;
}

describe("Sheet", () => {
  it("is a labelled modal dialog that takes focus on open", () => {
    renderSheet();
    const dialog = screen.getByRole("dialog", { name: "Details" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(dialog);
  });

  it("Escape closes it", () => {
    const onClose = renderSheet();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a backdrop click closes it; a click inside does not", () => {
    const onClose = renderSheet();
    fireEvent.click(screen.getByRole("button", { name: "One" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("dialog").parentElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Tab and Shift+Tab cycle inside the sheet", () => {
    renderSheet();
    const close = screen.getByRole("button", { name: "Close" });
    const last = screen.getByRole("button", { name: "Two" });
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

// Promoted to a shared primitive for the study guide (06-spec §4.2): a
// sticky footer row for the sheet's actions.
describe("Sheet footer", () => {
  it("renders the footer inside the dialog after the body", () => {
    render(
      <Sheet title="Filter" onClose={() => {}} footer={<button type="button">Show 3 courses</button>}>
        <p>body</p>
      </Sheet>
    );
    const dialog = screen.getByRole("dialog");
    const button = screen.getByRole("button", { name: "Show 3 courses" });
    expect(dialog.contains(button)).toBe(true);
    expect(dialog.textContent.indexOf("body")).toBeLessThan(dialog.textContent.indexOf("Show 3 courses"));
  });

  it("renders no footer row when none is passed", () => {
    render(
      <Sheet title="Plain" onClose={() => {}}>
        <p>only body</p>
      </Sheet>
    );
    expect(screen.queryByRole("button", { name: /Show/ })).toBeNull();
  });
});
