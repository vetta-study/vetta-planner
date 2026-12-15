// SAML 2.0 service-provider adapter (university-login spec §8.2 step 5, §8.3,
// §8.4). The signature work is @node-saml/node-saml's (exact version pin and
// xml-crypto / xmldom overrides in package.json, spec §10.4); everything the
// spec lists "on top" is ours, and runs on the VERIFIED assertion only:
//
//   pre-checks on the raw document (before any crypto):
//     size limits, no DOCTYPE, one root <samlp:Response>, exactly one
//     Assertion/EncryptedAssertion anywhere in the document and it is a direct
//     child of the Response, Response Issuer / Destination / InResponseTo /
//     Status, no insecure encryption algorithm (rsa-1_5, 3DES).
//   node-saml: signatures per signature_mode (never both off), decryption,
//     Conditions with 180 s skew, Audience, InResponseTo checked against the
//     request id from OUR transaction row — never node-saml's per-instance cache.
//   post-checks on the verified assertion: Issuer, a bearer
//     SubjectConfirmation addressed to our ACS for our request, IssueInstant
//     at most 10 minutes old (no skew) and not in the future, AuthnInstant
//     within the IdP-session ceiling (maxAuthnAgeMs) and not in the future.
//
// Every failure is an SsoReject with a short code; the reason tag is for logs
// and never carries IdP text, a NameID or an address.

import { SAML } from "@node-saml/node-saml";
import { decryptXml, parseDomFromString, xpath } from "@node-saml/node-saml/lib/xml.js";

const MAX_BODY_BYTES = 256 * 1024;

export const SSO_LIMITS = {
  maxBodyBytes: MAX_BODY_BYTES,
  // The most XML a body within maxBodyBytes can carry as base64 — the bound
  // for a caller that reaches validateSamlResponse without readSamlResponse.
  maxXmlBytes: (MAX_BODY_BYTES / 4) * 3,
  clockSkewMs: 180_000,
  // Freshness of THIS response: IssueInstant, and node-saml's request-id window.
  maxAssertionAgeMs: 600_000,
  // How old the IdP's own login may be. ForceAuthn is off, so a student with a
  // live IdP session (Shibboleth's default is hours) is not asked to log in
  // again and AuthnInstant is when that session began. 12 h bounds it; the
  // response itself still has to be minutes old (maxAssertionAgeMs above).
  maxAuthnAgeMs: 12 * 60 * 60 * 1000,
};

export class SsoReject extends Error {
  constructor(code, reason = "") {
    super(`sso_reject: ${code}${reason ? ` (${reason})` : ""}`);
    this.name = "SsoReject";
    this.code = code;
    this.reason = reason;
  }
}

const invalid = (reason) => new SsoReject("response_invalid", reason);

const NS_PROTOCOL = "urn:oasis:names:tc:SAML:2.0:protocol";
const STATUS_SUCCESS = "urn:oasis:names:tc:SAML:2.0:status:Success";
const BEARER = "urn:oasis:names:tc:SAML:2.0:cm:bearer";
const NAMEID_PERSISTENT = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent";
const NAMEID_UNSPECIFIED = "urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified";
const NAMEID_EMAIL = "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress";
const INSECURE_ALGORITHMS = new Set([
  "http://www.w3.org/2001/04/xmlenc#rsa-1_5",
  "http://www.w3.org/2001/04/xmlenc#tripledes-cbc",
]);

const SIGNATURE_MODES = {
  response: { wantAuthnResponseSigned: true, wantAssertionsSigned: false },
  assertion: { wantAuthnResponseSigned: false, wantAssertionsSigned: true },
  both: { wantAuthnResponseSigned: true, wantAssertionsSigned: true },
};

// ── Step 1: the POST body ────────────────────────────────────────────────────

function bodyField(body, name) {
  if (body == null) return undefined;
  if (Buffer.isBuffer(body)) return new URLSearchParams(body.toString("utf8")).getAll(name);
  if (typeof body === "string") return new URLSearchParams(body).getAll(name);
  if (typeof body === "object") {
    const v = body[name];
    return v === undefined ? [] : Array.isArray(v) ? v : [v];
  }
  return [];
}

