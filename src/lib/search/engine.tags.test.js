// A tag is enough to be found (docs/plans/2026-09-18-tudelft-smoothing.md, A7).
//
// 52 of the 75 zero-result TU Delft searches had the profile filter on; the
// other 23 were topics like "drone" that no course name or tag carried. This
// pins the engine half of the fix on a small fixture: a course whose ONLY
// mention of the topic is a tag is a strict hit for that topic. The prod half
// (which courses carry which tags) is verified by SQL, not here — the bundled
// fallback catalogue is not what a signed-in student searches.
import { describe, expect, it } from "vitest";
import { getIndex } from "./engine.js";

const COURSES = [
  {
    code: "AE4317",
    name: "Autonomous Flight of Micro Air Vehicles",
    ec: 4,
    quarters: [3],
    type: "elective",
    tags: ["drone", "UAV"],
  },
  { code: "AE4206", name: "Turbomachinery", ec: 4, quarters: [3], type: "elective", tags: ["propulsion"] },
  {
    code: "AE4ASM001",
    name: "Design of Lightweight Structures I",
    ec: 3,
    quarters: [1],
    type: "elective",
    tags: ["composites"],
  },
];

async function ready() {
  // No config on purpose: production calls getIndex(list) bare
  // (useCourseSearch.js), so this test must fail if the default tags weight
  // in search/fields.js ever stops surfacing tag-only matches.
  const h = getIndex(COURSES);
  await h.whenReady();
  expect(h.buildError).toBeNull();
  return h;
}

describe("search engine — topic tags", () => {
  it("finds a course by a tag that appears nowhere in its name", async () => {
    const h = await ready();
    expect(h.searchStrict("drone").hits.map((x) => x.code)).toEqual(["AE4317"]);
    expect(h.searchStrict("propulsion").hits.map((x) => x.code)).toEqual(["AE4206"]);
  });

  it("is case-insensitive on tags", async () => {
    const h = await ready();
    expect(h.searchStrict("uav").hits.map((x) => x.code)).toEqual(["AE4317"]);
  });

  it("returns no hit for a topic no course carries", async () => {
    const h = await ready();
    expect(h.searchStrict("helicopter").hits).toEqual([]);
  });
});
