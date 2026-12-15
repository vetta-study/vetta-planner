// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// /api/sso/{providers|start|acs|redeem|prepare-link|complete-link|create-from-pending}
// University login (SSO), stage S1 — docs/plans/2026-10-04-university-login-spec.md §8.
//
//   providers            GET   ?tenant=           usable providers: [{ slug, label }] — labels only
//   start                GET   ?tenant=&provider=[&next=][&link=1]
//                                                 login transaction + cookie, 302 to the IdP
//   acs                  POST  (from the IdP page) validate → resolve → 303 /<slug>/sso/complete
//   redeem               POST  JSON, hand-off cookie → { status:"ok", ticket, next }
//                                    or pending cookie → { status:"needs_link", provider, canCreate }
//                                    (a hand-off whose link was made by email and whose
//                                    account is now staff/admin/owner also answers needs_link)
//   prepare-link         POST  JSON, Clerk session, member → link_intent cookie → { url }
//   complete-link        POST  JSON, Clerk session + pending cookie → attach identity
//   create-from-pending  POST  JSON, pending cookie → new account (only when pending_email_taken is false)
//
// `metadata` (S2) and `oidc-callback` (S5) are not built: they answer 404 like
// any unknown action.
//
// SHIPPED DARK: with no `live` provider row anywhere, `providers` answers [] and
// `start` answers the same 404 for an unknown tenant, a tenant without a
// provider and a provider that is off (pattern: api/pseudonymous.js). A test
// IdP is refused whenever VERCEL_ENV === "production", whatever its status.
// Provider rows are read per request, so `off` takes effect at once.
//
// Tenant isolation: after `start`, the tenant and provider always come from
// the server-side transaction row the browser's cookie points at — never from
// the SAML response or a request body. Never logs a body, a NameID, a mail or
// a ticket; sso_reject events carry the code only.

import { randomBytes } from "node:crypto";
import { getDb } from "../../db/client.js";
import { safeNext } from "../../src/lib/studyguide/safeNext.js";
import { ensureMembership, getClerkClient, handleCorsAndMethod, isPseudonymousTenantError } from "../_lib/auth.js";
import { getVerifiedClerkEmails } from "../_lib/clerkVerifiedEmail.js";
import { enforceIpRateLimit } from "../_lib/ipRateLimit.js";
import { clerkIdForMember, mintSignInTicket } from "../_lib/sso/clerkHandoff.js";
import {
  logSafely as logSafelyAs,
  readJsonBody,
  redirect,
  refuseNonJson,
  setCookies,
  signedInUser,
} from "../_lib/sso/http.js";
import {
  attachPendingIdentity,
  createAccount,
  emailLinkNeedsConfirmation,
  isMember,
  pendingIdentityOwner,
  resolveIdentity,
} from "../_lib/sso/identity.js";
import { isOwnerAccount } from "../_lib/sso/linkPrivilege.js";
import {
  findUsableProvider,
  findUsableProviderById,
  listUsableProviders,
  providerLabel,
} from "../_lib/sso/providers.js";
import {
  buildAuthnRequestUrl,
  extractIdentity,
  readSamlResponse,
  SsoReject,
  validateSamlResponse,
} from "../_lib/sso/saml.js";
import { getSpEntity } from "../_lib/sso/spEntities.js";
import { matchesPendingEmailHash } from "../_lib/sso/subjectHash.js";
import {
  clearCookieHeader,
  consumeTransaction,
  cookieHeader,
  insertTransaction,
  newRequestId,
  peekTransaction,
  purgeExpired,
  readNonce,
  tenantSlugForNonce,
} from "../_lib/sso/transactions.js";
import { getTenant, resolveTenant } from "../_lib/tenant.js";
import { reportIncident, withErrorHandler } from "../_lib/withErrorHandler.js";

// 300 per 10 minutes per IP and action: a lecture hall shares one eduroam
// address (same reasoning as api/pseudonymous.js).
const RATE_LIMIT = 300;
const RATE_WINDOW_LABEL = "10 m";
const RATE_WINDOW_MS = 10 * 60 * 1000;

const NOT_FOUND = { error: "not_found" };
const SLUG_RE = /^[a-z0-9-]+$/;

