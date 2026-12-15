// The LTI test-platform gate mirrors the SSO test-IdP gate: never in
// production, never on a production Clerk instance, and never against the
// production database (register CTL-51 — the third condition was missing).

import { describe, expect, it } from "vitest";
import { isPlatformUsable } from "./platforms.js";
import { toolKeyPem } from "./testing/fixturePlatform.js";

const base = {
  LTI_SUBJECT_KEY_V1: "lti-key-1",
  LTI_TOOL_KEY_CURRENT: toolKeyPem(),
  VERCEL_ENV: "preview",
  CLERK_SECRET_KEY: "sk_test_preview",
  DATABASE_URL: "postgres://u@ep-preview-branch.neon.tech/db",
};
const testPlatform = {
  status: "live",
  isTest: true,
  deploymentIds: ["1"],
  tenant: { flags: { lti: true } },
};

describe("LTI test platform gate", () => {
  it("is usable on a preview with a dev Clerk instance and a non-production database", () => {
    expect(isPlatformUsable(testPlatform, { env: base })).toBe(true);
  });

  it("is refused when the preview is wired to the production database", () => {
    const env = { ...base, DATABASE_URL: "postgres://u@ep-prod-example-pooler.neon.tech/db" };
    expect(isPlatformUsable(testPlatform, { env })).toBe(false);
  });

  it("is refused in production and on a production Clerk instance", () => {
    expect(isPlatformUsable(testPlatform, { env: { ...base, VERCEL_ENV: "production" } })).toBe(false);
    expect(isPlatformUsable(testPlatform, { env: { ...base, CLERK_SECRET_KEY: "sk_live_x" } })).toBe(false);
  });
});
