// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/lti/{login|launch|deeplink-submit|open|redeem|complete-link|jwks|config}
// LTI 1.3 tool, stage I5 — docs/integrations/03-spec.md §I5.3–§I5.8.
//
//   login            GET|POST  OIDC third-party login initiation → state cookie, 302 to the platform
//   launch           POST      platform form_post: consume state, validate id_token, then
//                                resource link → hand-off (303 top-level, or the framed "Open in Vetta" card)
//                                deep linking  → the framed picker
//   deeplink-submit  POST      (our picker, same origin) → signed LtiDeepLinkingResponse auto-post
//   open             POST      (our card, same origin, new tab) → hand-off cookie, 303 /<slug>/lti/complete
//   redeem           POST JSON hand-off cookie → { status:"ok", ticket, next } | { status:"needs_link" }
//                              { peek:true } → { status:"handoff"|"needs_link", provider } without spending anything
//   complete-link    POST JSON Clerk session + pending cookie → attach identity (member of the tenant only)
//   jwks             GET       our public keys
//   config           GET       ?platform=moodle|brightspace — the URLs a platform admin enters
//
// SHIPPED DARK: an unknown platform, a platform that is off, a tenant without
// the `lti` flag, a pseudonymous tenant and a test platform in production all
// answer the SAME 404 (api/_lib/lti/platforms.js isPlatformUsable).
//
// Tenant isolation: login picks the platform by (issuer, client_id) — the only
// way a launch picks a tenant — and every later step reloads it by
// (id, tenant_id) from the server-side transaction row; nothing in a token or
// a body names a tenant. A launch never creates an account (decision F3).
// Never logs a token, a sub, an email or a ticket; lti_reject events carry the code only.

import { getDb } from "../../db/client.js";
import { getClerkClient } from "../_lib/auth.js";
import { getVerifiedClerkEmails } from "../_lib/clerkVerifiedEmail.js";
import { enforceIpRateLimit } from "../_lib/ipRateLimit.js";
import {
  attachPendingLtiIdentity,
  CURRENT_LTI_SUBJECT_KEY_VERSION,
  emailLinkNeedsConfirmation,
  LTI_SUBJECT_KEY_PREFIX,
  ltiIdentityOwner,
  resolveLtiIdentity,
} from "../_lib/lti/identity.js";
import { LtiReject, MESSAGE, signJwt, verifyIdToken } from "../_lib/lti/jwt.js";
import { currentSigningKey, LtiKeyMissing, publicJwks } from "../_lib/lti/keys.js";
import {
  pageLang,
  sendAnyFrameNotice,
  sendDeepLinkAutoPost,
  sendDeepLinkPicker,
  sendFramedNotice,
  sendLaunchCard,
  sendLockedNotice,
  setLockedHeaders,
} from "../_lib/lti/pages.js";
import { getPlatformKey } from "../_lib/lti/platformKeys.js";
import { findPlatformById, findPlatformForLogin, platformLabel } from "../_lib/lti/platforms.js";
import {
  deepLinkResponseClaims,
  findTenantCourse,
  guidesEnabled,
  hasTeachingRole,
  isAllowedReturnUrl,
  listPickerCourses,
  resolveReturnTo,
} from "../_lib/lti/targets.js";
import {
  clearAllLoginCookies,
  clearExcessLoginCookies,
  clearLtiCookieHeader,
  consumeLtiTransaction,
  extendLtiTransaction,
  findLtiTransactionOrigin,
  insertLtiTransaction,
  ltiCookieHeader,
  peekLtiTransaction,
  purgeExpiredLti,
  readLtiCookie,
} from "../_lib/lti/transactions.js";
import { clerkIdForMember, mintSignInTicket } from "../_lib/sso/clerkHandoff.js";
import {
  logSafely as logSafelyAs,
  readJsonBody,
  redirect,
  refuseNonJson,
  setCookies,
  signedInUser,
} from "../_lib/sso/http.js";
import { isMember } from "../_lib/sso/identity.js";
import { isOwnerAccount } from "../_lib/sso/linkPrivilege.js";
import { SsoReject } from "../_lib/sso/saml.js";
import { publicOrigin } from "../_lib/sso/spEntities.js";
import { matchesPendingEmailHash } from "../_lib/sso/subjectHash.js";
import { hashNonce, newNonce } from "../_lib/sso/transactions.js";
import { reportIncident, withErrorHandler } from "../_lib/withErrorHandler.js";

