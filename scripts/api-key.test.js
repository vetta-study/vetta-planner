// scripts/api-key.mjs: the pure refusals of `issue` and `revoke` (F6: keys go
// only to the tenant's own university, and only once publicApi is on).

import { describe, expect, it } from "vitest";
import { nonTtyIssueRefusal, planIssue, planRevoke } from "./api-key.mjs";

const tenant = { slug: "tum-sandbox", name: "TUM Sandbox", featureFlags: { publicApi: true } };
const args = { university: "TUM Sandbox", label: "Office", scopes: "catalogue:read,rooms:read" };
const now = new Date("2026-10-19T00:00:00Z");

describe("api-key planIssue", () => {
  it("accepts a confirmed university, a label and comma-separated scopes", () => {
    expect(planIssue({ ...args, expires: "2027-06-30" }, tenant, now)).toEqual({
      value: {
        label: "Office",
        scopes: ["catalogue:read", "rooms:read"],
        expiresAt: new Date("2027-06-30T23:59:59.999Z"),
      },
    });
  });

  it.each([
    [{}, { featureFlags: {} }, /publicApi is off/],
    [{ university: "TUM" }, {}, /must repeat the tenant's name/],
    [{ university: undefined }, {}, /must repeat the tenant's name/],
    [{ scopes: "catalogue:write" }, {}, /scopes/],
    [{ scopes: undefined }, {}, /scopes/],
    [{ label: undefined }, {}, /label/],
    [{ expires: "2020-01-01" }, {}, /expiresAt/],
    [{ expires: true }, {}, /--expires/],
  ])("refuses %j on %j", (over, tenantOver, re) => {
    expect(planIssue({ ...args, ...over }, { ...tenant, ...tenantOver }, now).error).toMatch(re);
  });
});

describe("api-key planRevoke", () => {
  it("needs a positive integer id", () => {
    expect(planRevoke({ id: "7" })).toEqual({ id: 7 });
    expect(planRevoke({ id: true }).error).toMatch(/--id/);
    expect(planRevoke({}).error).toMatch(/--id/);
    expect(planRevoke({ id: "2147483647" })).toEqual({ id: 2147483647 });
    expect(planRevoke({ id: "2147483648" }).error).toMatch(/--id/);
    expect(planRevoke({ id: "9999999999" }).error).toMatch(/--id/);
  });
});

describe("api-key nonTtyIssueRefusal (CTL-55: a live key never lands in a transcript)", () => {
  it("refuses issue --live when stdout is not a terminal", () => {
    expect(nonTtyIssueRefusal("issue", { live: true }, false)).toMatch(/REFUSING/);
  });

  it("allows a live issue in a real terminal, or with the human-only override", () => {
    expect(nonTtyIssueRefusal("issue", { live: true }, true)).toBeNull();
    expect(nonTtyIssueRefusal("issue", { live: true, "allow-non-tty": true }, false)).toBeNull();
  });

  it("never blocks a dry run, list or revoke", () => {
    expect(nonTtyIssueRefusal("issue", {}, false)).toBeNull();
    expect(nonTtyIssueRefusal("list", { live: true }, false)).toBeNull();
    expect(nonTtyIssueRefusal("revoke", { live: true }, false)).toBeNull();
  });
});
