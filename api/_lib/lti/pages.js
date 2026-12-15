// Server-rendered LTI pages and their per-response headers (integrations spec
// §I5.7). No SPA and no Clerk inside the platform's frame — third-party cookies
// make an in-frame session unreliable. Every page carries a fresh CSP nonce for
// its one <style> and (where needed) one <script>; every interpolated value is
// HTML-escaped.
//
// Headers:
//   framed pages (launch card, blocked notice, deep-link picker, auto-post):
//     default-src 'none'; style-src 'nonce-…'; script-src 'nonce-…'; img-src 'self' data:;
//     form-action 'self' [deep-link return origin]; frame-ancestors <platform frame_origins>;
//     base-uri 'none'                                       — and NO X-Frame-Options
//   an expired notice whose platform cannot be found (it is still inside SOME LMS frame):
//     default-src 'none'; style-src 'nonce-…'; frame-ancestors https:; base-uri 'none';
//     form-action 'none' — the message only: no form, no script, no link, no tenant data
//   everything else (redirects, JSON):
//     default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
//     + X-Frame-Options: DENY
// vercel.json excludes /api/lti/* from the global SAMEORIGIN block, so these
// are the only framing headers on these routes.

import { randomBytes } from "node:crypto";

const STRINGS = {
  "Open in Vetta": "In Vetta öffnen",
  "Opens in a new tab.": "Öffnet sich in einem neuen Tab.",
  "Choose what to add": "Inhalt auswählen",
  "Course page": "Modulseite",
  "Study planner": "Studienplaner",
  "Filter courses": "Module filtern",
  Add: "Hinzufügen",
  Continue: "Weiter",
  "Your browser blocked this sign-in. Ask your teacher to open Vetta in a new window.":
    "Ihr Browser hat diese Anmeldung blockiert. Bitten Sie Ihre Lehrperson, Vetta in einem neuen Fenster zu öffnen.",
  "Only teachers can add Vetta to a course.": "Nur Lehrpersonen können Vetta zu einem Kurs hinzufügen.",
  "This link has expired. Please open it again from your course.":
    "Dieser Link ist abgelaufen. Bitte öffnen Sie ihn erneut aus Ihrem Kurs.",
  "Vetta could not verify this launch.": "Vetta konnte diesen Aufruf nicht überprüfen.",
  "Vetta is temporarily unavailable. Please try again in a moment.":
    "Vetta ist vorübergehend nicht erreichbar. Bitte versuchen Sie es gleich noch einmal.",
};

export const pageLang = (locale) => (typeof locale === "string" && /^de\b/i.test(locale) ? "de" : "en");

const tr = (lang, s) => (lang === "de" ? (STRINGS[s] ?? s) : s);

export function escapeHtml(v) {
  return String(v ?? "").replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]
  );
}

export const newCspNonce = () => randomBytes(16).toString("base64");

const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

export function framedCsp({ nonce, frameOrigins, formActionOrigin = null }) {
  const ancestors = frameOrigins.filter((o) => ORIGIN_RE.test(o));
  const formAction = ["'self'", formActionOrigin && ORIGIN_RE.test(formActionOrigin) ? formActionOrigin : null];
  return [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
    "img-src 'self' data:",
    `form-action ${formAction.filter(Boolean).join(" ")}`,
    `frame-ancestors ${ancestors.length ? ancestors.join(" ") : "'none'"}`,
    "base-uri 'none'",
  ].join("; ");
}

export const LOCKED_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** The default for every LTI response; framed pages replace it. */
export function setLockedHeaders(res) {
  res.setHeader("Content-Security-Policy", LOCKED_CSP);
  res.setHeader("X-Frame-Options", "DENY");
}