export const config = { maxDuration: 15 };

// 300 per 10 minutes per IP and action: a lecture hall shares one NAT address
// (login spec §8.1 reasoning).
const RATE_LIMIT = 300;
const RATE_WINDOW_LABEL = "10 m";
const RATE_WINDOW_MS = 10 * 60 * 1000;

const NOT_FOUND = { error: "not_found" };
const FRAMED_HANDOFF_TTL_S = 900;
const EXPIRED = "This link has expired. Please open it again from your course.";
const INVALID = "Vetta could not verify this launch.";
const BLOCKED = "Your browser blocked this sign-in. Ask your teacher to open Vetta in a new window.";
const TEACHERS_ONLY = "Only teachers can add Vetta to a course.";
const UNAVAILABLE = "Vetta is temporarily unavailable. Please try again in a moment.";

const launchUrl = (req) => `${publicOrigin(req)}/api/lti/launch`;

const logSafely = (event) => logSafelyAs("lti", event);

/** form_post / urlencoded body as a plain object of strings. */
function readForm(req) {
  const body = req.body;
  if (body && typeof body === "object" && !Buffer.isBuffer(body)) return body;
  if (typeof body === "string" || Buffer.isBuffer(body)) {
    return Object.fromEntries(new URLSearchParams(body.toString()));
  }
  return {};
}

const str = (v, max = 4096) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

function param(req, name) {
  return str(readForm(req)[name]) ?? str(req.query?.[name]);
}

const langOf = (req) => pageLang(req.headers?.["accept-language"]);

// Our own pages post `open` and `deeplink-submit`. Origin is set by the browser
// and cannot be forged by a page, so this stops a cross-site form from planting
// someone else's hand-off value in a victim's browser (login CSRF).
const isSameOriginPost = (req) => req.headers?.origin === publicOrigin(req);

function fail(res, status, error, cookies = []) {
  setCookies(res, cookies);
  return res.status(status).json({ status: "error", error });
}

/**
 * A spent or expired state/picker value, answered where the student sees it:
 * inside the LMS frame. Framed for the platform the value was issued for when
 * that is still known and usable; otherwise a message-only page any https
 * frame may show.
 */
async function sendExpired(res, db, { value, kind, lang }) {
  const origin = await findLtiTransactionOrigin(db, value, kind);
  const platform = origin ? await findPlatformById(db, origin.tenantId, origin.platformId) : null;
  if (platform) return sendFramedNotice(res, { platform, status: 401, message: EXPIRED, lang });
  return sendAnyFrameNotice(res, { status: 401, message: EXPIRED, lang });
}

// A new hand-off supersedes whatever an earlier launch left in this browser: a
// pending link from student A must never be completable after student B's
// launch on the same machine (parity with the university-login ACS). The
// pending cookie is cleared here, again when a hand-off signs in, and redeem
// refuses a request that still carries both.
function completeRedirect(res, tenantSlug, handoff, cookies) {
  return redirect(res, 303, `/${tenantSlug}/lti/complete`, [
    ...cookies,
    clearLtiCookieHeader("pending"),
    ltiCookieHeader("handoff", handoff),
  ]);
}

// ── login (§I5.4 step 1) ─────────────────────────────────────────────────────

function authRequestUrl(platform, { loginHint, messageHint, state, nonce, redirectUri }) {
  const url = new URL(platform.authLoginUrl);
  const q = {
    scope: "openid",
    response_type: "id_token",
    response_mode: "form_post",
    prompt: "none",
    client_id: platform.clientId,
    redirect_uri: redirectUri,
    login_hint: loginHint,
    state,
    nonce,
  };
  if (messageHint) q.lti_message_hint = messageHint;
  for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
  return url.href;
}

