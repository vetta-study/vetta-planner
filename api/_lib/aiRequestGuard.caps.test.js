import { beforeEach, expect, it, vi } from "vitest";

// Focus: AI_CAPS_MODE. The three spend caps ship at 0 (off) because tripping
// one denies real users — but that leaves no safe way to LEARN a defensible
// number, since you cannot calibrate a cap you have never run. Observe mode
// evaluates every cap and logs every breach without denying, so the value can
// be set from evidence rather than from a guess.
//
// Env is read at module load, so each case stubs env then dynamically imports.

vi.mock("../../db/client.js", () => ({
  getDb: () => ({ execute: vi.fn() }),
  schema: { memberships: {}, events: {} },
}));

vi.mock("drizzle-orm", () => ({
  eq: (a, b) => ({ eq: [a, b] }),
  sql: Object.assign((strings, ...values) => ({ sql: strings, values }), { raw: (x) => ({ sql: x }) }),
}));

vi.mock("./auth.js", () => ({ ensureMembership: vi.fn() }));
vi.mock("./tenant.js", () => ({ getTenant: vi.fn() }));
vi.mock("./anonId.js", () => ({ hashClientIp: (ip) => `hash(${ip})` }));
vi.mock("./sentry.js", () => ({ captureServerError: vi.fn() }));

// Tenant spend of 5000 cost units against a budget of 1000 — well over.
function dbOverBudget() {
  return { execute: vi.fn().mockResolvedValue({ rows: [{ cost_units: "5000" }] }) };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv("AI_TENANT_MONTHLY_TOKEN_BUDGET", "1000");
});

it("enforces by default: a breached tenant budget denies with 429", async () => {
  const { checkTenantTokenBudget } = await import("./aiRequestGuard.js");
  const result = await checkTenantTokenBudget(42, dbOverBudget());
  expect(result.ok).toBe(false);
  expect(result.status).toBe(429);
  expect(result.reason).toBe("tenant_token_budget");
});

it("observe mode allows the request but still logs the breach", async () => {
  vi.stubEnv("AI_CAPS_MODE", "observe");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { checkTenantTokenBudget } = await import("./aiRequestGuard.js");

  const result = await checkTenantTokenBudget(42, dbOverBudget());

  expect(result).toEqual({ ok: true });
  expect(warn).toHaveBeenCalledTimes(1);
  const line = warn.mock.calls[0][0];
  expect(line).toContain("tenant_monthly_tokens");
  expect(line).toContain("5000");
  expect(line).toContain("1000");
  expect(line).toContain("OBSERVE");
  warn.mockRestore();
});

it("observe mode is case- and whitespace-insensitive", async () => {
  vi.stubEnv("AI_CAPS_MODE", "  OBSERVE  ");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { checkTenantTokenBudget } = await import("./aiRequestGuard.js");
  expect(await checkTenantTokenBudget(42, dbOverBudget())).toEqual({ ok: true });
});

// The important safety property: anything that is not exactly "observe"
// enforces. A mode string that silently disabled a spend cap would be worse
// than the disabled caps this replaces.
it.each([
  "enforce",
  "Enforce",
  "observ",
  "obserev",
  "off",
  "true",
  "1",
  "",
])("AI_CAPS_MODE=%j enforces rather than silently allowing", async (mode) => {
  vi.stubEnv("AI_CAPS_MODE", mode);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { checkTenantTokenBudget } = await import("./aiRequestGuard.js");
  const result = await checkTenantTokenBudget(42, dbOverBudget());
  expect(result.ok).toBe(false);
  expect(result.status).toBe(429);
});

it("an unset budget stays off regardless of mode", async () => {
  vi.stubEnv("AI_TENANT_MONTHLY_TOKEN_BUDGET", "0");
  vi.stubEnv("AI_CAPS_MODE", "enforce");
  const db = dbOverBudget();
  const { checkTenantTokenBudget } = await import("./aiRequestGuard.js");
  expect(await checkTenantTokenBudget(42, db)).toEqual({ ok: true });
  expect(db.execute).not.toHaveBeenCalled();
});

it("throttles a sustained breach to one log line per interval", async () => {
  vi.stubEnv("AI_CAPS_MODE", "observe");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { checkTenantTokenBudget } = await import("./aiRequestGuard.js");

  for (let i = 0; i < 6; i++) await checkTenantTokenBudget(42, dbOverBudget());

  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