function setFramedHeaders(res, csp) {
  res.removeHeader?.("X-Frame-Options");
  res.setHeader("Content-Security-Policy", csp);
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

function brandStyle(tenant) {
  const fill = HEX_RE.test(tenant?.branding?.primary ?? "") ? tenant.branding.primary : "#0f172a";
  const radius = tenant?.flags?.softTheme === true ? 10 : 0;
  return { fill, radius };
}

function documentHtml({ lang, title, nonce, tenant, body, script = "" }) {
  const { fill, radius } = brandStyle(tenant);
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style nonce="${nonce}">
body{margin:0;padding:16px;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#0f172a;background:#fff}
main{max-width:520px}h1{font-size:18px;margin:0 0 8px}p{margin:0 0 12px;color:#475569}
.btn{display:inline-block;border:0;cursor:pointer;padding:10px 18px;font:600 15px system-ui,sans-serif;color:#fff;background:${fill};border-radius:${radius}px}
.code{color:#475569;font-size:13px}select,input{width:100%;box-sizing:border-box;margin:0 0 12px;padding:8px;font:inherit;border:1px solid #cbd5e1;border-radius:${radius}px}
</style></head><body><main>${body}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;
}

function sendHtml(res, status, html) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.status(status).send(html);
}

/** The framed "Open in Vetta" card: one button that POSTs the hand-off value to a new tab. */
export function sendLaunchCard(res, { platform, h, course, lang }) {
  const nonce = newCspNonce();
  setFramedHeaders(res, framedCsp({ nonce, frameOrigins: platform.frameOrigins }));
  const heading = course
    ? `<p class="code">${escapeHtml(course.code)}</p><h1>${escapeHtml(course.name)}</h1>`
    : `<h1>${escapeHtml(tr(lang, "Study planner"))}</h1>`;
  const body = `${heading}<form method="post" action="/api/lti/open" target="_blank">
<input type="hidden" name="h" value="${escapeHtml(h)}">
<button class="btn" type="submit">${escapeHtml(tr(lang, "Open in Vetta"))}</button></form>
<p>${escapeHtml(tr(lang, "Opens in a new tab."))}</p>`;
  sendHtml(res, 200, documentHtml({ lang, title: "Vetta", nonce, tenant: platform.tenant, body }));
}

/** A one-line framed notice (blocked cookie, role gate, expired, invalid). */
export function sendFramedNotice(res, { platform, status, message, lang }) {
  const nonce = newCspNonce();
  setFramedHeaders(res, framedCsp({ nonce, frameOrigins: platform.frameOrigins }));
  const body = `<p role="alert">${escapeHtml(tr(lang, message))}</p>`;
  sendHtml(res, status, documentHtml({ lang, title: "Vetta", nonce, tenant: platform.tenant, body }));
}

/** A notice outside any frame (the "Open in Vetta" tab): never framable. */
export function sendLockedNotice(res, { status, message, lang = "en" }) {
  setLockedHeaders(res);
  const body = `<p role="alert">${escapeHtml(tr(lang, message))}</p>`;
  // No nonce exists under the locked CSP, so the page renders unstyled — by design.
  sendHtml(res, status, documentHtml({ lang, title: "Vetta", nonce: "none", tenant: null, body }));
}

/**
 * A notice for a frame whose platform is unknown (a state that names none):
 * framable by any https page, so it shows inside whichever LMS posted it, and
 * so it carries the fixed message alone — nothing worth clickjacking or reading.
 */
export function sendAnyFrameNotice(res, { status, message, lang = "en" }) {
  const nonce = newCspNonce();
  setFramedHeaders(
    res,
    `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors https:; base-uri 'none'; form-action 'none'`
  );
  const body = `<p role="alert">${escapeHtml(tr(lang, message))}</p>`;
  sendHtml(res, status, documentHtml({ lang, title: "Vetta", nonce, tenant: null, body }));
}

const PICKER_FILTER_JS =
  "var q=document.getElementById('q'),s=document.getElementById('target');" +
  "q.addEventListener('input',function(){var v=q.value.toLowerCase();" +
  "for(var i=0;i<s.options.length;i++){var o=s.options[i];o.hidden=v&&o.value!=='planner'&&o.text.toLowerCase().indexOf(v)<0;}});";

/** The deep-link picker: this tenant's courses + the planner, posted with the transaction value. */
export function sendDeepLinkPicker(res, { platform, t, courses, lang }) {
  const nonce = newCspNonce();
  setFramedHeaders(res, framedCsp({ nonce, frameOrigins: platform.frameOrigins }));
  const options = courses
    .map((c) => {
      const label = `${tr(lang, "Course page")}: ${c.code} — ${c.name}`;
      return `<option value="guide:${escapeHtml(c.code)}">${escapeHtml(label)}</option>`;
    })
    .join("");
  const body = `<h1>${escapeHtml(tr(lang, "Choose what to add"))}</h1>
<form method="post" action="/api/lti/deeplink-submit"><input type="hidden" name="t" value="${escapeHtml(t)}">
<input id="q" type="search" aria-label="${escapeHtml(tr(lang, "Filter courses"))}" placeholder="${escapeHtml(tr(lang, "Filter courses"))}">
<select id="target" name="target" size="12" required><option value="planner" selected>${escapeHtml(tr(lang, "Study planner"))}</option>${options}</select>
<button class="btn" type="submit">${escapeHtml(tr(lang, "Add"))}</button></form>`;
  sendHtml(
    res,
    200,
    documentHtml({ lang, title: "Vetta", nonce, tenant: platform.tenant, body, script: PICKER_FILTER_JS })
  );
}

/** Auto-submitting form that returns the signed LtiDeepLinkingResponse to the platform. */
export function sendDeepLinkAutoPost(res, { platform, returnUrl, jwt, lang }) {
  const nonce = newCspNonce();
  const formActionOrigin = new URL(returnUrl).origin;
  setFramedHeaders(res, framedCsp({ nonce, frameOrigins: platform.frameOrigins, formActionOrigin }));
  const body = `<form id="dl" method="post" action="${escapeHtml(returnUrl)}">
<input type="hidden" name="JWT" value="${escapeHtml(jwt)}">
<noscript><button class="btn" type="submit">${escapeHtml(tr(lang, "Continue"))}</button></noscript></form>`;
  const script = "document.getElementById('dl').submit();";
  sendHtml(res, 200, documentHtml({ lang, title: "Vetta", nonce, tenant: platform.tenant, body, script }));
}
