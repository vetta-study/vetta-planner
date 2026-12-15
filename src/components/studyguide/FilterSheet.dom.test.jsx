// @vitest-environment jsdom
//
// The phone filter sheet (06-spec §4.2, AC-35): it traps focus, Escape closes
// it, focus returns to "Filter", and its footer shows [Reset] · [Show n courses].

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { GuideResults } from "./GuideResults.jsx";
import { renderGuide, SLUG, TENANT } from "./guideTestUtils.jsx";

beforeAll(() => {
  hydrateTenantConfig(TENANT);
});

afterEach(cleanup);

function openSheet(search = "") {
  renderGuide(<GuideResults />, { path: `/${SLUG}/guide/courses${search}` });
  const trigger = screen.getByRole("button", { name: /^Filter/ });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, dialog: screen.getByRole("dialog") };
}

describe("FilterSheet", () => {
  it("opens as a modal dialog with focus inside it", () => {
    const { dialog } = openSheet();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Show 3 courses" })).toBeTruthy();
  });

  it("traps Tab: from the last control it wraps to the first", () => {
    const { dialog } = openSheet();
    const buttons = within(dialog).getAllByRole("button");
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(last);
  });

  it("Escape closes it and focus returns to Filter", () => {
    const { trigger } = openSheet();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("its facet ids do not collide with the desktop column's", () => {
    const { dialog } = openSheet();
    const ids = [...document.querySelectorAll("input[type=checkbox]")].map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(within(dialog).getAllByRole("checkbox").length).toBeGreaterThan(0);
  });

  it("Reset clears every filter; the trigger shows the active count", () => {
    const { dialog } = openSheet("?period=1");
    expect(screen.getByRole("button", { name: "Filter · 1" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset" }));
    expect(screen.getByTestId("where").textContent).toBe(`/${SLUG}/guide/courses`);
  });
});
