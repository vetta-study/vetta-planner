// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { de } from "../i18n/de.js";
import { resetLocaleToEnglish, setLocale } from "../lib/i18n.js";
import { hydrateTenantConfig } from "../lib/tenantFlags.js";
import { IntakeBadge } from "./IntakeBadge.jsx";

// DOM tests for the permanent start-term badge. Idiom follows
// src/components/IntakePicker.dom.test.jsx: jsdom pragma, explicit vitest
// imports, manual cleanup, no jest-dom matchers.
//
// No network: src/hooks/useIntake.js owns the fetch and the POST, and the
// parent owns whether the change dialog is open.

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
});

describe("IntakeBadge", () => {
  it("renders nothing when the tenant flag is off", () => {
    const { container } = render(<IntakeBadge enabled={false} intake="spring" onChange={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  // The whole point. The Plan B overlay's old note rendered only for February
  // students, which hid it from the students most likely to have answered
  // wrong: the February ones who clicked September by reflex.
  it.each([
    ["autumn", "September"],
    ["spring", "February"],
  ])("shows the month for a %s student", (intake, month) => {
    render(<IntakeBadge enabled={true} intake={intake} onChange={() => {}} />);
    expect(screen.getByText("You started")).toBeTruthy();
    expect(screen.getByText(month)).toBeTruthy();
  });

  // A missing or unrecognised value means the server never said "spring", and
  // autumn is offset 0 — today's arithmetic for everyone.
  it.each([[undefined], [null], [""], ["winter"]])("falls back to September for %s", (intake) => {
    render(<IntakeBadge enabled={true} intake={intake} onChange={() => {}} />);
    expect(screen.getByText("September")).toBeTruthy();
  });

  it("asks the parent to open the change dialog", () => {
    const onChange = vi.fn();
    render(<IntakeBadge enabled={true} intake="autumn" onChange={onChange} />);
    fireEvent.click(screen.getByText("Change"));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  // The Plan B overlay renders the badge without onChange, because it sits
  // above the dialog that button would open.
  it("renders as a plain label when no onChange is given", () => {
    render(<IntakeBadge enabled={true} intake="spring" />);
    expect(screen.getByText("February")).toBeTruthy();
    expect(screen.queryByText("Change")).toBeNull();
  });

  // "Change" sits in the same toolbar as "Change structure"; without a distinct
  // accessible name a screen-reader user hears two identical buttons.
  it("gives the Change button a name that says what it changes", () => {
    render(<IntakeBadge enabled={true} intake="autumn" onChange={() => {}} />);
    expect(screen.getByLabelText("Change your start term")).toBeTruthy();
  });

  it("renders the German strings when the locale is de", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: { bilingualDe: true }, displayConfig: {} });
    setLocale("de");
    render(<IntakeBadge enabled={true} intake="spring" onChange={() => {}} />);
    expect(screen.getByText(de["You started"])).toBeTruthy();
    expect(screen.getByText(de.February)).toBeTruthy();
    expect(screen.getByText(de.Change)).toBeTruthy();
  });

  // Phone width (390px): the badge sits beside the year tabs and the "Change
  // structure" button in one wrapping flex row, so it must not stretch.
  it("does not grow inside the wrapping toolbar row", () => {
    render(<IntakeBadge enabled={true} intake="autumn" onChange={() => {}} />);
    const badge = screen.getByText("You started").parentElement;
    expect(badge.style.flex).toBe("0 0 auto");
    expect(badge.style.display).toBe("inline-flex");
  });
});