const logSafely = (event) => logSafelyAs("sso", event);

function completePath(slug, code) {
  if (!slug || !SLUG_RE.test(slug)) return "/";
  return `/${slug}/sso/complete${code ? `?error=${encodeURIComponent(code)}` : ""}`;
}

// ── providers ────────────────────────────────────────────────────────────────

async function handleProviders(req, res) {
  const tenant = await resolveTenant(req);
  // An unknown tenant answers like a tenant without providers: no enumeration.
  if (!tenant) return res.status(200).json([]);
  return res.status(200).json(await listUsableProviders(getDb(), tenant.id));
}

// ── start (§8.2) ─────────────────────────────────────────────────────────────

async function handleStart(req, res) {
  const db = getDb();
  const tenant = await resolveTenant(req);
  const provider = tenant ? await findUsableProvider(db, tenant.id, req.query?.provider) : null;
  const sp = provider ? getSpEntity(provider.spKey, { req }) : null;
  if (!provider || !sp) return res.status(404).json(NOT_FOUND);

  const cookies = [];
  let linkUserId = null;
  if (req.query?.link === "1") {
    const intent = await consumeTransaction(db, readNonce(req, "link_intent"), "link_intent");
    cookies.push(clearCookieHeader("link_intent"));
    if (!intent || intent.tenantId !== tenant.id || intent.providerId !== provider.id || !intent.linkUserId) {
      return redirect(res, 303, completePath(tenant.slug, "state_invalid"), cookies);
    }
    linkUserId = intent.linkUserId;
  }

  await purgeExpired(db);
  const requestId = newRequestId();
  const nonce = await insertTransaction(db, "login", {
    tenantId: tenant.id,
    providerId: provider.id,
    requestId,
    linkUserId,
    returnTo: safeNext(req.query?.next, tenant.slug) ?? `/${tenant.slug}`,
  });
  const url = await buildAuthnRequestUrl({
    provider,
    sp,
    requestId,
    relayState: randomBytes(16).toString("base64url"), // never the nonce
  });
  cookies.push(cookieHeader("login", nonce));
  return redirect(res, 302, url, cookies);
}

// ── acs (§8.3-§8.6 step 1) ───────────────────────────────────────────────────

// Every ACS answer supersedes whatever an earlier login left in this browser:
// a hand-off or pending cookie from student A must never be redeemable after
// student B's login on the same machine (the ACS POST is cross-site, so it
// cannot read those SameSite=Lax cookies — it can only clear them). A reject
// of a login this browser started clears both; an ok clears pending; a
// pending_link clears the hand-off.

/**
 * Two separate decisions on a reject:
 *  - clearOutcomes: the POST carried a well-formed login cookie. Only this
 *    browser can hold a __Host- cookie for our origin, so it did start a login
 *    (its row may since have expired and been purged); earlier hand-off and
 *    pending cookies are superseded. Without one (a scanner, an IdP-initiated
 *    answer, a cross-site form) only the login cookie is cleared, so a page
 *    elsewhere cannot wipe them.
 *  - recordEvent: a transaction row exists for that cookie. Only then is an
 *    sso_reject events row written — nobody can mint one with a made-up value.
 */
async function rejectAcs(
  res,
  db,
  { code, slug, tenantId = null, reason = "", clearOutcomes = true, recordEvent = true }
) {
  if (recordEvent) logSafely({ db, type: "sso_reject", tenantId, userId: null, payload: { code } });
  console.warn(`[sso] acs reject ${code}${reason ? ` (${reason})` : ""}${recordEvent ? "" : " no_transaction"}`);
  const cookies = [clearCookieHeader("login")];
  if (clearOutcomes) cookies.push(clearCookieHeader("handoff"), clearCookieHeader("pending_link"));
  return redirect(res, 303, completePath(slug, code), cookies);
}

// The ACS in five steps. Each step answers either its value or { reject }:
// the arguments of the one rejectAcs() redirect that ends the request.

