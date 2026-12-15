// id_token validation vectors (integrations spec §I5.5, §I5.10): every rule
// rejects on its own, and only a fully valid token comes back as a launch.

import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { CLAIM, decodeJws, LtiReject, MESSAGE, signJwt, verifyIdToken } from "./jwt.js";
import {
  baseClaims,
  CLIENT_ID,
  DEPLOYMENT_ID,
  ISSUER,
  LAUNCH_URL,
  makePlatformKeys,
  mintHs256WithPublicKey,
  mintIdToken,
  mintUnsigned,
} from "./testing/fixturePlatform.js";

const NONCE = "n".repeat(43);
const NONCE_HASH = createHash("sha256").update(NONCE).digest("hex");
const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
const PLATFORM = { issuer: ISSUER, clientId: CLIENT_ID, deploymentIds: [DEPLOYMENT_ID] };

let keys;
let otherKeys;
beforeAll(() => {
  keys = makePlatformKeys();
  otherKeys = makePlatformKeys();
});

function verify(token, over = {}) {
  return verifyIdToken(token, {
    platform: PLATFORM,
    getKey: async (kid) => (kid === keys.kid ? keys.publicKey : null),
    nonceHash: NONCE_HASH,
    launchUrl: LAUNCH_URL,
    now: NOW,
    ...over,
  });
}

const claims = (over) => baseClaims({ nonce: NONCE, now: NOW, ...over });
const signed = (over, header) => mintIdToken(keys, claims(over), header);

async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(LtiReject);
    return { code: err.code, reason: err.reason };
  }
  throw new Error("expected a rejection");
}

describe("verifyIdToken — accepts", () => {
  it("a valid resource-link launch and keeps only the listed claims", async () => {
    const launch = await verify(signed());
    expect(launch).toEqual({
      messageType: MESSAGE.resourceLink,
      sub: "moodle-user-42",
      email: "student@tum.de",
      roles: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"],
      contextId: "course-7",
      deploymentId: DEPLOYMENT_ID,
      target: null,
      locale: "en",
      deepLink: null,
    });
  });

  it("a deep-linking request with its return URL and data", async () => {
    const launch = await verify(signed({ messageType: MESSAGE.deepLinking }));
    expect(launch.deepLink).toEqual({
      returnUrl: `${ISSUER}/mod/lti/contentitem_return.php`,
      data: "opaque-platform-data",
    });
  });

  it("aud as a one-entry array without azp, and a multi-entry array with azp", async () => {
    await expect(verify(signed({ aud: [CLIENT_ID] }))).resolves.toBeTruthy();
    await expect(verify(signed({ aud: [CLIENT_ID, "other"], azp: CLIENT_ID }))).resolves.toBeTruthy();
  });

  it("exp within the 60 s skew", async () => {
    const iat = Math.floor(NOW / 1000) - 100;
    await expect(verify(signed({ iat, exp: Math.floor(NOW / 1000) - 30 }))).resolves.toBeTruthy();
  });
});

describe("verifyIdToken — signature and header", () => {
  it("rejects alg none — empty signature and with a filler signature", async () => {
    const unsigned = mintUnsigned(keys, claims());
    expect(await rejection(verify(unsigned))).toMatchObject({ code: "token_invalid", reason: "format" });
    expect(await rejection(verify(`${unsigned}AAAA`))).toMatchObject({ code: "token_invalid", reason: "alg" });
  });

  it("rejects HS256 signed with the platform's public key (key confusion)", async () => {
    expect(await rejection(verify(mintHs256WithPublicKey(keys, claims())))).toMatchObject({
      code: "token_invalid",
      reason: "alg",
    });
  });

  it("rejects a signature by a different key under the right kid", async () => {
    const forged = mintIdToken({ ...otherKeys, kid: keys.kid }, claims());
    expect((await rejection(verify(forged))).code).toBe("signature_invalid");
  });

  it("rejects a tampered payload", async () => {
    const [h, , s] = signed().split(".");
    const p = Buffer.from(JSON.stringify(claims({ sub: "someone-else" }))).toString("base64url");
    expect((await rejection(verify(`${h}.${p}.${s}`))).code).toBe("signature_invalid");
  });

  it("rejects an unknown kid", async () => {
    const token = mintIdToken(otherKeys, claims());
    expect((await rejection(verify(token))).code).toBe("unknown_kid");
  });

  it("rejects a missing kid and a crit header", async () => {
    expect((await rejection(verify(signed({}, { kid: "" })))).reason).toBe("kid");
    expect((await rejection(verify(signed({}, { crit: ["exp"] })))).reason).toBe("crit");
  });

  it("rejects an RSA key under 2048 bits", async () => {
    const weak = makePlatformKeys(1024);
    const token = mintIdToken(weak, claims());
    const out = await rejection(verify(token, { getKey: async () => weak.publicKey }));
    expect(out).toMatchObject({ code: "signature_invalid", reason: "key_size" });
  });

  it("rejects oversize and malformed tokens before any key lookup", async () => {
    let looked = false;
    const getKey = async () => {
      looked = true;
      return keys.publicKey;
    };
    expect((await rejection(verify("a".repeat(17000), { getKey }))).reason).toBe("size");
    expect((await rejection(verify("a.b", { getKey }))).reason).toBe("format");
    expect((await rejection(verify("a.b.c!", { getKey }))).reason).toBe("format");
    expect((await rejection(verify(`${"x".repeat(4)}.${"y".repeat(4)}.zz`, { getKey }))).code).toBe("token_invalid");
    expect(looked).toBe(false);
  });
});

