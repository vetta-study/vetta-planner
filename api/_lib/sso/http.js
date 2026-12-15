// Small request/response helpers shared by the university-login router
// (api/sso/[action].js) and the LTI router (api/lti/[action].js), plus the
// fire-and-forget event logger both identity modules use.

import { resolveUserByClerkId, verifyClerkSession } from "../auth.js";
import { logServerEvent } from "../logServerEvent.js";

/** Log an event; a logging failure is a warning, never a failed request. */
export function logSafely(tag, event) {
  try {
    logServerEvent(event);
  } catch (err) {
    console.warn(`[${tag}] ${event.type} log failed:`, err?.message);
  }
}

/** A JSON body as a plain object; {} when absent or unparsable. */
export function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") {
    try {
      const parsed = JSON.parse(req.body);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

// Same-origin JSON only: a cross-site form cannot send this content type
// without a CORS preflight, which these routes never answer.
export function refuseNonJson(req, res) {
  const type = String(req.headers?.["content-type"] || "").toLowerCase();
  if (type.startsWith("application/json")) return false;
  res.status(415).json({ error: "json_required" });
  return true;
}

export function setCookies(res, cookies) {
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
}

export function redirect(res, status, location, cookies = []) {
  setCookies(res, cookies);
  res.setHeader("Location", location);
  res.status(status).end();
}

/** { session, user } for a signed-in caller with a users row, else null. */
export async function signedInUser(req, db) {
  const session = await verifyClerkSession(req);
  if (!session?.clerkId) return null;
  const user = await resolveUserByClerkId(db, session.clerkId);
  return user ? { session, user } : null;
}
