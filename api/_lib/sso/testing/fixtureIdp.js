// In-process fixture identity provider for the SSO tests (spec §12.1, first
// row). Never imported by production code. Every key and certificate is
// generated per test run with node:crypto; nothing touches the network.
//
//   makeKeyPair()       RSA key pair + a self-signed X.509 certificate (DER built here)
//   buildResponse(opts) a SAML 2.0 <samlp:Response> as the IdP would POST it
//   signElement(...)    enveloped XML signature over one element (via xml-crypto,
//                       the same code path node-saml verifies with)
//   encryptAssertion()  wraps an assertion in <saml:EncryptedAssertion>
//                       (aes256-gcm content, rsa-oaep-mgf1p key transport)

import { constants, createCipheriv, generateKeyPairSync, publicEncrypt, randomBytes, sign } from "node:crypto";
import { signXml } from "@node-saml/node-saml/lib/xml.js";

// ── Minimal DER encoder for a self-signed certificate ────────────────────────

function derLength(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));

function oid(dotted) {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const out = [40 * a + b];
  for (const v of rest) {
    const chunk = [v & 0x7f];
    for (let x = v >> 7; x > 0; x >>= 7) chunk.unshift((x & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function utcTime(date) {
  const s = date.toISOString().replace(/[-:T]/g, "").slice(2, 14);
  return tlv(0x17, Buffer.from(`${s}Z`, "ascii"));
}

function name(cn) {
  return seq(set(seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(cn, "utf8")))));
}

function selfSignedCertDer({ publicKey, privateKey, cn }) {
  const sha256WithRsa = seq(oid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00]));
  const now = Date.now();
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([0x02]))), // v3
    tlv(0x02, Buffer.concat([Buffer.from([0x01]), randomBytes(8)])), // positive serial
    sha256WithRsa,
    name(cn),
    seq(utcTime(new Date(now - 86_400_000)), utcTime(new Date(now + 365 * 86_400_000))),
    name(cn),
    publicKey.export({ type: "spki", format: "der" })
  );
  const signature = sign("sha256", tbs, privateKey);
  return seq(tbs, sha256WithRsa, tlv(0x03, Buffer.concat([Buffer.from([0x00]), signature])));
}

/** { privateKeyPem, publicKeyPem, certPem, certBase64 } — 2048-bit for test speed. */
export function makeKeyPair(cn = "fixture-idp.example.test") {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = selfSignedCertDer({ publicKey, privateKey, cn });
  const certBase64 = der.toString("base64");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    certBase64,
    certPem: `-----BEGIN CERTIFICATE-----\n${certBase64.match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`,
  };
}

// ── Response builder ─────────────────────────────────────────────────────────

const NS_P = "urn:oasis:names:tc:SAML:2.0:protocol";
const NS_A = "urn:oasis:names:tc:SAML:2.0:assertion";

export const ATTR = {
  mail: "urn:oid:0.9.2342.19200300.100.1.3",
  eppn: "urn:oid:1.3.6.1.4.1.5923.1.1.1.6",
  scopedAffiliation: "urn:oid:1.3.6.1.4.1.5923.1.1.1.9",
  eptid: "urn:oid:1.3.6.1.4.1.5923.1.1.1.10",
  subjectId: "urn:oasis:names:tc:SAML:attribute:subject-id",
  pairwiseId: "urn:oasis:names:tc:SAML:attribute:pairwise-id",
};

// Milliseconds kept: truncating to whole seconds would shift the 179 s / 9:59 boundary tests by up to 1 s.
const iso = (ms) => new Date(ms).toISOString();
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function attributeXml(nameUri, values) {
  const vals = (Array.isArray(values) ? values : [values])
    .map((v) =>
      typeof v === "object" && v.raw
        ? `<saml:AttributeValue>${v.raw}</saml:AttributeValue>`
        : `<saml:AttributeValue>${esc(v)}</saml:AttributeValue>`
    )
    .join("");
  return `<saml:Attribute Name="${esc(nameUri)}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:uri">${vals}</saml:Attribute>`;
}

/**
 * Build an assertion and its Response (unsigned). Every field the validator
 * checks is overridable, so each attack in the corpus is one option away.
 */
