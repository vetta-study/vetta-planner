import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { currentKeyVersion, hasKey, keyVersionOf, open, SecretBoxError, seal } from "./secretBox.js";

const k1 = randomBytes(32).toString("base64");
const k2 = randomBytes(32).toString("base64");
const ENV = { TEST_SECRET_KEY_V1: k1, TEST_SECRET_KEY_V2: k2, TEST_SECRET_KEY_CURRENT: "1" };
const opts = (extra = {}) => ({ purpose: "TEST_SECRET", aad: "integration_connections:1:feed", env: ENV, ...extra });

const codeOf = (fn) => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SecretBoxError);
    return err.code;
  }
  return null;
};

describe("secretBox", () => {
  it("round-trips and produces the v<n>.<iv>.<ct>.<tag> format", () => {
    const sealed = seal("s3cret-token", opts());
    expect(sealed).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(open(sealed, opts())).toBe("s3cret-token");
    expect(seal("s3cret-token", opts())).not.toBe(sealed); // random IV
  });

  it("refuses a ciphertext moved to another row (AAD mismatch)", () => {
    const sealed = seal("x", opts());
    expect(codeOf(() => open(sealed, opts({ aad: "integration_connections:2:feed" })))).toBe("auth_failed");
  });

  it("refuses a tampered ciphertext", () => {
    const [v, iv, ct, tag] = seal("hello", opts()).split(".");
    const flipped = Buffer.from(ct, "base64url");
    flipped[0] ^= 1;
    expect(codeOf(() => open([v, iv, flipped.toString("base64url"), tag].join("."), opts()))).toBe("auth_failed");
  });

  it("answers key_missing when the key or the CURRENT pointer is absent", () => {
    expect(codeOf(() => seal("x", opts({ env: {} })))).toBe("key_missing");
    const sealed = seal("x", opts());
    expect(codeOf(() => open(sealed, opts({ env: { TEST_SECRET_KEY_CURRENT: "1" } })))).toBe("key_missing");
    expect(codeOf(() => seal("x", opts({ env: { TEST_SECRET_KEY_CURRENT: "1", TEST_SECRET_KEY_V1: "short" } })))).toBe(
      "key_missing"
    );
  });

  it("seals under CURRENT and still opens older versions", () => {
    const old = seal("a", opts());
    const env2 = { ...ENV, TEST_SECRET_KEY_CURRENT: "2" };
    const fresh = seal("b", opts({ env: env2 }));
    expect(keyVersionOf(old)).toBe(1);
    expect(keyVersionOf(fresh)).toBe(2);
    expect(open(old, opts({ env: env2 }))).toBe("a");
    expect(currentKeyVersion("TEST_SECRET", env2)).toBe(2);
    expect(hasKey("TEST_SECRET", 2, env2)).toBe(true);
    expect(hasKey("TEST_SECRET", 3, env2)).toBe(false);
  });

  it("answers bad_format for anything that is not a sealed value", () => {
    expect(codeOf(() => open("plaintext", opts()))).toBe("bad_format");
    expect(codeOf(() => open(null, opts()))).toBe("bad_format");
    expect(keyVersionOf("nope")).toBeNull();
  });

  it("never puts the plaintext or ciphertext in an error message", () => {
    const sealed = seal("hunter2-plaintext", opts());
    let message = "";
    try {
      open(sealed, opts({ aad: "other" }));
    } catch (err) {
      message = `${err.message} ${err.stack}`;
    }
    expect(message).not.toContain("hunter2");
    expect(message).not.toContain(sealed.split(".")[2]);
  });
});
