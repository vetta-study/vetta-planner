// SAML assertion validation (university-login spec §8.3, §8.4) and the attack
// corpus (§12.2). Everything runs against the in-process fixture IdP with keys
// generated for this run; no network. node-saml is the real library, not a mock.

import { inflateRawSync } from "node:zlib";
import { SAML } from "@node-saml/node-saml";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildAuthnRequestUrl,
  extractIdentity,
  readSamlResponse,
  SSO_LIMITS,
  SsoReject,
  validateSamlResponse,
} from "./saml.js";
import {
  buildAssertion,
  idOf,
  makeKeyPair,
  makeSamlResponse,
  signElement,
  wrapResponse,
} from "./testing/fixtureIdp.js";

const IDP = "https://idp.fixture.example.test/idp/shibboleth";
const ACS = "https://www.vetta.study/api/sso/acs";
const SP_ENTITY = "https://www.vetta.study/sso/test";
const REQUEST_ID = "_0123456789abcdef0123456789abcdef";

let idpKeys;
let otherKeys;
let spKeys;
let otherSpKeys;

beforeAll(() => {
  idpKeys = makeKeyPair("fixture-idp");
  otherKeys = makeKeyPair("attacker");
  spKeys = makeKeyPair("vetta-sp");
  otherSpKeys = makeKeyPair("someone-else-sp");
});

function provider(over = {}) {
  return {
    id: 11,
    tenantId: 3,
    slug: "fixture",
    protocol: "saml",
    status: "live",
    isTestIdp: false,
    idpEntityId: IDP,
    spKey: "test",
    idpMetadata: {
      ssoUrl: "https://idp.fixture.example.test/idp/profile/SAML2/Redirect/SSO",
      signingCerts: [idpKeys.certBase64],
      scopes: ["tum.de", "mytum.de"],
      wantAuthnRequestsSigned: true,
    },
    subjectSource: "persistent-nameid",
    identityMode: "email",
    allowedEmailDomains: ["tum.de", "mytum.de"],
    signatureMode: "response",
    ...over,
  };
}

function sp(over = {}) {
  return {
    key: "test",
    entityId: SP_ENTITY,
    acsUrl: ACS,
    signingKey: spKeys.privateKeyPem,
    decryptionKeys: [spKeys.privateKeyPem],
    ...over,
  };
}

function base(over = {}) {
  return {
    issuer: IDP,
    acsUrl: ACS,
    audience: SP_ENTITY,
    inResponseTo: REQUEST_ID,
    sign: "response",
    idpKeys,
    nameId: "persistent-abc-123",
    attributes: { mail: "max.muster@tum.de", scopedAffiliation: ["student@tum.de", "member@tum.de"] },
    ...over,
  };
}

async function validate(responseOpts = {}, { prov = provider(), spEntity = sp(), requestId = REQUEST_ID } = {}) {
  const { b64 } = makeSamlResponse(base(responseOpts));
  return validateSamlResponse({ samlResponse: b64, provider: prov, sp: spEntity, requestId });
}

async function rejects(promise, code = "response_invalid") {
  const err = await promise.then(
    () => null,
    (e) => e
  );
  expect(err, "expected a rejection").toBeInstanceOf(SsoReject);
  expect(err.code).toBe(code);
  return err;
}

const b64 = (xml) => Buffer.from(xml, "utf8").toString("base64");