export function buildAssertion(o) {
  const now = o.now ?? Date.now();
  const issueInstant = o.issueInstant ?? now;
  const nameIdXml =
    o.nameIdRaw ??
    `<saml:NameID Format="${esc(o.nameIdFormat ?? "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent")}">${esc(o.nameId ?? "fixture-persistent-id")}</saml:NameID>`;
  const attrs = Object.entries(o.attributes ?? {})
    .map(([k, v]) => attributeXml(ATTR[k] ?? k, v))
    .join("");
  const notBefore = o.notBefore ?? now - 60_000;
  const notOnOrAfter = o.notOnOrAfter ?? now + 300_000;
  const subjectNotOnOrAfter = o.subjectNotOnOrAfter ?? now + 300_000;
  const inResponseTo =
    o.subjectInResponseTo === null ? "" : ` InResponseTo="${esc(o.subjectInResponseTo ?? o.inResponseTo)}"`;
  return (
    `<saml:Assertion xmlns:saml="${NS_A}" ID="${esc(o.assertionId ?? `_a${randomBytes(16).toString("hex")}`)}" Version="2.0" IssueInstant="${iso(issueInstant)}">` +
    `<saml:Issuer>${esc(o.assertionIssuer ?? o.issuer)}</saml:Issuer>` +
    `<saml:Subject>${nameIdXml}` +
    `<saml:SubjectConfirmation Method="${esc(o.confirmationMethod ?? "urn:oasis:names:tc:SAML:2.0:cm:bearer")}">` +
    `<saml:SubjectConfirmationData${inResponseTo} NotOnOrAfter="${iso(subjectNotOnOrAfter)}" Recipient="${esc(o.recipient ?? o.acsUrl)}"/>` +
    "</saml:SubjectConfirmation></saml:Subject>" +
    `<saml:Conditions NotBefore="${iso(notBefore)}" NotOnOrAfter="${iso(notOnOrAfter)}">` +
    `<saml:AudienceRestriction><saml:Audience>${esc(o.audience)}</saml:Audience></saml:AudienceRestriction>` +
    "</saml:Conditions>" +
    `<saml:AuthnStatement AuthnInstant="${iso(o.authnInstant ?? issueInstant)}" SessionIndex="_s1">` +
    "<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>" +
    "</saml:AuthnStatement>" +
    (attrs ? `<saml:AttributeStatement>${attrs}</saml:AttributeStatement>` : "") +
    "</saml:Assertion>"
  );
}

export function wrapResponse(o, innerXml) {
  const now = o.now ?? Date.now();
  const inResponseTo = o.inResponseTo === null ? "" : ` InResponseTo="${esc(o.inResponseTo)}"`;
  const status = o.statusCode ?? "urn:oasis:names:tc:SAML:2.0:status:Success";
  return (
    `<samlp:Response xmlns:samlp="${NS_P}" xmlns:saml="${NS_A}" ID="${esc(o.responseId ?? `_r${randomBytes(16).toString("hex")}`)}" Version="2.0" IssueInstant="${iso(o.responseIssueInstant ?? now)}" Destination="${esc(o.destination ?? o.acsUrl)}"${inResponseTo}>` +
    `<saml:Issuer>${esc(o.responseIssuer ?? o.issuer)}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="${esc(status)}"/></samlp:Status>` +
    innerXml +
    "</samlp:Response>"
  );
}

/** Enveloped signature over the element with this ID (exc-c14n, rsa-sha256). */
export function signElement(xml, id, keys, location = "after-issuer") {
  const local = id.startsWith("_a") ? "Assertion" : "Response";
  const xpath = `//*[local-name(.)='${local}' and @ID='${id}']`;
  return signXml(
    xml,
    xpath,
    { reference: `${xpath}/*[local-name(.)='Issuer']`, action: location === "after-issuer" ? "after" : "append" },
    {
      privateKey: keys.privateKeyPem,
      publicCert: keys.certPem,
      signatureAlgorithm: "sha256",
      digestAlgorithm: "sha256",
    }
  );
}

/** <saml:EncryptedAssertion> for `assertionXml`, readable only with spCertKeys' private key. */
export function encryptAssertion(assertionXml, spPublicKeyPem) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(assertionXml, "utf8"), cipher.final()]);
  const content = Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64");
  const wrapped = publicEncrypt(
    { key: spPublicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" },
    key
  ).toString("base64");
  return (
    `<saml:EncryptedAssertion xmlns:saml="${NS_A}">` +
    '<xenc:EncryptedData xmlns:xenc="http://www.w3.org/2001/04/xmlenc#" Type="http://www.w3.org/2001/04/xmlenc#Element">' +
    '<xenc:EncryptionMethod Algorithm="http://www.w3.org/2009/xmlenc11#aes256-gcm"/>' +
    '<ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><xenc:EncryptedKey>' +
    '<xenc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p"/>' +
    `<xenc:CipherData><xenc:CipherValue>${wrapped}</xenc:CipherValue></xenc:CipherData>` +
    "</xenc:EncryptedKey></ds:KeyInfo>" +
    `<xenc:CipherData><xenc:CipherValue>${content}</xenc:CipherValue></xenc:CipherData>` +
    "</xenc:EncryptedData></saml:EncryptedAssertion>"
  );
}

/** Pull the ID attribute out of a built assertion/response string. */
export function idOf(xml) {
  return /\sID="([^"]+)"/.exec(xml)[1];
}

/**
 * Convenience: a complete, valid, base64 SAMLResponse in the requested
 * signature mode ("response" | "assertion" | "both"), optionally encrypted.
 */
export function makeSamlResponse(o) {
  const assertion = buildAssertion(o);
  const aId = idOf(assertion);
  let signedAssertion = assertion;
  if (o.sign === "assertion" || o.sign === "both") signedAssertion = signElement(assertion, aId, o.idpKeys);
  const inner = o.encryptFor ? encryptAssertion(signedAssertion, o.encryptFor) : signedAssertion;
  let response = wrapResponse(o, inner);
  if (o.sign === "response" || o.sign === "both") response = signElement(response, idOf(response), o.idpKeys);
  if (o.mutate) response = o.mutate(response);
  return { xml: response, b64: Buffer.from(response, "utf8").toString("base64") };
}
