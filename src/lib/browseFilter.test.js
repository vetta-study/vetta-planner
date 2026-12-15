import { describe, expect, it } from "vitest";
import { isAerospaceCourse, isCourseAlreadyPassed, isCourseVisibleForProfile } from "./browseFilter.js";

const spaceElective = {
  code: "AE4897-25",
  name: "Space Engineering Practical",
  type: "elective",
  tracks: ["SP"],
  profiles: [],
};
const asmCore = { code: "AE4ASM001", name: "Composites", type: "core", tracks: ["ASM"], profiles: [] };
const crossTrack = {
  code: "WM0324LR",
  name: "Ethics",
  type: "core",
  tracks: ["ASM", "AWE", "CO", "FPP", "SP"],
  profiles: [],
};
const freeElective = { code: "AE4999", name: "Free Elective", type: "elective", tracks: [], profiles: [] };
const profileCourse = {
  code: "AE4ASM101",
  name: "Polymer Science",
  type: "profile",
  tracks: ["ASM"],
  profiles: ["MM"],
};

describe("isCourseVisibleForProfile", () => {
  it("hides SP elective for ASM student when filterProfile=true", () => {
    expect(isCourseVisibleForProfile(spaceElective, { filterProfile: true, track: "ASM", profile: "SS" })).toBe(false);
  });

  it("shows SP elective for SP student", () => {
    expect(isCourseVisibleForProfile(spaceElective, { filterProfile: true, track: "SP", profile: "SE" })).toBe(true);
  });

  it("shows SP elective when filterProfile=false", () => {
    expect(isCourseVisibleForProfile(spaceElective, { filterProfile: false, track: "ASM", profile: "SS" })).toBe(true);
  });

  it("shows cross-track course for any track", () => {
    expect(isCourseVisibleForProfile(crossTrack, { filterProfile: true, track: "FPP", profile: "P" })).toBe(true);
    expect(isCourseVisibleForProfile(crossTrack, { filterProfile: true, track: "CO", profile: "C" })).toBe(true);
  });

  it("shows free elective (no tracks) for any student", () => {
    expect(isCourseVisibleForProfile(freeElective, { filterProfile: true, track: "ASM", profile: "SS" })).toBe(true);
  });

  it("shows ASM core for ASM student", () => {
    expect(isCourseVisibleForProfile(asmCore, { filterProfile: true, track: "ASM", profile: "SS" })).toBe(true);
  });

  it("hides ASM core from SP student", () => {
    expect(isCourseVisibleForProfile(asmCore, { filterProfile: true, track: "SP", profile: "SE" })).toBe(false);
  });

  it("hides profile course for wrong profile", () => {
    expect(isCourseVisibleForProfile(profileCourse, { filterProfile: true, track: "ASM", profile: "SS" })).toBe(false);
  });

  it("shows profile course for correct profile", () => {
    expect(isCourseVisibleForProfile(profileCourse, { filterProfile: true, track: "ASM", profile: "MM" })).toBe(true);
  });

  it("hides a profile-tagged ELECTIVE (not type 'profile') for the wrong profile when toggle on", () => {
    // Regression: the old `course.type === "profile"` condition let electives
    // carrying a profiles[] slip past the "My profile" toggle.
    const seElective = {
      code: "AE4SE-EL",
      name: "Space Systems Elective",
      type: "elective",
      tracks: [],
      profiles: ["SE"],
    };
    expect(isCourseVisibleForProfile(seElective, { filterProfile: true, track: "ASM", profile: "MM" })).toBe(false);
    expect(isCourseVisibleForProfile(seElective, { filterProfile: true, track: "ASM", profile: "SE" })).toBe(true);
  });

  it("TUM: shows a pillar-tagged course even when it doesn't match the silently auto-assigned track", () => {
    const studspezCourse = { code: "MW1234", name: "Studiengangspezifisch", type: "elective", tracks: ["STUDSPEZ"] };
    expect(
      isCourseVisibleForProfile(studspezCourse, { filterProfile: true, track: "GESAMT", profile: null, _isTUM: true })
    ).toBe(true);
  });

  it("non-TUM: still hides a mismatched track course when _isTUM is falsy", () => {
    expect(isCourseVisibleForProfile(spaceElective, { filterProfile: true, track: "ASM", profile: "SS" })).toBe(false);
  });
});

describe("isAerospaceCourse", () => {
  it("returns true when tags include aerospace", () => {
    expect(isAerospaceCourse({ tags: ["aerospace", "core-module"] })).toBe(true);
  });

  it("returns false when tags don't include aerospace", () => {
    expect(isAerospaceCourse({ tags: ["core-module"] })).toBe(false);
  });

  it("returns false when tags is undefined", () => {
    expect(isAerospaceCourse({})).toBe(false);
  });
});

describe("isCourseAlreadyPassed", () => {
  it("returns true when the course code is in passedCodes", () => {
    expect(isCourseAlreadyPassed({ code: "AE1110" }, new Set(["AE1110"]))).toBe(true);
  });

  it("returns false when the course code is not in passedCodes", () => {
    expect(isCourseAlreadyPassed({ code: "AE9999" }, new Set(["AE1110"]))).toBe(false);
  });

  it("returns false for an empty passedCodes set (imported-progress reader off)", () => {
    expect(isCourseAlreadyPassed({ code: "AE1110" }, new Set())).toBe(false);
  });
});
