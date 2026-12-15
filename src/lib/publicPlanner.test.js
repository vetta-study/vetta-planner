// Node environment: window and sessionStorage are stubbed per case, and the
// module is re-imported because it reads the outreach code once at load.
import { afterEach, describe, expect, it, vi } from "vitest";

function stubBrowser(search, stored = {}) {
  const store = { ...stored };
  vi.stubGlobal("window", { location: { search } });
  vi.stubGlobal("sessionStorage", {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
  });
  return store;
}

async function freshModule() {
  vi.resetModules();
  return import("./publicPlanner.js");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getDemoRef", () => {
  it("reads a well-formed ?r= code and keeps it for the tab", async () => {
    const store = stubBrowser("?r=k7m2x9qa");
    const { getDemoRef } = await freshModule();
    expect(getDemoRef()).toBe("k7m2x9qa");
    expect(store["aePlanner.demoRef"]).toBe("k7m2x9qa");
  });

  it("falls back to the code kept earlier in the tab", async () => {
    stubBrowser("", { "aePlanner.demoRef": "abcd1234" });
    const { getDemoRef } = await freshModule();
    expect(getDemoRef()).toBe("abcd1234");
  });

  it.each(["?r=ABCDEFGH", "?r=<script>", "?r=abc", `?r=${"a".repeat(17)}`, ""])("ignores %j", async (search) => {
    stubBrowser(search);
    const { getDemoRef } = await freshModule();
    expect(getDemoRef()).toBeNull();
  });

  it("is null when storage throws", async () => {
    vi.stubGlobal("window", { location: { search: "?r=k7m2x9qa" } });
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const { getDemoRef } = await freshModule();
    expect(getDemoRef()).toBeNull();
  });
});
