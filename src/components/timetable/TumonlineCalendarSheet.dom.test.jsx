// @vitest-environment jsdom
// "Connect your TUMonline calendar" sheet (integrations spec §I3.5, §I3.7):
// paste → connect, error reasons, matched courses (title matches never
// preselected, planned ones locked), add through onAddCourses only, the
// disconnect confirm, the German strings, and the phone (390px) layout.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HTTPError } from "../../lib/apiFetch.js";
import { resetLocaleToEnglish, setLocale } from "../../lib/i18n.js";
import { TumonlineCalendarSheet } from "./TumonlineCalendarSheet.jsx";

const COURSES = {
  courses: [
    {
      code: "MW1420",
      name: "Fluid Mechanics",
      ec: 5,
      kinds: ["lecture"],
      firstDate: "2026-10-20",
      terms: [{ academicYear: 2026, slot: 1 }],
      matchKind: "code",
    },
    {
      code: "IN2346",
      name: "Deep Learning",
      ec: 6,
      kinds: ["lecture"],
      firstDate: "2027-04-20",
      terms: [{ academicYear: 2026, slot: 2 }],
      matchKind: "title",
    },
    {
      code: "MW0001",
      name: "Planned",
      ec: 5,
      kinds: ["lecture"],
      firstDate: "2026-10-21",
      terms: [],
      matchKind: "code",
    },
  ],
  unmatched: [{ title: "Sprechstunde", count: 2 }],
};

function ctlFor(status, over = {}) {
  return {
    available: true,
    status,
    connect: vi.fn(async () => ({ status: "ok", eventCount: 3, matched: 2 })),
    disconnect: vi.fn(async () => {}),
    loadCourses: vi.fn(async () => COURSES),
    ...over,
  };
}
const OK = {
  connected: true,
  host: "campus.tum.de",
  status: "ok",
  lastSuccessAt: "2026-10-19T10:00:00Z",
  lastError: null,
  eventCount: 3,
  stale: false,
};
const PROPS = {
  anchor: { academicYear: 2026, slot: 1, period: 1 },
  slotsPerYear: 2,
  periodCount: 4,
  planCodes: new Set(["MW0001"]),
};

async function renderSheet(ctl, props = {}) {
  const onAddCourses = vi.fn();
  await act(async () => {
    render(<TumonlineCalendarSheet ctl={ctl} {...PROPS} onAddCourses={onAddCourses} onClose={() => {}} {...props} />);
  });
  return onAddCourses;
}

afterEach(() => {
  cleanup();
  resetLocaleToEnglish();
  vi.restoreAllMocks();
});

