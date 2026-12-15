// Tests for the safe localStorage wrapper — happy path plus the blocked /
// private-browsing catch paths (every method must swallow, get returns null).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSENT_KEYS, storage } from "./storage.js";

function makeLocalStorage() {
  const store = {};
  return {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => {
      store[k] = v;
    },
    removeItem: (k) => {
      delete store[k];
    },
    clear: () => {
      for (const k of Object.keys(store)) delete store[k];
    },
  };
}

// clearExcept() iterates via .length/.key(i) — the real Web Storage API
// surface — rather than Object.keys(), so the mock has to support that too.
function makeEnumerableLocalStorage(initial = {}) {
  const store = { ...initial };
  return {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => {
      store[k] = v;
    },
    removeItem: (k) => {
      delete store[k];
    },
    clear: () => {
      for (const k of Object.keys(store)) delete store[k];
    },
    get length() {
      return Object.keys(store).length;
    },
    key: (i) => Object.keys(store)[i] ?? null,
    _store: store,
  };
}

describe("storage — localStorage available", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", makeLocalStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("set then get round-trips a string value", () => {
    storage.set("aePlanner.test", "v1");
    expect(storage.get("aePlanner.test")).toBe("v1");
  });

  it("get returns null for a missing key", () => {
    expect(storage.get("aePlanner.missing")).toBeNull();
  });

  it("remove deletes the key", () => {
    storage.set("aePlanner.test", "v1");
    storage.remove("aePlanner.test");
    expect(storage.get("aePlanner.test")).toBeNull();
  });

  it("clear wipes all keys", () => {
    storage.set("a", "1");
    storage.set("b", "2");
    storage.clear();
    expect(storage.get("a")).toBeNull();
    expect(storage.get("b")).toBeNull();
  });
});