/** Step 1 — the browser's login cookie and the POST body (before any crypto). */
async function readAcsRequest(req, db) {
  const nonce = readNonce(req, "login");
  try {
    return { nonce, samlResponse: readSamlResponse(req) };
  } catch (err) {
    if (!(err instanceof SsoReject)) throw err;
    // A row exists (in any state) only for a cookie we set: that, not the
    // cookie's shape, is what counts as "this browser started a login".
    const slug = await tenantSlugForNonce(db, nonce, "login");
    return {
      reject: { code: err.code, reason: err.reason, slug, clearOutcomes: Boolean(nonce), recordEvent: slug != null },
    };
  }
}

/**
 * Step 2 — spend the login transaction. One step covers a missing cookie,
 * expiry, a replayed response and any IdP-initiated answer (spec §8.3 step 2).
 */
async function consumeLogin(db, nonce) {
  const tx = await consumeTransaction(db, nonce, "login");
  if (tx) return { tx };
  const slug = await tenantSlugForNonce(db, nonce, "login");
  return { reject: { code: "state_invalid", slug, clearOutcomes: Boolean(nonce), recordEvent: slug != null } };
}

/** Steps 3 and 4 — validate the response for the transaction's provider, then resolve the identity. */
async function validateAndResolve(req, db, tx, samlResponse) {
  const at = { slug: tx.tenantSlug, tenantId: tx.tenantId };
  const provider = await findUsableProviderById(db, tx.tenantId, tx.providerId);
  const sp = provider ? getSpEntity(provider.spKey, { req }) : null;
  if (!provider || !sp) return { reject: { ...at, code: "not_available" } };
  try {
    const validated = await validateSamlResponse({ samlResponse, provider, sp, requestId: tx.requestId });
    const identity = extractIdentity(validated, provider);
    const outcome = await resolveIdentity({
      db,
      clerk: getClerkClient(),
      tenantId: tx.tenantId,
      provider,
      identity,
      linkUserId: tx.linkUserId,
    });
    return { provider, outcome };
  } catch (err) {
    if (err instanceof SsoReject) return { reject: { ...at, code: err.code, reason: err.reason } };
    // A Clerk or database failure mid-login: the student lands on the
    // completion page with the generic message, never on a raw 500.
    await reportIncident(err, req, "backend", "/api/sso/acs").catch(() => {});
    return { reject: { ...at, code: "server_error" } };
  }
}

/** Step 5 — store the outcome (pending_link or hand-off) and send the browser to the completion page. */
async function respondAcs(res, db, tx, provider, outcome) {
  const superseded = outcome.status === "pending_link" ? "handoff" : "pending_link";
  const cookies = [clearCookieHeader("login"), clearCookieHeader(superseded)];
  if (outcome.status === "pending_link") {
    const pendingNonce = await insertTransaction(db, "pending_link", {
      tenantId: tx.tenantId,
      providerId: provider.id,
      pendingSubjectHash: outcome.hash,
      pendingAffiliations: outcome.affiliations,
      pendingEmailTaken: outcome.emailTaken,
      pendingEmailHash: outcome.emailHash ?? null,
      // The one key version both pending hashes were made with; complete-link uses exactly it.
      pendingKeyVersion: outcome.version,
      // The subject under every configured version, for complete-link's cross-version duplicate check.
      pendingSubjectHashes: outcome.hashes,
      returnTo: tx.returnTo,
    });
    cookies.push(cookieHeader("pending_link", pendingNonce));
    logSafely({ db, type: "sso_pending_link", tenantId: tx.tenantId, userId: null, payload: {} });
    return redirect(res, 303, completePath(tx.tenantSlug), cookies);
  }

  const handoffNonce = await insertTransaction(db, "handoff", {
    tenantId: tx.tenantId,
    providerId: provider.id,
    userId: outcome.userId,
    returnTo: tx.returnTo,
  });
  cookies.push(cookieHeader("handoff", handoffNonce));
  return redirect(res, 303, completePath(tx.tenantSlug), cookies);
}

async function handleAcs(req, res) {
  const db = getDb();
  const read = await readAcsRequest(req, db);
  if (read.reject) return rejectAcs(res, db, read.reject);
  const login = await consumeLogin(db, read.nonce);
  if (login.reject) return rejectAcs(res, db, login.reject);
  const resolved = await validateAndResolve(req, db, login.tx, read.samlResponse);
  if (resolved.reject) return rejectAcs(res, db, resolved.reject);
  return respondAcs(res, db, login.tx, resolved.provider, resolved.outcome);
}