async function handleLogin(req, res) {
  const db = getDb();
  const found = await findPlatformForLogin(db, { issuer: param(req, "iss"), clientId: param(req, "client_id") ?? "" });
  if (found?.ambiguous) return res.status(400).json({ error: "client_id_required" });
  const platform = found?.platform;
  const deployment = param(req, "lti_deployment_id");
  if (!platform || (deployment && !platform.deploymentIds.includes(deployment))) {
    return res.status(404).json(NOT_FOUND);
  }
  if (param(req, "target_link_uri") !== launchUrl(req)) return res.status(400).json({ error: "target_link_uri" });
  const loginHint = param(req, "login_hint");
  if (!loginHint) return res.status(400).json({ error: "login_hint_required" });

  await purgeExpiredLti(db);
  const nonce = newNonce();
  const state = await insertLtiTransaction(db, "login", {
    tenantId: platform.tenantId,
    platformId: platform.id,
    nonceHash: hashNonce(nonce),
  });
  const url = authRequestUrl(platform, {
    loginHint,
    messageHint: param(req, "lti_message_hint"),
    state,
    nonce,
    redirectUri: launchUrl(req),
  });
  return redirect(res, 302, url, [...clearExcessLoginCookies(req), ltiCookieHeader("login", state)]);
}

// ── launch (§I5.4 step 2, §I5.5) ─────────────────────────────────────────────

function rejectLaunch(res, { db, platform, state }, code) {
  logSafely({ db, type: "lti_reject", tenantId: platform.tenantId, userId: null, payload: { code } });
  setCookies(res, [clearLtiCookieHeader("login", state)]);
  return sendFramedNotice(res, { platform, status: 401, message: INVALID, lang: "en" });
}

async function handleLaunch(req, res) {
  const db = getDb();
  const form = readForm(req);
  const state = str(form.state, 64);
  const tx = await consumeLtiTransaction(db, state, "login");
  if (!tx) {
    if (readLtiCookie(req, "login", state)) setCookies(res, [clearLtiCookieHeader("login", state)]);
    return sendExpired(res, db, { value: state, kind: "login", lang: langOf(req) });
  }
  const platform = await findPlatformById(db, tx.tenantId, tx.platformId);
  if (!platform) return res.status(404).json(NOT_FOUND);

  let launch;
  try {
    launch = await verifyIdToken(form.id_token, {
      platform,
      getKey: (kid) => getPlatformKey(platform, kid),
      nonceHash: tx.nonceHash,
      launchUrl: launchUrl(req),
    });
  } catch (err) {
    if (!(err instanceof LtiReject)) throw err;
    return rejectLaunch(res, { db, platform, state }, err.code);
  }
  const ctx = { db, platform, launch, lang: pageLang(launch.locale), state };
  // Browser binding, both message types: the platform's POST must come back to
  // the browser that began this login. A hand-off (resource link) without it
  // would be login CSRF; a picker (deep linking) would let another browser
  // finish a teacher's content selection.
  if (readLtiCookie(req, "login", state) !== state) {
    setCookies(res, [clearLtiCookieHeader("login", state)]);
    return sendFramedNotice(res, { platform, status: 403, message: BLOCKED, lang: ctx.lang });
  }
  if (launch.messageType === MESSAGE.deepLinking) return startDeepLink(res, ctx);
  try {
    return await startResourceLink(req, res, ctx);
  } catch (err) {
    // LTI_SUBJECT_KEY_V<n> unset: never a plaintext fallback (spec §Env vars).
    if (err instanceof LtiKeyMissing) {
      return sendFramedNotice(res, { platform, status: 503, message: INVALID, lang: ctx.lang });
    }
    // A Clerk or database failure mid-launch (e.g. the verified-email check):
    // answered inside the LMS frame, never a bare 500 the frame refuses to show.
    await reportIncident(err, req, "backend", "/api/lti/launch").catch(() => {});
    return sendFramedNotice(res, { platform, status: 503, message: UNAVAILABLE, lang: ctx.lang });
  }
}

