// Guards the PostHog masking config named in docs/analytics-spec.md §12's
// "what not to do" list: "Removing maskTextSelector / mask_all_text (§0) →
// consent covers analytics, not shipping academic records to a processor.
// No test guards this." This test is that guard.
//
// A behavioral test can't observe this: initPostHog() dynamically imports
// posthog-js and only runs when a real key + consent are both present, and
// even then the masking effect is inside a third-party library's rendering,
// not observable state in this app. Source inspection is the honest way to
// pin the exact config this app must always pass to ph.init() — the same
// reason api/courses.rateLimit.test.js pins a literal default rather than
// only testing behavior.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(fileURLToPath(new URL("./posthog.js", import.meta.url)), "utf8");

describe("posthog.js masking config", () => {
  it("masks every rendered text node by default (session replay)", () => {
    expect(SOURCE).toMatch(/session_recording:\s*\{[^}]*maskTextSelector:\s*["']\*["']/);
  });

  it("masks every form input (session replay)", () => {
    expect(SOURCE).toMatch(/session_recording:\s*\{[^}]*maskAllInputs:\s*true/);
  });

  it("masks element text captured by autocapture ($el_text)", () => {
    expect(SOURCE).toMatch(/mask_all_text:\s*true/);
  });

  it("masks element attributes captured by autocapture (emails in aria-label/title)", () => {
    expect(SOURCE).toMatch(/mask_all_element_attributes:\s*true/);
  });
});

// The scrubber is the single choke point that keeps the consent dialog's promise
// honest: our own events table legitimately holds things PostHog must not (the
// university a student typed is required by api/analytics.js:869), and ~50 event
// call sites feed both sinks from one payload. Enforced here so a new field
// cannot leak by omission.
describe("posthog.js property scrubber", () => {
  it("strips identifying and free-text properties from the top level", async () => {
    const { scrubProperties } = await import("./posthog.js");
    const out = scrubProperties({
      email: "student@tum.de",
      name: "A Student",
      university: "Politecnico di Milano",
      programme: "MSc Aerospace",
      grade: 1.3,
      tenant: "tum",
      code: "AE4870",
    });
    expect(out.email).toBeUndefined();
    expect(out.name).toBeUndefined();
    expect(out.university).toBeUndefined();
    expect(out.programme).toBeUndefined();
    expect(out.grade).toBeUndefined();
    // Kept on purpose — founder decision 2026-09-10.
    expect(out.tenant).toBe("tum");
    expect(out.code).toBe("AE4870");
  });

  it("strips the same keys from $set, which is how identify traits arrive", async () => {
    const { scrubProperties } = await import("./posthog.js");
    const out = scrubProperties({ $set: { email: "student@tum.de", name: "A Student", tenant: "tum" } });
    expect(out.$set.email).toBeUndefined();
    expect(out.$set.name).toBeUndefined();
    expect(out.$set.tenant).toBe("tum");
  });

  it("keeps properties.token — it is the PostHog project key, and PostHog 401s a capture without it", async () => {
    const { scrubProperties } = await import("./posthog.js");
    const out = scrubProperties({ token: "project-key-placeholder", email: "student@tum.de" });
    expect(out.token).toBe("project-key-placeholder");
    expect(out.email).toBeUndefined();
  });

  it("is wired into ph.init as sanitize_properties, not merely exported", () => {
    expect(SOURCE).toMatch(/sanitize_properties:\s*scrubProperties/);
  });

  it("survives a null or non-object payload", async () => {
    const { scrubProperties } = await import("./posthog.js");
    expect(scrubProperties(null)).toBeNull();
    expect(scrubProperties(undefined)).toBeUndefined();
  });
});

// Regression: phIdentify called before posthog-js finished loading was queued,
// then replayed through ph.capture(undefined, undefined) — the user was never
// identified. The queued identify must replay as identify, ahead of captures.
async function loadWithConsent(consent) {
  vi.resetModules();
  const ph = { init: vi.fn(), register: vi.fn(), capture: vi.fn(), identify: vi.fn() };
  vi.doMock("posthog-js", () => ({ default: ph }));
  vi.doMock("./env.js", () => ({
    POSTHOG_KEY: "phc_test",
    POSTHOG_HOST: "https://eu.i.posthog.com",
    COMMIT_SHA: "test",
    DEV: false,
  }));
  vi.doMock("./storage.js", () => ({ storage: { get: () => consent, set: () => {} } }));
  const mod = await import("./posthog.js");
  return { ph, mod };
}

function unmockAll() {
  vi.doUnmock("posthog-js");
  vi.doUnmock("./env.js");
  vi.doUnmock("./storage.js");
  vi.resetModules();
}

describe("posthog.js pre-load queue", () => {
  it("replays a queued identify as identify (not capture), once, before queued captures", async () => {
    const { ph, mod } = await loadWithConsent("granted");
    try {
      mod.phCapture("plan_saved", { tenant: "tum" });
      mod.phIdentify("user_1", { tenant: "tum" });
      await vi.waitFor(() => expect(ph.register).toHaveBeenCalled());

      expect(ph.identify).toHaveBeenCalledTimes(1);
      expect(ph.identify).toHaveBeenCalledWith("user_1", { tenant: "tum" });
      expect(ph.capture).toHaveBeenCalledTimes(1);
      expect(ph.capture).toHaveBeenCalledWith("plan_saved", { tenant: "tum" });
      expect(ph.identify.mock.invocationCallOrder[0]).toBeLessThan(ph.capture.mock.invocationCallOrder[0]);
    } finally {
      unmockAll();
    }
  });

  it("neither loads PostHog nor identifies without consent", async () => {
    const { ph, mod } = await loadWithConsent("denied");
    try {
      mod.phIdentify("user_1", { tenant: "tum" });
      await new Promise((r) => setTimeout(r, 20));
      expect(ph.init).not.toHaveBeenCalled();
      expect(ph.identify).not.toHaveBeenCalled();
    } finally {
      unmockAll();
    }
  });
});