// ── redeem (§8.6) ────────────────────────────────────────────────────────────

const gone = (res, error, cookies = []) => {
  setCookies(res, cookies);
  return res.status(410).json({ status: "error", error });
};

/**
 * Promoted (or made a platform owner) between acs and redeem? An email-made
 * link then mints no ticket: the hand-off turns into a pending_link that one
 * interactive sign-in (complete-link) confirms.
 */
async function handoffToPending(res, db, tx, confirm, cookies) {
  const provider = await findUsableProviderById(db, tx.tenantId, tx.providerId);
  if (!provider) return gone(res, "not_available", cookies);
  const pendingNonce = await insertTransaction(db, "pending_link", {
    tenantId: tx.tenantId,
    providerId: provider.id,
    pendingSubjectHash: confirm.hash,
    pendingKeyVersion: confirm.version,
    pendingSubjectHashes: [confirm.hash],
    pendingAffiliations: [],
    pendingEmailTaken: true,
    returnTo: tx.returnTo,
  });
  logSafely({ db, type: "sso_pending_link", tenantId: tx.tenantId, userId: null, payload: {} });
  setCookies(res, [...cookies, cookieHeader("pending_link", pendingNonce)]);
  return res.status(200).json({ status: "needs_link", provider: providerLabel(provider), canCreate: false });
}

// A platform owner (PLATFORM_OWNER_EMAILS) passes the owner gate on EVERY
// tenant, so a university IdP — or whoever administers it — must never be able
// to open that session (register OPEN-26). No ticket-minting path signs an
// owner in, however the link was made; they sign in to Vetta directly. Tenant
// admins linked by an interactive sign-in stay allowed (documented design).
const ownerRefused = (res, cookies = []) => {
  setCookies(res, cookies);
  return res.status(403).json({ status: "error", error: "vetta_sign_in_required" });
};

async function redeemHandoff(res, db, handoffNonce) {
  const cookies = [clearCookieHeader("handoff")];
  const tx = await consumeTransaction(db, handoffNonce, "handoff");
  if (!tx) return gone(res, "state_invalid", cookies);
  const confirm = await emailLinkNeedsConfirmation(db, tx);
  if (confirm) return handoffToPending(res, db, tx, confirm, cookies);
  const clerkId = await clerkIdForMember(db, tx.tenantId, tx.userId);
  if (!clerkId) return gone(res, "account_gone", cookies);
  if (await isOwnerAccount(db, tx.userId)) return ownerRefused(res, cookies);
  let ticket;
  try {
    ticket = await mintSignInTicket(getClerkClient(), clerkId);
  } catch (err) {
    if (err instanceof SsoReject) return gone(res, err.code, cookies);
    throw err;
  }
  logSafely({ db, type: "sso_signin", tenantId: tx.tenantId, userId: tx.userId, clerkId, payload: {} });
  setCookies(res, cookies);
  return res.status(200).json({ status: "ok", ticket, next: tx.returnTo || `/${tx.tenantSlug}` });
}

async function handleRedeem(req, res) {
  if (refuseNonJson(req, res)) return;
  const db = getDb();

  const handoffNonce = readNonce(req, "handoff");
  const pendingNonce = readNonce(req, "pending_link");
  // The ACS clears the other cookie on every answer, so both at once means a
  // clear did not land: which login is the most recent cannot be told, so
  // neither is honoured. Both rows are spent.
  if (handoffNonce && pendingNonce) {
    await consumeTransaction(db, handoffNonce, "handoff");
    await consumeTransaction(db, pendingNonce, "pending_link");
    return gone(res, "state_invalid", [clearCookieHeader("handoff"), clearCookieHeader("pending_link")]);
  }
  if (handoffNonce) return redeemHandoff(res, db, handoffNonce);

  const pending = await peekTransaction(db, pendingNonce, "pending_link");
  if (!pending) return gone(res, "state_invalid");
  const provider = await findUsableProviderById(db, pending.tenantId, pending.providerId);
  if (!provider) return gone(res, "not_available", [clearCookieHeader("pending_link")]);
  return res.status(200).json({
    status: "needs_link",
    provider: providerLabel(provider),
    canCreate: canCreateFromPending(pending, provider),
  });
}

