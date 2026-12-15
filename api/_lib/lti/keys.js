// Our own LTI tool keys (integrations spec §I5.8). The private keys live only
// in the environment — LTI_TOOL_KEY_CURRENT and, during a rotation,
// LTI_TOOL_KEY_NEXT (NAMES here, PKCS#8 PEM values entered with an editor,
// never in the database, never logged). `kid` is the RFC 7638 JWK thumbprint,
// computed once per process. The JWKS publishes CURRENT and NEXT; only CURRENT
// signs.
//
// Rotation: set NEXT → wait ≥ 48 h (platform keyset caches) → CURRENT := NEXT,
// NEXT := old → after 24 h remove NEXT.

import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { MIN_RSA_BITS } from "./jwt.js";

export const TOOL_KEY_CURRENT = "LTI_TOOL_KEY_CURRENT";
export const TOOL_KEY_NEXT = "LTI_TOOL_KEY_NEXT";

/** A missing or unusable tool key: the dependent action answers 503 lti_key_missing. */
export class LtiKeyMissing extends Error {
  constructor(name) {
    super(`${name} is not configured`);
    this.name = "LtiKeyMissing";
  }
}

const parsed = new Map();

// Vercel's editor keeps real newlines; a value pasted on one line carries "\n".
const normalisePem = (raw) => (raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw);

/** RFC 7638: SHA-256 over {"e","kty","n"} in lexicographic order, base64url. */
export function jwkThumbprint({ e, n }) {
  return createHash("sha256")
    .update(JSON.stringify({ e, kty: "RSA", n }), "utf8")
    .digest("base64url");
}

export function parseToolKey(pem) {
  const privateKey = createPrivateKey({ key: normalisePem(pem), format: "pem" });
  if (privateKey.asymmetricKeyType !== "rsa" || privateKey.asymmetricKeyDetails.modulusLength < MIN_RSA_BITS) {
    throw new Error("LTI tool key must be an RSA key of at least 2048 bits");
  }
  const { n, e } = createPublicKey(privateKey).export({ format: "jwk" });
  const kid = jwkThumbprint({ e, n });
  return { privateKey, kid, jwk: { kty: "RSA", n, e, alg: "RS256", use: "sig", kid } };
}

function loadKey(env, name) {
  const raw = env[name];
  if (typeof raw !== "string" || !raw.trim()) return null;
  if (!parsed.has(raw)) {
    try {
      parsed.set(raw, parseToolKey(raw));
    } catch {
      // Never echo the value; a broken key is the same as a missing one.
      throw new LtiKeyMissing(name);
    }
  }
  return parsed.get(raw);
}

/** { privateKey, kid } for signing. @throws LtiKeyMissing */
export function currentSigningKey(env = process.env) {
  const key = loadKey(env, TOOL_KEY_CURRENT);
  if (!key) throw new LtiKeyMissing(TOOL_KEY_CURRENT);
  return key;
}

// A broken rollover key must not take CURRENT off the keyset: skip it, loudly.
function loadNextKey(env) {
  try {
    return loadKey(env, TOOL_KEY_NEXT);
  } catch {
    console.error(`[lti] ${TOOL_KEY_NEXT} is set but unusable — not published`);
    return null;
  }
}

/** The public JWKS document: CURRENT, then NEXT when set and usable. @throws LtiKeyMissing */
export function publicJwks(env = process.env) {
  const current = currentSigningKey(env);
  const next = loadNextKey(env);
  const keys = [current.jwk];
  if (next && next.kid !== current.kid) keys.push(next.jwk);
  return { keys };
}