function rawBodyLength(body) {
  if (Buffer.isBuffer(body)) return body.length;
  if (typeof body === "string") return Buffer.byteLength(body);
  if (body && typeof body === "object") {
    return Object.values(body).reduce((n, v) => n + Buffer.byteLength(Array.isArray(v) ? v.join("") : String(v)), 0);
  }
  return 0;
}

/** The SAMLResponse field of an ACS POST, or SsoReject("response_invalid"). */
export function readSamlResponse(req) {
  const type = String(req.headers?.["content-type"] || "").toLowerCase();
  if (!type.startsWith("application/x-www-form-urlencoded")) throw invalid("content_type");
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > SSO_LIMITS.maxBodyBytes) throw invalid("body_size");
  if (rawBodyLength(req.body) > SSO_LIMITS.maxBodyBytes) throw invalid("body_size");
  const values = bodyField(req.body, "SAMLResponse");
  if (!values || values.length !== 1 || typeof values[0] !== "string" || !values[0]) throw invalid("no_saml_response");
  return values[0];
}

function decodeResponse(samlResponse) {
  if (typeof samlResponse !== "string" || !/^[A-Za-z0-9+/=\s]+$/.test(samlResponse)) throw invalid("base64");
  if ((samlResponse.length * 3) / 4 > SSO_LIMITS.maxXmlBytes + 4) throw invalid("xml_size");
  const xml = Buffer.from(samlResponse, "base64").toString("utf8");
  if (Buffer.byteLength(xml) > SSO_LIMITS.maxXmlBytes) throw invalid("xml_size");
  if (/<!DOCTYPE/i.test(xml)) throw invalid("doctype");
  return xml;
}

// ── Raw-document pre-checks ─────────────────────────────────────────────────

const childElements = (node, local) =>
  Array.from(node.childNodes || []).filter((n) => n.nodeType === 1 && n.localName === local);

/** @returns {Promise<string|null>} the EncryptedAssertion's XML, or null for a plain Assertion */
async function preCheck(xml, { provider, sp, requestId }) {
  let doc;
  try {
    doc = await parseDomFromString(xml);
  } catch {
    throw invalid("xml_parse");
  }
  const root = doc.documentElement;
  if (!root || root.localName !== "Response" || root.namespaceURI !== NS_PROTOCOL) throw invalid("root");
  if (Array.from(doc.childNodes).filter((n) => n.nodeType === 1).length !== 1) throw invalid("root");

  // Signature wrapping hides a second assertion anywhere — Extensions,
  // ds:Object, Status. Count them all, not only the Response's children.
  const assertions = xpath.selectElements(doc, "//*[local-name(.)='Assertion' or local-name(.)='EncryptedAssertion']");
  if (assertions.length !== 1 || assertions[0].parentNode !== root) throw invalid("assertion_count");

  const issuers = childElements(root, "Issuer");
  if (issuers.length !== 1 || issuers[0].textContent.trim() !== provider.idpEntityId) throw invalid("response_issuer");
  if (root.getAttribute("Destination") !== sp.acsUrl) throw invalid("destination");
  if (!requestId || root.getAttribute("InResponseTo") !== requestId) throw invalid("in_response_to");

  const status = childElements(root, "Status")[0];
  const code = status && childElements(status, "StatusCode")[0];
  if (!code || code.getAttribute("Value") !== STATUS_SUCCESS) throw invalid("status");

  for (const m of xpath.selectElements(doc, "//*[local-name(.)='EncryptionMethod']")) {
    if (INSECURE_ALGORITHMS.has(m.getAttribute("Algorithm"))) throw invalid("insecure_algorithm");
  }
  return assertions[0].localName === "EncryptedAssertion" ? assertions[0].toString() : null;
}

// ── node-saml ────────────────────────────────────────────────────────────────

// InResponseTo is checked against the request id stored in OUR transaction row.
// node-saml's default cache is in memory, i.e. per Vercel instance (spec §8.3.4).
function singleRequestCache(requestId) {
  const createdAt = new Date().toISOString();
  return {
    saveAsync: async () => null,
    getAsync: async (key) => (key === requestId ? createdAt : null),
    removeAsync: async () => null,
  };
}

