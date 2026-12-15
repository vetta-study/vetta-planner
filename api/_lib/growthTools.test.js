import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetWeeklyFunnelSnapshot = vi.fn();
vi.mock("./ownerStats.js", () => ({
  getWeeklyFunnelSnapshot: (...a) => mockGetWeeklyFunnelSnapshot(...a),
}));

vi.mock("drizzle-orm", () => ({
  desc: (col) => ({ desc: col }),
  eq: (col, val) => ({ eq: [col, val] }),
}));

// Minimal chainable mock covering exactly the shapes growthTools.js uses:
// select().from().orderBy() / select().from().where().limit(),
// insert().values().returning().
function makeDb({ selectRows = [], insertRows = [] } = {}) {
  const selectQueue = [...selectRows];
  const insertQueue = [...insertRows];
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve(selectQueue.shift() ?? []),
    // biome-ignore lint/suspicious/noThenProperty: intentional thenable mock, mirrors remediate.test.js's makeDb.
    then: (resolve) => resolve(selectQueue.shift() ?? []),
  };
  return {
    select: () => chain,
    insert: () => ({
      values: () => ({
        returning: () => Promise.resolve([insertQueue.shift() ?? { id: 1, status: "proposed" }]),
      }),
    }),
  };
}

const mockGetDb = vi.fn();
vi.mock("../../db/client.js", () => ({
  getDb: (...a) => mockGetDb(...a),
  schema: { leads: "leads", growthDrafts: "growthDrafts", growthReports: "growthReports" },
}));

import { ALL_GROWTH_TOOLS, GROWTH_TOOL_NAMES, pickGrowthTools } from "./growthTools.js";

function impl(name) {
  return ALL_GROWTH_TOOLS.find((t) => t.schema.name === name).impl;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("funnel_stats", () => {
  it("delegates to getWeeklyFunnelSnapshot(getDb())", async () => {
    mockGetDb.mockReturnValue("the-db");
    mockGetWeeklyFunnelSnapshot.mockResolvedValue({ signups: { thisWeek: 1, lastWeek: 0 } });
    const result = await impl("funnel_stats")();
    expect(mockGetWeeklyFunnelSnapshot).toHaveBeenCalledWith("the-db");
    expect(result).toEqual({ signups: { thisWeek: 1, lastWeek: 0 } });
  });
});

describe("list_leads", () => {
  it("computes daysSinceLastTouch and omits it when lastTouchAt is null", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-13T00:00:00Z"));
    mockGetDb.mockReturnValue(
      makeDb({
        selectRows: [
          [
            {
              id: 1,
              org: "TUM",
              contactName: "A",
              email: "a@tum.de",
              stage: "prospect",
              lastTouchAt: "2026-07-10T00:00:00Z",
            },
            { id: 2, org: "TU Delft", contactName: null, email: null, stage: "demo", lastTouchAt: null },
          ],
        ],
      })
    );
    const result = await impl("list_leads")();
    expect(result.leads[0].daysSinceLastTouch).toBe(3);
    expect(result.leads[1].daysSinceLastTouch).toBeNull();
    vi.useRealTimers();
  });
});

describe("create_draft", () => {
  it("rejects when kind or body is missing", async () => {
    const result = await impl("create_draft")({ kind: "email" });
    expect(result).toEqual({ error: "kind and body are required" });
  });

  it("rejects an unknown leadId without inserting", async () => {
    mockGetDb.mockReturnValue(makeDb({ selectRows: [[]] }));
    const result = await impl("create_draft")({ kind: "email", leadId: 999, body: "hi" });
    expect(result).toEqual({ error: "Unknown leadId: 999" });
  });

  it("inserts a proposed draft when leadId is omitted", async () => {
    mockGetDb.mockReturnValue(makeDb({ insertRows: [{ id: 5, status: "proposed" }] }));
    const result = await impl("create_draft")({ kind: "linkedin", body: "We just shipped X" });
    expect(result).toEqual({ id: 5, status: "proposed" });
  });
});

describe("read_playbook", () => {
  it("returns non-empty playbook text (regression: readFileSync used to silently return '' in prod)", async () => {
    const result = await impl("read_playbook")();
    expect(result.playbook.length).toBeGreaterThan(0);
  });
});

describe("pickGrowthTools", () => {
  it("returns only the requested tool subset", () => {
    const { tools, toolImpls } = pickGrowthTools(["funnel_stats", "create_draft"]);
    expect(tools.map((t) => t.name).sort()).toEqual(["create_draft", "funnel_stats"]);
    expect(Object.keys(toolImpls).sort()).toEqual(["create_draft", "funnel_stats"]);
  });

  it("GROWTH_TOOL_NAMES lists every registered tool", () => {
    expect(GROWTH_TOOL_NAMES).toEqual(ALL_GROWTH_TOOLS.map((t) => t.schema.name));
  });
});

// Regression guard for the Gemini tool-schema field — see adminTools.test.js.
// aiProvider.js reads `t.parameters`; a schema declared as `input_schema`
// would reach Gemini with empty properties.
describe("aiProvider parameters shape", () => {
  const toGeminiParams = (schema) => schema.parameters ?? { type: "object", properties: {} };

  it("exposes create_draft's real args (non-empty properties) through aiProvider's read path", () => {
    const schema = ALL_GROWTH_TOOLS.find((t) => t.schema.name === "create_draft").schema;
    const params = toGeminiParams(schema);
    expect(Object.keys(params.properties)).not.toHaveLength(0);
    expect(params.properties).toHaveProperty("body");
  });
});
