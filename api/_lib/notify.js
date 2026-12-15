// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
//
// Fire-and-forget incident email notifications (Resend).
//
// Lazy dynamic import of the `resend` package, mirroring getPostHog() in
// api/_lib/logServerEvent.js — the build/runtime stays green when
// RESEND_API_KEY is unset, and this module NEVER throws: every caller
// (withErrorHandler.js, api/admin/[action].js, remediate.js) awaits notify()
// without a try/catch of its own, so a delivery failure here must not
// cascade into breaking the incident pipeline that called it.
//
// Every call site passes one consistent shape:
//   notify({ kind, incident: {id, scope, fingerprint}, detail?, reportMd?, subject?, markdown? })

import { logServerEvent } from "./logServerEvent.js";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM = process.env.RESEND_FROM;
const ALERT_EMAIL = process.env.ALERT_EMAIL;

const KIND_LABEL = {
  opened: "Incident opened",
  resolved: "Incident resolved",
  escalated: "Incident escalated",
  promoted: "Autofix promoted",
  rollback: "Autofix rolled back",
};

let _resendClient = null;
async function getResend() {
  if (!RESEND_API_KEY || !RESEND_FROM || !ALERT_EMAIL) return null;
  if (_resendClient) return _resendClient;
  try {
    const { Resend } = await import("resend");
    _resendClient = new Resend(RESEND_API_KEY);
    return _resendClient;
  } catch {
    return null;
  }
}

function buildSubject(args) {
  if (args.subject) return args.subject;
  const label = KIND_LABEL[args.kind] || args.kind || "Incident update";
  const { scope, fingerprint } = args.incident || {};
  const bits = [label, scope && `scope=${scope}`, fingerprint && `fp=${fingerprint}`].filter(Boolean);
  return `[ae-planner-proxy] ${bits.join(" — ")}`;
}

function buildMarkdown(args) {
  if (args.markdown) return args.markdown;
  const { id, scope, fingerprint } = args.incident || {};
  const label = KIND_LABEL[args.kind] || args.kind || "Incident update";
  const lines = [`# ${label}`];
  if (id) lines.push(`- Incident ID: ${id}`);
  if (scope) lines.push(`- Scope: ${scope}`);
  if (fingerprint) lines.push(`- Fingerprint: ${fingerprint}`);
  if (args.detail) lines.push(`- Detail: ${args.detail}`);
  if (args.reportMd) lines.push("", args.reportMd);
  return lines.join("\n");
}

// Minimal markdown -> HTML so the email renders with basic structure in
// clients that prefer HTML; the plain-text markdown is sent alongside as a
// fallback for clients/readers that don't render HTML. No markdown
// dependency added — this repo's plan explicitly scopes out a templating
// system beyond markdown, so a hand-rolled pass over headings/lists is enough.
function markdownToHtml(markdown) {
  const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return markdown
    .split("\n")
    .map((line) => {
      const heading = line.match(/^(#{1,3})\s+(.*)$/);
      if (heading) {
        const level = heading[1].length + 2; // # -> h3, ## -> h4, ### -> h5
        return `<h${level}>${escapeHtml(heading[2])}</h${level}>`;
      }
      if (/^-\s+/.test(line)) return `<li>${escapeHtml(line.replace(/^-\s+/, ""))}</li>`;
      if (!line.trim()) return "<br/>";
      return `<p>${escapeHtml(line)}</p>`;
    })
    .join("\n");
}

/**
 * Fire-and-forget incident notification email. Never throws.
 * No-ops silently when RESEND_API_KEY / RESEND_FROM / ALERT_EMAIL are unset,
 * when the `resend` package fails to load, or when the send itself fails.
 *
 * @param {object} args
 * @param {string} args.kind  "opened"|"resolved"|"escalated"|"promoted"|"rollback"
 * @param {object} [args.incident]  { id, scope, fingerprint }
 * @param {string} [args.subject]  overrides the auto-built subject
 * @param {string} [args.markdown] overrides the auto-built body
 */
export async function notify(args = {}) {
  try {
    const resend = await getResend();
    if (!resend) {
      logServerEvent({
        type: "notify_skipped",
        tenantId: null,
        userId: null,
        payload: { kind: args.kind, reason: "resend_unconfigured" },
      });
      return;
    }

    const subject = buildSubject(args);
    const markdown = buildMarkdown(args);

    const { error } = await resend.emails.send({
      from: RESEND_FROM,
      to: ALERT_EMAIL,
      subject,
      text: markdown,
      html: markdownToHtml(markdown),
    });

    if (error) {
      logServerEvent({
        type: "notify_failed",
        tenantId: null,
        userId: null,
        payload: { kind: args.kind, reason: String(error?.message || error) },
      });
    }
  } catch (e) {
    // Never let a notification failure cascade into the caller's pipeline.
    try {
      logServerEvent({
        type: "notify_failed",
        tenantId: null,
        userId: null,
        payload: { kind: args?.kind, reason: e?.message || String(e) },
      });
    } catch {
      // swallow — logging itself is also fire-and-forget
    }
  }
}
