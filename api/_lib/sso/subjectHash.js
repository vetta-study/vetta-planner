// The keyed hash that stands in for a university subject identifier
// (university-login spec §7 design notes). eppn and subject-id are guessable
// (`ga12abc@tum.de`), so a plain sha256 would be reversible by enumeration; an
// HMAC under a server-side key is not.
//
//   subject_hash = HMAC-SHA256(SSO_SUBJECT_KEY_V<version>,
//                              provider_id "\n" subject_source "\n" normalised subject)
//
// The key lives only in the environment (SSO_SUBJECT_KEY_V1 — a NAME here,
// never a value). Losing it orphans every link, so the founder keeps an offline
// copy (spec §10.3). Rotation = add V2, bump CURRENT_SUBJECT_KEY_VERSION, and
// lookups try every configured version (subjectHashCandidates); a login re-keys
// a row upward only. Runbook (register CTL-41): rotate only while no
// pending_link row is outstanding (none unconsumed and unexpired, 15 min), and
// never roll back across a rotation without keeping EVERY version configured.

import { createHmac, timingSafeEqual } from "node:crypto";

export const CURRENT_SUBJECT_KEY_VERSION = 1;

export const SSO_SUBJECT_KEY_PREFIX = "SSO_SUBJECT_KEY_V";

// LTI 1.3 (integrations spec §I5.6) hashes its `sub` with the same
// construction under its own key family, LTI_SUBJECT_KEY_V<n>: pass keyPrefix.
export function subjectKeyEnvName(version, keyPrefix = SSO_SUBJECT_KEY_PREFIX) {
  return `${keyPrefix}${version}`;
}

/**
 * pairwise-id / subject-id: trimmed and lower-cased. The OASIS subject-id
 * profile's comparison rule is "da verificare" (spec §18.12); lower-casing is
 * the conservative reading (DECISION PENDING L-S1-3).
 * eppn: trimmed, scope (after the one "@") lower-cased — a DNS domain, compared
 * case-insensitively, exactly as saml.js scopeOf() accepts it — local part kept,
 * since its case rule is the IdP's. This changed the hash input on 2026-10-20,
 * before any identity existed (sso_identities was not yet created in
 * production); once rows exist, changing a rule here orphans every link.
 * Every other source (persistent NameID, eptid) is byte-exact after trimming.
 */
export function normaliseSubject(subjectSource, raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (subjectSource === "pairwise-id" || subjectSource === "subject-id") return trimmed.toLowerCase();
  if (subjectSource === "eppn") {
    const at = trimmed.lastIndexOf("@");
    return at < 0 ? trimmed : `${trimmed.slice(0, at)}@${trimmed.slice(at + 1).toLowerCase()}`;
  }
  return trimmed;
}

/** Hex HMAC for one key version. Throws when that key is not configured. */
export function subjectHash({
  providerId,
  subjectSource,
  subject,
  version = CURRENT_SUBJECT_KEY_VERSION,
  env = process.env,
  keyPrefix = SSO_SUBJECT_KEY_PREFIX,
}) {
  const name = subjectKeyEnvName(version, keyPrefix);
  const key = env[name];
  if (!key) throw new Error(`${name} is not configured`);
  const normalised = normaliseSubject(subjectSource, subject);
  if (!normalised) throw new Error("empty subject");
  return createHmac("sha256", key).update(`${providerId}\n${subjectSource}\n${normalised}`, "utf8").digest("hex");
}

/**
 * Keyed hash of the address the university sent, stored on a pending_link row
 * that exists BECAUSE a Vetta account already holds that address
 * (register CTL-35). complete-link accepts only a signed-in account whose
 * Clerk-verified addresses hashes to it under the row's key version, so another student's session on
 * the same browser cannot take the identity. Same key as the subject hash; the
 * "email" label keeps the two hash families apart. The address itself is never
 * stored. Throws when the key is not configured (isUsable already requires it).
 */