describe("verifyIdToken — claims", () => {
  const cases = [
    ["wrong iss (another tenant's platform)", { iss: "https://other-moodle.example.test" }, "claims_invalid", "iss"],
    ["wrong aud", { aud: "someone-else" }, "claims_invalid", "aud"],
    ["aud array without azp", { aud: [CLIENT_ID, "other"] }, "claims_invalid", "azp"],
    ["azp naming another client", { aud: [CLIENT_ID], azp: "other" }, "claims_invalid", "azp"],
    ["expired", { exp: Math.floor(NOW / 1000) - 61 }, "token_expired", "exp"],
    ["iat in the future", { iat: Math.floor(NOW / 1000) + 120 }, "claims_invalid", "iat_future"],
    [
      "iat too old",
      { iat: Math.floor(NOW / 1000) - 601, exp: Math.floor(NOW / 1000) + 100 },
      "token_expired",
      "iat_old",
    ],
    ["nbf in the future", { nbf: Math.floor(NOW / 1000) + 120 }, "claims_invalid", "nbf"],
    ["nbf not a number", { nbf: "soon" }, "claims_invalid", "nbf"],
    ["wrong nonce (replayed token against a fresh state)", { nonce: "m".repeat(43) }, "nonce_invalid", ""],
    ["missing nonce", { nonce: undefined }, "nonce_invalid", "missing"],
    ["wrong version", { [CLAIM.version]: "1.1" }, "claims_invalid", "version"],
    ["unknown deployment", { [CLAIM.deploymentId]: "99" }, "deployment_unknown", ""],
    ["unknown message type", { [CLAIM.messageType]: "LtiSubmissionReviewRequest" }, "claims_invalid", "message_type"],
    [
      "target_link_uri elsewhere",
      { [CLAIM.targetLinkUri]: "https://evil.example/launch" },
      "claims_invalid",
      "target_link_uri",
    ],
    ["resource link without id", { [CLAIM.resourceLink]: {} }, "claims_invalid", "resource_link"],
    ["anonymous launch (no sub)", { sub: "" }, "claims_invalid", "sub"],
  ];
  it.each(cases)("rejects %s", async (_label, over, code, reason) => {
    const out = await rejection(verify(signed(over)));
    expect(out.code).toBe(code);
    if (reason) expect(out.reason).toBe(reason);
  });

  it("rejects a deep-linking request without a return URL", async () => {
    const token = signed({ messageType: MESSAGE.deepLinking, [CLAIM.deepLinkingSettings]: {} });
    expect((await rejection(verify(token))).reason).toBe("deep_linking_settings");
  });

  it("rejects a deep-linking request whose placement does not accept ltiResourceLink", async () => {
    const settings = (accept) => ({
      messageType: MESSAGE.deepLinking,
      [CLAIM.deepLinkingSettings]: { deep_link_return_url: `${ISSUER}/return`, ...accept },
    });
    for (const accept of [{}, { accept_types: ["link", "html"] }, { accept_types: "ltiResourceLink" }]) {
      expect((await rejection(verify(signed(settings(accept))))).reason).toBe("accept_types");
    }
    await expect(verify(signed(settings({ accept_types: ["link", "ltiResourceLink"] })))).resolves.toBeTruthy();
  });

  it("rejects deep-link data we could not echo back unchanged (> 2048 chars or not a string)", async () => {
    const settings = (data) => ({
      messageType: MESSAGE.deepLinking,
      [CLAIM.deepLinkingSettings]: {
        deep_link_return_url: `${ISSUER}/return`,
        accept_types: ["ltiResourceLink"],
        data,
      },
    });
    expect((await rejection(verify(signed(settings("x".repeat(2049)))))).reason).toBe("deep_link_data");
    expect((await rejection(verify(signed(settings({ a: 1 }))))).reason).toBe("deep_link_data");
    await expect(verify(signed(settings("x".repeat(2048))))).resolves.toBeTruthy();
  });
});

describe("signJwt", () => {
  it("produces an RS256 compact JWS with our kid that verifyIdToken-style parsing accepts", () => {
    const token = signJwt({ a: 1 }, { privateKey: keys.privateKey, kid: "k1" });
    const jws = decodeJws(token);
    expect(jws.header).toEqual({ alg: "RS256", typ: "JWT", kid: "k1" });
    expect(jws.payload).toEqual({ a: 1 });
  });
});
