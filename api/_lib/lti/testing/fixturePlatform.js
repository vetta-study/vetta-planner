// An in-process LTI 1.3 platform for tests: an RSA key pair, its JWKS and
// id_tokens with any claim or header overridden. Never used outside tests.

import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { CLAIM, MESSAGE, signJwt } from "../jwt.js";
import { jwkThumbprint } from "../keys.js";

export const ISSUER = "https://moodle.fixture.example.test";
export const CLIENT_ID = "client-abc";
export const DEPLOYMENT_ID = "1";
export const LAUNCH_URL = "https://www.vetta.study/api/lti/launch";

export function makePlatformKeys(bits = 2048) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: bits });
  const { n, e } = publicKey.export({ format: "jwk" });
  const kid = jwkThumbprint({ n, e });
  return { privateKey, publicKey, kid, jwk: { kty: "RSA", n, e, kid, alg: "RS256", use: "sig" } };
}

export const toolKeyPem = (bits = 2048) =>
  generateKeyPairSync("rsa", { modulusLength: bits }).privateKey.export({ type: "pkcs8", format: "pem" });

export function baseClaims({ nonce, now = Date.now(), messageType = MESSAGE.resourceLink, ...over } = {}) {
  const iat = Math.floor(now / 1000);
  const claims = {
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: "moodle-user-42",
    iat,
    exp: iat + 300,
    nonce,
    email: "Student@TUM.de",
    [CLAIM.messageType]: messageType,
    [CLAIM.version]: "1.3.0",
    [CLAIM.deploymentId]: DEPLOYMENT_ID,
    [CLAIM.targetLinkUri]: LAUNCH_URL,
    [CLAIM.roles]: ["http://purl.imsglobal.org/vocab/lis/v2/membership#Learner"],
    [CLAIM.context]: { id: "course-7" },
    [CLAIM.launchPresentation]: { locale: "en" },
  };
  if (messageType === MESSAGE.resourceLink) claims[CLAIM.resourceLink] = { id: "rl-1" };
  if (messageType === MESSAGE.deepLinking) {
    claims[CLAIM.roles] = ["http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor"];
    claims[CLAIM.deepLinkingSettings] = {
      deep_link_return_url: `${ISSUER}/mod/lti/contentitem_return.php`,
      accept_types: ["ltiResourceLink"],
      data: "opaque-platform-data",
    };
  }
  return { ...claims, ...over };
}

/** An RS256 id_token signed by `keys`; header fields can be overridden (alg, kid, crit…). */
export function mintIdToken(keys, claims, header = {}) {
  if (Object.keys(header).length === 0) return signJwt(claims, { privateKey: keys.privateKey, kid: keys.kid });
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "RS256", typ: "JWT", kid: keys.kid, ...header })}.${b64(claims)}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), keys.privateKey).toString("base64url")}`;
}

/** The HS256 key-confusion forgery: the platform's PUBLIC key used as an HMAC secret. */
export function mintHs256WithPublicKey(keys, claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "HS256", typ: "JWT", kid: keys.kid })}.${b64(claims)}`;
  const secret = keys.publicKey.export({ type: "spki", format: "pem" });
  return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

/** alg "none", empty signature. */
export function mintUnsigned(keys, claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none", kid: keys.kid })}.${b64(claims)}.`;
}
