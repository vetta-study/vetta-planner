// LTI 1.3 id_token validation and our own JWT signing (integrations spec
// §I5.5, decision F4: node:crypto only, no JWT library).
//
// verifyIdToken() rejects unless EVERY rule holds, in this order:
//   1. compact JWS, at most 16 KB, three base64url segments, JSON objects;
//   2. header: alg exactly "RS256" (none / HS* / ES* / PS* all refused), a kid,
//      no `crit`;
//   3. the platform's JWKS has that kid, it is an RSA key of at least 2048 bits,
//      and the RSA-SHA256 signature verifies — before any claim is believed;
//   4. iss = platform issuer; aud = client_id (or an array holding it, and then
//      azp = client_id whenever the array has more than one entry or azp is
//      present); exp > now − 60 s; iat ≤ now + 60 s and now − iat ≤ 600 s;
//      nbf (when present) ≤ now + 60 s;
//   5. sha256(nonce) = the hash stored on the (already consumed, single-use)
//      login transaction;
//   6. LTI claims: version 1.3.0; deployment_id registered for the platform;
//      message_type LtiResourceLinkRequest | LtiDeepLinkingRequest;
//      target_link_uri = our launch URL; a resource link id on resource-link
//      launches; deep-linking settings with a return URL and accept_types
//      holding ltiResourceLink on deep-link requests;
//      a non-empty `sub` (anonymous launches refused).
// Only sub, email, roles, context id, the vetta_target custom claim, the
// locale and the deep-link return data leave this module. Nothing is logged.

import { sign, timingSafeEqual, verify } from "node:crypto";
import { hashNonce } from "../sso/transactions.js";

export class LtiReject extends Error {
  constructor(code, reason = "") {
    super(`lti_reject: ${code}${reason ? ` (${reason})` : ""}`);
    this.name = "LtiReject";
    this.code = code;
    this.reason = reason;
  }
}

const LTI = "https://purl.imsglobal.org/spec/lti/claim/";
const LTI_DL = "https://purl.imsglobal.org/spec/lti-dl/claim/";

export const CLAIM = {
  messageType: `${LTI}message_type`,
  version: `${LTI}version`,
  deploymentId: `${LTI}deployment_id`,
  targetLinkUri: `${LTI}target_link_uri`,
  resourceLink: `${LTI}resource_link`,
  roles: `${LTI}roles`,
  context: `${LTI}context`,
  custom: `${LTI}custom`,
  launchPresentation: `${LTI}launch_presentation`,
  deepLinkingSettings: `${LTI_DL}deep_linking_settings`,
  contentItems: `${LTI_DL}content_items`,
  deepLinkData: `${LTI_DL}data`,
};

export const MESSAGE = {
  resourceLink: "LtiResourceLinkRequest",
  deepLinking: "LtiDeepLinkingRequest",
  deepLinkingResponse: "LtiDeepLinkingResponse",
};

const MAX_TOKEN_BYTES = 16 * 1024;
const CLOCK_SKEW_S = 60;
const MAX_TOKEN_AGE_S = 600;
export const MIN_RSA_BITS = 2048;
const SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

const invalid = (reason) => new LtiReject("token_invalid", reason);
const claimsInvalid = (reason) => new LtiReject("claims_invalid", reason);

function parseSegment(segment, reason) {
  let value;
  try {
    value = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw invalid(reason);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(reason);
  return value;
}

/** Split and parse a compact JWS. Throws LtiReject("token_invalid") on any malformation. */
export function decodeJws(token) {
  if (typeof token !== "string" || !token || Buffer.byteLength(token, "utf8") > MAX_TOKEN_BYTES) {
    throw invalid("size");
  }
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((p) => SEGMENT_RE.test(p))) throw invalid("format");
  return {
    header: parseSegment(parts[0], "header"),
    payload: parseSegment(parts[1], "payload"),
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], "base64url"),
  };
}

export function checkHeader(header) {
  if (header.alg !== "RS256") throw invalid("alg");
  if (typeof header.kid !== "string" || !header.kid || header.kid.length > 256) throw invalid("kid");
  if (Object.hasOwn(header, "crit")) throw invalid("crit");
}

export function verifySignature(jws, key) {
  if (key?.asymmetricKeyType !== "rsa") throw new LtiReject("signature_invalid", "key_type");
  if ((key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS) {
    throw new LtiReject("signature_invalid", "key_size");
  }
  if (!verify("RSA-SHA256", Buffer.from(jws.signingInput, "utf8"), key, jws.signature)) {
    throw new LtiReject("signature_invalid");
  }
}

function checkIssuerAudience(c, platform) {
  if (c.iss !== platform.issuer) throw claimsInvalid("iss");
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(platform.clientId)) throw claimsInvalid("aud");
  if ((aud.length > 1 || c.azp !== undefined) && c.azp !== platform.clientId) throw claimsInvalid("azp");
}