describe("happy paths", () => {
  for (const mode of ["response", "assertion", "both"]) {
    it(`accepts a valid response with signature_mode=${mode}`, async () => {
      const out = await validate({ sign: mode }, { prov: provider({ signatureMode: mode }) });
      expect(out.nameId).toBe("persistent-abc-123");
      expect(out.attributes["urn:oid:0.9.2342.19200300.100.1.3"]).toBe("max.muster@tum.de");
    });
    it(`accepts an encrypted assertion with signature_mode=${mode}`, async () => {
      const out = await validate(
        { sign: mode, encryptFor: spKeys.publicKeyPem },
        { prov: provider({ signatureMode: mode }) }
      );
      expect(out.nameId).toBe("persistent-abc-123");
    });
  }

  it("decrypts with the rollover key when the current key does not fit", async () => {
    const out = await validate(
      { encryptFor: spKeys.publicKeyPem },
      { spEntity: sp({ decryptionKeys: [otherSpKeys.privateKeyPem, spKeys.privateKeyPem] }) }
    );
    expect(out.nameId).toBe("persistent-abc-123");
  });

  it("accepts a certificate given as PEM as well as bare base64", async () => {
    const out = await validate(
      {},
      { prov: provider({ idpMetadata: { ...provider().idpMetadata, signingCerts: [idpKeys.certPem] } }) }
    );
    expect(out.nameId).toBe("persistent-abc-123");
  });
});

describe("signature_mode is enforced, never both-off", () => {
  it("mode 'both' refuses a response signed only on the Response", async () => {
    await rejects(validate({ sign: "response" }, { prov: provider({ signatureMode: "both" }) }));
  });
  it("mode 'both' refuses a response signed only on the Assertion", async () => {
    await rejects(validate({ sign: "assertion" }, { prov: provider({ signatureMode: "both" }) }));
  });
  it("mode 'response' refuses a response whose only signature is on the Assertion", async () => {
    await rejects(validate({ sign: "assertion" }, { prov: provider({ signatureMode: "response" }) }));
  });
  it("an unknown signature_mode is refused outright", async () => {
    await rejects(validate({ sign: "both" }, { prov: provider({ signatureMode: "none" }) }));
  });
});

