import { describe, expect, it } from "vitest";
import { FIELD_POLICIES, hashValue, isBlank, mergeField, PROPOSE_ONLY_ENTITIES } from "./policy.js";

const h = hashValue;

describe("mergeField — every row of data-model §3.1", () => {
  it("remote = local → unchanged, whatever the policy or base", () => {
    for (const policy of ["fill", "overwrite", "propose"]) {
      expect(mergeField({ policy, local: "A", remote: "A", base: h("X") })).toBe("unchanged");
    }
    expect(mergeField({ policy: "overwrite", local: [1, 2], remote: [1, 2] })).toBe("unchanged");
  });

  it("local blank → write for every policy except never", () => {
    for (const blank of [null, undefined, "", "  ", [], {}]) {
      for (const policy of ["fill", "overwrite", "propose"]) {
        expect(mergeField({ policy, local: blank, remote: "R" })).toBe("write");
      }
    }
    expect(mergeField({ policy: "never", local: null, remote: "R" })).toBe("skip");
  });

  it("local = base, remote changed → overwrite writes, propose proposes, fill is stale", () => {
    const row = { local: "OLD", remote: "NEW", base: h("OLD") };
    expect(mergeField({ policy: "overwrite", ...row })).toBe("write");
    expect(mergeField({ policy: "propose", ...row })).toBe("propose");
    expect(mergeField({ policy: "fill", ...row })).toBe("stale");
  });

  it("local ≠ base (admin edited after our write) → conflict, admin edit wins", () => {
    expect(mergeField({ policy: "overwrite", local: "ADMIN", remote: "NEW", base: h("OURS") })).toBe("conflict");
  });

  it("no base, local set, remote different → conflict (treated as an admin/catalogue value)", () => {
    expect(mergeField({ policy: "overwrite", local: "CATALOGUE", remote: "NEW", base: null })).toBe("conflict");
  });

  it("a field_sources manual lock is a conflict even when local = base", () => {
    expect(mergeField({ policy: "overwrite", local: "OLD", remote: "NEW", base: h("OLD"), locked: true })).toBe(
      "conflict"
    );
    expect(mergeField({ policy: "overwrite", local: "SAME", remote: "SAME", locked: true })).toBe("unchanged");
  });
});

describe("hashValue / isBlank", () => {
  it("hashes object keys in a stable order and undefined like null", () => {
    expect(h({ a: 1, b: 2 })).toBe(h({ b: 2, a: 1 }));
    expect(h(undefined)).toBe(h(null));
    expect(h([1, 2])).not.toBe(h([2, 1]));
    expect(h(1)).not.toBe(h("1"));
  });
  it("treats 0 and false as set", () => {
    expect(isBlank(0)).toBe(false);
    expect(isBlank(false)).toBe(false);
  });
});

describe("policy table", () => {
  it("holds course writes as proposals in I1 (amendment 3) and never lists curricular fields", () => {
    expect(PROPOSE_ONLY_ENTITIES.has("course")).toBe(true);
    for (const f of ["type", "category", "tracksCodes", "profileCodes", "tags", "prereqs", "regRequired", "replaces"]) {
      expect(FIELD_POLICIES.course[f]).toBeUndefined();
    }
    expect(FIELD_POLICIES.session.note).toBeUndefined(); // the admin's annotation is never written
  });
});