function checkTimes(c, nowS) {
  if (!Number.isFinite(c.exp) || c.exp <= nowS - CLOCK_SKEW_S) throw new LtiReject("token_expired", "exp");
  if (!Number.isFinite(c.iat) || c.iat > nowS + CLOCK_SKEW_S) throw claimsInvalid("iat_future");
  if (nowS - c.iat > MAX_TOKEN_AGE_S) throw new LtiReject("token_expired", "iat_old");
  // RFC 7519 §4.1.5: optional, but when present a token MUST NOT be accepted before it.
  if (c.nbf !== undefined && (!Number.isFinite(c.nbf) || c.nbf > nowS + CLOCK_SKEW_S)) {
    throw claimsInvalid("nbf");
  }
}

function sameHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function checkNonce(c, nonceHash) {
  if (typeof c.nonce !== "string" || !c.nonce) throw new LtiReject("nonce_invalid", "missing");
  // The same hash the login step stored (api/_lib/sso/transactions.js hashNonce).
  if (!sameHex(hashNonce(c.nonce), nonceHash)) throw new LtiReject("nonce_invalid");
}

const nonEmpty = (v, max = 1024) => typeof v === "string" && v.trim().length > 0 && v.length <= max;

// LTI-DL: `data` must be echoed back unchanged, so a value we cannot store
// (> 2048) is refused here rather than silently dropped from the response.
// accept_types (required) must allow the one item type we return, or the
// platform would reject our response only after the teacher picked.
function checkDeepLinkingSettings(s) {
  if (!nonEmpty(s?.deep_link_return_url, 2048)) throw claimsInvalid("deep_linking_settings");
  if (!Array.isArray(s.accept_types) || !s.accept_types.includes("ltiResourceLink")) {
    throw claimsInvalid("accept_types");
  }
  if (s.data !== undefined && (typeof s.data !== "string" || s.data.length > 2048)) {
    throw claimsInvalid("deep_link_data");
  }
}

function checkLtiClaims(c, platform, launchUrl) {
  if (c[CLAIM.version] !== "1.3.0") throw claimsInvalid("version");
  const deploymentId = c[CLAIM.deploymentId];
  if (!nonEmpty(deploymentId, 255) || !platform.deploymentIds.includes(deploymentId)) {
    throw new LtiReject("deployment_unknown");
  }
  const type = c[CLAIM.messageType];
  if (type !== MESSAGE.resourceLink && type !== MESSAGE.deepLinking) throw claimsInvalid("message_type");
  if (c[CLAIM.targetLinkUri] !== launchUrl) throw claimsInvalid("target_link_uri");
  if (type === MESSAGE.resourceLink && !nonEmpty(c[CLAIM.resourceLink]?.id, 255)) {
    throw claimsInvalid("resource_link");
  }
  if (type === MESSAGE.deepLinking) checkDeepLinkingSettings(c[CLAIM.deepLinkingSettings]);
  if (!nonEmpty(c.sub, 255)) throw claimsInvalid("sub");
}

/** Every claim rule of §I5.5 over an already signature-verified payload. */
export function validateClaims(claims, { platform, nonceHash, launchUrl, now = Date.now() }) {
  checkIssuerAudience(claims, platform);
  checkTimes(claims, Math.floor(now / 1000));
  checkNonce(claims, nonceHash);
  checkLtiClaims(claims, platform, launchUrl);
}

const stringOrNull = (v, max) => (typeof v === "string" && v.length <= max ? v : null);

/** The only launch data the router sees. */
export function extractLaunch(c) {
  const roles = Array.isArray(c[CLAIM.roles]) ? c[CLAIM.roles].filter((r) => typeof r === "string") : [];
  const email = stringOrNull(c.email, 320)?.trim().toLowerCase() || null;
  const settings = c[CLAIM.deepLinkingSettings];
  return {
    messageType: c[CLAIM.messageType],
    sub: c.sub,
    email,
    roles,
    contextId: stringOrNull(c[CLAIM.context]?.id, 255),
    deploymentId: c[CLAIM.deploymentId],
    target: stringOrNull(c[CLAIM.custom]?.vetta_target, 128),
    locale: stringOrNull(c[CLAIM.launchPresentation]?.locale, 32),
    deepLink:
      c[CLAIM.messageType] === MESSAGE.deepLinking
        ? { returnUrl: settings.deep_link_return_url, data: settings.data ?? null }
        : null,
  };
}

/**
 * Validate a platform id_token end to end. `getKey(kid)` resolves the
 * platform's public KeyObject (or null for an unknown kid).
 * @throws LtiReject
 */
export async function verifyIdToken(token, { platform, getKey, nonceHash, launchUrl, now = Date.now() }) {
  const jws = decodeJws(token);
  checkHeader(jws.header);
  const key = await getKey(jws.header.kid);
  if (!key) throw new LtiReject("unknown_kid");
  verifySignature(jws, key);
  validateClaims(jws.payload, { platform, nonceHash, launchUrl, now });
  return extractLaunch(jws.payload);
}

const b64json = (obj) => Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");

/** RS256 compact JWS under our tool key. */
export function signJwt(payload, { privateKey, kid }) {
  const input = `${b64json({ alg: "RS256", typ: "JWT", kid })}.${b64json(payload)}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input, "utf8"), privateKey).toString("base64url")}`;
}