function samlClient(provider, sp, requestId, decryptionPvk) {
  const mode = Object.hasOwn(SIGNATURE_MODES, provider.signatureMode) ? SIGNATURE_MODES[provider.signatureMode] : null;
  if (!mode) throw invalid("signature_mode");
  const certs = provider.idpMetadata?.signingCerts;
  if (!Array.isArray(certs) || certs.length === 0) throw new SsoReject("not_available", "no_signing_certs");
  return new SAML({
    callbackUrl: sp.acsUrl,
    entryPoint: provider.idpMetadata?.ssoUrl,
    issuer: sp.entityId,
    audience: sp.entityId,
    idpCert: certs,
    idpIssuer: provider.idpEntityId,
    ...mode,
    acceptedClockSkewMs: SSO_LIMITS.clockSkewMs,
    validateInResponseTo: "always",
    requestIdExpirationPeriodMs: SSO_LIMITS.maxAssertionAgeMs,
    cacheProvider: singleRequestCache(requestId),
    decryptionPvk: decryptionPvk || undefined,
  });
}

// ── Post-checks on the verified assertion ───────────────────────────────────

const textOf = (node) => (typeof node === "string" ? node : (node?._ ?? "")).trim();

function instantMs(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function checkAge(value, now, maxAgeMs, reason) {
  const ms = instantMs(value);
  if (ms == null) throw invalid(reason);
  if (now - ms > maxAgeMs) throw invalid(reason);
  if (ms - now > SSO_LIMITS.clockSkewMs) throw invalid(reason);
}

function postCheck(assertion, { provider, sp, requestId, now }) {
  if (!assertion) throw invalid("no_assertion");
  if (textOf(assertion.Issuer?.[0]) !== provider.idpEntityId) throw invalid("assertion_issuer");
  checkAge(assertion.$?.IssueInstant, now, SSO_LIMITS.maxAssertionAgeMs, "issue_instant");
  const authn = assertion.AuthnStatement?.[0];
  checkAge(authn?.$?.AuthnInstant, now, SSO_LIMITS.maxAuthnAgeMs, "authn_instant");
  if (!assertion.Conditions?.[0]) throw invalid("conditions");

  const confirmations = assertion.Subject?.[0]?.SubjectConfirmation ?? [];
  const bearer = confirmations.some((c) => {
    const data = c.SubjectConfirmationData?.[0]?.$;
    const notOnOrAfter = instantMs(data?.NotOnOrAfter);
    return (
      c.$?.Method === BEARER &&
      data?.Recipient === sp.acsUrl &&
      data?.InResponseTo === requestId &&
      notOnOrAfter != null &&
      now - SSO_LIMITS.clockSkewMs < notOnOrAfter
    );
  });
  if (!bearer) throw invalid("subject_confirmation");
}

// node-saml's error messages carry IdP text (StatusMessage, the issuer and
// audience it saw), so a reject reason is one of these fixed tags, never the message.
const SAML_LIBRARY_REASONS = [
  [/^Invalid document signature/, "bad_response_signature"],
  [/^Invalid signature from encrypted assertion/, "bad_assertion_signature"],
  [/^Invalid signature/, "bad_signature"],
  [/^Invalid EncryptedAssertion content/, "bad_encrypted_content"],
  [/^No decryption key/, "no_decryption_key"],
  [/^SAML assertion expired/, "expired"],
  [/^SAML assertion not yet valid/, "not_yet_valid"],
  [/^SAML assertion (audience mismatch|has no AudienceRestriction|AudienceRestriction has no Audience)/, "audience"],
  [/^(Unknown|Missing) SAML issuer/, "issuer"],
  [/InResponseTo/i, "in_response_to"],
  [/^(Missing SAML assertion|Cannot obtain assertion)/, "no_assertion"],
];

function libraryReason(err) {
  const message = typeof err?.message === "string" ? err.message : "";
  const hit = SAML_LIBRARY_REASONS.find(([re]) => re.test(message));
  return hit ? `saml:${hit[1]}` : "saml_library";
}

/** The first SP key that decrypts the EncryptedAssertion — one attempt per key, current key first. */
async function pickDecryptionKey(encryptedXml, keys) {
  for (const key of keys) {
    try {
      await decryptXml(encryptedXml, key);
      return key;
    } catch {
      /* not this key: try the rollover key */
    }
  }
  throw invalid("decrypt");
}

/**
 * Validate a base64 SAMLResponse for this provider and request.
 * @returns {Promise<{ nameId: string|null, nameIdFormat: string|null, attributes: object }>}
 */
export async function validateSamlResponse({ samlResponse, provider, sp, requestId, now = Date.now() }) {
  const xml = decodeResponse(samlResponse);
  const encryptedXml = await preCheck(xml, { provider, sp, requestId });

  // Current SP key first, then the rollover key (spec §8.3.4): the key is
  // chosen by decrypting the EncryptedAssertion once up front, and node-saml
  // then validates exactly once. Its failure is final and keeps node-saml's
  // reason (as a fixed tag). A plain Assertion keeps the current key, for an
  // EncryptedID NameID inside it.
  const keys = (sp.decryptionKeys ?? []).filter(Boolean);
  const key = encryptedXml ? await pickDecryptionKey(encryptedXml, keys) : (keys[0] ?? null);
  let profile;
  try {
    ({ profile } = await samlClient(provider, sp, requestId, key).validatePostResponseAsync({
      SAMLResponse: samlResponse,
    }));
  } catch (err) {
    if (err instanceof SsoReject) throw err;
    throw invalid(libraryReason(err));
  }
  if (!profile) throw invalid("saml_library");

  postCheck(profile.getAssertion?.()?.Assertion, { provider, sp, requestId, now });
  return {
    nameId: profile.nameID ?? null,
    nameIdFormat: profile.nameIDFormat ?? null,
    attributes: profile.attributes ?? {},
  };
}

// ── Identity extraction (§8.3 steps 6-7) ────────────────────────────────────

const ATTRIBUTE_NAMES = {
  mail: ["urn:oid:0.9.2342.19200300.100.1.3", "urn:mace:dir:attribute-def:mail"],
  eppn: ["urn:oid:1.3.6.1.4.1.5923.1.1.1.6", "urn:mace:dir:attribute-def:eduPersonPrincipalName"],
  scopedAffiliation: ["urn:oid:1.3.6.1.4.1.5923.1.1.1.9", "urn:mace:dir:attribute-def:eduPersonScopedAffiliation"],
  eptid: ["urn:oid:1.3.6.1.4.1.5923.1.1.1.10", "urn:mace:dir:attribute-def:eduPersonTargetedID"],
  "subject-id": ["urn:oasis:names:tc:SAML:attribute:subject-id"],
  "pairwise-id": ["urn:oasis:names:tc:SAML:attribute:pairwise-id"],
};

function attributeValues(attributes, key) {
  const out = [];
  for (const name of ATTRIBUTE_NAMES[key]) {
    if (!Object.hasOwn(attributes, name)) continue;
    const raw = attributes[name];
    for (const v of Array.isArray(raw) ? raw : [raw]) {
      // eduPersonTargetedID carries a <saml:NameID> element as its value.
      const s = typeof v === "string" ? v : textOf(v?.NameID?.[0]);
      if (typeof s === "string" && s.trim()) out.push(s.trim());
    }
  }
  return out;
}

function scopeOf(value) {
  const m = /^[^@\s]+@([A-Za-z0-9.-]+)$/.exec(value);
  return m ? m[1].toLowerCase() : null;
}

function idpScopes(provider) {
  const scopes = provider.idpMetadata?.scopes;
  return Array.isArray(scopes) ? scopes.filter((s) => typeof s === "string").map((s) => s.toLowerCase()) : [];
}

function inScopes(domain, scopes) {
  return scopes.some((s) => domain === s || domain.endsWith(`.${s}`));
}

const missing = (reason) => new SsoReject("attribute_missing", reason);

function subjectFrom(validated, provider, scopes) {
  const source = provider.subjectSource;
  if (source === "persistent-nameid") {
    // Mock SAML, the preview test IdP (spec §12.1), sends an email-format NameID.
    // Accepted only from a test IdP — and a test IdP is never usable in production.
    const formatOk =
      validated.nameIdFormat === NAMEID_PERSISTENT || (provider.isTestIdp && validated.nameIdFormat === NAMEID_EMAIL);
    if (!formatOk || !validated.nameId?.trim()) throw missing("subject");
    return validated.nameId.trim();
  }
  if (source === "eptid") {
    const values = attributeValues(validated.attributes, "eptid");
    if (values.length !== 1) throw missing("subject");
    return values[0];
  }
  if (source === "pairwise-id" || source === "subject-id" || source === "eppn") {
    const values = attributeValues(validated.attributes, source);
    if (values.length !== 1) throw missing("subject");
    const scope = scopeOf(values[0]);
    // A scoped identifier the IdP may not vouch for is no identifier at all.
    if (!scope || !scopes.includes(scope)) throw missing("subject_scope");
    return values[0];
  }
  throw missing("subject_source");
}

// Test IdPs only (refused in production): Mock SAML names its attribute plainly
// ("email") and puts the address in the NameID (§12.1; attribute name da verificare).
function mailCandidates(validated, provider) {
  const values = attributeValues(validated.attributes, "mail");
  if (!provider.isTestIdp) return values;
  for (const name of ["email", "mail"]) {
    const v = validated.attributes?.[name];
    for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string" && x.trim()) values.push(x.trim());
  }
  if (validated.nameIdFormat === NAMEID_EMAIL && validated.nameId) values.push(validated.nameId.trim());
  return values;
}

/**
 * The identity this provider's verified response asserts.
 * @returns {{ subject: string, mail: string|null, affiliations: string[] }}
 */
export function extractIdentity(validated, provider) {
  const scopes = idpScopes(provider);
  const subject = subjectFrom(validated, provider, scopes);

  const affiliations = [];
  for (const v of attributeValues(validated.attributes, "scopedAffiliation")) {
    const scope = scopeOf(v);
    const value = v.split("@")[0].toLowerCase();
    if (scope && scopes.includes(scope) && /^[a-z-]{1,32}$/.test(value) && !affiliations.includes(value)) {
      affiliations.push(value);
    }
  }

  // Pseudonymous mode never reads mail, even when the IdP releases it.
  if (provider.identityMode !== "email") return { subject, mail: null, affiliations };

  const allowed = (Array.isArray(provider.allowedEmailDomains) ? provider.allowedEmailDomains : [])
    .filter((d) => typeof d === "string")
    .map((d) => d.toLowerCase())
    .filter((d) => inScopes(d, scopes));
  const mail = mailCandidates(validated, provider)
    .map((m) => m.toLowerCase())
    .find((m) => {
      const domain = scopeOf(m);
      return domain && allowed.includes(domain);
    });
  if (!mail) throw missing("mail");
  return { subject, mail, affiliations };
}

// ── AuthnRequest (§8.2 step 5) ───────────────────────────────────────────────

/**
 * HTTP-Redirect URL to the IdP. Signed with the SP key when the IdP's metadata
 * asks for signed requests; ForceAuthn off; NameIDPolicy per subject_source;
 * RelayState is the caller's random value (never the cookie nonce).
 */
export async function buildAuthnRequestUrl({ provider, sp, requestId, relayState }) {
  const ssoUrl = provider.idpMetadata?.ssoUrl;
  if (typeof ssoUrl !== "string" || !/^https:\/\//.test(ssoUrl)) throw new SsoReject("not_available", "sso_url");
  const wantSigned = provider.idpMetadata?.wantAuthnRequestsSigned === true;
  if (wantSigned && !sp.signingKey) throw new Error("SP signing key is not configured for this entity");
  const saml = new SAML({
    callbackUrl: sp.acsUrl,
    entryPoint: ssoUrl,
    issuer: sp.entityId,
    idpCert: provider.idpMetadata?.signingCerts?.length ? provider.idpMetadata.signingCerts : "unused",
    identifierFormat: provider.subjectSource === "persistent-nameid" ? NAMEID_PERSISTENT : NAMEID_UNSPECIFIED,
    forceAuthn: false,
    disableRequestedAuthnContext: true,
    generateUniqueId: () => requestId,
    signatureAlgorithm: "sha256",
    ...(wantSigned ? { privateKey: sp.signingKey } : {}),
  });
  return saml.getAuthorizeUrlAsync(relayState, undefined, {});
}
