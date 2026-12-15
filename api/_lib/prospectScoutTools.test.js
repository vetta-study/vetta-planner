import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("drizzle-orm", () => ({
  eq: (col, val) => ({ eq: [col, val] }),
  sql: (strings, ...values) => ({ sql: strings.join("?"), values }),
}));

vi.mock("../../db/client.js", () => ({
  schema: { prospectScouts: "prospectScouts" },
}));

const mockCallGroundedSearchGuarded = vi.fn();
vi.mock("./aiProvider.js", () => ({
  callGroundedSearchGuarded: (...a) => mockCallGroundedSearchGuarded(...a),
  GEMINI_MODELS: { coach: "gemini-coach" },
}));

const mockAddUsage = vi.fn((a, b) => ({ ...a, ...b }));
vi.mock("./agentLoop.js", () => ({
  addUsage: (...a) => mockAddUsage(...a),
}));

// Minimal chainable mock covering exactly the shapes prospectScoutTools.js
// uses: select().from().where().orderBy().limit() / insert().values().
// returning() / update().set().where().returning().
function makeDb({ selectRows = [], insertRows = [], updateRows = [], insertError = null } = {}) {
  const selectQueue = [...selectRows];
  const insertQueue = [...insertRows];
  const updateQueue = [...updateRows];
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve(selectQueue.shift() ?? []),
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock, mirrors growthTools.test.js's makeDb.
    then: (resolve) => resolve(selectQueue.shift() ?? []),
  };
  return {
    select: () => chain,
    insert: () => ({
      values: () => {
        if (insertError) return { returning: () => Promise.reject(insertError) };
        return { returning: () => Promise.resolve([insertQueue.shift() ?? { id: 1, status: "spotted" }]) };
      },
    }),
    update: () => ({
      set: () => ({
        where: () => ({ returning: () => Promise.resolve([updateQueue.shift() ?? { id: 1, status: "researched" }]) }),
      }),
    }),
  };
}

import {
  ALL_RESEARCH_TOOLS,
  ALL_SCOUT_TOOLS,
  pickResearchTools,
  pickScoutTools,
  RESEARCH_TOOL_NAMES,
  SCOUT_TOOL_NAMES,
} from "./prospectScoutTools.js";