describe("storage.clearExcept", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("preserves the plan blob for every tenant slug and the consent/disclaimer keys, removes everything else under aePlanner.*", () => {
    const mock = makeEnumerableLocalStorage({
      "aePlanner.tudelft.v1": '{"step":3}',
      "aePlanner.tum.v1": '{"step":1}',
      "aePlanner.tum-sandbox.v1": '{"step":2}',
      "aePlanner.consent.v2": "granted",
      "aePlanner.tumConsent.v2": '{"granted":true}',
      "aePlanner.disclaimerAcknowledged.v1": "1",
      "aePlanner.uniCtaDone": "1",
      "aePlanner.tudelft.lang.v1": "de",
      "aePlanner.guideSeen.v1.tudelft": "1",
      "aePlanner.anonId": "abc123",
      // Keys outside the aePlanner.* namespace must never be touched.
      "someOtherApp.token": "keepme",
    });
    vi.stubGlobal("localStorage", mock);

    storage.clearExcept();

    // Preserved: plan blobs for every slug present, plus the three consent keys.
    expect(mock._store["aePlanner.tudelft.v1"]).toBe('{"step":3}');
    expect(mock._store["aePlanner.tum.v1"]).toBe('{"step":1}');
    expect(mock._store["aePlanner.tum-sandbox.v1"]).toBe('{"step":2}');
    for (const key of CONSENT_KEYS) {
      expect(mock._store[key]).toBeDefined();
    }
    // Removed: every other aePlanner.* key.
    expect(mock._store["aePlanner.uniCtaDone"]).toBeUndefined();
    expect(mock._store["aePlanner.tudelft.lang.v1"]).toBeUndefined();
    expect(mock._store["aePlanner.guideSeen.v1.tudelft"]).toBeUndefined();
    expect(mock._store["aePlanner.anonId"]).toBeUndefined();
    // Untouched: keys outside the aePlanner.* namespace.
    expect(mock._store["someOtherApp.token"]).toBe("keepme");
  });

  // An ID account (spec S6) keeps its personal key and "Keep me signed in"
  // choice in storage. "Stuck? Click to reset" must not sign the student out
  // for good: the key cannot be recovered by anyone.
  it("keeps an ID account personal key and ephemeral marker, still removes look-alikes", () => {
    const mock = makeEnumerableLocalStorage({
      "aePlanner.pseudoKey.tudelft-ide": "ABCD-EFGH-JKMN-PQRS-TVWX",
      "aePlanner.pseudoEphemeral.tudelft-ide": "1",
      "aePlanner.pseudoKey.": "no slug",
      "aePlanner.pseudoKeyX.tum": "not the prefix",
      "aePlanner.uniCtaDone": "1",
    });
    vi.stubGlobal("localStorage", mock);

    storage.clearExcept();

    expect(mock._store["aePlanner.pseudoKey.tudelft-ide"]).toBe("ABCD-EFGH-JKMN-PQRS-TVWX");
    expect(mock._store["aePlanner.pseudoEphemeral.tudelft-ide"]).toBe("1");
    expect(mock._store["aePlanner.pseudoKey."]).toBeUndefined();
    expect(mock._store["aePlanner.pseudoKeyX.tum"]).toBeUndefined();
    expect(mock._store["aePlanner.uniCtaDone"]).toBeUndefined();
  });

  it("accepts a custom preserve list instead of the CONSENT_KEYS default", () => {
    const mock = makeEnumerableLocalStorage({
      "aePlanner.tudelft.v1": "plan",
      "aePlanner.consent.v2": "granted", // not in the custom list below — gets removed
      "aePlanner.custom.flag": "keep-me",
    });
    vi.stubGlobal("localStorage", mock);

    storage.clearExcept(["aePlanner.custom.flag"]);

    expect(mock._store["aePlanner.tudelft.v1"]).toBe("plan"); // plan blob always kept
    expect(mock._store["aePlanner.custom.flag"]).toBe("keep-me");
    expect(mock._store["aePlanner.consent.v2"]).toBeUndefined();
  });

  it("survives a localStorage that throws on enumeration (private mode / blocked storage)", () => {
    vi.stubGlobal("localStorage", {
      get length() {
        throw new Error("SecurityError: localStorage blocked");
      },
      key: () => null,
      removeItem: () => {
        throw new Error("should never be called");
      },
    });
    expect(() => storage.clearExcept()).not.toThrow();
  });

  it("survives removeItem throwing partway through and still clears the rest", () => {
    const mock = makeEnumerableLocalStorage({
      "aePlanner.a": "1",
      "aePlanner.b": "2",
    });
    const realRemove = mock.removeItem;
    mock.removeItem = (k) => {
      if (k === "aePlanner.a") throw new Error("QuotaExceededError");
      realRemove(k);
    };
    vi.stubGlobal("localStorage", mock);

    expect(() => storage.clearExcept()).not.toThrow();
    expect(mock._store["aePlanner.b"]).toBeUndefined();
  });

  it("is a no-op when localStorage is undefined entirely", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => storage.clearExcept()).not.toThrow();
  });
});

describe("storage — localStorage blocked (private browsing)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("get returns null when getItem throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError: localStorage blocked");
      },
    });
    expect(storage.get("k")).toBeNull();
  });

  it("set, remove, clear and clearExcept swallow throws", () => {
    const boom = () => {
      throw new Error("QuotaExceededError");
    };
    vi.stubGlobal("localStorage", {
      setItem: boom,
      removeItem: boom,
      clear: boom,
      get length() {
        return boom();
      },
      key: boom,
    });
    expect(() => storage.set("k", "v")).not.toThrow();
    expect(() => storage.remove("k")).not.toThrow();
    expect(() => storage.clear()).not.toThrow();
    expect(() => storage.clearExcept()).not.toThrow();
  });

  it("all methods tolerate localStorage being undefined entirely", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(storage.get("k")).toBeNull();
    expect(() => storage.set("k", "v")).not.toThrow();
    expect(() => storage.remove("k")).not.toThrow();
    expect(() => storage.clear()).not.toThrow();
    expect(() => storage.clearExcept()).not.toThrow();
  });
});
