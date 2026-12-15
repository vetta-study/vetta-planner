// notify() is awaited, un-try/catched, by every incident pipeline call site
// (withErrorHandler.js, api/admin/[action].js, remediate.js) — it must NEVER
// throw. These tests cover the two states that matter most: unconfigured
// (no RESEND_API_KEY, the default in every env) and a send failure.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./logServerEvent.js", () => ({ logServerEvent: vi.fn() }));

describe("notify", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    process.env.RESEND_API_KEY = "";
    process.env.RESEND_FROM = "";
    process.env.ALERT_EMAIL = "";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  it("no-ops silently when Resend env vars are unset", async () => {
    const { notify } = await import("./notify.js");
    const { logServerEvent } = await import("./logServerEvent.js");
    await expect(
      notify({ kind: "opened", incident: { id: "1", scope: "ai", fingerprint: "abc123" } })
    ).resolves.toBeUndefined();
    expect(logServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "notify_skipped",
        payload: expect.objectContaining({ reason: "resend_unconfigured" }),
      })
    );
  });

  it("never throws even if called with no args", async () => {
    const { notify } = await import("./notify.js");
    await expect(notify()).resolves.toBeUndefined();
  });

  it("never throws when the resend send call rejects", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.RESEND_FROM = "alerts@example.com";
    process.env.ALERT_EMAIL = "you@example.com";
    vi.doMock("resend", () => ({
      Resend: class {
        emails = { send: vi.fn().mockRejectedValue(new Error("network down")) };
      },
    }));
    const { notify } = await import("./notify.js");
    const { logServerEvent } = await import("./logServerEvent.js");
    await expect(
      notify({ kind: "escalated", incident: { id: "1", scope: "backend", fingerprint: "xyz" }, detail: "boom" })
    ).resolves.toBeUndefined();
    expect(logServerEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "notify_failed" }));
  });

  it("sends via resend when fully configured and reports no error", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.RESEND_FROM = "alerts@example.com";
    process.env.ALERT_EMAIL = "you@example.com";
    const send = vi.fn().mockResolvedValue({ error: null });
    vi.doMock("resend", () => ({
      Resend: class {
        emails = { send };
      },
    }));
    const { notify } = await import("./notify.js");
    await notify({ kind: "resolved", incident: { id: "1", scope: "ai", fingerprint: "xyz" }, reportMd: "# Report" });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "alerts@example.com",
        to: "you@example.com",
        subject: expect.stringContaining("Incident resolved"),
        text: expect.stringContaining("# Report"),
      })
    );
  });

  it("renders incident id/scope/fingerprint from the nested incident shape all call sites use", async () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.RESEND_FROM = "alerts@example.com";
    process.env.ALERT_EMAIL = "you@example.com";
    const send = vi.fn().mockResolvedValue({ error: null });
    vi.doMock("resend", () => ({
      Resend: class {
        emails = { send };
      },
    }));
    const { notify } = await import("./notify.js");
    await notify({
      kind: "escalated",
      incident: { id: "inc-42", scope: "backend", fingerprint: "fp-xyz" },
      detail: "gate failed",
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.stringContaining("fp=fp-xyz"),
        text: expect.stringContaining("Incident ID: inc-42"),
      })
    );
    expect(send.mock.calls[0][0].text).toContain("Scope: backend");
    expect(send.mock.calls[0][0].text).toContain("Detail: gate failed");
  });
});
