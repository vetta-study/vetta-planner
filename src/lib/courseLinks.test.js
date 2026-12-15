// officialHref keeps the old PlanCard studyGuideHref behaviour for tudelft /
// TUM / customLink, adds the displayConfig.officialCourseUrl template for the
// rest of the TU Delft family, and studyGuideHref prefers the in-app guide
// when featureFlags.studyguide is on (06-spec §4.4, §10.1).
import { afterEach, describe, expect, it } from "vitest";
import { guideCourseHref, officialHref, studyGuideHref } from "./courseLinks.js";
import { setPublicVisitor } from "./publicPlanner.js";
import { hydrateTenantConfig } from "./tenantFlags.js";

const hydrate = (slug, { featureFlags = {}, displayConfig = {} } = {}) =>
  hydrateTenantConfig({ slug, rulesConfig: {}, featureFlags, displayConfig });

afterEach(() => hydrate("tudelft"));

describe("officialHref", () => {
  it("tudelft: by external id, else a code search (unchanged)", () => {
    hydrate("tudelft");
    expect(officialHref({ code: "AE4130", id: "42" })).toBe(
      "https://studyguide.tudelft.nl/courses/study-guide/educations/42"
    );
    expect(officialHref({ code: "AE 41/30" })).toBe(
      "https://studyguide.tudelft.nl/courses/study-guide?q=AE%2041%2F30&lang=en"
    );
  });

  it("TUM: null without a custom link, the custom link when set (unchanged)", () => {
    hydrate("tum");
    expect(officialHref({ code: "X", id: "1" })).toBeNull();
    expect(officialHref({ code: "X", customLink: "https://example.com/x" })).toBe("https://example.com/x");
  });

  it("customLink wins on tudelft too", () => {
    hydrate("tudelft");
    expect(officialHref({ code: "X", id: "1", customLink: "https://example.com/y" })).toBe("https://example.com/y");
  });

  it("tudelft-ide: the displayConfig.officialCourseUrl template by external id", () => {
    hydrate("tudelft-ide", { displayConfig: { officialCourseUrl: "https://sg.example/educations/{externalId}" } });
    expect(officialHref({ code: "IDEM305", id: "77 1" })).toBe("https://sg.example/educations/77%201");
    // No external id and not the tudelft slug: nothing to link to.
    expect(officialHref({ code: "IDEM305" })).toBeNull();
  });

  it("ignores a template that is not https or has no placeholder", () => {
    hydrate("tudelft-ide", { displayConfig: { officialCourseUrl: "javascript:alert({externalId})" } });
    expect(officialHref({ code: "A", id: "1" })).toBeNull();
    hydrate("tudelft-ide", { displayConfig: { officialCourseUrl: "https://sg.example/fixed" } });
    expect(officialHref({ code: "A", id: "1" })).toBeNull();
  });
});

describe("studyGuideHref / guideCourseHref", () => {
  it("flag on: the in-app guide page, same tenant, ?from=planner", () => {
    hydrate("tudelft-ide", { featureFlags: { studyguide: true } });
    expect(studyGuideHref({ code: "IDE M/305", id: "1" }, { slug: "tudelft-ide" })).toBe(
      "/tudelft-ide/guide/course/IDE%20M%2F305?from=planner"
    );
  });

  it("signed-out public-planner visitor: the guide stays private, so the official page instead", () => {
    hydrate("tudelft-ide", {
      featureFlags: { studyguide: true },
      displayConfig: { officialCourseUrl: "https://sg.example/educations/{externalId}" },
    });
    setPublicVisitor(true);
    try {
      expect(guideCourseHref({ code: "IDEM305" }, { slug: "tudelft-ide" })).toBeNull();
      expect(studyGuideHref({ code: "IDEM305", id: "77" }, { slug: "tudelft-ide" })).toBe(
        "https://sg.example/educations/77"
      );
    } finally {
      setPublicVisitor(false);
    }
  });

  it("flag off (or not strictly true): falls back to officialHref", () => {
    hydrate("tudelft", { featureFlags: { studyguide: "yes" } });
    expect(guideCourseHref({ code: "AE4130" }, { slug: "tudelft" })).toBeNull();
    expect(studyGuideHref({ code: "AE4130", id: "42" }, { slug: "tudelft" })).toBe(
      "https://studyguide.tudelft.nl/courses/study-guide/educations/42"
    );
  });

  it("explicit options override the live flag; a bad slug or no code yields no guide link", () => {
    hydrate("tum");
    expect(guideCourseHref({ code: "X" }, { slug: "tum", studyguideOn: true })).toBe(
      "/tum/guide/course/X?from=planner"
    );
    expect(guideCourseHref({ code: "X" }, { slug: "../evil", studyguideOn: true })).toBeNull();
    expect(guideCourseHref({}, { slug: "tum", studyguideOn: true })).toBeNull();
  });

  it("a student-made custom course has no guide page: no guide link, its own link instead", () => {
    hydrate("tum", { featureFlags: { studyguide: true } });
    const custom = { code: "220000DE12", category: "custom", customLink: "https://example.com/c" };
    expect(guideCourseHref(custom, { slug: "tum", studyguideOn: true })).toBeNull();
    expect(studyGuideHref(custom, { slug: "tum", studyguideOn: true })).toBe("https://example.com/c");
    // A catalogue course with the same flag still gets its guide page.
    expect(guideCourseHref({ code: "MW0001", category: "core" }, { slug: "tum", studyguideOn: true })).toBe(
      "/tum/guide/course/MW0001?from=planner"
    );
  });
});
