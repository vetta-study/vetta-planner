// resolveStudentContext — the shared student-route prelude (spec S4, S9).
// ensureMembership is mocked here; the real guard is covered by
// auth.ensureMembership.test.js and the per-route regression tests.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { PseudonymousTenantError } from "./pseudonymous.js";

const mockDb = { tag: "db" };
vi.mock("../../db/client.js", () => ({ getDb: () => mockDb }));

const mockGetOrCreateUser = vi.fn();
const mockEnsureMembership = vi.fn();
vi.mock("./auth.js", async () => {
  const { isPseudonymousTenantError } = await import("./pseudonymous.js");
  return {
    getOrCreateUser: (...a) => mockGetOrCreateUser(...a),
    ensureMembership: (...a) => mockEnsureMembership(...a),
    isPseudonymousTenantError,
  };
});

const mockResolveTenant = vi.fn();
vi.mock("./tenant.js", () => ({ resolveTenant: (...a) => mockResolveTenant(...a) }));

const { resolveStudentContext } = await import("./studentContext.js");

function makeRes() {
  const res = {
    statusCode: null,
    body: undefined,
    status(c) {
      res.statusCode = c;
      return res;
    },
    json(b) {
      res.body = b;
      return res;
    },
  };
  return res;
}

const user = { id: "u-1", email: "alice@tum.de" };
const tenant = { id: 1, slug: "tum", featureFlags: {} };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetOrCreateUser.mockResolvedValue(user);
  mockResolveTenant.mockResolvedValue(tenant);
  mockEnsureMembership.mockResolvedValue(undefined);
});

describe("resolveStudentContext", () => {
  it("401 with the old body when nobody is signed in", async () => {
    mockGetOrCreateUser.mockResolvedValue(null);
    const res = makeRes();
    expect(await resolveStudentContext({}, res)).toBeNull();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: "Sign-in required" });
    expect(mockEnsureMembership).not.toHaveBeenCalled();
  });

  it("400 with the old body for a missing or unknown tenant", async () => {
    mockResolveTenant.mockResolvedValue(null);
    const res = makeRes();
    expect(await resolveStudentContext({}, res)).toBeNull();
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Missing or unknown tenant" });
    expect(mockEnsureMembership).not.toHaveBeenCalled();
  });

  it("403 { error: 'pseudonymous_tenant', reason } across the ID-account boundary", async () => {
    mockEnsureMembership.mockRejectedValue(new PseudonymousTenantError("join_required"));
    const res = makeRes();
    expect(await resolveStudentContext({}, res)).toBeNull();
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: "pseudonymous_tenant", reason: "join_required" });
  });

  it("happy path returns { user, tenant, db } and writes nothing; other errors propagate", async () => {
    const res = makeRes();
    expect(await resolveStudentContext({}, res)).toEqual({ user, tenant, db: mockDb });
    expect(res.statusCode).toBeNull();
    expect(mockEnsureMembership).toHaveBeenCalledWith(mockDb, user, tenant);

    const boom = new Error("db down");
    mockEnsureMembership.mockRejectedValue(boom);
    await expect(resolveStudentContext({}, makeRes())).rejects.toBe(boom);
  });
});