async function startResourceLink(req, res, { db, platform, launch, lang, state }) {
  const cookies = [clearLtiCookieHeader("login", state)];
  const [{ returnTo, course }, outcome] = await Promise.all([
    resolveReturnTo(db, platform.tenant, launch.target),
    resolveLtiIdentity({ db, platform, sub: launch.sub, email: launch.email }),
  ]);
  const topLevel = req.headers?.["sec-fetch-dest"] === "document";
  const handoff = await insertLtiTransaction(db, "handoff", {
    tenantId: platform.tenantId,
    platformId: platform.id,
    userId: outcome.status === "ok" ? outcome.userId : null,
    pendingSubjectHash: outcome.status === "pending" ? outcome.hash : null,
    pendingEmailHash: outcome.status === "pending" ? outcome.emailHash : null,
    pendingKeyVersion: outcome.status === "pending" ? outcome.version : null,
    pendingSubjectHashes: outcome.status === "pending" ? outcome.hashes : null,
    returnTo,
    // The framed card may sit on a course page before the student clicks it.
    ttlSeconds: topLevel ? undefined : FRAMED_HANDOFF_TTL_S,
  });
  if (topLevel) return completeRedirect(res, platform.tenant.slug, handoff, cookies);
  setCookies(res, cookies);
  return sendLaunchCard(res, { platform, h: handoff, course, lang });
}

async function startDeepLink(res, { db, platform, launch, lang, state }) {
  setCookies(res, [clearLtiCookieHeader("login", state)]);
  if (!hasTeachingRole(launch.roles)) {
    return sendFramedNotice(res, { platform, status: 403, message: TEACHERS_ONLY, lang });
  }
  if (!isAllowedReturnUrl(platform, launch.deepLink.returnUrl)) {
    return sendFramedNotice(res, { platform, status: 400, message: INVALID, lang });
  }
  const t = await insertLtiTransaction(db, "deeplink", {
    tenantId: platform.tenantId,
    platformId: platform.id,
    deepLinkReturnUrl: launch.deepLink.returnUrl,
    deepLinkData: launch.deepLink.data,
    deploymentId: launch.deploymentId,
  });
  const courses = await listPickerCourses(db, platform.tenant);
  return sendDeepLinkPicker(res, { platform, t, courses, lang });
}

// ── deeplink-submit (§I5.4 step 3) ───────────────────────────────────────────

async function pickedItem(db, platform, rawTarget) {
  if (rawTarget === "planner") return { title: "Vetta — Study planner", target: "planner" };
  if (!guidesEnabled(platform.tenant)) return null;
  const code = typeof rawTarget === "string" && rawTarget.startsWith("guide:") ? rawTarget.slice(6) : null;
  const course = code ? await findTenantCourse(db, platform.tenantId, code) : null;
  return course ? { title: `${course.code} ${course.name}`.slice(0, 255), target: `guide:${course.code}` } : null;
}

async function handleDeepLinkSubmit(req, res) {
  if (!isSameOriginPost(req)) return res.status(403).json({ error: "cross_origin" });
  let key;
  try {
    key = currentSigningKey();
  } catch (err) {
    if (!(err instanceof LtiKeyMissing)) throw err;
    return res.status(503).json({ error: "lti_key_missing" });
  }
  const db = getDb();
  const form = readForm(req);
  const lang = langOf(req);
  const t = str(form.t, 64);
  // Validate the pick first, spend the picker only for a response we sign: a
  // refused target leaves the teacher free to pick again.
  const seen = await peekLtiTransaction(db, t, "deeplink");
  if (!seen) return sendExpired(res, db, { value: t, kind: "deeplink", lang });
  const platform = await findPlatformById(db, seen.tenantId, seen.platformId);
  if (!platform) return res.status(404).json(NOT_FOUND);
  const item = await pickedItem(db, platform, form.target);
  if (!item) return sendFramedNotice(res, { platform, status: 400, message: INVALID, lang });
  const tx = await consumeLtiTransaction(db, t, "deeplink");
  if (!tx) return sendExpired(res, db, { value: t, kind: "deeplink", lang });
  const claims = deepLinkResponseClaims({ platform, tx, item, launchUrl: launchUrl(req), nonce: newNonce() });
  const jwt = signJwt(claims, key);
  return sendDeepLinkAutoPost(res, { platform, returnUrl: tx.deepLinkReturnUrl, jwt, lang });
}

