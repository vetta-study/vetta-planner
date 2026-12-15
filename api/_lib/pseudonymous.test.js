import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { CODE_LENGTH, CROCKFORD, KEY_LENGTH, normalizeSecret } from "../../src/lib/pseudonymous.js";
import {
  clerkCreateUserParams,
  countIdentifiedStudents,
  generateCohortCode,
  generatePersonalKey,
  generatePseudonymousEmail,
  hashSecret,
  isPseudonymousTenantError,
  PseudonymousTenantError,
} from "./pseudonymous.js";

const dialect = new PgDialect();

describe("secret generation", () => {
  it("personal keys are 20 Crockford characters in 4-char groups", () => {
    for (let i = 0; i < 50; i++) {
      const key = generatePersonalKey();
      expect(key).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
      const bare = normalizeSecret(key, KEY_LENGTH);
      expect(bare).toHaveLength(KEY_LENGTH);
      for (const ch of bare) expect(CROCKFORD).toContain(ch);
    }
  });

  it("cohort codes are 10 Crockford characters in 5-char groups", () => {
    for (let i = 0; i < 50; i++) {
      const code = generateCohortCode();
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
      expect(normalizeSecret(code, CODE_LENGTH)).toHaveLength(CODE_LENGTH);
    }
  });

  it("addresses are s- + 8 lowercase Crockford characters on the ID-account domain", () => {
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
      const email = generatePseudonymousEmail();
      expect(email).toMatch(/^s-[0-9a-hjkmnp-tv-z]{8}@anon\.vetta\.study$/);
      seen.add(email);
    }
    expect(seen.size).toBeGreaterThan(45);
  });
});

describe("hashSecret", () => {
  it("is 64 lowercase hex characters and deterministic", () => {
    const h = hashSecret("ABCDEFGHJK");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecret("ABCDEFGHJK")).toBe(h);
    expect(hashSecret("ABCDEFGHJ0")).not.toBe(h);
  });
});

describe("PseudonymousTenantError", () => {
  it("carries a reason and is recognised by the predicate", () => {
    const err = new PseudonymousTenantError("join_required");
    expect(err).toBeInstanceOf(Error);
    expect(err.reason).toBe("join_required");
    expect(isPseudonymousTenantError(err)).toBe(true);
    expect(isPseudonymousTenantError(new Error("x"))).toBe(false);
    expect(isPseudonymousTenantError(null)).toBe(false);
  });
});

describe("clerkCreateUserParams", () => {
  it("variant A: no password, no name, no metadata", () => {
    expect(clerkCreateUserParams("s-x@anon.vetta.study", "A")).toEqual({
      emailAddress: ["s-x@anon.vetta.study"],
      skipPasswordRequirement: true,
    });
  });

  it("variant B: a random password nobody ever sees", () => {
    const p = clerkCreateUserParams("s-x@anon.vetta.study", "B");
    expect(p.emailAddress).toEqual(["s-x@anon.vetta.study"]);
    expect(p.skipPasswordChecks).toBe(true);
    expect(typeof p.password).toBe("string");
    expect(p.password.length).toBeGreaterThanOrEqual(40);
    expect(clerkCreateUserParams("s-x@anon.vetta.study", "B").password).not.toBe(p.password);
    expect(p).not.toHaveProperty("firstName");
  });

  it("refuses an unknown variant", () => {
    expect(() => clerkCreateUserParams("s-x@anon.vetta.study", "C")).toThrow(/variant/);
  });
});

describe("countIdentifiedStudents", () => {
  it("counts tenant-scoped student memberships whose email is not an ID-account address", async () => {
    let captured = null;
    const db = {
      execute: vi.fn(async (q) => {
        captured = dialect.sqlToQuery(q);
        return { rows: [{ n: 3 }] };
      }),
    };
    await expect(countIdentifiedStudents(db, 42)).resolves.toBe(3);
    const text = captured.sql.replace(/\s+/g, " ").toLowerCase();
    expect(text).toContain("from memberships m join users u on u.id = m.user_id");
    expect(text).toContain("m.tenant_id = $1");
    expect(text).toContain("m.role = 'student'");
    expect(text).toContain("not like");
    expect(captured.params).toEqual([42, "%@anon.vetta.study"]);
  });

  it("returns 0 when the query returns no row", async () => {
    const db = { execute: vi.fn(async () => ({ rows: [] })) };
    await expect(countIdentifiedStudents(db, 1)).resolves.toBe(0);
  });
});