describe("TumonlineCalendarSheet — not connected", () => {
  it("explains, takes the pasted link, connects and forgets it", async () => {
    const ctl = ctlFor({ connected: false });
    await renderSheet(ctl);
    expect(screen.getByRole("heading", { name: "Connect your TUMonline calendar" })).toBeTruthy();
    expect(screen.getByText(/We store it encrypted/)).toBeTruthy();
    const input = screen.getByLabelText("Paste the link here");
    expect(input.className).toContain("ph-no-capture");
    expect(input.getAttribute("autocomplete")).toBe("off");
    const button = screen.getByRole("button", { name: "Connect" });
    expect(button.disabled).toBe(true);
    fireEvent.change(input, { target: { value: " https://campus.tum.de/feed?pToken=x " } });
    await act(async () => fireEvent.click(button));
    expect(ctl.connect).toHaveBeenCalledWith("https://campus.tum.de/feed?pToken=x");
    expect(input.value).toBe("");
  });

  it("names the reason a link did not work", async () => {
    const ctl = ctlFor(
      { connected: false },
      { connect: vi.fn(async () => Promise.reject(new HTTPError("http_404", 422))) }
    );
    await renderSheet(ctl);
    fireEvent.change(screen.getByLabelText("Paste the link here"), { target: { value: "https://campus.tum.de/x" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect" })));
    expect(screen.getByRole("alert").textContent).toBe(
      "That link did not work (http_404). Copy it again from TUMonline."
    );
  });

  it("says when the pasted link is not a TUMonline calendar link", async () => {
    const ctl = ctlFor(
      { connected: false },
      { connect: vi.fn(async () => Promise.reject(new HTTPError("host_refused", 422))) }
    );
    await renderSheet(ctl);
    fireEvent.change(screen.getByLabelText("Paste the link here"), { target: { value: "https://cal.tum.app/x" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect" })));
    expect(screen.getByRole("alert").textContent).toBe("This is not a TUMonline calendar link.");
  });

  it.each([
    [new HTTPError("Too many requests", 429), "Too many requests — please wait a moment before trying again."],
    [new HTTPError("personal_feed_key_missing", 503), "Something went wrong. Please try again in a moment."],
    [new TypeError("Failed to fetch"), "Something went wrong. Please try again in a moment."],
    // Another paste replaced this one while it was fetching: say so, do not invite a retry of the older link.
    [
      new HTTPError("superseded", 409),
      "Another link was connected in the meantime. The most recently connected link is the one in use.",
    ],
  ])("does not blame the link for a rate limit or a server failure (%s)", async (err, text) => {
    const ctl = ctlFor({ connected: false }, { connect: vi.fn(async () => Promise.reject(err)) });
    await renderSheet(ctl);
    fireEvent.change(screen.getByLabelText("Paste the link here"), { target: { value: "https://campus.tum.de/x" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Connect" })));
    expect(screen.getByRole("alert").textContent).toBe(text);
  });

  it("shows a stored error with the form and the disconnect button", async () => {
    await renderSheet(ctlFor({ ...OK, status: "error", lastError: "http_410" }));
    expect(screen.getByRole("alert").textContent).toContain("(http_410)");
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });
});

describe("TumonlineCalendarSheet — TUMonline briefly unreachable", () => {
  // A 429 is stored as http_4xx, a maintenance page (HTML, 200) as not_ical.
  it.each([
    "http_5xx",
    "timeout",
    "network",
    "http_4xx",
    "not_ical",
  ])("keeps the saved courses on screen after a %s refresh, with a note, not the paste form", async (code) => {
    await renderSheet(ctlFor({ ...OK, status: "error", lastError: code }));
    expect(screen.getByRole("status").textContent).toBe(
      "TUMonline could not be reached just now. Showing your calendar as last updated."
    );
    expect(screen.getByLabelText(/MW1420/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add 1 courses to my plan" })).toBeTruthy();
    expect(screen.queryByLabelText("Paste the link here")).toBeNull();
    expect(screen.queryByText(/Copy it again from TUMonline/)).toBeNull();
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("says in German that another link was connected meanwhile", async () => {
    setLocale("de");
    const ctl = ctlFor(
      { connected: false },
      { connect: vi.fn(async () => Promise.reject(new HTTPError("superseded", 409))) }
    );
    await renderSheet(ctl);
    fireEvent.change(screen.getByLabelText("Link hier einfügen"), { target: { value: "https://campus.tum.de/x" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Verbinden" })));
    expect(screen.getByRole("alert").textContent).toBe(
      "Inzwischen wurde ein anderer Link verbunden. Es gilt der zuletzt verbundene Link."
    );
  });

  it("still shows the form when nothing was ever fetched", async () => {
    await renderSheet(ctlFor({ ...OK, status: "error", lastError: "timeout", lastSuccessAt: null }));
    expect(screen.getByLabelText("Paste the link here")).toBeTruthy();
  });

  it("says so in German", async () => {
    setLocale("de");
    await renderSheet(ctlFor({ ...OK, status: "error", lastError: "http_5xx" }));
    expect(screen.getByRole("status").textContent).toBe(
      "TUMonline war gerade nicht erreichbar. Angezeigt wird der zuletzt aktualisierte Stand Ihres Kalenders."
    );
  });
});

describe("TumonlineCalendarSheet — a stored link that can no longer be read", () => {
  it.each([
    "auth_failed",
    "bad_format",
  ])("asks the student to reconnect (%s) instead of blaming the link", async (code) => {
    await renderSheet(ctlFor({ ...OK, status: "error", lastError: code }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Your saved calendar link can no longer be read. Paste it again to reconnect."
    );
    expect(screen.getByLabelText("Paste the link here")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect" })).toBeTruthy();
  });

  it("says so in German", async () => {
    setLocale("de");
    await renderSheet(ctlFor({ ...OK, status: "error", lastError: "auth_failed" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Ihr gespeicherter Kalenderlink kann nicht mehr gelesen werden. Fügen Sie ihn erneut ein, um die Verbindung wiederherzustellen."
    );
  });
});

describe("TumonlineCalendarSheet — connected", () => {
  it("lists matches: code matches preselected, title matches flagged and unticked, planned ones locked", async () => {
    await renderSheet(ctlFor(OK));
    const fluid = screen.getByLabelText(/MW1420/);
    const deep = screen.getByLabelText(/IN2346/);
    const planned = screen.getByLabelText(/MW0001/);
    expect(fluid.checked).toBe(true);
    expect(deep.checked).toBe(false);
    expect(screen.getByText("Matched by name — please check")).toBeTruthy();
    expect(planned.disabled).toBe(true);
    expect(screen.getByText("In your plan")).toBeTruthy();
    expect(screen.getByText("Not found in the catalogue (1)")).toBeTruthy();
    expect(screen.getByText("TUMonline updates this calendar with a delay of a few hours.")).toBeTruthy();
  });

  it("adds through onAddCourses with each course's plan column, never a planned course", async () => {
    const onAdd = await renderSheet(ctlFor(OK));
    fireEvent.click(screen.getByLabelText(/IN2346/));
    fireEvent.click(screen.getByRole("button", { name: "Add 2 courses to my plan" }));
    expect(onAdd).toHaveBeenCalledWith([
      { code: "MW1420", period: 1 },
      { code: "IN2346", period: 2 },
    ]);
  });

  it("disconnects only after the confirm", async () => {
    const ctl = ctlFor(OK);
    await renderSheet(ctl);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(ctl.disconnect).not.toHaveBeenCalled();
    expect(screen.getByText("Disconnect and delete the stored link and events?")).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));
    expect(ctl.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("TumonlineCalendarSheet — a failed disconnect", () => {
  async function confirmDisconnect(ctl) {
    await renderSheet(ctl);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));
  }

  it("shows an error and lets the student retry", async () => {
    const disconnect = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce();
    await confirmDisconnect(ctlFor(OK, { disconnect }));
    expect(screen.getByRole("alert").textContent).toBe("Could not disconnect. Please try again.");
    const confirm = screen.getByRole("button", { name: "Confirm" });
    expect(confirm.disabled).toBe(false);
    await act(async () => fireEvent.click(confirm));
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so in German", async () => {
    setLocale("de");
    const disconnect = vi.fn().mockRejectedValue(new Error("boom"));
    await renderSheet(ctlFor(OK, { disconnect }));
    fireEvent.click(screen.getByRole("button", { name: "Verbindung trennen" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Bestätigen" })));
    expect(screen.getByRole("alert").textContent).toBe(
      "Die Verbindung konnte nicht getrennt werden. Bitte versuchen Sie es erneut."
    );
  });
});

describe("TumonlineCalendarSheet — German and phone width", () => {
  it("renders the German strings", async () => {
    setLocale("de");
    await renderSheet(ctlFor(OK));
    expect(screen.getByRole("heading", { name: "TUMonline-Kalender verbinden" })).toBeTruthy();
    expect(screen.getByText("Ihre angemeldeten Lehrveranstaltungen")).toBeTruthy();
    expect(screen.getByText("Über den Namen zugeordnet – bitte prüfen")).toBeTruthy();
    expect(screen.getByText("In Ihrem Plan")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 Lehrveranstaltungen zum Plan hinzufügen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Verbindung trennen" })).toBeTruthy();
  });

  it("is a full-width bottom sheet at 390px with full-width 44px controls", async () => {
    const width = window.innerWidth;
    window.innerWidth = 390;
    try {
      await renderSheet(ctlFor({ connected: false }));
      const dialog = screen.getByRole("dialog");
      expect(dialog.style.maxWidth).toBe("none");
      expect(dialog.style.borderRadius).toBe("22px 22px 0 0");
      const button = screen.getByRole("button", { name: "Connect" });
      expect(button.style.width).toBe("100%");
      expect(button.style.minHeight).toBe("44px");
      expect(screen.getByLabelText("Paste the link here").style.width).toBe("100%");
    } finally {
      window.innerWidth = width;
    }
  });
});