// ── open (§I5.4 step 4) ──────────────────────────────────────────────────────

async function handleOpen(req, res) {
  if (!isSameOriginPost(req)) return res.status(403).json({ error: "cross_origin" });
  const db = getDb();
  const handoff = str(readForm(req).h, 64);
  // Looked up, NOT consumed: redeem consumes it, from the cookie this response sets.
  const tx = await peekLtiTransaction(db, handoff, "handoff");
  if (!tx) return sendLockedNotice(res, { status: 401, message: EXPIRED, lang: langOf(req) });
  if (!(await findPlatformById(db, tx.tenantId, tx.platformId))) return res.status(404).json(NOT_FOUND);
  return completeRedirect(res, tx.tenantSlug, handoff, clearAllLoginCookies(req));
}

// ── redeem (§I5.4 step 5) ────────────────────────────────────────────────────

async function startPending(res, db, tx, platform, cookies) {
  // Completable only with a proof of who is signing in: the launch's email
  // (pendingEmailHash) or an identity that already names its owner. Neither →
  // signing in could only attach this platform user to whoever is signed in.
  if (!tx.pendingEmailHash && !(await ltiIdentityOwner(db, { ...tx, hash: tx.pendingSubjectHash }))) {
    return fail(res, 409, "email_required", cookies);
  }
  const pending = await insertLtiTransaction(db, "pending", {
    tenantId: tx.tenantId,
    platformId: tx.platformId,
    pendingSubjectHash: tx.pendingSubjectHash,
    pendingEmailHash: tx.pendingEmailHash,
    pendingKeyVersion: tx.pendingKeyVersion,
    pendingSubjectHashes: tx.pendingSubjectHashes,
    returnTo: tx.returnTo,
  });
  setCookies(res, [...cookies, ltiCookieHeader("pending", pending)]);
  return res.status(200).json({ status: "needs_link", provider: platformLabel(platform), canCreate: false });
}

async function redeemHandoff(res, db, value) {
  const cookies = [clearLtiCookieHeader("handoff")];
  const tx = await consumeLtiTransaction(db, value, "handoff");
  if (!tx) return fail(res, 401, "state_invalid", cookies);
  const platform = await findPlatformById(db, tx.tenantId, tx.platformId);
  if (!platform) return fail(res, 404, "not_available", cookies);
  if (!tx.userId) return startPending(res, db, tx, platform, cookies);
  // Promoted since the launch? An email-asserted link then needs one sign-in.
  const confirm = await emailLinkNeedsConfirmation(db, tx);
  if (confirm) {
    const pendingTx = {
      ...tx,
      pendingSubjectHash: confirm.hash,
      pendingKeyVersion: confirm.version,
      pendingSubjectHashes: [confirm.hash],
      pendingEmailHash: null,
    };
    return startPending(res, db, pendingTx, platform, cookies);
  }

  // A platform owner (PLATFORM_OWNER_EMAILS) passes the owner gate on EVERY
  // tenant, so an LMS — or whoever administers it or the account there — must
  // never open that session (register OPEN-26): no ticket, however the link was
  // made. Same check as the university login (fresh Clerk read; a Clerk outage
  // counts as owner). They sign in to Vetta directly.
  if (await isOwnerAccount(db, tx.userId)) return fail(res, 403, "vetta_sign_in_required", cookies);

  const clerkId = await clerkIdForMember(db, tx.tenantId, tx.userId);
  if (!clerkId) return fail(res, 410, "account_gone", cookies);
  let ticket;
  try {
    ticket = await mintSignInTicket(getClerkClient(), clerkId);
  } catch (err) {
    if (err instanceof SsoReject) return fail(res, 410, err.code, cookies);
    throw err;
  }
  logSafely({ db, type: "lti_signin", tenantId: tx.tenantId, userId: tx.userId, clerkId, payload: {} });
  setCookies(res, [...cookies, clearLtiCookieHeader("pending")]);
  return res.status(200).json({ status: "ok", ticket, next: tx.returnTo || `/${tx.tenantSlug}` });
}

