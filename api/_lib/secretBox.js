// Encryption at rest for secrets we must be able to read back (integrations
// spec "Shared server pieces"): connection credentials (I1, purpose
// INTEGRATIONS_SECRET) and, later, students' private feed URLs (I3, purpose
// PERSONAL_FEED). A secret we only need to COMPARE is hashed instead
// (bearerToken.js) — use this module only when the plaintext is needed again.
//
// Format: "v<n>.<iv>.<ciphertext>.<tag>", each part base64url. AES-256-GCM,
// 12-byte random IV, key `<PURPOSE>_KEY_V<n>` (32 bytes, base64) where new
// seals use n = `<PURPOSE>_KEY_CURRENT`. Older versions still open while their
// key stays configured (scripts/secretbox-rekey.mjs re-seals).
//
// The AAD binds a ciphertext to its row ("integration_connections:<tenant>:<slug>"),
// so a value copied into another tenant's row fails to open. Errors carry a
// code only — never plaintext, ciphertext or key material.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGO = "aes-256-gcm";
const SEALED_RE = /^v([0-9]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const PURPOSE_RE = /^[A-Z][A-Z0-9_]{0,40}$/;

export class SecretBoxError extends Error {
  /** @param {"key_missing"|"bad_format"|"auth_failed"} code */
  constructor(code) {
    super(`secretBox: ${code}`);
    this.name = "SecretBoxError";
    this.code = code;
  }
}

function checkPurpose(purpose) {
  if (typeof purpose !== "string" || !PURPOSE_RE.test(purpose)) throw new SecretBoxError("key_missing");
}

/** The key version new seals use, or null when `<PURPOSE>_KEY_CURRENT` is unset/invalid. */
export function currentKeyVersion(purpose, env = process.env) {
  checkPurpose(purpose);
  const n = Number(env[`${purpose}_KEY_CURRENT`]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

function keyFor(purpose, version, env) {
  const raw = env[`${purpose}_KEY_V${version}`];
  const key = typeof raw === "string" ? Buffer.from(raw.trim(), "base64") : null;
  if (!key || key.length !== 32) throw new SecretBoxError("key_missing");
  return key;
}

/** True when the key for `version` is configured and well-formed (never returns it). */
export function hasKey(purpose, version, env = process.env) {
  try {
    checkPurpose(purpose);
    keyFor(purpose, version, env);
    return true;
  } catch {
    return false;
  }
}

/** The version a sealed value was written under, or null if it is not one. */
export function keyVersionOf(sealed) {
  const m = typeof sealed === "string" ? SEALED_RE.exec(sealed) : null;
  return m ? Number(m[1]) : null;
}

/** Seal `plaintext` (string) for `purpose`, bound to `aad`. */
export function seal(plaintext, { purpose, aad, env = process.env }) {
  const version = currentKeyVersion(purpose, env);
  if (version === null) throw new SecretBoxError("key_missing");
  const key = keyFor(purpose, version, env);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v${version}.${iv.toString("base64url")}.${ct.toString("base64url")}.${tag.toString("base64url")}`;
}

/** Open a sealed value; throws SecretBoxError(bad_format | key_missing | auth_failed). */
export function open(sealed, { purpose, aad, env = process.env }) {
  checkPurpose(purpose);
  const m = typeof sealed === "string" ? SEALED_RE.exec(sealed) : null;
  if (!m) throw new SecretBoxError("bad_format");
  const key = keyFor(purpose, Number(m[1]), env);
  const iv = Buffer.from(m[2], "base64url");
  const tag = Buffer.from(m[4], "base64url");
  if (iv.length !== 12 || tag.length !== 16) throw new SecretBoxError("bad_format");
  try {
    const decipher = createDecipheriv(ALGO, key, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(String(aad), "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(m[3], "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretBoxError("auth_failed");
  }
}

/** The AAD of an integration connection's secret. */
export const connectionAad = (tenantId, slug) => `integration_connections:${tenantId}:${slug}`;
