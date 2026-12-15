// @vitest-environment jsdom
// "Course info" in the timetable block sheet (06-spec §4.4): the in-app study
// guide page, only when the tenant has featureFlags.studyguide on.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../lib/i18n.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { trackEvent } from "../../lib/track.js";
import { BlockDetailSheet } from "./BlockDetailSheet.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

const block = {
  code: "IDEM305",
  name: "Design Theory",
  kind: "lecture",
  weekday: 1,
  startMin: 540,
  endMin: 630,
  dates: [],
  room: "",
};
const view = { groupOptions: {}, exams: [] };

function renderSheet() {
  return render(<BlockDetailSheet block={block} view={view} groups={{}} onChooseGroup={() => {}} onClose={() => {}} />);
}

afterEach(() => {
  cleanup();
  setLocale("en");
  window.history.pushState({}, "", "/");
  hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
});

describe("BlockDetailSheet Course info link", () => {
  it("flag on: links to this tenant's guide page for the block's course", () => {
    window.history.pushState({}, "", "/tudelft-ide");
    hydrateTenantConfig({
      slug: "tudelft-ide",
      rulesConfig: {},
      featureFlags: { studyguide: true },
      displayConfig: {},
    });
    renderSheet();
    expect(screen.getByRole("link", { name: "Course info" }).getAttribute("href")).toBe(
      "/tudelft-ide/guide/course/IDEM305?from=planner"
    );
    const link = screen.getByRole("link", { name: "Course info" });
    link.addEventListener("click", (e) => e.preventDefault());
    fireEvent.click(link);
    expect(trackEvent).toHaveBeenCalledWith("studyguide_link_clicked", { from: "timetable", target: "guide" });
  });

  it("flag off: no link", () => {
    hydrateTenantConfig({ slug: "tudelft-ide", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    renderSheet();
    expect(screen.queryByRole("link", { name: "Course info" })).toBeNull();
  });
});

// Room lookup (integrations spec I2b): map link, building and the ODbL attribution,
// only when the session's room has a campus_rooms row.
describe("BlockDetailSheet room lookup", () => {
  const roomInfo = {
    code: "5606.EG.011",
    buildingName: "MW Gebäude",
    navUrl: "https://nav.tum.de/room/5606.EG.011",
    attribution: "NavigaTUM contributors, ODbL 1.0",
  };
  const withRoom = (extra) => ({ ...block, room: "5606.EG.011", ...extra });
  const open = (b) =>
    render(<BlockDetailSheet block={b} view={view} groups={{}} onChooseGroup={() => {}} onClose={() => {}} />);

  it("shows the building, a safe Map link and the attribution", () => {
    open(withRoom({ roomInfo }));
    const link = screen.getByRole("link", { name: "Map" });
    expect(link.getAttribute("href")).toBe("https://nav.tum.de/room/5606.EG.011");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByText("Building MW Gebäude")).toBeTruthy();
    expect(screen.getByText("Room data © NavigaTUM contributors (ODbL 1.0)")).toBeTruthy();
  });

  it("is in German when the locale is German", () => {
    setLocale("de");
    open(withRoom({ roomInfo }));
    expect(screen.getByRole("link", { name: "Karte" })).toBeTruthy();
    expect(screen.getByText("Gebäude MW Gebäude")).toBeTruthy();
    expect(screen.getByText("Raumdaten © NavigaTUM-Mitwirkende (ODbL 1.0)")).toBeTruthy();
  });

  it("shows an exam's looked-up room with its own Map link, and the attribution", () => {
    const exam = {
      id: 9,
      code: block.code,
      date: "2026-11-30",
      startMin: 480,
      endMin: 600,
      room: "5606.EG.012",
      roomInfo: { ...roomInfo, code: "5606.EG.012", navUrl: "https://nav.tum.de/room/5606.EG.012" },
    };
    render(
      <BlockDetailSheet
        block={block}
        view={{ ...view, exams: [exam] }}
        groups={{}}
        onChooseGroup={() => {}}
        onClose={() => {}}
      />
    );
    expect(screen.getByRole("link", { name: "Map" }).getAttribute("href")).toBe("https://nav.tum.de/room/5606.EG.012");
    expect(screen.getByText("Room data © NavigaTUM contributors (ODbL 1.0)")).toBeTruthy();
  });

  it("shows nothing extra without a lookup, and never links a non-https URL", () => {
    open(withRoom({}));
    expect(screen.queryByRole("link", { name: "Map" })).toBeNull();
    expect(screen.queryByText(/NavigaTUM/)).toBeNull();
    cleanup();
    open(withRoom({ roomInfo: { ...roomInfo, navUrl: "http://nav.tum.de/room/x" } }));
    expect(screen.queryByRole("link", { name: "Map" })).toBeNull();
  });
});