describe("attack corpus (§12.2)", () => {
  it("unsigned response", async () => {
    await rejects(validate({ sign: "none" }));
    await rejects(validate({ sign: "none" }, { prov: provider({ signatureMode: "assertion" }) }));
  });

  it("injected unsigned second assertion after a signed one", async () => {
    const evil = buildAssertion(base({ nameId: "attacker" }));
    await rejects(
      validate(
        { sign: "assertion", mutate: (x) => x.replace("</samlp:Response>", `${evil}</samlp:Response>`) },
        { prov: provider({ signatureMode: "assertion" }) }
      )
    );
  });

  it("signature wrapping: evil assertion first, signed original hidden in Extensions", async () => {
    const a = buildAssertion(base());
    const signed = signElement(a, idOf(a), idpKeys);
    const evil = buildAssertion(base({ nameId: "attacker", assertionId: idOf(a) }));
    const xml = wrapResponse(base(), `<samlp:Extensions>${signed}</samlp:Extensions>${evil}`);
    await rejects(
      validateSamlResponse({
        samlResponse: b64(xml),
        provider: provider({ signatureMode: "assertion" }),
        sp: sp(),
        requestId: REQUEST_ID,
      })
    );
  });

  it("signature wrapping: evil assertion inside a validly signed Response's Signature/Object", async () => {
    const { xml } = makeSamlResponse(base({ sign: "response" }));
    const evil = buildAssertion(base({ nameId: "attacker" }));
    const wrapped = xml.replace(
      /(<\/(?:\w+:)?SignatureValue>)/,
      `$1<Object xmlns="http://www.w3.org/2000/09/xmldsig#">${evil}</Object>`
    );
    await rejects(
      validateSamlResponse({ samlResponse: b64(wrapped), provider: provider(), sp: sp(), requestId: REQUEST_ID })
    );
  });

  it("signature over another element (Reference URI points elsewhere)", async () => {
    const a = buildAssertion(base());
    const signed = signElement(a, idOf(a), idpKeys);
    // Same signature, but the assertion now claims a different ID and a decoy carries the signed one.
    const moved = signed.replace(`ID="${idOf(a)}"`, 'ID="_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"');
    const xml = wrapResponse(base(), moved);
    await rejects(
      validateSamlResponse({
        samlResponse: b64(xml),
        provider: provider({ signatureMode: "assertion" }),
        sp: sp(),
        requestId: REQUEST_ID,
      })
    );
  });

  it("comment injection in NameID: the subject is the whole signed value, never the text before the comment", async () => {
    const { xml } = makeSamlResponse(base({ nameId: "user@tum.de.evil.example", sign: "assertion" }));
    const injected = xml.replace("user@tum.de.evil.example", "user@tum.de<!---->.evil.example");
    const out = await validateSamlResponse({
      samlResponse: b64(injected),
      provider: provider({ signatureMode: "assertion" }),
      sp: sp(),
      requestId: REQUEST_ID,
    });
    expect(out.nameId).toBe("user@tum.de.evil.example");
  });

  it("comment in DigestValue (CVE-2025-29775 pattern) is refused", async () => {
    const assertionId = "_a00000000000000000000000000000001";
    const victim = buildAssertion(base({ assertionId, nameId: "victim" }));
    const forged = buildAssertion(base({ assertionId, nameId: "attacker", issueInstant: undefined }));
    const signedVictim = signElement(victim, assertionId, idpKeys);
    // The digest of the forged content, as the IdP's key would have produced it.
    const forgedDigest = /<(?:\w+:)?DigestValue>([^<]+)</.exec(
      signElement(forged.replace("attacker", "attacker"), assertionId, idpKeys)
    )[1];
    const attacked = signedVictim
      .replace(">victim<", ">attacker<")
      .replace(/<((?:\w+:)?DigestValue)>([^<]+)</, `<$1><!--${forgedDigest}-->$2<`);
    const xml = wrapResponse(base(), attacked);
    await rejects(
      validateSamlResponse({
        samlResponse: b64(xml),
        provider: provider({ signatureMode: "assertion" }),
        sp: sp(),
        requestId: REQUEST_ID,
      })
    );
  });

  it("several SignedInfo elements (CVE-2025-29774 pattern) are refused", async () => {
    const a = buildAssertion(base());
    const signed = signElement(a, idOf(a), idpKeys);
    const signedInfo = /<(\w+:)?SignedInfo>[\s\S]*?<\/(\w+:)?SignedInfo>/.exec(signed)[0];
    const doubled = signed.replace(signedInfo, signedInfo + signedInfo);
    const xml = wrapResponse(base(), doubled);
    await rejects(
      validateSamlResponse({
        samlResponse: b64(xml),
        provider: provider({ signatureMode: "assertion" }),
        sp: sp(),
        requestId: REQUEST_ID,
      })
    );
  });

  it("several References in one SignedInfo are refused", async () => {
    const a = buildAssertion(base());
    const signed = signElement(a, idOf(a), idpKeys);
    const ref = /<(\w+:)?Reference [\s\S]*?<\/(\w+:)?Reference>/.exec(signed)[0];
    const doubled = signed.replace(ref, ref + ref);
    const xml = wrapResponse(base(), doubled);
    await rejects(
      validateSamlResponse({
        samlResponse: b64(xml),
        provider: provider({ signatureMode: "assertion" }),
        sp: sp(),
        requestId: REQUEST_ID,
      })
    );
  });

  it("several root elements", async () => {
    const { xml } = makeSamlResponse(base());
    await rejects(
      validateSamlResponse({ samlResponse: b64(xml + xml), provider: provider(), sp: sp(), requestId: REQUEST_ID })
    );
  });

  it("wrong Issuer on the Response or on the Assertion", async () => {
    await rejects(validate({ responseIssuer: "https://evil.example/idp" }));
    await rejects(validate({ assertionIssuer: "https://evil.example/idp" }));
  });

  it("signed with a certificate that is not in the metadata", async () => {
    await rejects(validate({ idpKeys: otherKeys }));
    await rejects(
      validate({ idpKeys: otherKeys, sign: "assertion" }, { prov: provider({ signatureMode: "assertion" }) })
    );
  });

  it("wrong Audience", async () => {
    await rejects(validate({ audience: "https://www.vetta.study/sso/dfn" }));
  });

  it("wrong Destination or Recipient", async () => {
    await rejects(validate({ destination: "https://evil.example/acs" }));
    await rejects(validate({ recipient: "https://evil.example/acs" }));
  });

  it("missing or wrong InResponseTo (IdP-initiated / another request)", async () => {
    await rejects(validate({ inResponseTo: null, subjectInResponseTo: null }));
    await rejects(
      validate({
        inResponseTo: "_ffffffffffffffffffffffffffffffff",
        subjectInResponseTo: "_ffffffffffffffffffffffffffffffff",
      })
    );
    await rejects(validate({ subjectInResponseTo: "_ffffffffffffffffffffffffffffffff" }));
    await rejects(validate({}, { requestId: null }));
  });

  it("subject confirmation that is not bearer", async () => {
    await rejects(validate({ confirmationMethod: "urn:oasis:names:tc:SAML:2.0:cm:holder-of-key" }));
  });

  it("expired NotOnOrAfter on Conditions or SubjectConfirmationData", async () => {
    await rejects(validate({ notOnOrAfter: Date.now() - 200_000 }));
    await rejects(validate({ subjectNotOnOrAfter: Date.now() - 200_000 }));
  });

  it("DOCTYPE / XXE", async () => {
    const { xml } = makeSamlResponse(base());
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>${xml}`;
    await rejects(
      validateSamlResponse({ samlResponse: b64(xxe), provider: provider(), sp: sp(), requestId: REQUEST_ID })
    );
  });

  it("oversized decoded XML", async () => {
    const { xml } = makeSamlResponse(base());
    const big = xml.replace("</samlp:Response>", `<!--${"x".repeat(SSO_LIMITS.maxXmlBytes)}--></samlp:Response>`);
    await rejects(
      validateSamlResponse({ samlResponse: b64(big), provider: provider(), sp: sp(), requestId: REQUEST_ID })
    );
  });

  it("encrypted assertion for another SP's key", async () => {
    const err = await rejects(validate({ encryptFor: otherSpKeys.publicKeyPem }));
    expect(err.reason).toBe("decrypt");
  });

  it("a failure that is not decryption is not retried with the rollover key and keeps its reason", async () => {
    const err = await rejects(
      validate(
        { encryptFor: spKeys.publicKeyPem, idpKeys: otherKeys },
        { spEntity: sp({ decryptionKeys: [spKeys.privateKeyPem, otherSpKeys.privateKeyPem] }) }
      )
    );
    expect(err.reason).toBe("saml:bad_response_signature");
  });

  it("the rollover key is picked by one decryption up front, and node-saml validates exactly once", async () => {
    const spy = vi.spyOn(SAML.prototype, "validatePostResponseAsync");
    try {
      const out = await validate(
        { encryptFor: spKeys.publicKeyPem },
        { spEntity: sp({ decryptionKeys: [otherSpKeys.privateKeyPem, spKeys.privateKeyPem] }) }
      );
      expect(out.nameId).toBe("persistent-abc-123");
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockClear();
      await rejects(
        validate(
          { encryptFor: spKeys.publicKeyPem, idpKeys: otherKeys },
          { spEntity: sp({ decryptionKeys: [spKeys.privateKeyPem, otherSpKeys.privateKeyPem] }) }
        )
      );
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockClear();
      await rejects(validate({ encryptFor: otherSpKeys.publicKeyPem })); // no key fits: node-saml never runs
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("a non-Success status never reaches node-saml (so no idp_status reason exists)", async () => {
    const spy = vi.spyOn(SAML.prototype, "validatePostResponseAsync");
    try {
      const err = await rejects(validate({ statusCode: "urn:oasis:names:tc:SAML:2.0:status:Responder" }));
      expect(err.reason).toBe("status");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("a plain (unencrypted) bad signature surfaces node-saml's reason as a fixed tag", async () => {
    const err = await rejects(validate({ idpKeys: otherKeys }));
    expect(err.reason).toBe("saml:bad_response_signature");
    expect(err.message).not.toContain("max.muster");
  });

  it("decoded XML larger than the body limit can carry is refused (limit derived from maxBodyBytes)", async () => {
    expect(SSO_LIMITS.maxXmlBytes).toBe((SSO_LIMITS.maxBodyBytes / 4) * 3);
    const { xml } = makeSamlResponse(base());
    // A comment is outside exclusive c14n, so the signature still verifies.
    const padded = xml.replace("</samlp:Response>", `<!--${"x".repeat(200 * 1024)}--></samlp:Response>`);
    const err = await rejects(
      validateSamlResponse({ samlResponse: b64(padded), provider: provider(), sp: sp(), requestId: REQUEST_ID })
    );
    expect(err.reason).toBe("xml_size");
  });

  it("encrypted assertion using rsa-1_5 key transport is refused before decryption", async () => {
    const { xml } = makeSamlResponse(base({ encryptFor: spKeys.publicKeyPem }));
    const weak = xml.replace(
      "http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p",
      "http://www.w3.org/2001/04/xmlenc#rsa-1_5"
    );
    await rejects(
      validateSamlResponse({ samlResponse: b64(weak), provider: provider(), sp: sp(), requestId: REQUEST_ID })
    );
  });

  it("non-Success status", async () => {
    await rejects(validate({ statusCode: "urn:oasis:names:tc:SAML:2.0:status:Responder" }));
  });

  it("not base64 at all", async () => {
    await rejects(
      validateSamlResponse({ samlResponse: "%%%not-base64%%%", provider: provider(), sp: sp(), requestId: REQUEST_ID })
    );
  });
});

describe("replay window and clock skew boundaries (§8.4)", () => {
  // Freeze the clock (Date only — crypto and promises run normally), so a slow
  // CI machine cannot move a 179 s case across the 180 s line.
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: Date.now() }));
  afterEach(() => vi.useRealTimers());
  const now = () => Date.now();
  it("NotBefore 179 s in the future is accepted, 181 s is refused", async () => {
    await expect(validate({ notBefore: now() + 179_000 })).resolves.toBeTruthy();
    await rejects(validate({ notBefore: now() + 181_000 }));
  });
  it("NotOnOrAfter 179 s in the past is accepted, 181 s is refused", async () => {
    await expect(validate({ notOnOrAfter: now() - 179_000 })).resolves.toBeTruthy();
    await rejects(validate({ notOnOrAfter: now() - 181_000 }));
  });
  it("IssueInstant 9:59 old is accepted, 10:01 is refused", async () => {
    await expect(validate({ issueInstant: now() - 599_000 })).resolves.toBeTruthy();
    await rejects(validate({ issueInstant: now() - 601_000 }));
  });
  it("AuthnInstant from a live IdP session (ForceAuthn off) is accepted up to the 12 h ceiling", async () => {
    expect(SSO_LIMITS.maxAuthnAgeMs).toBe(12 * 60 * 60 * 1000);
    await expect(validate({ authnInstant: now() - 601_000 })).resolves.toBeTruthy();
    await expect(validate({ authnInstant: now() - (12 * 3600_000 - 1000) })).resolves.toBeTruthy();
    const err = await rejects(validate({ authnInstant: now() - (12 * 3600_000 + 1000) }));
    expect(err.reason).toBe("authn_instant");
  });
  it("an AuthnInstant beyond the skew in the future is refused", async () => {
    await rejects(validate({ authnInstant: now() + 181_000 }));
  });
  it("a stale IssueInstant is refused even when the IdP session is young", async () => {
    const err = await rejects(validate({ issueInstant: now() - 601_000, authnInstant: now() }));
    expect(err.reason).toBe("issue_instant");
  });
  it("an IssueInstant beyond the skew in the future is refused", async () => {
    await rejects(validate({ issueInstant: now() + 181_000 }));
  });
});

describe("extractIdentity (§8.3 steps 6-7)", () => {
  async function ident(responseOpts, provOver) {
    const prov = provider(provOver);
    const out = await validate(responseOpts, { prov });
    return extractIdentity(out, prov);
  }

  it("email mode: subject from the persistent NameID, mail lower-cased, affiliations unscoped", async () => {
    const id = await ident({
      attributes: { mail: "Max.Muster@TUM.de", scopedAffiliation: ["student@tum.de", "member@tum.de"] },
    });
    expect(id).toEqual({
      subject: "persistent-abc-123",
      mail: "max.muster@tum.de",
      affiliations: ["student", "member"],
    });
  });

  it("scope spoof: faculty@evil.example is dropped", async () => {
    const id = await ident({
      attributes: { mail: "a@tum.de", scopedAffiliation: ["student@tum.de", "faculty@evil.example"] },
    });
    expect(id.affiliations).toEqual(["student"]);
  });

  it("pairwise-id with a foreign scope is no subject at all", async () => {
    await rejects(
      ident({ attributes: { pairwiseId: "abc@evil.example", mail: "a@tum.de" } }, { subjectSource: "pairwise-id" }),
      "attribute_missing"
    );
    const ok = await ident(
      { attributes: { pairwiseId: "ABC@tum.de", mail: "a@tum.de" } },
      { subjectSource: "pairwise-id" }
    );
    expect(ok.subject).toBe("ABC@tum.de");
  });

  it("eppn and subject-id are scope-checked too", async () => {
    await rejects(
      ident({ attributes: { eppn: "ga12abc@evil.example", mail: "a@tum.de" } }, { subjectSource: "eppn" }),
      "attribute_missing"
    );
    expect(
      (await ident({ attributes: { eppn: "ga12abc@tum.de", mail: "a@tum.de" } }, { subjectSource: "eppn" })).subject
    ).toBe("ga12abc@tum.de");
    expect(
      (await ident({ attributes: { subjectId: "x1@mytum.de", mail: "a@tum.de" } }, { subjectSource: "subject-id" }))
        .subject
    ).toBe("x1@mytum.de");
  });

  it("eptid reads the NameID inside the attribute value", async () => {
    const raw = '<saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">eptid-777</saml:NameID>';
    const id = await ident({ attributes: { eptid: { raw }, mail: "a@tum.de" } }, { subjectSource: "eptid" });
    expect(id.subject).toBe("eptid-777");
  });

  it("persistent-nameid refuses a transient or email-format NameID", async () => {
    await rejects(ident({ nameIdFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:transient" }), "attribute_missing");
  });

  it("email mode without mail, or with mail outside the allowed domains → attribute_missing", async () => {
    await rejects(ident({ attributes: { scopedAffiliation: "student@tum.de" } }), "attribute_missing");
    await rejects(ident({ attributes: { mail: "someone@gmail.com" } }), "attribute_missing");
  });

  it("an allowed domain outside the IdP's scopes never counts", async () => {
    await rejects(
      ident({ attributes: { mail: "x@lmu.de" } }, { allowedEmailDomains: ["lmu.de", "tum.de"] }),
      "attribute_missing"
    );
  });

  it("picks the first mail value inside the allowed domains", async () => {
    const id = await ident({ attributes: { mail: ["private@gmail.com", "ga12abc@mytum.de"] } });
    expect(id.mail).toBe("ga12abc@mytum.de");
  });

  it("an email-format NameID and a plain 'email' attribute count only for a test IdP (Mock SAML)", async () => {
    const mock = {
      nameIdFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
      nameId: "jackson@example.com",
      attributes: { email: "jackson@example.com" },
    };
    const testScopes = {
      idpMetadata: { ...provider().idpMetadata, scopes: ["example.com"] },
      allowedEmailDomains: ["example.com"],
    };
    await rejects(ident(mock, testScopes), "attribute_missing");
    const id = await ident(mock, { ...testScopes, isTestIdp: true });
    expect(id).toMatchObject({ subject: "jackson@example.com", mail: "jackson@example.com" });
    const noAttr = await ident({ ...mock, attributes: {} }, { ...testScopes, isTestIdp: true });
    expect(noAttr.mail).toBe("jackson@example.com");
  });

  it("pseudonymous mode never reads mail, even when it is released", async () => {
    const id = await ident(
      { attributes: { mail: "a@tum.de", scopedAffiliation: "student@tum.de" } },
      { identityMode: "pseudonymous" }
    );
    expect(id).toEqual({ subject: "persistent-abc-123", mail: null, affiliations: ["student"] });
  });
});

describe("readSamlResponse (§8.3 step 1)", () => {
  const form = (body, headers = {}) => ({
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body,
  });
  it("reads SAMLResponse from a parsed form body or a raw urlencoded string", () => {
    expect(readSamlResponse(form({ SAMLResponse: "QUJD", RelayState: "x" }))).toBe("QUJD");
    expect(readSamlResponse(form("SAMLResponse=QUJD%2B&RelayState=x"))).toBe("QUJD+");
    expect(readSamlResponse(form(Buffer.from("SAMLResponse=QUJD")))).toBe("QUJD");
  });
  it("refuses another content type, a body over 256 KB, or a missing field", () => {
    expect(() => readSamlResponse(form({ SAMLResponse: "QUJD" }, { "content-type": "application/json" }))).toThrow(
      SsoReject
    );
    expect(() =>
      readSamlResponse(form({ SAMLResponse: "QUJD" }, { "content-length": String(SSO_LIMITS.maxBodyBytes + 1) }))
    ).toThrow(SsoReject);
    expect(() => readSamlResponse(form({ SAMLResponse: "A".repeat(SSO_LIMITS.maxBodyBytes + 1) }))).toThrow(SsoReject);
    expect(() => readSamlResponse(form({ RelayState: "x" }))).toThrow(SsoReject);
    expect(() => readSamlResponse(form({ SAMLResponse: ["a", "b"] }))).toThrow(SsoReject);
  });
});

describe("buildAuthnRequestUrl (§8.2 step 5)", () => {
  it("redirects to the IdP with a signed AuthnRequest carrying our request ID and the RelayState", async () => {
    const url = new URL(
      await buildAuthnRequestUrl({ provider: provider(), sp: sp(), requestId: REQUEST_ID, relayState: "relay-123" })
    );
    expect(url.origin + url.pathname).toBe(provider().idpMetadata.ssoUrl);
    expect(url.searchParams.get("RelayState")).toBe("relay-123");
    expect(url.searchParams.get("Signature")).toBeTruthy();
    expect(url.searchParams.get("SigAlg")).toBe("http://www.w3.org/2001/04/xmldsig-more#rsa-sha256");
    const xml = inflateRawSync(Buffer.from(url.searchParams.get("SAMLRequest"), "base64")).toString("utf8");
    expect(xml).toContain(`ID="${REQUEST_ID}"`);
    expect(xml).toContain(`AssertionConsumerServiceURL="${ACS}"`);
    expect(xml).toContain(`>${SP_ENTITY}<`);
    expect(xml).toContain("urn:oasis:names:tc:SAML:2.0:nameid-format:persistent");
    expect(xml).not.toContain("ForceAuthn");
  });

  it("leaves the request unsigned when the IdP does not ask for signed requests", async () => {
    const prov = provider({ idpMetadata: { ...provider().idpMetadata, wantAuthnRequestsSigned: false } });
    const url = new URL(
      await buildAuthnRequestUrl({ provider: prov, sp: sp(), requestId: REQUEST_ID, relayState: "r" })
    );
    expect(url.searchParams.get("Signature")).toBeNull();
  });

  it("refuses to build a signed request without an SP key", async () => {
    await expect(
      buildAuthnRequestUrl({
        provider: provider(),
        sp: sp({ signingKey: null }),
        requestId: REQUEST_ID,
        relayState: "r",
      })
    ).rejects.toThrow(/SP signing key/);
  });

  it("asks for an unspecified NameID format for attribute-based subjects", async () => {
    const url = new URL(
      await buildAuthnRequestUrl({
        provider: provider({ subjectSource: "pairwise-id" }),
        sp: sp(),
        requestId: REQUEST_ID,
        relayState: "r",
      })
    );
    const xml = inflateRawSync(Buffer.from(url.searchParams.get("SAMLRequest"), "base64")).toString("utf8");
    expect(xml).toContain("urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified");
  });
});
