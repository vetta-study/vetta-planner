import { describe, expect, it } from "vitest";
import { isUsable } from "./providers.js";

const base = {
  status: "live",
  protocol: "saml",
  isTestIdp: false,
  idpEntityId: "https://idp.example.edu/shibboleth",
  spKey: "dfn",
  metadataValidUntil: null,
  idpMetadata: { ssoUrl: "https://idp.example.edu/sso", signingCerts: ["MIIC..."] },
};
const KEYS = { SSO_SUBJECT_KEY_V1: "k", SSO_SP_DFN_KEY: "pem" };
const DEV = { VERCEL_ENV: "preview", CLERK_SECRET_KEY: "sk_test_x", ...KEYS };

describe("isUsable — test IdPs (register CTL-33)", () => {
  it("a real IdP is usable in production and on a preview", () => {
    expect(isUsable(base, { env: { VERCEL_ENV: "production", CLERK_SECRET_KEY: "sk_live_x", ...KEYS } })).toBe(true);
    expect(isUsable(base, { env: DEV })).toBe(true);
  });
  it("a test IdP is usable only off production AND with a Clerk development-instance key", () => {
    const test = { ...base, isTestIdp: true };
    expect(isUsable(test, { env: DEV })).toBe(true);
    expect(isUsable(test, { env: { VERCEL_ENV: "production", CLERK_SECRET_KEY: "sk_test_x", ...KEYS } })).toBe(false);
    expect(isUsable(test, { env: { VERCEL_ENV: "preview", CLERK_SECRET_KEY: "sk_live_x", ...KEYS } })).toBe(false);
    expect(isUsable(test, { env: { VERCEL_ENV: "preview", ...KEYS } })).toBe(false);
  });
  it("a test IdP is refused wherever DATABASE_URL points at the production Neon endpoint", () => {
    const test = { ...base, isTestIdp: true };
    const prodDb = "postgresql://u:p@ep-prod-example-pooler.eu-central-1.aws.neon.tech/neondb";
    expect(isUsable(test, { env: { ...DEV, DATABASE_URL: prodDb } })).toBe(false);
    expect(isUsable(test, { env: { ...DEV, DATABASE_URL: "postgresql://u:p@ep-other-123.neon.tech/db" } })).toBe(true);
    expect(isUsable(base, { env: { ...DEV, DATABASE_URL: prodDb } })).toBe(true); // a real IdP is unaffected
  });
  it("a well-known public test-IdP entity id counts as a test IdP whatever the row says", () => {
    const mock = { ...base, idpEntityId: "https://saml.example.com/entityid" };
    expect(isUsable(mock, { env: { VERCEL_ENV: "preview", CLERK_SECRET_KEY: "sk_live_x", ...KEYS } })).toBe(false);
    expect(isUsable(mock, { env: DEV })).toBe(true);
  });
});

describe("isUsable — secrets the flow needs are present (fails closed)", () => {
  it("no SSO_SUBJECT_KEY_V1 → unusable", () => {
    expect(isUsable(base, { env: { ...DEV, SSO_SUBJECT_KEY_V1: "" } })).toBe(false);
  });
  it("no current SP key → unusable, whether or not the IdP wants signed AuthnRequests (it also decrypts)", () => {
    const signed = { ...base, idpMetadata: { ...base.idpMetadata, wantAuthnRequestsSigned: true } };
    expect(isUsable(signed, { env: DEV })).toBe(true);
    expect(isUsable(signed, { env: { ...DEV, SSO_SP_DFN_KEY: "" } })).toBe(false);
    expect(isUsable(base, { env: { ...DEV, SSO_SP_DFN_KEY: "" } })).toBe(false);
    // A rollover key alone is not a configured entity.
    expect(isUsable(base, { env: { ...DEV, SSO_SP_DFN_KEY: "", SSO_SP_DFN_KEY_NEXT: "pem2" } })).toBe(false);
  });
  it("an unknown sp_key, or the test entity in production → unusable", () => {
    expect(isUsable({ ...base, spKey: "nope" }, { env: DEV })).toBe(false);
    expect(
      isUsable({ ...base, spKey: "test" }, { env: { ...DEV, VERCEL_ENV: "production", SSO_SP_TEST_KEY: "pem" } })
    ).toBe(false);
  });
});
