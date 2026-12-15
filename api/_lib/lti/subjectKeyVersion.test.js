// The LTI subject-key family rotates on its own clock: bumping the SSO
// CURRENT_SUBJECT_KEY_VERSION (to rotate SSO_SUBJECT_KEY_V<n>) must neither
// take every LTI platform dark nor rekey lti_identities.

import { describe, expect, it, vi } from "vitest";

vi.mock("../sso/subjectHash.js", async (importOriginal) => ({
  ...(await importOriginal()),
  CURRENT_SUBJECT_KEY_VERSION: 2,
}));

import { configuredSubjectKeyVersions } from "../sso/subjectHash.js";
import { CURRENT_LTI_SUBJECT_KEY_VERSION, LTI_SUBJECT_KEY_PREFIX, ltiSubjectHashes } from "./identity.js";
import { isPlatformUsable } from "./platforms.js";
import { toolKeyPem } from "./testing/fixturePlatform.js";

const env = { LTI_SUBJECT_KEY_V1: "lti-key-1", LTI_TOOL_KEY_CURRENT: toolKeyPem(), VERCEL_ENV: "production" };
const platform = {
  status: "live",
  isTest: false,
  deploymentIds: ["1"],
  tenant: { flags: { lti: true } },
};

describe("LTI subject key version", () => {
  it("an SSO key rotation leaves LTI platforms usable on LTI_SUBJECT_KEY_V1", () => {
    expect(isPlatformUsable(platform, { env })).toBe(true);
  });

  it("an SSO key rotation does not move LTI hashes to version 2", () => {
    expect(ltiSubjectHashes(1, "sub-1", env).map((c) => c.version)).toEqual([1]);
  });
});

describe("configured LTI key versions (rollback-safe lookups)", () => {
  const lti = { keyPrefix: LTI_SUBJECT_KEY_PREFIX, currentVersion: CURRENT_LTI_SUBJECT_KEY_VERSION };
  it("lists every configured LTI_SUBJECT_KEY_V<n>, current first, never the SSO family", () => {
    const env = { LTI_SUBJECT_KEY_V3: "c", LTI_SUBJECT_KEY_V1: "a", LTI_SUBJECT_KEY_V2: "", SSO_SUBJECT_KEY_V2: "s" };
    expect(configuredSubjectKeyVersions(env, lti)).toEqual([1, 3]);
    expect(configuredSubjectKeyVersions(env)).toEqual([2]);
  });

  it("an identity re-keyed under a NEWER version is still found after a rollback (V2 configured, current 1)", () => {
    const env = { LTI_SUBJECT_KEY_V1: "a", LTI_SUBJECT_KEY_V2: "b" };
    expect(ltiSubjectHashes(1, "sub-1", env).map((c) => c.version)).toEqual([1, 2]);
  });
});
