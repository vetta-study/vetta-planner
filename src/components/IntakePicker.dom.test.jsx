// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { de } from "../i18n/de.js";
import { resetLocaleToEnglish, setLocale } from "../lib/i18n.js";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { IntakePicker } from "./IntakePicker.jsx";

// DOM tests for the first-run intake picker. Idiom: jsdom pragma, explicit vitest imports,
// manual cleanup, no jest-dom matchers (toBeTruthy/toBeNull only).
//
// The component touches no network at all — the hook owns that — so there is
// nothing to stub here.

const SEPTEMBER = "September intake";
const FEBRUARY = "February intake";

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
});

describe("IntakePicker", () => {
  it("does not render when the tenant flag is off", () => {
    const { container } = render(<IntakePicker enabled={false} intakeSetAt={null} onChoose={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it("does not render when the student has already answered", () => {
    const { container } = render(
      <IntakePicker enabled={true} intakeSetAt="2026-09-08T00:00:00.000Z" onChoose={() => {}} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders both options when the flag is on and intakeSetAt is null", () => {
    render(<IntakePicker enabled={true} intakeSetAt={null} onChoose={() => {}} />);
    expect(screen.getByText(SEPTEMBER)).toBeTruthy();
    expect(screen.getByText(FEBRUARY)).toBeTruthy();
    expect(screen.getByText("When did you start this programme?")).toBeTruthy();
  });

  it("reports the chosen value once and closes", () => {
    const onChoose = vi.fn();
    const { rerender, container } = render(<IntakePicker enabled={true} intakeSetAt={null} onChoose={onChoose} />);
    fireEvent.click(screen.getByText(FEBRUARY));
    expect(onChoose).toHaveBeenCalledTimes(1);
    expect(onChoose).toHaveBeenCalledWith("spring");
    // The parent records the answer; the picker then renders nothing at all.
    rerender(<IntakePicker enabled={true} intakeSetAt="2026-09-08T00:00:00.000Z" onChoose={onChoose} />);
    expect(container.firstChild).toBeNull();
  });

  it("reports autumn for the September option", () => {
    const onChoose = vi.fn();
    render(<IntakePicker enabled={true} intakeSetAt={null} onChoose={onChoose} />);
    fireEvent.click(screen.getByText(SEPTEMBER));
    expect(onChoose).toHaveBeenCalledWith("autumn");
  });

  it("renders inside a 390px viewport without horizontal overflow", () => {
    // Phone width. The dialog is max-width 480 but width:100% inside a padded
    // fixed overlay, and the two options wrap rather than shrink, so nothing
    // can push past the viewport.
    render(<IntakePicker enabled={true} intakeSetAt={null} onChoose={() => {}} />);
    const dialog = screen.getByText("When did you start this programme?").closest("section");
    expect(dialog.style.width).toBe("100%");
    expect(dialog.style.maxWidth).toBe("480px");
    const row = screen.getByText(SEPTEMBER).parentElement;
    expect(row.style.flexWrap).toBe("wrap");
  });

  it("renders the German strings when the locale is de", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { bilingualDe: true }, displayConfig: {} });
    setLocale("de");
    render(<IntakePicker enabled={true} intakeSetAt={null} onChoose={() => {}} />);
    expect(screen.getByText(de[SEPTEMBER])).toBeTruthy();
    expect(screen.getByText(de[FEBRUARY])).toBeTruthy();
    expect(screen.getByText(de["When did you start this programme?"])).toBeTruthy();
  });
});

// The same dialog, reopened from the planner badge to CHANGE an answer that is
// already recorded. Everything below is the second job the component picked up
// on 2026-09-08, when intake stopped being set-once.
describe("IntakePicker — reopened to change an existing answer", () => {
  it("renders despite intakeSetAt when the parent forces it open", () => {
    render(<IntakePicker enabled={true} intakeSetAt="2026-09-01T00:00:00.000Z" open={true} onChoose={() => {}} />);
    expect(screen.getByText(SEPTEMBER)).toBeTruthy();
    expect(screen.getByText(FEBRUARY)).toBeTruthy();
  });

  // The tenant flag stays the kill switch even for the change flow — otherwise
  // `open` would be a way around it.
  it("still renders nothing when the tenant flag is off", () => {
    const { container } = render(
      <IntakePicker enabled={false} intakeSetAt="2026-09-01T00:00:00.000Z" open={true} onChoose={() => {}} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("marks the current answer without disabling it", () => {
    const onChoose = vi.fn();
    render(
      <IntakePicker
        enabled={true}
        intakeSetAt="2026-09-01T00:00:00.000Z"
        open={true}
        current="spring"
        onChoose={onChoose}
      />
    );
    const feb = screen.getByText(FEBRUARY);
    const sep = screen.getByText(SEPTEMBER);
    expect(feb.getAttribute("aria-pressed")).toBe("true");
    expect(sep.getAttribute("aria-pressed")).toBe("false");
    // Re-confirming the answer you already have must stay clickable: the server
    // treats it as a no-op, and a lit option that cannot be clicked reads as a
    // broken dialog.
    expect(feb.disabled).toBeFalsy();
    fireEvent.click(feb);
    expect(onChoose).toHaveBeenCalledWith("spring");
  });

  it("warns that courses will move, which the first-run copy must not", () => {
    const changing =
      "This sets which term your first column is. Courses that your new start term makes impossible will be moved.";
    render(<IntakePicker enabled={true} intakeSetAt="2026-09-01T00:00:00.000Z" open={true} onChoose={() => {}} />);
    expect(screen.getByText(changing)).toBeTruthy();
    cleanup();
    render(<IntakePicker enabled={true} intakeSetAt={null} onChoose={() => {}} />);
    expect(screen.queryByText(changing)).toBeNull();
    expect(screen.getByText("This sets which term your first column is. You can change it later.")).toBeTruthy();
  });

  // The first run is deliberately inescapable; a change the student opened by
  // mistake must not be.
  it("offers Cancel only when the parent passes onCancel", () => {
    const onCancel = vi.fn();
    render(
      <IntakePicker
        enabled={true}
        intakeSetAt="2026-09-01T00:00:00.000Z"
        open={true}
        onChoose={() => {}}
        onCancel={onCancel}
      />
    );
    fireEvent.click(screen.getByText("Cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    cleanup();
    render(<IntakePicker enabled={true} intakeSetAt={null} onChoose={() => {}} />);
    expect(screen.queryByText("Cancel")).toBeNull();
  });

  it("renders the German change-mode strings when the locale is de", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { bilingualDe: true }, displayConfig: {} });
    setLocale("de");
    const changing =
      "This sets which term your first column is. Courses that your new start term makes impossible will be moved.";
    render(
      <IntakePicker
        enabled={true}
        intakeSetAt="2026-09-01T00:00:00.000Z"
        open={true}
        onChoose={() => {}}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText(de[changing])).toBeTruthy();
    expect(screen.getByText(de.Cancel)).toBeTruthy();
  });
});
