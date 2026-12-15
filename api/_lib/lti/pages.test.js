// Framing headers (spec §I5.7): only /api/lti/* escapes the global
// SAMEORIGIN block, and inside it only framed pages name frame ancestors.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { escapeHtml, framedCsp, LOCKED_CSP, pageLang, sendDeepLinkPicker, setLockedHeaders } from "./pages.js";

const vercel = JSON.parse(readFileSync(new URL("../../../vercel.json", import.meta.url), "utf8"));
// These two sources are plain regex groups (no :params), so they read as anchored RegExps.
const asRegExp = (source) => new RegExp(`^${source}$`);
const headerMap = (block) => Object.fromEntries(block.headers.map((h) => [h.key, h.value]));

describe("vercel.json framing headers", () => {
  const global = vercel.headers.find((h) => h.source === "/((?!api/lti/).*)");
  // The site CSP has its own block: the marketing site (/, /contact, /imprint, /site-privacy, /_astro/*) sends none, nor does /api/lti/*.
  const csp = vercel.headers.find((h) => h.source === "/((?!$|contact$|imprint$|site-privacy$|_astro/|api/lti/).*)");
  const lti = vercel.headers.find((h) => h.source === "/api/lti/(.*)");
  const APP = ["/tum", "/tum/lti/complete", "/api/sso/acs", "/api/plans", "/api/lti", "/admin/tum"];
  const LTI = ["/api/lti/launch", "/api/lti/jwks", "/api/lti/login"];
  const SITE = ["/", "/contact", "/imprint", "/site-privacy", "/_astro/Footer.abc.css"];

  it("the global block keeps SAMEORIGIN and excludes /api/lti/ only", () => {
    expect(global).toBeDefined();
    expect(headerMap(global)["X-Frame-Options"]).toBe("SAMEORIGIN");
    const re = asRegExp(global.source);
    for (const path of [...APP, ...SITE]) expect(re.test(path), path).toBe(true);
    for (const path of LTI) expect(re.test(path), path).toBe(false);
  });

  it("the CSP block keeps frame-ancestors 'self' everywhere but the marketing site and /api/lti/", () => {
    expect(csp).toBeDefined();
    expect(headerMap(csp)["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
    const re = asRegExp(csp.source);
    for (const path of [...APP, "/contacts", "/tum/contact"]) expect(re.test(path), path).toBe(true);
    for (const path of [...LTI, ...SITE]) expect(re.test(path), path).toBe(false);
  });

  it("no other block sets X-Frame-Options or a CSP, and no block is still on /(.*)", () => {
    expect(vercel.headers.some((h) => h.source === "/(.*)")).toBe(false);
    for (const block of vercel.headers.filter((h) => h !== global)) {
      expect(headerMap(block)).not.toHaveProperty("X-Frame-Options");
    }
    for (const block of vercel.headers.filter((h) => h !== csp)) {
      expect(headerMap(block)).not.toHaveProperty("Content-Security-Policy");
    }
  });

  it("the LTI block keeps the other security headers", () => {
    expect(headerMap(lti)).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": headerMap(global)["Permissions-Policy"],
      "Strict-Transport-Security": headerMap(global)["Strict-Transport-Security"],
    });
  });
});

describe("per-response CSP", () => {
  it("framed: nonce-only scripts/styles, platform ancestors, optional return origin for form-action", () => {
    const csp = framedCsp({
      nonce: "abc",
      frameOrigins: ["https://moodle.tum.de", "javascript:alert(1)", "https://x.example/path"],
      formActionOrigin: "https://moodle.tum.de",
    });
    expect(csp).toBe(
      "default-src 'none'; style-src 'nonce-abc'; script-src 'nonce-abc'; img-src 'self' data:; " +
        "form-action 'self' https://moodle.tum.de; frame-ancestors https://moodle.tum.de; base-uri 'none'"
    );
  });

  it("framed with no valid origin falls back to frame-ancestors 'none'", () => {
    expect(framedCsp({ nonce: "n", frameOrigins: [] })).toContain("frame-ancestors 'none'");
  });

  it("locked headers deny framing", () => {
    const h = {};
    setLockedHeaders({ setHeader: (k, v) => (h[k] = v) });
    expect(h).toEqual({ "Content-Security-Policy": LOCKED_CSP, "X-Frame-Options": "DENY" });
    expect(LOCKED_CSP).toContain("frame-ancestors 'none'");
  });
});

describe("rendering", () => {
  it("escapes every interpolated value (a course name cannot inject markup)", () => {
    expect(escapeHtml(`<script>"x"&'y'</script>`)).toBe("&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;");
    let html = "";
    const res = { setHeader() {}, removeHeader() {}, status: () => ({ send: (b) => (html = b) }) };
    sendDeepLinkPicker(res, {
      platform: { frameOrigins: ["https://moodle.tum.de"], tenant: { branding: {}, flags: {} } },
      t: "t".repeat(43),
      courses: [{ code: "X1", name: '<img src=x onerror="alert(1)">' }],
      lang: "en",
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("German only for a de* locale", () => {
    expect(pageLang("de-DE")).toBe("de");
    expect(pageLang("de")).toBe("de");
    expect(pageLang("en-GB")).toBe("en");
    expect(pageLang(undefined)).toBe("en");
  });
});
