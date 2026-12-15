// @vitest-environment jsdom
//
// Shortlist (06-spec §4.2, S-17; AC-38): the chrome button opens the sheet,
// stale codes are struck through with Remove, "Send to planner" carries the
// live codes only, and a localStorage that throws still gives a working
// in-memory shortlist that says "Not saved on this device".

import { act, cleanup, fireEvent, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/track.js", () => ({ trackEvent: h.trackEvent }));

import { useShortlist } from "../../hooks/studyguide/useShortlist.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { makeShortlist, renderGuide, SLUG, TENANT } from "./guideTestUtils.jsx";
import { ShortlistButton } from "./ShortlistButton.jsx";

beforeAll(() => {
  hydrateTenantConfig(TENANT);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  h.trackEvent.mockClear();
});

function openWith(shortlist) {
  renderGuide(<ShortlistButton />, { ctx: { shortlist } });
  fireEvent.click(screen.getByRole("button", { name: /Shortlist \(\d+\)/ }));
  return screen.getByRole("dialog");
}

describe("ShortlistButton + ShortlistSheet", () => {
  it("shows the count in the chrome and an empty state", () => {
    const dialog = openWith(makeShortlist());
    expect(screen.getByRole("button", { name: /Shortlist \(0\)/ })).toBeTruthy();
    expect(within(dialog).getByText("Nothing shortlisted yet. Tap ☆ on any course.")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Send to planner" })).toBeNull();
  });

  it("strikes through a code no longer in the catalogue, each with its own Remove", () => {
    const shortlist = makeShortlist(["IDEM305", "IDEM999"]);
    const dialog = openWith(shortlist);
    expect(within(dialog).getByText("Designing Responsible AI")).toBeTruthy();
    const stale = within(dialog).getByText("IDEM999");
    expect(stale.tagName).toBe("S");
    expect(within(dialog).getByText("No longer in the catalogue")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove IDEM999" }));
    expect(shortlist.remove).toHaveBeenCalledWith("IDEM999");
  });

  it("Send to planner goes to /<slug>?shortlist=<live codes> and records it", () => {
    const dialog = openWith(makeShortlist(["IDEM305", "IDEM999", "IDEM101"]));
    expect(within(dialog).getByText("Saved on this device only.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Send to planner" }));
    expect(screen.getByTestId("where").textContent).toBe(`/${SLUG}?shortlist=IDEM305,IDEM101`);
    expect(h.trackEvent).toHaveBeenCalledWith("studyguide_action", { kind: "send_to_planner" });
  });

  it("says 'Not saved on this device' when storage is unavailable", () => {
    const dialog = openWith({ ...makeShortlist(["IDEM305"]), persisted: false });
    expect(within(dialog).getByText("Not saved on this device")).toBeTruthy();
  });
});

describe("useShortlist with a throwing localStorage (AC-38)", () => {
  it("keeps working in memory and reports persisted: false", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const { result } = renderHook(() => useShortlist(SLUG));
    expect(result.current.codes).toEqual([]);
    expect(result.current.persisted).toBe(false);
    act(() => result.current.toggle("IDEM305"));
    expect(result.current.codes).toEqual(["IDEM305"]);
    expect(result.current.persisted).toBe(false);
    act(() => result.current.remove("IDEM305"));
    expect(result.current.codes).toEqual([]);
  });
});
