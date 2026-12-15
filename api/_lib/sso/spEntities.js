// Vetta's own SAML service-provider entities (university-login spec §8.9,
// §10.3). One entity per federation, so registrations stay independent and
// SURFconext pairwise identifiers (derived from the SP entityID) never change.
// The entityIDs are permanent names: changing one re-keys every pairwise ID.
//
// Keys and certificates are read from the environment by NAME only. Nothing
// here holds a value; a missing key simply means "this entity cannot decrypt /
// sign", which fails closed at the call site.

const PRODUCTION_ORIGIN = "https://www.vetta.study";

export const SP_ENTITIES = {
  dfn: {
    entityId: "https://www.vetta.study/sso/dfn",
    keyEnv: "SSO_SP_DFN_KEY",
    certEnv: "SSO_SP_DFN_CERT",
    nextKeyEnv: "SSO_SP_DFN_KEY_NEXT",
    nextCertEnv: "SSO_SP_DFN_CERT_NEXT",
  },
  surfconext: {
    entityId: "https://www.vetta.study/sso/surfconext",
    keyEnv: "SSO_SP_SURF_KEY",
    certEnv: "SSO_SP_SURF_CERT",
    nextKeyEnv: "SSO_SP_SURF_KEY_NEXT",
    nextCertEnv: "SSO_SP_SURF_CERT_NEXT",
  },
  // Preview deployments only (Mock SAML, spec §12.1). Refused in production.
  test: {
    entityId: "https://www.vetta.study/sso/test",
    keyEnv: "SSO_SP_TEST_KEY",
    certEnv: "SSO_SP_TEST_CERT",
    nextKeyEnv: null,
    nextCertEnv: null,
    previewOnly: true,
  },
};

export function isProduction(env = process.env) {
  return env.VERCEL_ENV === "production";
}

/**
 * The origin our ACS lives on. Production is pinned to www.vetta.study whatever
 * the Host header says; a preview deployment uses its own host (Mock SAML posts
 * back to the ACS URL in the request — "da verificare", spec §18.10), and local
 * dev uses http for localhost only.
 */
export function publicOrigin(req, env = process.env) {
  if (isProduction(env)) return PRODUCTION_ORIGIN;
  const raw = req?.headers?.["x-forwarded-host"] || req?.headers?.host || "";
  const host = String(raw).split(",")[0].trim().toLowerCase();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) return PRODUCTION_ORIGIN;
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? `http://${host}` : `https://${host}`;
}

/**
 * The resolved SP for one provider row's sp_key, or null when it may not be
 * used here (unknown key, or the test entity in production).
 * signingKey: PEM or null. decryptionKeys: current first, then the rollover key.
 */
export function getSpEntity(spKey, { req, env = process.env } = {}) {
  const def = Object.hasOwn(SP_ENTITIES, spKey) ? SP_ENTITIES[spKey] : null;
  if (!def) return null;
  if (def.previewOnly && isProduction(env)) return null;
  const current = env[def.keyEnv] || null;
  const next = def.nextKeyEnv ? env[def.nextKeyEnv] || null : null;
  return {
    key: spKey,
    entityId: def.entityId,
    acsUrl: `${publicOrigin(req, env)}/api/sso/acs`,
    signingKey: current,
    decryptionKeys: [current, next].filter(Boolean),
  };
}