// DECISION PENDING L-S1-1: the §7 DDL stores no mail on a pending_link row, so
// an email-mode account cannot be created from one; and S1 writes
// pending_email_taken = true for every email-mode pending_link (a users row or
// a Clerk user holds the address — a second users row with the same address
// would make every later email match ambiguous). Creating from pending is
// therefore offered only for pseudonymous providers with the flag explicitly false.
function canCreateFromPending(pending, provider) {
  return pending.pendingEmailTaken === false && provider.identityMode === "pseudonymous";
}

// ── prepare-link / complete-link / create-from-pending ───────────────────────

async function handlePrepareLink(req, res) {
  if (refuseNonJson(req, res)) return;
  const db = getDb();
  const { user } = (await signedInUser(req, db)) ?? {};
  if (!user) return res.status(401).json({ error: "sign_in_required" });
  const tenant = await resolveTenant(req);
  const body = readJsonBody(req);
  const provider = tenant ? await findUsableProvider(db, tenant.id, body.provider ?? req.query?.provider) : null;
  if (!provider || !getSpEntity(provider.spKey, { req })) return res.status(404).json(NOT_FOUND);
  if (!(await isMember(db, tenant.id, user.id))) return res.status(403).json({ error: "not_member" });

  const nonce = await insertTransaction(db, "link_intent", {
    tenantId: tenant.id,
    providerId: provider.id,
    linkUserId: user.id,
  });
  setCookies(res, [cookieHeader("link_intent", nonce)]);
  const q = new URLSearchParams({ tenant: tenant.slug, provider: provider.slug, link: "1" });
  return res.status(200).json({ url: `/api/sso/start?${q}` });
}

/**
 * May THIS signed-in account take the pending identity? (register CTL-35)
 *  - a row with pending_email_hash exists because a Vetta account holds the
 *    address the university sent (identity.js resolveByEmail / resolveByCreating):
 *    only an account with a Clerk-verified address (primary or not) that hashes to it qualifies,
 *    so another student signed in on the same browser cannot take it;
 *  - a row without one comes from the two re-confirmation paths (an email-made
 *    link of an account that is now privileged: identity.js resolveIdentity and
 *    redeem's handoffToPending), whose subject hash already names an identity —
 *    only its owner qualifies. Nothing else writes a pending_link row today
 *    (pseudonymous mode never reaches pending_link), and any future row without
 *    either binding is refused here rather than attached to whoever is signed in.
 */
async function mayCompletePending(db, tx, clerkId, userId) {
  if (tx.pendingEmailHash) {
    // Every verified address, read live: the university address is often a
    // secondary one. Exactly the row's key version (written at the ACS).
    return matchesPendingEmailHash(await getVerifiedClerkEmails(clerkId), tx.pendingEmailHash, {
      version: tx.pendingKeyVersion,
    });
  }
  const owner = await pendingIdentityOwner(db, {
    tenantId: tx.tenantId,
    providerId: tx.providerId,
    hash: tx.pendingSubjectHash,
  });
  return owner != null && owner === userId;
}

