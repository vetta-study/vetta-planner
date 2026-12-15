// Which routes are entitled to the Cool mist look, and which must never be.
// This is the guard that keeps a student theme off the admin console, the owner
// Command Center and the tenant-neutral legal pages — the leak the plan review
// caught before any of this was built. Pure function, so no DOM is needed.
import { describe, expect, it } from "vitest";
import { MIST_SLUGS, mistThemeVariant } from "./tenant.js";

describe("mistThemeVariant", () => {
  it("dresses the TU Delft student surface, at the root and below it", () => {
    expect(mistThemeVariant("/tudelft")).toBe("mist");
    expect(mistThemeVariant("/tudelft/")).toBe("mist");
    expect(mistThemeVariant("/tudelft/timetable")).toBe("mist");
    expect(mistThemeVariant("/tudelft/browse?q=AE4")).toBe("mist");
  });

  // Reversed on 2026-09-11 (founder's call): TUM's STUDENT routes wear mist
  // too. Its admin console and the tenant-neutral pages still do not — those
  // cases are the two tests below, and they are what keeps this meaningful.
  it("gives TUM's student routes mist, both the live slug and the sandbox", () => {
    expect(mistThemeVariant("/tum")).toBe("mist");
    expect(mistThemeVariant("/tum-sandbox")).toBe("mist");
    expect(mistThemeVariant("/tum/timetable")).toBe("mist");
  });

  // Admin redesign (2026-09-29): the console follows its tenant's variant.
  it("puts a mist tenant's admin console in mist", () => {
    expect(mistThemeVariant("/admin/tum")).toBe("mist");
    expect(mistThemeVariant("/admin/tum/students")).toBe("mist");
    expect(mistThemeVariant("/admin/tudelft")).toBe("mist");
    expect(mistThemeVariant("/admin/tudelft-ide/settings/people")).toBe("mist");
  });

  it("leaves bare /admin and a non-mist tenant's console neutral", () => {
    expect(mistThemeVariant("/admin")).toBeNull();
    expect(mistThemeVariant("/admin/polimi")).toBeNull();
  });

  it("never reaches the tenant-neutral pages", () => {
    for (const path of [
      "/owner",
      "/legal",
      "/privacy",
      "/changelog",
      "/security",
      "/shared/abc",
      "/coordinator/tudelft",
    ]) {
      expect(mistThemeVariant(path), path).toBeNull();
    }
  });

  it("dresses the bare root, which mounts the same planner for the default tenant", () => {
    // "/" is not a generic page: main.jsx routes it to <App/> for
    // DEFAULT_TENANT, and Clerk's afterSignOutUrl lands every sign-out there.
    // Leaving it un-entitled rendered the mist components under the frozen
    // flat stylesheet — square, Helvetica, and with the category signal gone.
    expect(mistThemeVariant("/")).toBe("mist");
    expect(mistThemeVariant("")).toBe("mist");
  });

  it("is opt-in: a tenant that is not on the mist list never gets it", () => {
    // The list is the enabler, so a third tenant must not inherit mist by
    // accident just because both of the current two are on it.
    expect(MIST_SLUGS).not.toContain("polimi");
    expect(mistThemeVariant("/polimi")).toBeNull();
  });
});