/**
 * { peek: true }: the platform label for the completion page's "Continue as
 * the <platform> account?" question, asked while ANOTHER session is signed in
 * — before it signs out, so nothing may be consumed yet.
 */
async function peekHandoff(res, db, value) {
  const tx = await peekLtiTransaction(db, value, "handoff");
  if (!tx) return fail(res, 401, "state_invalid");
  const platform = await findPlatformById(db, tx.tenantId, tx.platformId);
  if (!platform) return fail(res, 404, "not_available");
  // The question waits for a human, then a sign-out and a reload: give the
  // hand-off the framed card's 15 minutes instead of the top-level 2.
  if (await extendLtiTransaction(db, value, "handoff", FRAMED_HANDOFF_TTL_S)) {
    setCookies(res, [ltiCookieHeader("handoff", value, FRAMED_HANDOFF_TTL_S)]);
  }
  return res.status(200).json({ status: "handoff", provider: platformLabel(platform) });
}

async function handleRedeem(req, res) {
  if (refuseNonJson(req, res)) return;
  const db = getDb();
  const handoff = readLtiCookie(req, "handoff");
  const pendingValue = readLtiCookie(req, "pending");
  // Every hand-off clears the pending cookie, so both at once means a clear did
  // not land: which launch is the most recent cannot be told, so neither is
  // honoured — not even by a peek — and both rows are spent.
  if (handoff && pendingValue) {
    await consumeLtiTransaction(db, handoff, "handoff");
    await consumeLtiTransaction(db, pendingValue, "pending");
    return fail(res, 401, "state_invalid", [clearLtiCookieHeader("handoff"), clearLtiCookieHeader("pending")]);
  }
  if (handoff && readJsonBody(req).peek === true) return peekHandoff(res, db, handoff);
  if (handoff) return redeemHandoff(res, db, handoff);
  const pending = await peekLtiTransaction(db, pendingValue, "pending");
  if (!pending) return fail(res, 401, "state_invalid");
  const platform = await findPlatformById(db, pending.tenantId, pending.platformId);
  if (!platform) return fail(res, 404, "not_available", [clearLtiCookieHeader("pending")]);
  return res.status(200).json({ status: "needs_link", provider: platformLabel(platform), canCreate: false });
}

// ── complete-link ────────────────────────────────────────────────────────────

/**
 * May THIS signed-in account take the pending identity? Same rule as the
 * university login's mayCompletePending (register CTL-35):
 *  - bound to the launch's email: only an account with a Clerk-VERIFIED
 *    address (the primary, or a secondary proven by mail — getVerifiedClerkEmails,
 *    read live) that hashes to it under exactly the row's pending_key_version
 *    (a row without one: any configured LTI_SUBJECT_KEY_V<n>) — another
 *    student signed in on this browser cannot;
 *  - a re-confirmation row: only the user the identity already names.
 */
async function mayCompletePending(db, tx, { session, user }) {
  if (tx.pendingEmailHash) {
    const emails = await getVerifiedClerkEmails(session.clerkId);
    return matchesPendingEmailHash(emails, tx.pendingEmailHash, {
      version: tx.pendingKeyVersion,
      keyPrefix: LTI_SUBJECT_KEY_PREFIX,
      currentVersion: CURRENT_LTI_SUBJECT_KEY_VERSION,
    });
  }
  const owner = await ltiIdentityOwner(db, { ...tx, hash: tx.pendingSubjectHash });
  return owner != null && owner === user.id;
}

