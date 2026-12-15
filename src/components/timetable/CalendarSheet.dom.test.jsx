// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLocaleToEnglish, setLocale } from "../../lib/i18n.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { buildTermView } from "../../lib/timetable/view.js";
import { trackEvent } from "../../lib/track.js";
import { CalendarSheet } from "./CalendarSheet.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

const TERM = {
  id: 7,
  label: "WiSe 2026/27",
  academicYear: 2026,
  catalogueSlot: 1,
  lectureStart: "2026-10-12",
  lectureEnd: "2026-10-25",
  holidays: [],
  timezone: "Europe/Berlin",
  status: "published",
};
const VIEW = buildTermView({
  term: TERM,
  period: 1,
  planEntries: [{ course: { code: "AAA", name: "Alpha", ec: 5, span: 1 }, assignedQ: 1 }],
  groups: {},
  exams: [],
  sessions: [
    {
      id: 1,
      termId: 7,
      courseCode: "AAA",
      kind: "lecture",
      groupLabel: null,
      weekday: 1,
      startMin: 600,
      endMin: 720,
      weeks: null,
      room: null,
      note: null,
      revision: 0,
    },
  ],
});

const created = [];
const clicked = [];
beforeEach(() => {
  vi.useFakeTimers();
  URL.createObjectURL = vi.fn((blob) => {
    created.push(blob);
    return "blob:timetable";
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () {
    clicked.push({ download: this.download, href: this.getAttribute("href") });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  created.length = 0;
  clicked.length = 0;
});

describe("CalendarSheet", () => {
  it("downloads an .ics blob through a temporary link and records the event", async () => {
    render(<CalendarSheet views={[VIEW]} planName="My plan" tenantName="TUM" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Download .ics" }));

    expect(created).toHaveLength(1);
    expect(created[0]).toBeInstanceOf(Blob);
    expect(created[0].type).toBe("text/calendar;charset=utf-8");
    expect(await created[0].text()).toContain("BEGIN:VCALENDAR");
    expect(clicked).toEqual([{ download: "My-plan.ics", href: "blob:timetable" }]);
    expect(trackEvent).toHaveBeenCalledWith("timetable_ics_downloaded", { terms: 1 });

    vi.advanceTimersByTime(1000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:timetable");
  });

  // Spec §9: UIDs are s{id}-p{planId}@vetta.study, so re-importing the same
  // saved plan updates events instead of duplicating them.
  it("keys UIDs to the saved plan's id", async () => {
    const id = "11111111-1111-1111-1111-111111111111";
    render(<CalendarSheet views={[VIEW]} planId={id} planName="My plan" tenantName="TUM" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Download .ics" }));
    expect(await created[0].text()).toContain(`UID:s1-p${id}@vetta.study\r\n`);
  });

  it("falls back to a local key for a plan without a server id", async () => {
    render(<CalendarSheet views={[VIEW]} planId={null} planName="My plan" tenantName="TUM" onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Download .ics" }));
    expect(await created[0].text()).toContain("UID:s1-local@vetta.study\r\n");
  });
});

// ── Subscription link (timetable-next spec §8 T2: the five states) ────────
const PLAN = "11111111-1111-1111-1111-111111111111";
const TOKEN_PATH = "/api/calendar/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde.ics?lang=en";
const flags = (calendarFeed, extra = {}) =>
  hydrateTenantConfig({
    slug: "tum",
    rulesConfig: {},
    featureFlags: { timetable: true, calendarFeed, bilingualDe: true, ...extra },
    displayConfig: {},
  });
const ctl = (over = {}) => ({
  planId: PLAN,
  feed: { active: false, createdAt: null, lastFetchedAt: null },
  createFeed: vi.fn(async () => TOKEN_PATH),
  revokeFeed: vi.fn(async () => {}),
  ...over,
});
const sheet = (feed) =>
  render(
    <CalendarSheet views={[VIEW]} planId={PLAN} planName="My plan" tenantName="TUM" feed={feed} onClose={() => {}} />
  );

describe("CalendarSheet — subscription link", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => {
    resetLocaleToEnglish();
    flags(false);
  });

  it("shows nothing while the calendarFeed flag is off", () => {
    flags(false);
    sheet(ctl());
    expect(screen.queryByText("Subscribe to your timetable")).toBeNull();
    expect(screen.queryByRole("button", { name: "Create subscription link" })).toBeNull();
  });

  it("shows nothing when the server sent no feed status (feature off server-side)", () => {
    flags(true);
    sheet(ctl({ feed: undefined }));
    expect(screen.queryByText("Subscribe to your timetable")).toBeNull();
  });

  it("plan not saved: asks to save first, offers no button", () => {
    flags(true);
    sheet(ctl({ planId: null, feed: null }));
    expect(screen.getByText("Save your plan first to create a subscription link.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create subscription link" })).toBeNull();
  });

  it("no active link → create → the URL is shown once, with webcal, copy and the warning", async () => {
    flags(true);
    const c = ctl();
    sheet(c);
    expect(screen.getByText("Your calendar app then updates by itself when times change.")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create subscription link" })));
    expect(c.createFeed).toHaveBeenCalledWith("en");
    const field = screen.getByRole("textbox", { name: "Subscription link" });
    expect(field.value).toBe(`${window.location.origin}${TOKEN_PATH}`);
    expect(field.readOnly).toBe(true);
    expect(screen.getByRole("link", { name: "Subscribe on iPhone or Mac" }).getAttribute("href")).toBe(
      `webcal://${window.location.host}${TOKEN_PATH}`
    );
    // The token-bearing block is excluded from PostHog autocapture and replay.
    expect(field.closest(".ph-no-capture")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Subscribe on iPhone or Mac" }).closest(".ph-no-capture")).toBeTruthy();
    expect(screen.getByText("This link is shown only once. Copy it now.")).toBeTruthy();
    expect(screen.getByText("Anyone with this link can see your timetable. Do not share it.")).toBeTruthy();
    expect(screen.getByText("Changes can take up to 24 hours to appear in Google Calendar.")).toBeTruthy();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy link" })));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${TOKEN_PATH}`);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("active: since/last-fetched lines, New link asks first, Turn off revokes", async () => {
    flags(true);
    const c = ctl({
      feed: { active: true, createdAt: "2026-10-04T10:00:00.000Z", lastFetchedAt: "2026-10-05T08:00:00.000Z" },
    });
    sheet(c);
    expect(screen.getByText(/^Subscription link active since /)).toBeTruthy();
    expect(screen.getByText(/^Last fetched by your calendar: /)).toBeTruthy();
    // No URL is ever shown for an existing link.
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New link" }));
    expect(screen.getByText("The old link stops working.")).toBeTruthy();
    expect(c.createFeed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("The old link stops working.")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Turn off link" })));
    expect(c.revokeFeed).toHaveBeenCalledTimes(1);
  });

  it("New link → Confirm creates a fresh link and shows it once", async () => {
    flags(true);
    const c = ctl({ feed: { active: true, createdAt: "2026-10-04T10:00:00.000Z", lastFetchedAt: null } });
    sheet(c);
    expect(screen.queryByText(/^Last fetched by your calendar/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New link" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));
    expect(c.createFeed).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Subscription link" })).toBeTruthy();
  });

  it("error: a failed create shows the retry message", async () => {
    flags(true);
    sheet(ctl({ createFeed: vi.fn(async () => Promise.reject(new Error("409"))) }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create subscription link" })));
    expect(screen.getByRole("alert").textContent).toBe("Could not create the link. Please try again.");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("speaks German (Sie) and asks the server for a German feed", async () => {
    flags(true);
    setLocale("de");
    const c = ctl();
    sheet(c);
    expect(screen.getByText("Stundenplan abonnieren")).toBeTruthy();
    expect(screen.getByText("Ihre Kalender-App aktualisiert sich dann selbst, wenn sich Zeiten ändern.")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Abo-Link erstellen" })));
    expect(c.createFeed).toHaveBeenCalledWith("de");
    expect(screen.getByText("Dieser Link wird nur einmal angezeigt. Kopieren Sie ihn jetzt.")).toBeTruthy();
    expect(screen.getByText("Wer diesen Link hat, sieht Ihren Stundenplan. Geben Sie ihn nicht weiter.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link kopieren" })).toBeTruthy();
  });

  it("German active and saved-first states", () => {
    flags(true);
    setLocale("de");
    const { unmount } = sheet(
      ctl({ feed: { active: true, createdAt: "2026-10-04T10:00:00.000Z", lastFetchedAt: null } })
    );
    expect(screen.getByText(/^Abo-Link aktiv seit /)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Neuer Link" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link deaktivieren" })).toBeTruthy();
    unmount();
    sheet(ctl({ planId: null, feed: null }));
    expect(screen.getByText("Speichern Sie zuerst Ihren Plan, um einen Abo-Link zu erstellen.")).toBeTruthy();
  });
});