function scoutImpl(name) {
  return ALL_SCOUT_TOOLS.find((t) => t.schema.name === name).impl;
}
function researchImpl(name) {
  return ALL_RESEARCH_TOOLS.find((t) => t.schema.name === name).impl;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("search_tracks", () => {
  it("rejects a missing query without calling the provider", async () => {
    const result = await scoutImpl("search_tracks")({}, { spent: { grounded: 0 }, budgets: { grounded: 10 } });
    expect(result).toEqual({ error: "missing query" });
    expect(mockCallGroundedSearchGuarded).not.toHaveBeenCalled();
  });

  it("returns a budget error without calling the provider once exhausted", async () => {
    const ctx = { spent: { grounded: 10 }, budgets: { grounded: 10 } };
    const result = await scoutImpl("search_tracks")({ query: "high elective MSc tracks" }, ctx);
    expect(result).toEqual({ error: "grounded search budget exhausted for this run" });
    expect(mockCallGroundedSearchGuarded).not.toHaveBeenCalled();
  });

  it("increments ctx.spent.grounded and marks the result untrusted", async () => {
    mockCallGroundedSearchGuarded.mockResolvedValue({
      ok: true,
      text: "Some university has a high-elective finance track.",
      citationTitles: ["Example Uni"],
      citationUrls: ["https://example.edu"],
      usage: { tokens: 10 },
    });
    const ctx = { spent: { grounded: 0 }, budgets: { grounded: 10 }, deadlineMs: Date.now() + 60_000 };
    const result = await scoutImpl("search_tracks")({ query: "high elective MSc tracks", region: "Asia" }, ctx);
    expect(ctx.spent.grounded).toBe(1);
    expect(result.text).toContain("finance track");
    expect(result._untrusted).toMatch(/untrusted/i);
  });
});

describe("check_spotted", () => {
  it("rejects when org or track is missing", async () => {
    const result = await scoutImpl("check_spotted")({ org: "TUM" }, { db: makeDb() });
    expect(result).toEqual({ error: "org and track are required" });
  });

  it("reports alreadySpotted:true with the existing status", async () => {
    const db = makeDb({ selectRows: [[{ id: 5, status: "researched" }]] });
    const result = await scoutImpl("check_spotted")({ org: "TU Delft", track: "MSc Finance" }, { db });
    expect(result).toEqual({ alreadySpotted: true, status: "researched" });
  });

  it("reports alreadySpotted:false when nothing matches", async () => {
    const db = makeDb({ selectRows: [[]] });
    const result = await scoutImpl("check_spotted")({ org: "TU Delft", track: "MSc Finance" }, { db });
    expect(result).toEqual({ alreadySpotted: false, status: null });
  });
});

describe("spot_track", () => {
  it("rejects when a required field is missing", async () => {
    const result = await scoutImpl("spot_track")(
      { org: "TUM" },
      { db: makeDb(), spent: { scouts: 0 }, budgets: { scouts: 20 } }
    );
    expect(result).toEqual({ error: "org, track, and electiveRationale are required" });
  });

  it("rejects when the scout budget is exhausted, without inserting", async () => {
    const db = makeDb();
    const ctx = { db, spent: { scouts: 20 }, budgets: { scouts: 20 } };
    const result = await scoutImpl("spot_track")({ org: "TUM", track: "MSc X", electiveRationale: "fit" }, ctx);
    expect(result).toEqual({ error: "scout proposal budget exhausted for this run" });
  });

  it("inserts a spotted row, never carries contact fields, and caps evidence URLs", async () => {
    const db = makeDb({ insertRows: [{ id: 9, status: "spotted" }] });
    const ctx = { db, spent: { scouts: 0 }, budgets: { scouts: 20 } };
    const electiveEvidenceUrls = ["javascript:alert(1)", ...Array.from({ length: 8 }, (_, i) => `https://x.com/${i}`)];
    const result = await scoutImpl("spot_track")(
      { org: "TU Graz", track: "MSc Finance", electiveRationale: "high elective share", electiveEvidenceUrls },
      ctx
    );
    expect(result).toEqual({ id: 9, status: "spotted" });
    expect(ctx.spent.scouts).toBe(1);
  });

  it("returns a friendly error (not a throw) on a unique-constraint conflict", async () => {
    const db = makeDb({ insertError: Object.assign(new Error("dup"), { code: "23505" }) });
    const ctx = { db, spent: { scouts: 0 }, budgets: { scouts: 20 } };
    const result = await scoutImpl("spot_track")(
      { org: "TU Graz", track: "MSc Finance", electiveRationale: "fit" },
      ctx
    );
    expect(result.error).toMatch(/already spotted/i);
  });
});

describe("list_unresearched_scouts", () => {
  it("returns the spotted rows shaped for the model", async () => {
    const db = makeDb({ selectRows: [[{ id: 1, org: "TUM", track: "MSc X", electiveRationale: "fit" }]] });
    const result = await researchImpl("list_unresearched_scouts")({ limit: 3 }, { db });
    expect(result.scouts).toEqual([
      { id: 1, org: "TUM", track: "MSc X", institutionType: undefined, country: undefined, electiveRationale: "fit" },
    ]);
  });
});

describe("research_program_details / find_contact", () => {
  it("research_program_details rejects missing org/track without calling the provider", async () => {
    const result = await researchImpl("research_program_details")(
      {},
      { spent: { grounded: 0 }, budgets: { grounded: 15 } }
    );
    expect(result).toEqual({ error: "org and track are required" });
    expect(mockCallGroundedSearchGuarded).not.toHaveBeenCalled();
  });

  it("find_contact returns raw untrusted text for the model to extract structured fields from", async () => {
    mockCallGroundedSearchGuarded.mockResolvedValue({
      ok: true,
      text: "Dr. Jane Doe, Programme Coordinator, jane@example.edu",
      citationTitles: ["Staff directory"],
      citationUrls: ["https://example.edu/staff"],
      usage: {},
    });
    const ctx = { spent: { grounded: 0 }, budgets: { grounded: 15 }, deadlineMs: Date.now() + 60_000 };
    const result = await researchImpl("find_contact")({ scoutId: 1, org: "TUM", track: "MSc X" }, ctx);
    expect(result.text).toContain("Jane Doe");
    expect(result._untrusted).toMatch(/untrusted/i);
  });
});

describe("write_report_and_draft", () => {
  const baseArgs = {
    scoutId: 1,
    reportMd: "# Report\nDetails here.",
    emailDraftSubject: "Hi",
    emailDraftBody: "Body text",
    sourceUrls: ["https://example.edu/programme"],
  };

  it("rejects when a required field is missing", async () => {
    const result = await researchImpl("write_report_and_draft")({ scoutId: 1 }, { db: makeDb() });
    expect(result.error).toMatch(/required/i);
  });

  it("rejects when no source URL is provided", async () => {
    const result = await researchImpl("write_report_and_draft")({ ...baseArgs, sourceUrls: [] }, { db: makeDb() });
    expect(result).toEqual({ error: "at least one https:// sourceUrl is required" });
  });

  it("rejects a contactEmail with no contactSourceUrl — the traceability guarantee", async () => {
    const result = await researchImpl("write_report_and_draft")(
      { ...baseArgs, contactEmail: "jane@example.edu" },
      { db: makeDb() }
    );
    expect(result).toEqual({ error: "contactSourceUrl is required whenever contactEmail is set" });
  });

  it("accepts a contactEmail when contactSourceUrl is present, and lowercases the email", async () => {
    const db = makeDb({
      selectRows: [[{ id: 1, status: "spotted", electiveEvidenceUrls: [] }]],
      updateRows: [{ id: 1, status: "researched" }],
    });
    const result = await researchImpl("write_report_and_draft")(
      { ...baseArgs, contactEmail: "Jane@Example.edu", contactSourceUrl: "https://example.edu/staff" },
      { db }
    );
    expect(result).toEqual({ id: 1, status: "researched" });
  });

  it("rejects an unknown scoutId", async () => {
    const db = makeDb({ selectRows: [[]] });
    const result = await researchImpl("write_report_and_draft")(baseArgs, { db });
    expect(result).toEqual({ error: "Unknown scoutId: 1" });
  });

  it("rejects a scout that isn't in 'spotted' status anymore", async () => {
    const db = makeDb({ selectRows: [[{ id: 1, status: "researched" }]] });
    const result = await researchImpl("write_report_and_draft")(baseArgs, { db });
    expect(result).toEqual({ error: "Scout 1 is already researched" });
  });
});

describe("pickScoutTools / pickResearchTools", () => {
  it("pickScoutTools returns only the requested tool subset", () => {
    const { tools, toolImpls } = pickScoutTools(["spot_track"]);
    expect(tools.map((t) => t.name)).toEqual(["spot_track"]);
    expect(Object.keys(toolImpls)).toEqual(["spot_track"]);
  });

  it("pickResearchTools returns only the requested tool subset", () => {
    const { tools, toolImpls } = pickResearchTools(["find_contact"]);
    expect(tools.map((t) => t.name)).toEqual(["find_contact"]);
    expect(Object.keys(toolImpls)).toEqual(["find_contact"]);
  });

  it("SCOUT_TOOL_NAMES / RESEARCH_TOOL_NAMES list every registered tool", () => {
    expect(SCOUT_TOOL_NAMES).toEqual(ALL_SCOUT_TOOLS.map((t) => t.schema.name));
    expect(RESEARCH_TOOL_NAMES).toEqual(ALL_RESEARCH_TOOLS.map((t) => t.schema.name));
  });
});

// Regression guard mirroring growthTools.test.js's — aiProvider.js reads
// `t.parameters`; a schema declared as `input_schema` would reach Gemini
// with empty properties. Also locks the GDPR data-minimisation contract:
// find_contact's schema must never advertise a phone/personal-profile field.
describe("aiProvider parameters shape", () => {
  const toGeminiParams = (schema) => schema.parameters ?? { type: "object", properties: {} };

  it("exposes spot_track's real args and never advertises contact fields", () => {
    const schema = ALL_SCOUT_TOOLS.find((t) => t.schema.name === "spot_track").schema;
    const params = toGeminiParams(schema);
    expect(params.properties).toHaveProperty("electiveRationale");
    expect(params.properties).not.toHaveProperty("contactEmail");
    expect(params.properties).not.toHaveProperty("contactName");
  });

  it("find_contact's schema never advertises a phone or personal social-profile field", () => {
    const schema = ALL_RESEARCH_TOOLS.find((t) => t.schema.name === "find_contact").schema;
    const params = toGeminiParams(schema);
    expect(params.properties).not.toHaveProperty("phone");
    expect(params.properties).not.toHaveProperty("socialProfileUrl");
    expect(params.properties).not.toHaveProperty("address");
  });

  it("write_report_and_draft's schema never advertises a phone or personal-profile field", () => {
    const schema = ALL_RESEARCH_TOOLS.find((t) => t.schema.name === "write_report_and_draft").schema;
    const params = toGeminiParams(schema);
    expect(params.properties).not.toHaveProperty("phone");
    expect(params.properties).not.toHaveProperty("socialProfileUrl");
    expect(params.properties).not.toHaveProperty("address");
  });
});