async function handleCompleteLink(req, res) {
  if (refuseNonJson(req, res)) return;
  const db = getDb();
  const signedIn = await signedInUser(req, db);
  if (!signedIn) return fail(res, 401, "sign_in_required");
  const { user } = signedIn;
  const cookies = [clearLtiCookieHeader("pending")];
  const value = readLtiCookie(req, "pending");
  // Peek first: a refusal below spends nothing, so the right account can still
  // finish with the same cookie.
  const seen = await peekLtiTransaction(db, value, "pending");
  if (!seen) return fail(res, 401, "state_invalid", cookies);
  if (!(await findPlatformById(db, seen.tenantId, seen.platformId))) return fail(res, 404, "not_available", cookies);
  // Membership of THIS tenant is required; never self-enrol across the ID-account boundary.
  if (!(await isMember(db, seen.tenantId, user.id))) return fail(res, 403, "not_member");
  // wrong_account: the page asks the student to sign in with the account that
  // uses the platform's address and try again — the pending row is untouched.
  if (!(await mayCompletePending(db, seen, signedIn))) return fail(res, 409, "wrong_account");
  const tx = await consumeLtiTransaction(db, value, "pending");
  if (!tx) return fail(res, 401, "state_invalid", cookies);
  try {
    await attachPendingLtiIdentity(db, {
      tenantId: tx.tenantId,
      platformId: tx.platformId,
      userId: user.id,
      hash: tx.pendingSubjectHash,
      // Every configured version's hash: a link made meanwhile under another wins.
      hashes: tx.pendingSubjectHashes,
      // The version the pending subject hash was made with (rows from before
      // the column: current).
      version: tx.pendingKeyVersion ?? undefined,
    });
  } catch (err) {
    if (!(err instanceof LtiReject)) throw err;
    return fail(res, 409, err.code, cookies);
  }
  setCookies(res, cookies);
  return res.status(200).json({ status: "ok", next: tx.returnTo || `/${tx.tenantSlug}` });
}

// ── jwks / config (§I5.8) ────────────────────────────────────────────────────

function handleJwks(_req, res) {
  let jwks;
  try {
    jwks = publicJwks();
  } catch (err) {
    if (!(err instanceof LtiKeyMissing)) throw err;
    return res.status(503).json({ error: "lti_key_missing" });
  }
  res.setHeader("Cache-Control", "public, max-age=3600");
  return res.status(200).json(jwks);
}

const PLATFORM_NOTES = {
  moodle: "Site administration → Plugins → External tool → Manage tools → configure a tool manually (LTI 1.3).",
  brightspace: "Admin Tools → Manage Extensibility → LTI Advantage → Register Tool (LTI 1.3).",
};

function handleConfig(req, res) {
  const kind = req.query?.platform;
  if (typeof kind !== "string" || !Object.hasOwn(PLATFORM_NOTES, kind)) return res.status(404).json(NOT_FOUND);
  const origin = publicOrigin(req);
  return res.status(200).json({
    platform: kind,
    ltiVersion: "1.3.0",
    toolUrl: launchUrl(req),
    initiateLoginUrl: `${origin}/api/lti/login`,
    redirectionUris: [launchUrl(req)],
    publicKeyType: "Keyset URL",
    publicKeysetUrl: `${origin}/api/lti/jwks`,
    deepLinking: { supported: true, contentSelectionUrl: launchUrl(req) },
    defaultLaunchContainer: "New window",
    shareLauncherEmail: "Always",
    note: PLATFORM_NOTES[kind],
  });
}

// ── router ───────────────────────────────────────────────────────────────────

const ACTIONS = {
  login: { methods: ["GET", "POST"], run: handleLogin },
  launch: { methods: ["POST"], run: handleLaunch },
  "deeplink-submit": { methods: ["POST"], run: handleDeepLinkSubmit },
  open: { methods: ["POST"], run: handleOpen },
  redeem: { methods: ["POST"], run: handleRedeem },
  "complete-link": { methods: ["POST"], run: handleCompleteLink },
  jwks: { methods: ["GET"], run: handleJwks },
  config: { methods: ["GET"], run: handleConfig },
};

async function handler(req, res) {
  const action = req.query?.action;
  // Own keys only: "__proto__" or "constructor" must 404, not reach Object.prototype.
  const def = typeof action === "string" && Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  setLockedHeaders(res);
  res.setHeader("Cache-Control", "no-store");
  if (!def) return res.status(404).json(NOT_FOUND);
  if (!def.methods.includes(req.method)) {
    res.setHeader("Allow", def.methods.join(", "));
    return res.status(405).json({ error: "method_not_allowed" });
  }
  if (await enforceIpRateLimit(req, res, `lti-${action}`, RATE_LIMIT, RATE_WINDOW_LABEL, RATE_WINDOW_MS)) return;
  return def.run(req, res);
}

export default withErrorHandler(handler, { scope: "backend" });
