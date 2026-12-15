import { describe, expect, it } from "vitest";
import { getSpEntity, publicOrigin } from "./spEntities.js";
import {
  configuredSubjectKeyVersions,
  matchesPendingEmailHash,
  normaliseSubject,
  pendingEmailHash,
  subjectHash,
  subjectHashCandidates,
} from "./subjectHash.js";

const env = { SSO_SUBJECT_KEY_V1: "test-key-not-a-secret" };

describe("subjectHash", () => {
  it("is a keyed HMAC bound to provider and source, hex, 64 chars", () => {
    const h = subjectHash({ providerId: 1, subjectSource: "eppn", subject: "ga12abc@tum.de", env });
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(subjectHash({ providerId: 2, subjectSource: "eppn", subject: "ga12abc@tum.de", env })).not.toBe(h);
    expect(subjectHash({ providerId: 1, subjectSource: "subject-id", subject: "ga12abc@tum.de", env })).not.toBe(h);
    expect(
      subjectHash({
        providerId: 1,
        subjectSource: "eppn",
        subject: "ga12abc@tum.de",
        env: { SSO_SUBJECT_KEY_V1: "other" },
      })
    ).not.toBe(h);
  });

  it("refuses to hash without its key (names only, never a fallback)", () => {
    expect(() => subjectHash({ providerId: 1, subjectSource: "eppn", subject: "x@tum.de", env: {} })).toThrow(
      /SSO_SUBJECT_KEY_V1/
    );
  });

  it("lower-cases pairwise-id / subject-id, keeps NameID byte-exact after trim", () => {
    expect(normaliseSubject("pairwise-id", " ABC@TUM.de ")).toBe("abc@tum.de");
    expect(normaliseSubject("subject-id", "X@tum.de")).toBe("x@tum.de");
    expect(normaliseSubject("persistent-nameid", " AbC== ")).toBe("AbC==");
    expect(normaliseSubject("eppn", "   ")).toBeNull();
  });

  it("eppn: the scope is lower-cased (as saml.js scopeOf compares it), the local part kept", () => {
    expect(normaliseSubject("eppn", "GA12abc@TUM.de")).toBe("GA12abc@tum.de");
    expect(normaliseSubject("eppn", " GA12abc@tum.de ")).toBe("GA12abc@tum.de");
    const h = (subject) => subjectHash({ providerId: 1, subjectSource: "eppn", subject, env });
    expect(h("ga12abc@TUM.DE")).toBe(h("ga12abc@tum.de"));
    expect(h("GA12abc@tum.de")).not.toBe(h("ga12abc@tum.de"));
  });

  it("candidates start with the current version", () => {
    const c = subjectHashCandidates({ providerId: 1, subjectSource: "eppn", subject: "x@tum.de", env });
    expect(c).toEqual([
      { version: 1, hash: subjectHash({ providerId: 1, subjectSource: "eppn", subject: "x@tum.de", env }) },
    ]);
  });
});

