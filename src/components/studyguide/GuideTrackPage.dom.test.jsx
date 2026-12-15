// @vitest-environment jsdom
//
// Track page (06-spec §4.2): header with the EC total and academic year,
// groups expanded with a min/max badge only when the rule has a number, rows
// linking to course pages, and the 404 card.

import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetchGuideTrack: vi.fn() }));

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));
vi.mock("../../lib/studyguide/api.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchGuideTrack: h.fetchGuideTrack,
}));
vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({ user: null }),
  useClerk: () => ({ signOut: vi.fn() }),
}));

import { HTTPError } from "../../lib/apiFetch.js";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { GuideTrackPage } from "./GuideTrackPage.jsx";
import { ROWS, renderGuide, SLUG, TENANT } from "./guideTestUtils.jsx";

const TRACK = {
  v: "1",
  track: { code: "DFI", name: "MSc Design for Interaction", i18n: null, totalEc: 120 },
  groups: [
    { key: "core", label: "Compulsory courses", minEc: null, maxEc: null, kind: "compulsory", courses: [ROWS[1]] },
    { key: "theme_dfi", label: "DfI theme courses", minEc: 15, maxEc: null, kind: "elective", courses: [ROWS[0]] },
  ],
};

const open = () =>
  renderGuide(<GuideTrackPage />, { path: `/${SLUG}/guide/track/DFI`, pattern: "/:tenant/guide/track/:trackCode" });

beforeAll(() => {
  hydrateTenantConfig(TENANT);
});

beforeEach(() => {
  h.fetchGuideTrack.mockReset();
});

afterEach(cleanup);

describe("GuideTrackPage", () => {
  it("shows the track, its EC total and the academic year", async () => {
    h.fetchGuideTrack.mockResolvedValue(TRACK);
    open();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("MSc Design for Interaction");
    expect(screen.getByText("120 EC in total")).toBeTruthy();
    expect(screen.getByText("Academic year 2026-27")).toBeTruthy();
  });

  it("renders every group expanded; a badge only where the rule has a number", async () => {
    h.fetchGuideTrack.mockResolvedValue(TRACK);
    open();
    await screen.findByRole("heading", { level: 2, name: "Compulsory courses" });
    expect(screen.getByRole("heading", { level: 2, name: "DfI theme courses" })).toBeTruthy();
    expect(screen.getAllByText(/^min \d+ EC$/).map((el) => el.textContent)).toEqual(["min 15 EC"]);
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toContain(`/${SLUG}/guide/course/IDEM101`);
    expect(hrefs).toContain(`/${SLUG}/guide/course/IDEM305`);
  });

  it("an old track URL that answers a redirect replaces the URL with the programme page (S2)", async () => {
    h.fetchGuideTrack.mockResolvedValue({ redirect: { path: "programme/spd/regulation/TER-2026-27-SPD2024" } });
    renderGuide(<GuideTrackPage />, { path: `/${SLUG}/guide/track/SPD24`, pattern: "/:tenant/guide/track/:trackCode" });
    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toBe(
        `/${SLUG}/guide/programme/spd/regulation/TER-2026-27-SPD2024`
      )
    );
  });

  it("an unknown track shows the not-found card", async () => {
    h.fetchGuideTrack.mockRejectedValue(new HTTPError("nf", 404));
    open();
    expect(await screen.findByText("Track not found")).toBeTruthy();
  });
});
