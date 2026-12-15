import { describe, expect, it } from "vitest";
import { hexDigestsMatch, mintToken, randomToken, sha256Hex } from "./bearerToken.js";

describe("bearerToken", () => {
  it("mints a 43-char base64url token and its sha256 verifier", () => {
    const { token, hash } = mintToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(sha256Hex(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(randomToken()).not.toBe(randomToken());
  });

  it("prepends a prefix and hashes the whole token", () => {
    const { token, hash } = mintToken({ prefix: "vk_live_abcdefghij_" });
    expect(token).toMatch(/^vk_live_abcdefghij_[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(sha256Hex(token));
  });

  it("hashes deterministically", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("compares two hex digests in constant time and refuses malformed input", () => {
    const h = sha256Hex("x");
    expect(hexDigestsMatch(h, h)).toBe(true);
    expect(hexDigestsMatch(h, sha256Hex("y"))).toBe(false);
    expect(hexDigestsMatch(h, null)).toBe(false);
    expect(hexDigestsMatch("zz", "zz")).toBe(false);
    expect(hexDigestsMatch(h, h.slice(0, 63))).toBe(false);
  });

  it("is lowercase-only by default and accepts upper case only when asked", () => {
    const h = sha256Hex("x");
    expect(hexDigestsMatch(h, h.toUpperCase())).toBe(false);
    expect(hexDigestsMatch(h, h.toUpperCase(), { ignoreCase: true })).toBe(true);
  });
});