export function pendingEmailHash(
  email,
  { version = CURRENT_SUBJECT_KEY_VERSION, env = process.env, keyPrefix = SSO_SUBJECT_KEY_PREFIX } = {}
) {
  const name = subjectKeyEnvName(version, keyPrefix);
  const key = env[name];
  if (!key) throw new Error(`${name} is not configured`);
  const normalised = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalised) throw new Error("empty email");
  return createHmac("sha256", key).update(`email\n${normalised}`, "utf8").digest("hex");
}

// The version suffix of a <prefix><n> key name (SSO_SUBJECT_KEY_V3 → 3).
const VERSION_SUFFIX_RE = /^([1-9][0-9]*)$/;

/**
 * Every key version with a non-empty <keyPrefix><n> (default SSO_SUBJECT_KEY_V<n>) in env: the current
 * version first (when configured), then the others highest first. Higher than
 * current counts too — after a Vercel instant rollback to code with a lower
 * CURRENT_SUBJECT_KEY_VERSION, identities re-keyed under the newer version
 * must still be found. The one definition every lookup uses.
 */
export function configuredSubjectKeyVersions(
  env = process.env,
  { keyPrefix = SSO_SUBJECT_KEY_PREFIX, currentVersion = CURRENT_SUBJECT_KEY_VERSION } = {}
) {
  const versions = new Set();
  for (const name of Object.keys(env)) {
    if (!name.startsWith(keyPrefix) || !env[name]) continue;
    const m = VERSION_SUFFIX_RE.exec(name.slice(keyPrefix.length));
    if (m) versions.add(Number(m[1]));
  }
  const rest = [...versions].filter((v) => v !== currentVersion).sort((a, b) => b - a);
  return versions.has(currentVersion) ? [currentVersion, ...rest] : rest;
}

/**
 * Does any of these addresses hash to the pending row's binding? Under exactly
 * the row's key version (`pending_key_version`, written with the row) when it
 * has one and that key is still configured; a row without a version falls back
 * to every configured version. Constant-time comparison. `keyPrefix` /
 * `currentVersion`: the key family (LTI passes its own, api/_lib/lti/identity.js).
 */
export function matchesPendingEmailHash(
  emails,
  storedHash,
  {
    version = null,
    env = process.env,
    keyPrefix = SSO_SUBJECT_KEY_PREFIX,
    currentVersion = CURRENT_SUBJECT_KEY_VERSION,
  } = {}
) {
  if (typeof storedHash !== "string" || !/^[0-9a-f]{64}$/.test(storedHash)) return false;
  const stored = Buffer.from(storedHash, "hex");
  const versions =
    version == null
      ? configuredSubjectKeyVersions(env, { keyPrefix, currentVersion })
      : env[subjectKeyEnvName(version, keyPrefix)]
        ? [version]
        : [];
  for (const v of versions) {
    for (const email of emails) {
      if (typeof email !== "string" || !email.trim()) continue;
      const candidate = Buffer.from(pendingEmailHash(email, { version: v, env, keyPrefix }), "hex");
      if (timingSafeEqual(candidate, stored)) return true;
    }
  }
  return false;
}

/**
 * Every hash this subject may be stored under: the current version first (it
 * throws when that key is missing — fail closed), then every other configured
 * version, older or newer (rotation window, and a rollback to a lower CURRENT).
 * `keyPrefix` / `currentVersion`: each key family rotates on its own clock (LTI
 * passes LTI_SUBJECT_KEY_V / CURRENT_LTI_SUBJECT_KEY_VERSION, api/_lib/lti/identity.js).
 */
export function subjectHashCandidates({
  providerId,
  subjectSource,
  subject,
  env = process.env,
  keyPrefix = SSO_SUBJECT_KEY_PREFIX,
  currentVersion = CURRENT_SUBJECT_KEY_VERSION,
}) {
  const base = { providerId, subjectSource, subject, env, keyPrefix };
  const out = [{ version: currentVersion, hash: subjectHash({ ...base, version: currentVersion }) }];
  for (const v of configuredSubjectKeyVersions(env, { keyPrefix, currentVersion })) {
    if (v !== currentVersion) out.push({ version: v, hash: subjectHash({ ...base, version: v }) });
  }
  return out;
}
