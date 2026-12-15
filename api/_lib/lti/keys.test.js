import { createPublicKey, verify } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { decodeJws, signJwt } from "./jwt.js";
import { currentSigningKey, jwkThumbprint, LtiKeyMissing, publicJwks } from "./keys.js";
import { toolKeyPem } from "./testing/fixturePlatform.js";

let current;
let next;
beforeAll(() => {
  current = toolKeyPem();
  next = toolKeyPem();
});

describe("tool keys", () => {
  it("RFC 7638 thumbprint matches the published vector", () => {
    // RFC 7638 §3.1 example key.
    const n =
      "0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAtVT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn64tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FDW2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n91CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINHaQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw";
    expect(jwkThumbprint({ e: "AQAB", n })).toBe("NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs");
  });

  it("missing CURRENT → LtiKeyMissing for signing and for the JWKS", () => {
    expect(() => currentSigningKey({})).toThrow(LtiKeyMissing);
    expect(() => publicJwks({})).toThrow(LtiKeyMissing);
  });

  it("a malformed PEM is reported as missing, without echoing the value", () => {
    try {
      currentSigningKey({ LTI_TOOL_KEY_CURRENT: "-----BEGIN PRIVATE KEY-----\nnope\n-----END PRIVATE KEY-----" });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(LtiKeyMissing);
      expect(err.message).not.toContain("nope");
    }
  });

  it("refuses an RSA key under 2048 bits", () => {
    expect(() => currentSigningKey({ LTI_TOOL_KEY_CURRENT: toolKeyPem(1024) })).toThrow(LtiKeyMissing);
  });

  it("accepts a one-line PEM with literal \\n escapes", () => {
    const oneLine = current.replace(/\n/g, "\\n");
    expect(currentSigningKey({ LTI_TOOL_KEY_CURRENT: oneLine }).kid).toBe(
      currentSigningKey({ LTI_TOOL_KEY_CURRENT: current }).kid
    );
  });

  it("publishes CURRENT then NEXT, public parts only, and signatures verify against the published key", () => {
    const env = { LTI_TOOL_KEY_CURRENT: current, LTI_TOOL_KEY_NEXT: next };
    const { keys } = publicJwks(env);
    expect(keys).toHaveLength(2);
    for (const k of keys) {
      expect(Object.keys(k).sort()).toEqual(["alg", "e", "kid", "kty", "n", "use"]);
      expect(k).toMatchObject({ kty: "RSA", alg: "RS256", use: "sig" });
    }
    const signer = currentSigningKey(env);
    expect(keys[0].kid).toBe(signer.kid);
    const token = signJwt({ x: 1 }, signer);
    const jws = decodeJws(token);
    const pub = createPublicKey({ key: { kty: "RSA", n: keys[0].n, e: keys[0].e }, format: "jwk" });
    expect(verify("RSA-SHA256", Buffer.from(jws.signingInput), pub, jws.signature)).toBe(true);
  });

  it("publishes one key when NEXT equals CURRENT", () => {
    expect(publicJwks({ LTI_TOOL_KEY_CURRENT: current, LTI_TOOL_KEY_NEXT: current }).keys).toHaveLength(1);
  });

  it("a broken NEXT key is skipped, never taking CURRENT off the keyset", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { keys } = publicJwks({ LTI_TOOL_KEY_CURRENT: current, LTI_TOOL_KEY_NEXT: "truncated-pem" });
    expect(keys).toHaveLength(1);
    expect(spy.mock.calls.join(" ")).not.toContain("truncated-pem");
    spy.mockRestore();
  });
});
