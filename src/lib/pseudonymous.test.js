import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CODE_LENGTH,
  CROCKFORD,
  forgetAllStoredKeys,
  groupSecret,
  isPseudonymousEmail,
  isPseudonymousSlug,
  isPseudonymousTenant,
  KEY_LENGTH,
  KEY_STORAGE_PREFIX,
  normalizeSecret,
  PSEUDONYMOUS_SLUGS,
  pseudonymLabel,
  readStoredKey,
  writeStoredKey,
} from "./pseudonymous.js";

describe("normalizeSecret", () => {
  it("uppercases and strips dashes and spaces", () => {
    expect(normalizeSecret("abcd-efgh-jkmn-pqrs-tvwx", KEY_LENGTH)).toBe("ABCDEFGHJKMNPQRSTVWX");
    expect(normalizeSecret(" abcde fghjk ", CODE_LENGTH)).toBe("ABCDEFGHJK");
  });

  it("maps the look-alikes I and L to 1, O to 0", () => {
    expect(normalizeSecret("ilo00-11111", CODE_LENGTH)).toBe("1100011111");
  });

  it("returns null on the wrong length", () => {
    expect(normalizeSecret("ABCDE-FGHJ", CODE_LENGTH)).toBeNull();
    expect(normalizeSecret("ABCDE-FGHJK-M", CODE_LENGTH)).toBeNull();
  });

  it("returns null when the input holds a U (not in the alphabet)", () => {
    expect(normalizeSecret("ABCDE-FGHJU", CODE_LENGTH)).toBeNull();
  });

  it("returns null for non-strings", () => {
    expect(normalizeSecret(undefined, CODE_LENGTH)).toBeNull();
    expect(normalizeSecret(null, CODE_LENGTH)).toBeNull();
    expect(normalizeSecret(1234567890, CODE_LENGTH)).toBeNull();
    expect(normalizeSecret({}, KEY_LENGTH)).toBeNull();
  });

  it("only ever returns Crockford characters", () => {
    const out = normalizeSecret("a!b@c#d$e%f^g&h*j(k)", CODE_LENGTH);
    expect(out).toBe("ABCDEFGHJK");
    for (const ch of out) expect(CROCKFORD).toContain(ch);
  });
});

describe("groupSecret", () => {
  it("groups a key in 4s and a code in 5s", () => {
    expect(groupSecret("ABCDEFGHJKMNPQRSTVWX")).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
    expect(groupSecret("ABCDEFGHJK")).toBe("ABCDE-FGHJK");
  });

  it("returns other lengths unchanged and non-strings as null", () => {
    expect(groupSecret("ABC")).toBe("ABC");
    expect(groupSecret(undefined)).toBeNull();
  });
});

describe("isPseudonymousEmail / pseudonymLabel", () => {
  it("matches the ID-account domain case-insensitively", () => {
    expect(isPseudonymousEmail("s-7kq4m9xp@anon.vetta.study")).toBe(true);
    expect(isPseudonymousEmail("S-7KQ4M9XP@ANON.VETTA.STUDY")).toBe(true);
  });

  it("rejects look-alikes and non-strings", () => {
    expect(isPseudonymousEmail("x@anon.vetta.study.evil.com")).toBe(false);
    expect(isPseudonymousEmail("x@evilanon.vetta.study")).toBe(false);
    expect(isPseudonymousEmail("student@tum.de")).toBe(false);
    expect(isPseudonymousEmail("")).toBe(false);
    expect(isPseudonymousEmail(undefined)).toBe(false);
    expect(isPseudonymousEmail(null)).toBe(false);
  });

  it("labels only ID-account addresses", () => {
    expect(pseudonymLabel("s-7kq4m9xp@anon.vetta.study")).toBe("s-7kq4m9xp");
    expect(pseudonymLabel("someone@example.com")).toBeNull();
    expect(pseudonymLabel(undefined)).toBeNull();
  });
});

describe("tenant checks", () => {
  it("isPseudonymousTenant needs the flag to be exactly true", () => {
    expect(isPseudonymousTenant({ featureFlags: { pseudonymousStudents: true } })).toBe(true);
    expect(isPseudonymousTenant({ featureFlags: { pseudonymousStudents: "true" } })).toBe(false);
    expect(isPseudonymousTenant({ featureFlags: null })).toBe(false);
    expect(isPseudonymousTenant({})).toBe(false);
    expect(isPseudonymousTenant(null)).toBe(false);
  });

  // The IDE pilot is the only ID-account tenant; the existing tenants must never be listed.
  it("PSEUDONYMOUS_SLUGS lists only the IDE pilot", () => {
    expect(PSEUDONYMOUS_SLUGS).toEqual(["tudelft-ide"]);
    expect(isPseudonymousSlug("tudelft-ide")).toBe(true);
    for (const slug of ["tum", "tum-sandbox", "tudelft"]) {
      expect(isPseudonymousSlug(slug)).toBe(false);
    }
    expect(isPseudonymousSlug(undefined)).toBe(false);
  });
});

// The Web Storage surface the helpers use, including .length/.key(i).
function makeLocalStorage() {
  const store = {};
  return {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
    key: (i) => Object.keys(store)[i] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
}

describe("stored-key helpers", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeLocalStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("round-trips a key and forgets every stored key", () => {
    expect(writeStoredKey("pilot", "ABCD-EFGH-JKMN-PQRS-TVWX")).toBe(true);
    expect(writeStoredKey("other", "ABCD-EFGH-JKMN-PQRS-TVW0")).toBe(true);
    localStorage.setItem("aePlanner.pilot.v1", "{}");
    expect(readStoredKey("pilot")).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
    forgetAllStoredKeys();
    expect(readStoredKey("pilot")).toBeNull();
    expect(readStoredKey("other")).toBeNull();
    expect(localStorage.getItem("aePlanner.pilot.v1")).toBe("{}");
  });

  it("ignores a stored value that is not a well-formed key", () => {
    localStorage.setItem(`${KEY_STORAGE_PREFIX}pilot`, "not-a-key");
    expect(readStoredKey("pilot")).toBeNull();
  });

  it("returns null / false instead of throwing when storage throws", () => {
    const boom = () => {
      throw new Error("SecurityError");
    };
    vi.stubGlobal("localStorage", {
      getItem: boom,
      setItem: boom,
      removeItem: boom,
      key: boom,
      get length() {
        throw new Error("SecurityError");
      },
    });
    expect(readStoredKey("pilot")).toBeNull();
    expect(writeStoredKey("pilot", "ABCD-EFGH-JKMN-PQRS-TVWX")).toBe(false);
    expect(() => forgetAllStoredKeys()).not.toThrow();
  });
});