async function handleCompleteLink(req, res) {
  if (refuseNonJson(req, res)) return;
  const db = getDb();
  const signedIn = await signedInUser(req, db);
  if (!signedIn) return res.status(401).json({ error: "sign_in_required" });
  const { session, user } = signedIn;

  const cookies = [clearCookieHeader("pending_link")];
  const nonce = readNonce(req, "pending_link");
  // Peek first: a refusal below consumes nothing, so the right account can
  // still finish with the same cookie.
  const pending = await peekTransaction(db, nonce, "pending_link");
  if (!pending) return gone(res, "state_invalid", cookies);
  const provider = await findUsableProviderById(db, pending.tenantId, pending.providerId);
  const tenant = provider ? await getTenant(pending.tenantSlug) : null;
  if (!provider || !tenant || tenant.id !== pending.tenantId) return gone(res, "not_available", cookies);
  // wrong_account, not already_linked: the page asks the student to sign in
  // with the account that uses the university address and try again.
  if (!(await mayCompletePending(db, pending, session.clerkId, user.id))) {
    return res.status(409).json({ status: "error", error: "wrong_account" });
  }

  // The membership guard of every other route: self-enrols on an email tenant
  // (OPEN-20, unchanged), refuses a non-member on an ID-account tenant and an
  // ID account anywhere else.
  try {
    await ensureMembership(db, user, tenant);
  } catch (err) {
    if (!isPseudonymousTenantError(err)) throw err;
    setCookies(res, cookies);
    return res.status(403).json({ status: "error", error: "not_member" });
  }
  const tx = await consumeTransaction(db, nonce, "pending_link");
  if (!tx) return gone(res, "state_invalid", cookies);
  try {
    await attachPendingIdentity(db, {
      tenantId: tx.tenantId,
      providerId: provider.id,
      userId: user.id,
      hash: tx.pendingSubjectHash,
      version: tx.pendingKeyVersion ?? undefined,
      hashes: tx.pendingSubjectHashes,
      affiliations: tx.pendingAffiliations,
    });
  } catch (err) {
    if (!(err instanceof SsoReject)) throw err;
    setCookies(res, cookies);
    return res.status(409).json({ status: "error", error: err.code });
  }
  setCookies(res, cookies);
  return res.status(200).json({ status: "ok", next: tx.returnTo || `/${tx.tenantSlug}` });
}

async function handleCreateFromPending(req, res) {
  if (refuseNonJson(req, res)) return;
  const db = getDb();
  const cookies = [clearCookieHeader("pending_link")];
  const tx = await consumeTransaction(db, readNonce(req, "pending_link"), "pending_link");
  if (!tx) return gone(res, "state_invalid", cookies);
  const provider = await findUsableProviderById(db, tx.tenantId, tx.providerId);
  if (!provider) return gone(res, "not_available", cookies);
  setCookies(res, cookies);
  if (!canCreateFromPending(tx, provider)) return res.status(409).json({ status: "error", error: "not_available" });

  const clerk = getClerkClient();
  const out = await createAccount(db, clerk, {
    tenantId: tx.tenantId,
    provider,
    mail: null,
    hash: tx.pendingSubjectHash,
    version: tx.pendingKeyVersion ?? undefined,
    hashes: tx.pendingSubjectHashes,
    affiliations: tx.pendingAffiliations,
  });
  if (!out.userId) return res.status(409).json({ status: "error", error: "already_linked" });
  // A brand-new ID account cannot be an owner today; checked anyway so no
  // ticket path is ever exempt (OPEN-26).
  if (await isOwnerAccount(db, out.userId)) return ownerRefused(res);
  try {
    const ticket = await mintSignInTicket(clerk, out.clerkId);
    return res.status(200).json({ status: "ok", ticket, next: tx.returnTo || `/${tx.tenantSlug}` });
  } catch (err) {
    if (err instanceof SsoReject) return res.status(410).json({ status: "error", error: err.code });
    throw err;
  }
}

// ── router ───────────────────────────────────────────────────────────────────

const ACTIONS = {
  providers: { method: "GET", run: handleProviders },
  start: { method: "GET", run: handleStart },
  acs: { method: "POST", run: handleAcs },
  redeem: { method: "POST", run: handleRedeem },
  "prepare-link": { method: "POST", run: handlePrepareLink },
  "complete-link": { method: "POST", run: handleCompleteLink },
  "create-from-pending": { method: "POST", run: handleCreateFromPending },
};

async function handler(req, res) {
  const action = req.query?.action;
  // Own keys only: "__proto__" or "constructor" must 404, not reach Object.prototype.
  const def = typeof action === "string" && Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (handleCorsAndMethod(req, res, def ? [def.method, "OPTIONS"] : ["GET", "POST", "OPTIONS"])) return;
  res.setHeader("Cache-Control", "no-store");
  if (!def) return res.status(404).json(NOT_FOUND);
  if (await enforceIpRateLimit(req, res, `sso-${action}`, RATE_LIMIT, RATE_WINDOW_LABEL, RATE_WINDOW_MS)) return;
  return def.run(req, res);
}

export default withErrorHandler(handler, { scope: "backend" });