describe("configured key versions (rotation and rollback)", () => {
  it("lists every configured SSO_SUBJECT_KEY_V<n>, current first, then the rest descending; empty values do not count", () => {
    expect(
      configuredSubjectKeyVersions({ SSO_SUBJECT_KEY_V1: "a", SSO_SUBJECT_KEY_V3: "c", SSO_SUBJECT_KEY_V2: "" })
    ).toEqual([1, 3]);
    expect(
      configuredSubjectKeyVersions({ SSO_SUBJECT_KEY_V2: "b", SSO_SUBJECT_KEY_V1: "a", SSO_SUBJECT_KEY_V10: "x" })
    ).toEqual([1, 10, 2]);
    expect(configuredSubjectKeyVersions({ SSO_SUBJECT_KEY_V01: "bad", OTHER: "x" })).toEqual([]);
  });

  it("rollback: subject candidates include a version ABOVE the current one when its key is still configured", () => {
    const both = { SSO_SUBJECT_KEY_V1: "k1", SSO_SUBJECT_KEY_V2: "k2" };
    const c = subjectHashCandidates({ providerId: 1, subjectSource: "eppn", subject: "x@tum.de", env: both });
    expect(c.map((x) => x.version)).toEqual([1, 2]);
    expect(c[1].hash).toBe(
      subjectHash({ providerId: 1, subjectSource: "eppn", subject: "x@tum.de", version: 2, env: both })
    );
  });

  it("matchesPendingEmailHash: the row's version only; a row without one falls back to the configured versions", () => {
    const both = { SSO_SUBJECT_KEY_V1: "k1", SSO_SUBJECT_KEY_V2: "k2" };
    const v2 = pendingEmailHash("max@tum.de", { version: 2, env: both });
    expect(matchesPendingEmailHash(["max@tum.de"], v2, { version: 2, env: both })).toBe(true);
    expect(matchesPendingEmailHash(["max@tum.de"], v2, { version: 1, env: both })).toBe(false);
    expect(matchesPendingEmailHash(["max@tum.de"], v2, { version: 2, env: { SSO_SUBJECT_KEY_V1: "k1" } })).toBe(false);
    expect(matchesPendingEmailHash(["max@tum.de"], v2, { version: null, env: both })).toBe(true);
    expect(matchesPendingEmailHash(["max@tum.de"], v2, { version: null, env: { SSO_SUBJECT_KEY_V1: "k1" } })).toBe(
      false
    );
  });
});

describe("pendingEmailHash (register CTL-35)", () => {
  it("is a keyed hex HMAC of the trimmed, lower-cased address, distinct from any subject hash", () => {
    const h = pendingEmailHash("max@tum.de", { env });
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(pendingEmailHash(" Max@TUM.de ", { env })).toBe(h);
    expect(pendingEmailHash("max@tum.de", { env: { SSO_SUBJECT_KEY_V1: "other" } })).not.toBe(h);
    expect(subjectHash({ providerId: 1, subjectSource: "eppn", subject: "max@tum.de", env })).not.toBe(h);
  });
  it("refuses without its key or without an address", () => {
    expect(() => pendingEmailHash("max@tum.de", { env: {} })).toThrow(/SSO_SUBJECT_KEY_V1/);
    expect(() => pendingEmailHash("  ", { env })).toThrow(/empty/);
  });
});

describe("spEntities", () => {
  it("pins production to www.vetta.study whatever the Host header says", () => {
    const req = { headers: { host: "evil.example" } };
    expect(publicOrigin(req, { VERCEL_ENV: "production" })).toBe("https://www.vetta.study");
    expect(
      publicOrigin({ headers: { "x-forwarded-host": "ae-planner-proxy-git-x.vercel.app" } }, { VERCEL_ENV: "preview" })
    ).toBe("https://ae-planner-proxy-git-x.vercel.app");
    expect(publicOrigin({ headers: { host: "localhost:5173" } }, {})).toBe("http://localhost:5173");
    expect(publicOrigin({ headers: { host: "bad host/x" } }, {})).toBe("https://www.vetta.study");
  });

  it("refuses the test entity in production and unknown keys everywhere", () => {
    expect(getSpEntity("test", { env: { VERCEL_ENV: "production" } })).toBeNull();
    expect(getSpEntity("__proto__", { env: {} })).toBeNull();
    const dfn = getSpEntity("dfn", {
      env: { VERCEL_ENV: "production", SSO_SP_DFN_KEY: "k1", SSO_SP_DFN_KEY_NEXT: "k2" },
    });
    expect(dfn).toMatchObject({
      entityId: "https://www.vetta.study/sso/dfn",
      acsUrl: "https://www.vetta.study/api/sso/acs",
      signingKey: "k1",
      decryptionKeys: ["k1", "k2"],
    });
  });
});
