// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// POST /api/analytics
// Body: { tenant: string, type: string, payload?: object }
//   or: [ { tenant, type, payload }, ... ]  (batch, max MAX_BATCH_EVENTS)
// Lightweight append-only event ingest. User attribution if signed in.
//
// The single-event object shape is the original contract and is unchanged —
// same status codes, same {ok:true} body, same one-row insert. The array form
// was added by docs/archive/analytics-coverage-plan.md W6 so the client can send
// ~10 events per request instead of one, ahead of W3/W5 roughly doubling
// volume. Batches differ from the single form in exactly one way: a bad
// element is dropped and counted rather than failing the whole request, so one
// unknown type cannot take nine good events down with it.

import { and, asc, eq, isNotNull } from "drizzle-orm";
import { getDb, schema } from "../db/client.js";
import { getRateLimiter } from "../db/redis.js";
// The client-side enums this handler validates against are IMPORTED, not
// re-typed. Both modules are pure — no browser globals at import time, and
// browseSearch.js has no imports at all — so they load fine in the serverless
// runtime, and api/ importing src/lib is the established pattern here (23 other
// call sites, e.g. api/plans.js). A copy would drift silently: trackEvent
// swallows the 400 (src/lib/track.js), so a drifted enum loses events without
// surfacing anything.
import { BROWSE_FILTER_KEYS, ZERO_RESULT_QUERY_MAX_CHARS } from "../src/lib/browseSearch.js";
import { FRICTION_KINDS as FRICTION_KIND_LIST } from "../src/lib/friction.js";
import { STUDYGUIDE_QUERY_MAX_CHARS } from "../src/lib/studyguide/constants.js";
import { KINDS as TIMETABLE_KINDS } from "../src/lib/timetable/attended.js";
import { clientIpFrom } from "./_lib/aiRequestGuard.js";
import { hashClientIp } from "./_lib/anonId.js";
import { ensureMembership, getOrCreateUser, handleCorsAndMethod, isPseudonymousTenantError } from "./_lib/auth.js";
import { redactEmails } from "./_lib/studyguide/richText.js";
import { getTenant } from "./_lib/tenant.js";
import { reportIncident, withErrorHandler } from "./_lib/withErrorHandler.js";

// ── Security hardening ────────────────────────────────────────────────────────

// Only accept known event types from the client.
// Server-side events (plan_created, ai_call, etc.) are written directly by API
// handlers — they never come through this endpoint.
export const ALLOWED_CLIENT_EVENTS = new Set([
  // ── Legacy names (kept for data continuity) ──────────────────────────────
  "page_view",
  "track_selected",
  "profile_completed",
  "planner_opened",
  "browse_opened",
  "ai_suggested",
  "ai_accepted",
  // share_link_viewed was here and is gone. There is no share link: no route
  // in src/main.jsx serves one, no component builds one, nothing has ever
  // emitted it. An allowlisted type with no feature behind it can only ever
  // hold forged rows, and "share-link reach" was never going to be answerable
  // from it. Bring it back with the feature, not before.
  "plan_validation",
  "university_requested",

  // ── Canonical names (object_action scheme — see docs/analytics-spec.md) ─
  // Session lifecycle. docs/analytics-spec.md marked session_started as already
  // shipped, but it was never in this allowlist and was never fired — every
  // engagement metric derived from it was unbuildable. Added by
  // docs/archive/analytics-coverage-plan.md W1, which also fires it from
  // src/App.jsx's trackEvent when the session manager mints a new session id.
  "session_started",
  // The other half of the session: fired from the page-teardown flush
  // (docs/archive/analytics-coverage-plan.md W2). Carries duration_s,
  // event_count, last_step, plan_ec_at_exit, course_count and
  // blocking_gate_active — counts and enums only, never plan content. Without
  // it the events table records where students arrive and nothing about where
  // they give up.
  "session_ended",
  // Acquisition / auth
  //
  // auth_sign_up is NOT here. It is written server-side by getOrCreateUser
  // (api/_lib/auth.js), which is the only place that can tell a new account
  // from a returning login, and it had no client emit site to break. Leaving
  // it client-writable would make the type dual-sourced: an honest server row
  // and a forgeable one, indistinguishable in a query. It is not privileged by
  // isPrivilegedEventType (no admin_/coordinator_ prefix), so any signed-in
  // student could otherwise inflate the F1 conversion rate at will.
  "auth_sign_in",
  "auth_sign_out",
  // Plan mutations
  "course_added",
  "course_removed",
  // course_moved was allowlisted from the start and NEVER FIRED from anywhere —
  // quarter changes were completely invisible. W5 wires it up
  // (src/App.jsx trackCourseMoved) with course_code, from_q, to_q, trigger
  // ("manual" | "ai") and plan_variant. The plan called this new event
  // `course_quarter_changed`; that name was not adopted, because it would have
  // left a permanent synonym pair in this list for one behaviour.
  //
  // It is the COMPLETE census of moves, so ai_move_accepted — which also fires
  // on the AI path — is a labelled subset of it, not a sibling. Never sum them.
  //
  // Deliberately NOT in PREAUTH_CLIENT_EVENTS, matching course_added and
  // course_removed: you cannot move a course you did not add, so admitting
  // anonymous moves while its own denominator stays member-gated would produce
  // a move rate above 100%. That the whole plan-mutation trio is blind to
  // anonymous students is a real, PRE-EXISTING gap — see the note in
  // PREAUTH_CLIENT_EVENTS below.
  "course_moved",
  // Browse instrumentation (docs/archive/analytics-coverage-plan.md W3). Browse is
  // where a student decides what to add, and until now the table recorded only
  // that the panel was opened (browse_opened) and that a course was added —
  // nothing about the search-and-filter work in between, so "students cannot
  // find courses" was unfalsifiable.
  //   browse_searched          — debounced 500 ms; query_length, result_count,
  //                              had_results, filters_active[], panel, rescue_count
  //                              (integer: "Closest courses" shown). Carries the
  //                              raw query ONLY when result_count === 0 (see the
  //                              validateEvent guard below) — the one deliberate
  //                              free-text exception in the whole spec, because a
  //                              zero-result count alone cannot tell you WHAT was
  //                              missing.
  //   browse_filtered          — filter (enum), value (catalogue-derived key or
  //                              number, never typed text), result_count, panel.
  //   browse_course_inspected  — course_code + source ("browse" | "plan"); fired
  //                              on the open transition only, never on collapse.
  "browse_searched",
  "browse_filtered",
  "browse_course_inspected",
  // Plan structure (multi-semester, src/App.jsx). structure_selected fires when
  // the student picks full-time/part-time/custom at plan creation;
  // structure_changed on a confirmed restructure; thesis_split_toggled when the
  // thesis is split across two semesters. All three were emitted from day one
  // but missing from this allowlist, so every row was 400d and lost.
  "structure_selected",
  "structure_changed",
  "thesis_split_toggled",
  // Student-guide open (src/App.jsx:366). `from` records which of the six
  // entry points was used — landing link, chrome bar, columns/About-You
  // headers, planner toolbar, or the one-time auto-open. Fired since it was
  // written and never allowlisted, so every row was 400d and lost.
  "guide_opened",
  "plan_b_generated",
  // Which variant the student kept when Plan B existed (W5's second intent
  // event): variant_chosen ("A" | "B") and `compared` — whether the side-by-side
  // Compare tab was opened before deciding. Fired from chooseA/chooseB rather
  // than from the Compare tab's onClick, because variant_chosen does not exist
  // until a choice is made; opening Compare and abandoning is abandonment, which
  // session_ended already measures.
  //
  // NOTE for docs/analytics-spec.md: its natural denominator, plan_b_generated
  // directly above, is allowlisted but — like course_moved was — NEVER FIRED
  // from anywhere in src/. So "what share of Plan Bs get adopted" is still not
  // answerable. Wiring it up was out of W5's scope (the trigger is ambiguous:
  // AI-generated Plan B, or the first course added to an empty one?).
  "plan_b_compared",
  "plan_exported_pdf",
  // Export gate (src/components/ExportGateModal.jsx) refused the export because
  // the plan breaks a mandatory rule. On TUM the exported PDF is what reaches a
  // coordinator by email, so this counts invalid plans stopped before a human
  // ever saw them — the pilot's advisor-value metric.
  "plan_export_blocked",
  "plan_cleared",
  // Post-export feedback ask (src/components/ExportFeedbackPrompt.jsx). shown
  // fires once per browser; accepted/dismissed give the response rate.
  "feedback_prompt_shown",
  "feedback_prompt_accepted",
  "feedback_prompt_dismissed",
  // The "Give feedback" link itself (src/App.jsx:2172) — the click that
  // actually leaves for the form, as opposed to the three prompt events above
  // which only measure the ask. Never allowlisted; every row 400d and lost.
  "feedback_opened",
  // "University or programme office? Get in touch" — 3 call sites (footer,
  // quota_exhausted, post_submit; `from` distinguishes them). The pilot's only
  // inbound-demand signal fired from inside the product, and it has been
  // returning 400 since it was written.
  "cta_university_contact",
  // AI
  //
  // ai_refine_requested was here and is gone. `ai_suggested` already carries
  // refined:true for exactly the same click, and now carries prompt_len too —
  // the one thing the separate type would have added. Keeping both would have
  // counted a single refine twice against §8's AI-adoption thresholds, which
  // is a worse answer than the zero it was giving.
  "ai_fix_conflicts_run",
  "ai_interest_search",
  "ai_dismissed",
  "ai_apply_blocked",
  "ai_suggestion_removed_later",
  // The accept/undo half of the AI funnel, all fired from src/App.jsx and none
  // of them ever allowlisted. Without these the table records that a
  // suggestion was made and that one was blocked, but never that one was
  // taken — so AI acceptance rate, the pilot's headline AI metric, was
  // underivable. Deliberately NOT added to PREAUTH_CLIENT_EVENTS: every ai_*
  // type above is member-gated, and splitting the class would leave the funnel
  // with mismatched denominators (anonymous accepts, no anonymous suggestions).
  "ai_change_undone",
  "ai_move_accepted",
  "ai_removal_accepted",
  "ai_paired_removal_applied",
  "ai_fix_conflicts_noop",
  // The "Suggested for you" block inside Browse can be collapsed to its header
  // by a student who does not want AI help (src/components/browse/AiSuggestionsBlock.jsx).
  // Both carry source ("browse") and trigger ("user" for the header toggle,
  // "answer" for the automatic re-expand when a new answer lands) — so an
  // opt-out is never counted as a deliberate re-open. Member-gated like every
  // other ai_* type; not in PREAUTH_CLIENT_EVENTS.
  "ai_block_collapsed",
  "ai_block_expanded",
  // Terminal half of the AI request (W4 latency). ai_suggested cannot carry
  // duration_ms — it fires in _askAIStart BEFORE the request is made
  // (src/hooks/usePlanAI.js), and moving it to completion would drop every
  // failed, timed-out and abandoned request out of the funnel's denominator.
  // So the timings ride a second event instead: duration_ms,
  // time_to_first_frame_ms, outcome and http_status. Member-gated like every
  // other ai_* type, so its denominator matches ai_suggested exactly.
  "ai_completed",
  // Student timetable (src/components/timetable/, src/hooks/useTimetable.js).
  // Payloads are a count (`terms`) or a session-kind enum (`kind`), never
  // course codes or times. Fired from inside <App />, so member-gated; not in
  // PREAUTH_CLIENT_EVENTS.
  "timetable_viewed",
  "timetable_group_chosen",
  "timetable_ics_downloaded",
  // Calendar subscription (timetable-next spec §6.2): no payload fields at all.
  "timetable_feed_created",
  "timetable_feed_revoked",
  // Friction (docs/archive/analytics-coverage-plan.md W5). ONE event, a `kind`
  // discriminator, a closed `context` schema, a `phase` ("encountered" |
  // "resolved"), `at_load`, and `resolved_within_s` on the resolution.
  //
  // THREE kinds ship, not the plan's six. The dropped three were each checked
  // against the code:
  //   gate_blocked          — already instrumented twice. The submission gate
  //                           has exactly two student-facing surfaces: export
  //                           (fires plan_export_blocked) and submit (fires
  //                           plan_validation with resultedInShare:false). A
  //                           third encoding would give one question two
  //                           incompatible denominators.
  //   quarter_move_rejected — no such path exists. The quarter picker is fed
  //                           allowedPeriods(course, n), so an illegal quarter
  //                           is never offered rather than rejected, and
  //                           chQ/chQPlanB are unconditional setPlan maps. The
  //                           one real refusal nearby is a DISABLED button
  //                           (PlanCard splitWouldOverflow), which dispatches
  //                           no click and so carries no evidence of intent.
  //   ai_apply_blocked      — already its own type in this list, fired from two
  //                           call sites with a richer payload. Folding it in
  //                           would double-count it AND move it out of the
  //                           member-gated ai_* class into the anonymous set.
  //
  // Member-gated, and NOT in PREAUTH_CLIENT_EVENTS. This comment used to say
  // the opposite — that the planner has no sign-in gate and anonymous students
  // are "the majority" hitting the EC cap. src/main.jsx wraps both planner
  // routes in SignInGuard, so that population does not exist: every friction
  // kind is reached from inside <App />, by a signed-in student whose events
  // are flushed by flush(), which awaits a Clerk token.
  "friction_encountered",
  // Studyguide (docs/studyguide/06-spec.md §8, S-19). Every guide route sits
  // INSIDE SignInGuard (the guide is private first), so all six are
  // member-gated and deliberately NOT in PREAUTH_CLIENT_EVENTS: none meets rule
  // (a) or (b) of that set's header. Each carries a CLOSED payload schema
  // (STUDYGUIDE_PAYLOAD_SCHEMA below) — enums, bounded ints, booleans and a
  // course code. The one free-text field is studyguide_zero_results.q_norm,
  // capped at STUDYGUIDE_QUERY_MAX_CHARS and stripped after 90 days by
  // scripts/prune-studyguide-queries.mjs, which is why q_norm is refused on
  // every other type: the prune only looks at that one.
  "studyguide_viewed",
  "studyguide_search",
  "studyguide_zero_results",
  "studyguide_filter_changed",
  "studyguide_action",
  "studyguide_link_clicked",
  // Review loop (client-side)
  "submission_submit_clicked",
  "inbox_opened",
  "inbox_message_read",
  // Admin / coordinator (fired from admin pages)
  "admin_logged_in",
  "admin_submission_opened",
  "admin_plan_viewed",
  "admin_ai_assistant_asked",
  "admin_ai_digest_viewed",
  "admin_ai_coach_run",
  // Advisor recovery workflow (docs/archive/advisor-recovery-workflow-plan.md).
  // Prefixed admin_ (not advisor_) so isPrivilegedEventType's existing
  // startsWith("admin_") check covers them without a new prefix rule.
  "admin_pacing_risk_viewed",
  "admin_recovery_plan_generated",
  "admin_recovery_plan_infeasible",
  "coordinator_viewed",
  // Quality
  "quality_api_error",
  "quality_ai_error",
  "client_crash",
]);

// Types an UNAUTHENTICATED caller may write. Everything else in
// ALLOWED_CLIENT_EVENTS additionally requires a signed-in user and a resolved
// tenant, or the request 403s.
//
// ── This set was wrong from 2026-08-29 morning to 2026-08-29 evening ────────
// It was widened 7 -> 17 across W1-W5 of docs/archive/analytics-coverage-plan.md,
// every step justified by "the planner has no sign-in gate, so this fires for
// anonymous visitors". That premise was inferred from src/App.jsx rendering
// "Sign in"/"Sign up" as ordinary buttons, and never checked against the
// router. src/main.jsx settles it:
//
//   <Route element={<SignInGuard />}>
//     <Route path="/" element={<App />} />
//     <Route path="/:tenant/*" element={<App />} />
//   </Route>
//
// SignInGuard returns <RedirectToSignIn /> when !isSignedIn and wraps BOTH
// planner routes. There is no anonymous route to <App />, so an event that
// only fires from inside <App /> has no anonymous caller and does not belong
// here. Twelve of the seventeen were in exactly that position.
//
// ── How to decide whether something belongs here ────────────────────────────
// An entry needs ONE of these to be true. Nothing else counts, and "it would
// be nice to capture anonymously" is not a reason:
//
//   (a) It fires from a surface OUTSIDE SignInGuard. Those are, exhaustively:
//       /coordinator/:slug, /legal, /privacy, /security, /changelog, the
//       NotFound catch-all, and the redirect screen itself.
//
//   (b) It rides the TEARDOWN flush, which cannot await and therefore uses a
//       token that may already be stale. src/lib/eventQueue.js treats a cached
//       token older than 60 s as absent, so a signed-in student who reads a
//       page for two minutes and closes the tab sends that batch
//       unauthenticated.
//
// Verified against every call site on 2026-08-29 (origin/main):
//   page_view, session_started, auth_sign_in, university_requested,
//   plan_validation, guide_opened, cta_university_contact, feedback_opened,
//   browse_opened, browse_searched, browse_filtered, browse_course_inspected,
//   friction_encountered, plan_b_compared
// all fire only from src/App.jsx, src/components/* mounted by it, or
// src/hooks/useSubmissions.js — every one behind SignInGuard, and every one
// flushed by flush(), which DOES await getClerkToken(). None satisfies (a) or
// (b). All twelve removed.
//
// One correction to that list, since "every call site" should mean it:
// session_started has no call site of its own. src/lib/track.js mints it lazily
// as a side effect of whichever trackEvent() runs first in a session, and one
// such caller (src/pages/Admin.jsx) sits behind AdminGuard rather than
// SignInGuard. The removal still holds — AdminGuard fails closed on !isSignedIn
// exactly as SignInGuard does, and none of the genuinely ungated pages
// (Coordinator, Legal, Security, Changelog, NotFound) calls trackEvent at all —
// but the reasoning is "every trackEvent caller is behind SOME fail-closed
// guard", not "everything is behind SignInGuard".
//
// auth_sign_up is removed too, for a different reason: it is fired from
// nowhere at all, and the client cannot tell a new account from a returning
// login. It belongs on the server, in getOrCreateUser's "New user" branch —
// where, as of 2026-08-29, it now lives. It has since been dropped from
// ALLOWED_CLIENT_EVENTS entirely (see the note there), so no client may write
// it at any auth level.
//
// ── Residual known gap, documented rather than hidden ───────────────────────
// If a student enqueues an event and closes the tab in the same tick, more
// than 60 s after the previous enqueue, that event shares session_ended's
// unauthenticated batch and is rejected. The window is one tick wide and the
// server reports it in the batch's `rejected` count. Widening this set to
// cover it would trade a real abuse surface for a rounding error.
export const PREAUTH_CLIENT_EVENTS = new Set([
  // (a) src/main.jsx installs the global error/rejection handler on every
  // route, so a crash on /legal, on /coordinator/:slug, on NotFound or on the
  // sign-in redirect itself must be recordable. It POSTs directly rather than
  // through the queue, precisely because it fires while something is already
  // broken.
  "client_crash",
  // (a) src/lib/apiFetch.js. Its captureApiError mirror never attaches an
  // Authorization header at all, on ANY surface — so this arrives
  // unauthenticated from the planner and the admin pages just as much as from
  // /coordinator/:slug, whose users are bearer-token authed and have no Clerk
  // identity to attach in the first place. Do not narrow this back on the
  // assumption that the coordinator route is its only caller; it is not, and
  // removing that route would not make this safe to gate.
  //
  // NEWLY ADDED. This was in ALLOWED_CLIENT_EVENTS but not here, which means
  // every API error on an anonymous surface has been silently 403ing — the
  // failures least likely to be reported by hand are the ones we were dropping.
  "quality_api_error",
  // (b) The teardown case above, and the ONLY event that is normally alone in
  // that batch: the queue flushes on a 3 s timer, so if the token has gone
  // stale then nothing was enqueued recently and the queue is empty apart from
  // this. Gating it on membership would silently 403 the exit of exactly the
  // sessions abandonment analysis is about.
  "session_ended",
]);

// Types a SIGNED-OUT visitor may write on a public-planner tenant
// (featureFlags.publicPlanner, src/lib/publicPlanner.js) — the no-login demo
// linked from cold outreach. Without this the demo was invisible: every planner
// event from a signed-out visitor 403'd. Rule (a) above still governs every
// other tenant; this set only opens for a tenant that already serves its
// catalogue signed out (api/_lib/courseRows.js canReadCatalogue).
//
// Deliberately left out: plan_validation (its course codes feed the AI
// prompt's KNOWN PITFALLS block, so a stranger could steer the tenant's AI),
// university_requested (free text), every ai_* type (the AI is off for public
// visitors), guide/studyguide_* (the guide stays sign-in only), feedback_*
// (hidden in the demo), and admin_*/coordinator_*. Rows land with user_id null
// and the same per-IP budgets as every unauthenticated write.
export const PUBLIC_PLANNER_EVENTS = new Set([
  "page_view",
  "session_started",
  "planner_opened",
  "track_selected",
  "profile_completed",
  "structure_selected",
  "structure_changed",
  "thesis_split_toggled",
  "browse_opened",
  "browse_searched",
  "browse_filtered",
  "browse_course_inspected",
  "course_added",
  "course_removed",
  "course_moved",
  "plan_exported_pdf",
  "plan_export_blocked",
  "plan_cleared",
  "cta_university_contact",
  "friction_encountered",
]);

// Signed-out rows on a public tenant are written by anyone, and most of these
// types have no per-field schema (they only ever came from signed-in members).
// So their payload is cut down to flat, short, plain values before it is
// stored: admins see these rows (Activity page) and the diagnose agent reads
// them. Keys must be identifier-shaped; values are booleans, finite numbers,
// null, short strings (control characters and <> {} stripped, emails redacted)
// or short arrays of those; one level of nested object (friction context) is
// kept under the same rules. Anything else is dropped.
const ANON_MAX_KEYS = 20;
const ANON_MAX_STRING = 100;
const ANON_KEY_RE = /^[A-Za-z0-9_]{1,40}$/;

function anonScalar(v) {
  if (v === null || typeof v === "boolean") return { ok: true, v };
  if (typeof v === "number") return Number.isFinite(v) ? { ok: true, v } : { ok: false };
  if (typeof v === "string") {
    // Cut before redacting: the address regex backtracks on long word runs, and
    // anyone can send these. An address straddling the first cut sits past
    // ANON_MAX_STRING, so the second cut drops it anyway.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point.
    const short = v.slice(0, ANON_MAX_STRING * 2).replace(/[\u0000-\u001f\u007f<>{}]/g, "");
    const clean = redactEmails(short).slice(0, ANON_MAX_STRING);
    return { ok: true, v: clean };
  }
  return { ok: false };
}

export function sanitizeAnonymousPayload(payload, depth = 0) {
  const out = {};
  for (const [k, v] of Object.entries(payload).slice(0, ANON_MAX_KEYS)) {
    if (!ANON_KEY_RE.test(k)) continue;
    if (Array.isArray(v)) {
      out[k] = v
        .slice(0, 20)
        .map(anonScalar)
        .filter((r) => r.ok)
        .map((r) => r.v);
    } else if (v && typeof v === "object") {
      if (depth === 0) out[k] = sanitizeAnonymousPayload(v, 1);
    } else {
      const r = anonScalar(v);
      if (r.ok) out[k] = r.v;
    }
  }
  return out;
}

// session_started.demo_ref: the outreach link code (src/lib/publicPlanner.js
// DEMO_REF_RE). A closed shape, so the field cannot carry anything else.
const DEMO_REF_RE = /^[0-9a-z]{4,16}$/;

// Event types only an admin/advisor member of the tenant may write.
function isPrivilegedEventType(type) {
  return type.startsWith("admin_") || type.startsWith("coordinator_");
}

// plan_validation course-code arrays are aggregated by api/_lib/pitfalls.js
// and rendered into AI system prompts (KNOWN PITFALLS block in
// api/_lib/assembleContext.js) — only course-code-shaped strings may ever be
// stored, or this becomes an unauthenticated prompt-injection channel.
const PITFALL_CODE_RE = /^[A-Za-z0-9._ -]{2,64}$/;
const MAX_PITFALL_CODES = 20;
function isValidCodeArray(v) {
  if (v === undefined || v === null) return true; // field optional
  return (
    Array.isArray(v) &&
    v.length <= MAX_PITFALL_CODES &&
    v.every((c) => typeof c === "string" && PITFALL_CODE_RE.test(c))
  );
}

// ZERO_RESULT_QUERY_MAX_CHARS is imported from src/lib/browseSearch.js above —
// the client truncates to it and the server rejects past it, so the two numbers
// have to be the same number, not two numbers that happen to match.

// The client's facet keys plus "reset" (which the Reset-filters button emits and
// which is not a facet). Derived from BROWSE_FILTER_KEYS rather than re-listed,
// so this set cannot fail to be a superset of what the client can send.
const BROWSE_FILTER_NAMES = new Set([...BROWSE_FILTER_KEYS, "reset", "gap"]);

// A "What I still need" pick (FilterBar applyGap). Its value is a gap id from
// src/lib/browse/gaps.js — `category:<key>`, `column:<key>`, `ppd` or `total` —
// and nothing else, so it gets its own closed pattern rather than widening
// BROWSE_FILTER_VALUE_RE to admit ":" for every facet.
const BROWSE_GAP_ID_RE = /^(?:ppd|total|(?:category|column):[A-Za-z0-9._-]{1,64})$/;

// Which detail surface an inspection came from. "ai" is reserved: no AI
// suggestion card currently has a detail toggle, so nothing emits it yet.
const BROWSE_INSPECT_SOURCES = new Set(["browse", "plan", "ai"]);

// A catalogue key (category / module column / assessment bucket). Deliberately
// EXCLUDES the space that PITFALL_CODE_RE allows: no key in the catalogue has
// one, and permitting spaces would let a whole sentence through the filter-value
// guard while still looking "code-shaped". Allowed to be empty, because "" is
// how the client says "this facet is now All".
const BROWSE_FILTER_VALUE_RE = /^[A-Za-z0-9._-]{0,64}$/;

// A course code. Never empty.
//
// TIGHTENED BY W5 (was /^[A-Za-z0-9._ -]{1,64}$/). The old comment here claimed
// "codes DO contain spaces at some tenants (e.g. AE 4130)". That is not true of
// this repo: all 611 codes across every file in scripts/catalogues/ contain ZERO
// spaces and are at most 10 characters. The consequence was that
// `"let me explain why I moved this"` passed as a course code — 64 characters of
// spaced alphanumerics is a free-text channel wearing a structured name, which
// is exactly what §2 of analytics-coverage-plan.md forbids and what tenant-guard
// caught on browse_filtered.value during W3.
//
// One internal space is still allowed, purely so a hypothetical "AE 4130"-style
// tenant would not 400 — that is strictly more permissive than every code that
// actually exists, and still refuses a sentence. 32 chars, against a real
// maximum of 10.
//
// Safe to tighten rather than merely note: the only other user is
// browse_course_inspected, which is part of the same unshipped
// analytics-coverage-plan branch, so no live event shape changes.
const BROWSE_CODE_RE = /^[A-Za-z0-9._-]{1,32}(?: [A-Za-z0-9._-]{1,32})?$/;

// ── W5 friction + intent (docs/archive/analytics-coverage-plan.md §4) ──────────

// Built from src/lib/friction.js's FRICTION_KINDS, imported above — the two
// must be identical or a client event 400s, so they are one list. THREE kinds,
// not the plan's six; the other three were checked against the code and dropped
// (see the block comment on FRICTION_KINDS in src/lib/friction.js for the
// per-kind argument, and "friction_encountered" in ALLOWED_CLIENT_EVENTS above
// for the summary).
const FRICTION_KINDS = new Set(FRICTION_KIND_LIST);

// An episode has two moments. `encountered` on the transition INTO the friction
// state, `resolved` on the transition out. They are one event name so the plan's
// "few events, rich properties" rule holds, and a discriminator so they cannot
// be accidentally summed: episodes = count(phase='encountered').
const FRICTION_PHASES = new Set(["encountered", "resolved"]);

// Why a course's prerequisites are unmet: the prerequisite is absent from the
// plan, scheduled too late, or both across different prerequisites.
const FRICTION_REASONS = new Set(["missing", "ordering", "mixed"]);

// Plan periods are bounded by planStructure.sanitizePeriodCount's customMax.
// 24 is a deliberately generous ceiling — this guard exists to keep the field
// an ordinal rather than to re-derive a tenant's structure server-side.
const MAX_PLAN_PERIOD = 24;

const isPeriodOrdinal = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_PLAN_PERIOD;
const isSmallCount = (v) => Number.isInteger(v) && v >= 0 && v <= 256;
const isEcNumber = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000;
const isCourseCode = (v) => typeof v === "string" && BROWSE_CODE_RE.test(v);

// Published terms a student can see at once; far above any real tenant.
const TIMETABLE_MAX_TERMS = 20;
// session_id rides inside every client payload (src/lib/track.js) and is
// moved to its own column by eventPayload, so it is always permitted.
const hasOnlyKeys = (payload, keys) => Object.keys(payload).every((k) => k === "session_id" || keys.includes(k));

// `context` is the plan's catch-all property ("course code, quarter, gate
// type"). An unconstrained object there would be a free-text channel wearing a
// structured name — the exact thing §2 of the plan forbids, and the same gap
// tenant-guard caught on browse_filtered.value in W3. So it is a CLOSED schema:
// per kind, an exact set of permitted keys, each with a type predicate. An
// unknown key is rejected rather than dropped, because silently accepting it
// would let a caller believe content is being stored while it is not.
const FRICTION_CONTEXT_SCHEMA = {
  ec_cap: { quarter: isPeriodOrdinal, ec: isEcNumber },
  prereq_conflict: {
    course_code: isCourseCode,
    unmet_count: isSmallCount,
    reason: (v) => FRICTION_REASONS.has(v),
  },
};

// Whether a quarter change was made by hand or by applying an AI move.
const MOVE_TRIGGERS = new Set(["manual", "ai"]);

// Which plan variant an event is about. Matches the plan_variant values the
// existing course_added / course_removed / ai_* events already send.
const PLAN_VARIANTS = new Set(["A", "B"]);

// ── Studyguide (docs/studyguide/06-spec.md §8) ──────────────────────────────

// The zero-result query cap lives in src/lib/studyguide/constants.js (the
// client truncates to it), so the two cannot drift apart. Re-exported for tests.
export { STUDYGUIDE_QUERY_MAX_CHARS };

// Guide course codes (§8): no spaces, 2–64 chars.
const STUDYGUIDE_CODE_RE = /^[A-Za-z0-9._-]{2,64}$/;
// q_len is the typed query's length; the guide's search input caps well below.
const STUDYGUIDE_QUERY_LEN_MAX = 200;
// Result/match counts: far above any tenant's catalogue.
const STUDYGUIDE_COUNT_MAX = 10_000;

const oneOf = (...values) => {
  const allowed = new Set(values);
  return (v) => typeof v === "string" && allowed.has(v);
};
const optional = (pred) => (v) => v === undefined || v === null || pred(v);
const isBoolean = (v) => typeof v === "boolean";
const isGuideCount = (v) => Number.isInteger(v) && v >= 0 && v <= STUDYGUIDE_COUNT_MAX;
const isGuideCourseCode = (v) => typeof v === "string" && STUDYGUIDE_CODE_RE.test(v);

// Per type, the exact set of permitted keys, each with a type predicate. A key
// outside the set is rejected, never dropped (same rule as
// FRICTION_CONTEXT_SCHEMA); a missing required key fails its predicate.
const STUDYGUIDE_PAYLOAD_SCHEMA = {
  studyguide_viewed: {
    page_kind: oneOf("landing", "results", "course", "track", "not_member", "not_found"),
    course_code: optional(isGuideCourseCode),
  },
  studyguide_search: {
    q_len: (v) => Number.isInteger(v) && v >= 0 && v <= STUDYGUIDE_QUERY_LEN_MAX,
    result_count: isGuideCount,
    match_count: isGuideCount,
    used_fuzzy: isBoolean,
    has_filters: isBoolean,
  },
  studyguide_zero_results: {
    // Optional: a filters-only zero result has no query to report.
    q_norm: optional((v) => typeof v === "string" && v.length <= STUDYGUIDE_QUERY_MAX_CHARS),
    verdict: oneOf("filtered_out", "no_match"),
    has_filters: isBoolean,
  },
  studyguide_filter_changed: {
    facet: oneOf("period", "ec", "lang", "track", "assess"),
    action: oneOf("add", "remove", "clear"),
  },
  studyguide_action: {
    kind: oneOf("add", "shortlist", "unshortlist", "timetable", "official", "send_to_planner"),
    course_code: optional(isGuideCourseCode),
  },
  studyguide_link_clicked: {
    from: oneOf("details_box", "timetable"),
    target: oneOf("guide", "official"),
  },
};

// Returns null when the payload fits its type's schema, else the 400 message.
function studyguidePayloadError(type, payload) {
  const schema = STUDYGUIDE_PAYLOAD_SCHEMA[type];
  if (!hasOnlyKeys(payload, Object.keys(schema))) return "Unexpected payload field";
  for (const [key, valid] of Object.entries(schema)) {
    if (!valid(payload[key])) return `Invalid ${key} field`;
  }
  return null;
}

// Max payload size to prevent storage abuse.
const MAX_PAYLOAD_BYTES = 4096; // 4 KB (plan_validation payloads include course-code arrays)

// ── Rate limiting ────────────────────────────────────────────────────────────
//
// TWO tiers, both charged per EVENT, both required to pass:
//   1. per IDENTITY (the primary budget — "how much may one person write")
//   2. per IP       (the abuse backstop — "how much may one address write")
//
// The unit is load-bearing and unchanged from W6. Before batching, one request
// carried one event, so counting requests and counting events were the same
// number. Once a request can carry a batch, charging one token per request
// would silently raise the real ceiling by the batch factor. Every backend
// below therefore charges `cost` tokens, where cost is the event count.
//
// What changed here is the KEY and the SIZE. The endpoint used to have exactly
// one limit — 30 events / 10 min, keyed on IP — and both halves were wrong for
// this product:
//
//   * The NUMBER was wrong. A student's session is now instrumented end to end
//     (docs/archive/analytics-coverage-plan.md W1-W4), and the events one browser
//     emits in a 10-minute window, counted from the real trackEvent call sites
//     rather than estimated:
//         light / decisive    23   (2 searches, 1 filter, 3 inspections)
//         typical exploratory 71   (12 searches, 8 filters, 12 inspections)
//         heavy              193   (30 searches, 25 filters, 35 inspections)
//     Against a cap of 30, everything past a decisive session was truncated.
//     And because a bucket drops what arrives LAST, the casualties were the
//     tail of the session — session_ended, plan_validation, plan_exported_pdf —
//     i.e. precisely the events the funnel is built on. The limit was quietly
//     deleting the outcome of every session that engaged with the product.
//
//   * The KEY was wrong. Students share campus NAT. Fifty students behind one
//     university egress address is an ordinary tutorial, and on a per-IP bucket
//     they share one budget: the last student's events are dropped because the
//     others were also studying. That made the control worst exactly in the
//     TUM / TU Delft pilot setting the product exists for — and it was already
//     doing this before W3, independent of any new event type.
//
// Both tiers are sized off ONE measured quantity so they cannot drift into
// contradicting each other.

// Events a heavy 10-minute session emits. Derived from the trackEvent call
// sites (table above), not guessed.
const HEAVY_SESSION_EVENTS = 193;

// Headroom for instrumentation not yet reflected in the table above. When this
// was sized, W5 (friction + intent) was unbuilt and assumed to roughly double
// the total, by analogy with W3's three browse types being 47% of the heavy
// session.
//
// W5 HAS NOW LANDED, and it is far cheaper than that assumption: it adds ~41
// events to a heavy session (~20 friction, counted as EPISODES rather than
// renders — see src/lib/friction.js — plus ~20 course_moved and one
// plan_b_compared), i.e. about a fifth of the 193 this factor reserved. The
// number is deliberately LEFT AT 2 rather than reduced: the reserve has simply
// stopped being speculative and is now measured slack for the next workstream.
const UNBUILT_INSTRUMENTATION_FACTOR = 2;

// The table above is one reading of plausible behaviour, not a measurement of
// the worst real student. Being wrong here silently deletes the sessions of the
// power users whose behaviour is the most informative, so leave 2x for it.
const BURST_SAFETY_FACTOR = 2;

// 193 x 2 x 2 = 772 events / 10 min for one person. A student who reached this
// would have to be roughly four times heavier than the heaviest session anyone
// has described, so in practice this tier never binds a real user — which is
// the point. It exists to make ONE identity's abuse bounded, not to ration
// students.
export const ANALYTICS_IDENTITY_LIMIT = HEAVY_SESSION_EVENTS * UNBUILT_INSTRUMENTATION_FACTOR * BURST_SAFETY_FACTOR;

// Students plausibly sharing one campus egress address. A lab or tutorial
// cohort — deliberately the CORRELATED case, because they are all doing the
// same exercise at the same moment, so the aggregate behaves like 50x the heavy
// rate rather than 50x the average. Sizing on the average would drop data
// during exactly the supervised demo sessions a university actually watches.
const SHARED_NETWORK_STUDENTS = 50;

// 50 x 193 = 9650 events / 10 min for one address.
//
// This is a large widening of an unauthenticated write path (the old figure was
// 30) and it is a deliberate security trade, not an oversight. What it does NOT
// widen: an anonymous caller may still only write the types in
// PREAUTH_CLIENT_EVENTS (plus PUBLIC_PLANNER_EVENTS on a public-planner tenant,
// whose payloads sanitizeAnonymousPayload flattens and shortens), still only
// 4 KB per event, still only fields that pass validateEvent. Volume is the only
// thing that moved. The backstop is still
// real — 9650 events / 10 min is ~16/s from one address, and the tiers compose:
// one signed-in user can spend at most 772 of the 9650 (8%). Signed-out callers
// have no identity tier (the anon id went with anonymous access, 2026-09-23);
// the IP is observed by the platform and cannot be reset by the caller.
export const ANALYTICS_IP_LIMIT = SHARED_NETWORK_STUDENTS * HEAVY_SESSION_EVENTS;

// Heavy sessions one student plausibly has in a day. A burst cap alone bounds
// nothing sustained: 9650 per 10 minutes is a RESETTING window, so an address
// that simply paces at the ceiling writes 9650 x 144 = 1.39M events/day, which
// at the 4 KB payload cap is ~5.3 GB/day of INSERTs from one caller. The burst
// tier is sized for a correlated spike (a lab all clicking at once) and has to
// stay generous; the thing that actually needs bounding over time is a
// different question, so it gets its own tier rather than a smaller burst.
const HEAVY_SESSIONS_PER_DAY = 6;

// 50 students x 193 events x 6 sessions x 2 safety = 115,800 events / 24 h for
// one address. Sized so the CAMPUS case still fits comfortably — 50 students
// each having six heavy sessions is 57,900, half the cap — while cutting the
// sustained worst case from ~5.3 GB/day to ~463 MB/day (and ~35 MB/day at the
// ~300 B payload real events actually carry). The burst tier is untouched, so
// a legitimate spike is still absorbed; only a caller sustaining the spike all
// day is refused, which no real student population does.
export const ANALYTICS_IP_DAILY_LIMIT =
  SHARED_NETWORK_STUDENTS * HEAVY_SESSION_EVENTS * HEAVY_SESSIONS_PER_DAY * BURST_SAFETY_FACTOR;

const ANALYTICS_WINDOW_MS = 10 * 60 * 1000; // 10 min
const ANALYTICS_DAY_MS = 24 * 60 * 60 * 1000;

const _analyticsIpRateMap = new Map(); // ip -> { count, resetAt }
const _analyticsIpDailyRateMap = new Map(); // ip -> { count, resetAt }
const _analyticsIdentityRateMap = new Map(); // "u:<id>" | "a:<id>" -> { count, resetAt }

// Hard cap on array length. Pinned mechanically to the two things that actually
// bound a batch, never to a copied literal:
//   * ANALYTICS_IDENTITY_LIMIT — one batch comes from one client, so one
//     identity's whole 10-minute budget is the most a single request could ever
//     be fully accepted at. (It used to be pinned to the per-IP limit; that was
//     right when the IP limit was the only limit, and is the wrong anchor now
//     that a batch is charged against a person.)
//   * the body budget — 772 events x the 4 KB per-event payload cap would be a
//     3 MB request and a 772-row INSERT. 512 KB keeps the worst case ~9x inside
//     Vercel's 4.5 MB body limit and keeps the widest possible INSERT in the
//     same order as the batches the client actually sends (src/lib/eventQueue.js
//     flushes at 10 and caps its queue at 30).
// min(772, 128) = 128.
const MAX_BATCH_BODY_BYTES = 512 * 1024;
export const MAX_BATCH_EVENTS = Math.min(
  ANALYTICS_IDENTITY_LIMIT,
  Math.floor(MAX_BATCH_BODY_BYTES / MAX_PAYLOAD_BYTES)
);

// Redis-backed limiters (lazy singletons), one per tier.
// undefined = not yet initialised; null = Redis unavailable → use Map fallback.
let _analyticsIpLimiter;
let _analyticsIdentityLimiter;
function getAnalyticsIpLimiter() {
  if (_analyticsIpLimiter !== undefined) return _analyticsIpLimiter;
  _analyticsIpLimiter = getRateLimiter("analytics-burst", ANALYTICS_IP_LIMIT, "10 m");
  return _analyticsIpLimiter;
}
function getAnalyticsIdentityLimiter() {
  if (_analyticsIdentityLimiter !== undefined) return _analyticsIdentityLimiter;
  _analyticsIdentityLimiter = getRateLimiter("analytics-identity", ANALYTICS_IDENTITY_LIMIT, "10 m");
  return _analyticsIdentityLimiter;
}
let _analyticsIpDailyLimiter;
function getAnalyticsIpDailyLimiter() {
  if (_analyticsIpDailyLimiter !== undefined) return _analyticsIpDailyLimiter;
  // Its own prefix, not a reuse of "analytics-burst": getRateLimiter bakes the
  // limit and window into the Ratelimit object, so two tiers sharing a key
  // namespace would interleave counts in the same Redis keys.
  _analyticsIpDailyLimiter = getRateLimiter("analytics-daily", ANALYTICS_IP_DAILY_LIMIT, "24 h");
  return _analyticsIpDailyLimiter;
}

// Shared in-memory fallback for both tiers.
//
// This is APPROXIMATE and always was: the Map lives on one warm serverless
// instance, so N concurrently warm instances enforce roughly N x the limit, and
// a cold start resets the window. It is a weaker control than Redis, not an
// absent one — which is the property that must survive. A tier that silently
// enforced nothing without Upstash would be a fail-open this endpoint does not
// currently have.
function memoryRateLimitOk(map, limit, key, cost, windowMs) {
  const now = Date.now();
  // Evict expired buckets on access so the fallback Map can't grow unbounded
  // over a warm instance's lifetime (one entry per distinct key, never reaped
  // otherwise).
  for (const [k, b] of map) {
    if (b.resetAt < now) map.delete(k);
  }
  // Unreachable while MAX_BATCH_EVENTS <= both limits and parseBody clamps to
  // it — kept so that raising any of those constants cannot quietly let a
  // single oversized batch through on a fresh bucket.
  if (cost > limit) return false;
  const bucket = map.get(key);
  if (!bucket || bucket.resetAt < now) {
    map.set(key, { count: cost, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count + cost > limit) return false;
  bucket.count += cost;
  return true;
}

// @upstash/ratelimit 2.0.8 honours `rate` as the per-call increment across
// every algorithm including slidingWindow (dist/index.mjs: `rate ?? 1`), so
// these are real multi-token charges, not loops of single limit() calls.

/** Charges `cost` against this address's 10-minute burst budget. False → 429. */
async function consumeIpBudget(ip, cost) {
  const limiter = getAnalyticsIpLimiter();
  if (limiter) return (await limiter.limit(ip, { rate: cost })).success;
  return memoryRateLimitOk(_analyticsIpRateMap, ANALYTICS_IP_LIMIT, ip, cost, ANALYTICS_WINDOW_MS);
}

/**
 * Charges `cost` against this address's 24-hour budget. False → 429.
 *
 * Separate from the burst tier on purpose: the burst tier has to stay wide
 * enough for a whole lab spiking at once, which makes it useless as a bound on
 * anything sustained. This is the tier that says "and not all day".
 */
async function consumeIpDailyBudget(ip, cost) {
  const limiter = getAnalyticsIpDailyLimiter();
  if (limiter) return (await limiter.limit(ip, { rate: cost })).success;
  return memoryRateLimitOk(_analyticsIpDailyRateMap, ANALYTICS_IP_DAILY_LIMIT, ip, cost, ANALYTICS_DAY_MS);
}

/** Charges `cost` against this person's budget. False → 429. */
async function consumeIdentityBudget(key, cost) {
  const limiter = getAnalyticsIdentityLimiter();
  if (limiter) return (await limiter.limit(key, { rate: cost })).success;
  return memoryRateLimitOk(_analyticsIdentityRateMap, ANALYTICS_IDENTITY_LIMIT, key, cost, ANALYTICS_WINDOW_MS);
}

// The identity this request writes as, derived exactly the way the handler
// ATTRIBUTES the rows it writes (see eventRow): the signed-in user row.
// Returns null for a signed-out caller (only the PREAUTH_CLIENT_EVENTS types
// get through for them); those requests are bounded by the IP tier alone,
// which is what actually bounds abuse and still applies in full.
function analyticsIdentityKey(user) {
  if (user?.id) return `u:${user.id}`;
  return null;
}

/**
 * Test-only. Both fallback Maps are module state that outlives a single handler
 * call by design, which makes them shared state between test cases: every
 * request from the same identity draws on one bucket for the whole file. Call
 * this in beforeEach.
 */
export function resetAnalyticsRateLimits() {
  _analyticsIpRateMap.clear();
  _analyticsIpDailyRateMap.clear();
  _analyticsIdentityRateMap.clear();
}

// Attaches a server-derived source key to crash reports.
//
// monitor.js's abuse floor ("N distinct users must report this crash before it
// opens an incident, which can wake the autofix agent") used to count distinct
// anon_id — but anon_id is `X-Anon-Id`, a header the caller invents and we only
// check for UUID *shape*. Two requests with two made-up UUIDs cleared a floor of
// 2. hashClientIp is derived from the x-forwarded-for entry Vercel prepends, so
// the caller cannot choose it.
//
// `srcHash` is written LAST so a caller cannot pre-seed it in their own payload:
// the spread puts the client's copy first and ours overwrites it.
//
// The normalisation matches validateEvent's: a caller may send `payload: null`
// (or a string, or an array), and every reader of this column — starting with
// src/pages/AdminActivity.jsx's formatPayload, which iterates it — assumes a
// plain object. Storing what the caller sent would push the crash from this
// request into whoever renders the row later.
function eventPayload(type, payload, req, { anonymous = false } = {}) {
  const raw = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  // session_id lives in the dedicated events.session_id column (derived from
  // this same field in eventRow, above) — dropped here rather than also kept
  // in the jsonb blob. Was a deliberate one-deploy overlap while migration
  // 0025 shipped; that deploy has long since landed.
  const { session_id: _sessionId, ...p } = raw;
  // The guide's zero-result query is free text a student typed; an address in
  // it must not reach the events table (it is shown to the tenant admin).
  if (typeof p.q_norm === "string") p.q_norm = redactEmails(p.q_norm);
  // Same for browse_searched's zero-result query, now that a signed-out demo
  // visitor can send one.
  if (type === "browse_searched" && typeof p.query === "string") p.query = redactEmails(p.query);
  if (anonymous && PUBLIC_PLANNER_EVENTS.has(type)) return sanitizeAnonymousPayload(p);
  if (type !== "client_crash") return p;
  return { ...p, srcHash: hashClientIp(clientIpFrom(req)) };
}

// Memo for resolveFirstSessionAt. Survives across requests on a warm instance.
//
// Keyed by tenant AND identity, so a cached value can never cross a tenant
// boundary. The cached value is a timestamp derived from the caller's own rows
// — nothing another caller could read.
//
// Safe to cache because the value is a MIN over append-only rows: once an
// identity has a first_session_at it never moves, and every row we go on to
// write carries that same value. The TTL exists for the one case where it can
// move — an erasure (api/delete-account.js) removing the earliest row — so a
// warm instance re-reads within 30 minutes rather than pinning a deleted
// identity's timestamp for its whole lifetime.
const _firstSessionCache = new Map(); // `${tenantId}|u:${userId}` -> { at, value }
const FIRST_SESSION_TTL_MS = 30 * 60 * 1000; // 30 min, matching the client session window
const FIRST_SESSION_CACHE_MAX = 500;

/**
 * Test-only. The cache is module state that outlives a single handler call by
 * design, which makes it shared state between test cases too: two cases using
 * the same tenant + identity would otherwise silently skip the second one's
 * SELECT and read the first one's timestamp. Call this in beforeEach.
 */
export function resetFirstSessionCache() {
  _firstSessionCache.clear();
}

// Looks up this user's (scoped to tenant) earliest known
// session timestamp, denormalising it onto every event row so the coordinator
// dashboard's new-vs-returning query needs no self-join. Falls back to "now"
// (this row becomes the first record) when no prior event exists.
//
// This used to run once before EVERY insert. It is now resolved once per
// identity and memoised: within a batch that is one SELECT instead of N, and
// across requests on a warm instance it is usually zero.
//
// What the value means is unchanged. Caching a "no prior row -> new Date()"
// result actually tightens it: previously two events one second apart from a
// brand-new identity were stamped with two different first_session_at values
// and only the MIN was meaningful; now the identity's first batch agrees with
// itself.
async function resolveFirstSessionAt(db, tenantId, userId) {
  if (!tenantId || !userId) return new Date();
  const key = `${tenantId}|u:${userId}`;
  const now = Date.now();
  const hit = _firstSessionCache.get(key);
  if (hit && now - hit.at < FIRST_SESSION_TTL_MS) return hit.value;

  const identityClause = eq(schema.events.userId, userId);
  const [existing] = await db
    .select({ firstSessionAt: schema.events.firstSessionAt })
    .from(schema.events)
    .where(and(eq(schema.events.tenantId, tenantId), identityClause, isNotNull(schema.events.firstSessionAt)))
    .orderBy(asc(schema.events.firstSessionAt))
    .limit(1);
  const value = existing?.firstSessionAt || new Date();

  // Bounded like _analyticsRateMap above: a warm instance must not accumulate
  // one entry per identity forever. Map iterates in insertion order, so this
  // evicts the oldest inserted key.
  _firstSessionCache.delete(key);
  if (_firstSessionCache.size >= FIRST_SESSION_CACHE_MAX) {
    _firstSessionCache.delete(_firstSessionCache.keys().next().value);
  }
  _firstSessionCache.set(key, { at: now, value });
  return value;
}

const DENIED = "Not allowed for this event type";

// Normalises either accepted body shape into one list, and prices the request
// for the rate limiter, WITHOUT any I/O.
//
// Pricing happens before validation on purpose: if a malformed body were
// rejected before the limiter charged for it, an attacker would get an
// unmetered endpoint just by sending garbage. A structurally broken request
// costs one token; an over-cap array is charged in full rather than at the
// discount its rejection would otherwise buy.
function parseBody(raw) {
  const body = raw ?? {};
  if (Array.isArray(body)) {
    const cost = Math.min(Math.max(body.length, 1), MAX_BATCH_EVENTS);
    if (body.length === 0) return { batch: true, events: [], cost, error: "Empty batch" };
    if (body.length > MAX_BATCH_EVENTS) return { batch: true, events: [], cost, error: "Batch too large" };
    return { batch: true, events: body, cost };
  }
  if (typeof body === "object") return { batch: false, events: [body], cost: 1 };
  return { batch: false, events: [], cost: 1, error: "Malformed body" };
}

// Everything the single-event path used to check inline, per element. Returns
// null when the event is acceptable, otherwise the 400 message.
//
// This runs over EVERY element of a batch, never just the first — otherwise a
// batch would be a way to smuggle a disallowed type past the per-event gates
// behind one valid leading element.
function validateEvent(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return "Malformed event";
  const { type } = e;
  // A destructuring default substitutes for `undefined` only, so an explicit
  // `payload: null` used to reach every per-type branch below and throw a
  // TypeError on the first destructure. That escaped as a 500 *and* called
  // reportIncident, so a one-line body could manufacture incident noise.
  // Normalised rather than rejected: null and "no payload key" mean the same
  // thing to a caller, and a type with field rules still fails those rules on
  // the empty object a line later — so nothing slips through, and an honest
  // event that happened to serialise null is not thrown away.
  const raw = e.payload;
  const payload = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  if (!type) return "Missing type";
  if (!ALLOWED_CLIENT_EVENTS.has(type)) return "Unknown event type";

  // Guard against oversized payloads.
  if (JSON.stringify(payload).length > MAX_PAYLOAD_BYTES) return "Payload too large";

  // q_norm is the guide's zero-result query. The 90-day prune
  // (scripts/prune-studyguide-queries.mjs) strips it from
  // studyguide_zero_results rows only, so on any other type it would outlive
  // its retention. Refused everywhere else, not just on studyguide_* types.
  if (Object.hasOwn(payload, "q_norm") && type !== "studyguide_zero_results") {
    return "q_norm only permitted on studyguide_zero_results";
  }
  if (Object.hasOwn(STUDYGUIDE_PAYLOAD_SCHEMA, type)) {
    const error = studyguidePayloadError(type, payload);
    if (error) return error;
  }

  // Per-event payload validation.
  if (type === "session_started" && Object.hasOwn(payload, "demo_ref")) {
    if (typeof payload.demo_ref !== "string" || !DEMO_REF_RE.test(payload.demo_ref)) return "Invalid demo_ref field";
  }
  if (type === "university_requested") {
    const { university, programme } = payload;
    if (typeof university !== "string" || university.trim().length === 0 || university.length > 120) {
      return "Invalid university field";
    }
    if (programme !== null && programme !== undefined && (typeof programme !== "string" || programme.length > 120)) {
      return "Invalid programme field";
    }
  }

  if (type === "client_crash") {
    // monitor-scan groups these into scope:'frontend' incidents by
    // (route, message) — enforce the exact shapes it fingerprints on.
    const { route, message } = payload;
    if (typeof route !== "string" || route.trim().length === 0 || route.length > 200) {
      return "Invalid route field";
    }
    if (typeof message !== "string" || message.trim().length === 0 || message.length > 300) {
      return "Invalid message field";
    }
  }

  // quality_api_error had NO field validation until this change, and this change
  // is precisely what makes it anonymous-writable — so it inherits the same rule
  // every other unauthenticated type already follows, rather than being the one
  // exception nobody noticed.
  //
  // The client sends exactly two fields (src/lib/apiFetch.js's captureApiError):
  // `route`, a URL path with the query string already stripped, and
  // `status_code`, taken straight from `res.status`. Both are machine-generated,
  // so both are cheap to bound and there is no legitimate caller that needs
  // slack here.
  //
  // Whitespace is rejected rather than merely length-capped for the same reason
  // BROWSE_CODE_RE rejects it: a 200-char free-text field wearing the name
  // "route" is a free-text channel with a structured-sounding name, and
  // api/_lib/admin/monitor.js aggregates this type into a spike signal whose
  // query is NOT tenant-scoped. Junk here is cheap to inject and lands in a
  // cross-tenant monitoring counter.
  if (type === "quality_api_error") {
    const { route, status_code } = payload;
    if (typeof route !== "string" || route.trim().length === 0 || route.length > 200 || /\s/.test(route)) {
      return "Invalid route field";
    }
    if (!Number.isInteger(status_code) || status_code < 100 || status_code > 599) {
      return "Invalid status_code field";
    }
  }

  // §10 tile 15's numerator. status_code is deliberately NULLABLE here, unlike
  // quality_api_error: the failure this type exists to catch is the mid-stream
  // error frame that rides an already-committed 200, which has no status of
  // its own. error_type is a closed set precisely so "no status" stays
  // distinguishable from "we forgot to record one".
  if (type === "quality_ai_error") {
    const { mode, status_code, error_type } = payload;
    if (!["planA", "planB"].includes(mode)) return "Invalid mode field";
    if (!["http", "stream"].includes(error_type)) return "Invalid error_type field";
    if (status_code !== null && status_code !== undefined) {
      if (!Number.isInteger(status_code) || status_code < 100 || status_code > 599) {
        return "Invalid status_code field";
      }
      if (error_type !== "http") return "status_code is only valid with error_type http";
    } else if (error_type !== "stream") {
      return "error_type http requires a status_code";
    }
  }

  // A length, never the query. The client sends name_len for exactly this
  // reason (see src/App.jsx), so anything else arriving here is not our client.
  if (type === "ai_interest_search") {
    const { name_len } = payload;
    // 80 is the input's maxLength; the bound is enforced here because the
    // attribute is a UI convenience, not a control.
    if (!Number.isInteger(name_len) || name_len < 1 || name_len > 80) {
      return "Invalid name_len field";
    }
  }

  // The zero-result query is the only free-text field the client ever sends.
  // This type is anonymous-writable only on a public-planner tenant (the
  // demo; PUBLIC_PLANNER_EVENTS), where eventPayload also redacts emails from
  // the query. Elsewhere it fires only from inside the sign-in gate, and a
  // signed-in student is not a trusted client either —
  // the token proves who they are, not what their browser sends. So the
  // client-side 100-char truncation
  // in src/lib/browseSearch.js is a convenience, not a control — a non-browser
  // caller can post whatever it likes up to MAX_PAYLOAD_BYTES. Enforce the same
  // bound here, and refuse the string outright when the event claims results:
  // a browse_searched that found something has no business carrying a query.
  if (type === "browse_searched") {
    const { query, result_count, rescue_count } = payload;
    // How many "Closest courses" the student was shown on a zero-result
    // search. Optional (rows from older clients lack it); a count when present.
    if (rescue_count !== undefined && !isGuideCount(rescue_count)) return "Invalid rescue_count field";
    if (query !== undefined && query !== null) {
      if (typeof query !== "string" || query.length > ZERO_RESULT_QUERY_MAX_CHARS) {
        return "Invalid query field";
      }
      if (result_count !== 0) return "Query only permitted on zero-result searches";
    }
  }

  // browse_filtered.value and browse_course_inspected.course_code are documented
  // in ALLOWED_CLIENT_EVENTS as enums / catalogue-derived keys. Both types are
  // member-gated rather than anonymous-writable — the earlier note here said
  // otherwise — which lowers the exposure without removing the need for these
  // guards: an authenticated caller can still post arbitrary field values.
  // Without these branches that invariant was a comment and
  // nothing more: a non-browser caller could put arbitrary text in either field,
  // bounded only by the 4 KB payload cap. Nothing reads these fields today, so
  // this is analytics integrity rather than an active injection path — but the
  // gap goes live the moment a dashboard trusts "value is always an enum".
  if (type === "browse_filtered") {
    const { filter, value } = payload;
    if (typeof filter !== "string" || !BROWSE_FILTER_NAMES.has(filter)) return "Invalid filter field";
    if (filter === "gap") {
      if (typeof value !== "string" || !BROWSE_GAP_ID_RE.test(value)) return "Invalid filter value";
      return null;
    }
    // A quarter/EC filter sends a number, a boolean toggle sends a boolean, a
    // category/column/assessment sends a catalogue key, and a cleared facet
    // sends null. Anything else is not something this UI can produce.
    if (value !== null && value !== undefined) {
      const ok =
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && BROWSE_FILTER_VALUE_RE.test(value));
      if (!ok) return "Invalid filter value";
    }
  }

  if (type === "browse_course_inspected") {
    const { course_code, source } = payload;
    if (typeof course_code !== "string" || !BROWSE_CODE_RE.test(course_code)) {
      return "Invalid course_code field";
    }
    if (source !== undefined && source !== null && !BROWSE_INSPECT_SOURCES.has(source)) {
      return "Invalid source field";
    }
  }

  // The AI block's collapse toggle. Both fields are closed enums, and `trigger`
  // is the one that matters: it separates a student deliberately re-opening the
  // block from the automatic re-expand when a new answer lands. Left unchecked,
  // any signed-in caller could write a third value and an opt-out rate computed
  // off this type would quietly stop meaning anything. Validated at birth rather
  // than once a dashboard depends on it, which is the mistake this file's
  // history is mostly made of.
  if (type === "ai_block_collapsed" || type === "ai_block_expanded") {
    const { source, trigger } = payload;
    if (source !== "browse") return "Invalid source field";
    if (trigger !== "user" && trigger !== "answer") return "Invalid trigger field";
  }

  // Student timetable. The client sends exactly one field per type — a term
  // count, or a session-kind enum — so the key set is closed: an extra field
  // is rejected, never stored, which keeps course codes and times out of the
  // row by construction rather than by client convention.
  if (type === "timetable_viewed" || type === "timetable_ics_downloaded") {
    if (!hasOnlyKeys(payload, ["terms"])) return "Unexpected payload field";
    const { terms } = payload;
    if (!Number.isInteger(terms) || terms < 0 || terms > TIMETABLE_MAX_TERMS) return "Invalid terms field";
  }
  if (type === "timetable_group_chosen") {
    if (!hasOnlyKeys(payload, ["kind"])) return "Unexpected payload field";
    if (!TIMETABLE_KINDS.includes(payload.kind)) return "Invalid kind field";
  }
  if (type === "timetable_feed_created" || type === "timetable_feed_revoked") {
    if (!hasOnlyKeys(payload, [])) return "Unexpected payload field";
  }

  // W5. Every field here is an enum, an ordinal or a count, and `context` is a
  // CLOSED per-kind schema rather than a free object — otherwise "context" would
  // be a free-text channel with a structured-sounding name, which is precisely
  // what §2 of the plan forbids. As with browse_searched, the client-side
  // shape is a convenience and this is the control — the type is member-gated
  // (an earlier note here called it anonymous-writable), but authentication
  // says who the caller is, not what they may put in a field.
  if (type === "friction_encountered") {
    const { kind, phase, at_load, context, resolved_within_s } = payload;
    if (typeof kind !== "string" || !FRICTION_KINDS.has(kind)) return "Invalid kind field";
    if (typeof phase !== "string" || !FRICTION_PHASES.has(phase)) return "Invalid phase field";
    if (at_load !== undefined && typeof at_load !== "boolean") return "Invalid at_load field";
    // Omitted where unmeasurable — but never present on an onset row, where by
    // construction nothing has been resolved yet.
    if (resolved_within_s !== undefined && resolved_within_s !== null) {
      if (phase !== "resolved") return "resolved_within_s only permitted on a resolved phase";
      if (!Number.isFinite(resolved_within_s) || resolved_within_s < 0 || resolved_within_s > 86400) {
        return "Invalid resolved_within_s field";
      }
    }
    if (context !== undefined && context !== null) {
      if (typeof context !== "object" || Array.isArray(context)) return "Invalid context field";
      const schema = FRICTION_CONTEXT_SCHEMA[kind] || {};
      for (const [k, v] of Object.entries(context)) {
        // Object.hasOwn, not `schema[k]` — a payload key of "constructor" or
        // "toString" would otherwise resolve up the prototype chain to a
        // function, read as a passing predicate, and wave arbitrary text
        // through the one guard that exists to stop exactly that.
        if (!Object.hasOwn(schema, k)) return "Unknown context key";
        if (!schema[k](v)) return "Invalid context value";
      }
    }
  }

  if (type === "course_moved") {
    const { course_code, from_q, to_q, trigger, plan_variant } = payload;
    if (!isCourseCode(course_code)) return "Invalid course_code field";
    if (!isPeriodOrdinal(from_q) || !isPeriodOrdinal(to_q)) return "Invalid quarter field";
    // A move that goes nowhere is not a move; the client already drops these,
    // and accepting them here would inflate the from/to matrix with a diagonal.
    if (from_q === to_q) return "Invalid quarter field";
    if (typeof trigger !== "string" || !MOVE_TRIGGERS.has(trigger)) return "Invalid trigger field";
    if (plan_variant !== undefined && plan_variant !== null && !PLAN_VARIANTS.has(plan_variant)) {
      return "Invalid plan_variant field";
    }
  }

  if (type === "plan_b_compared") {
    const { variant_chosen, compared } = payload;
    if (typeof variant_chosen !== "string" || !PLAN_VARIANTS.has(variant_chosen)) {
      return "Invalid variant_chosen field";
    }
    if (compared !== undefined && typeof compared !== "boolean") return "Invalid compared field";
  }

  if (type === "plan_validation") {
    const { prerequisiteConflicts, missingCompulsory } = payload;
    if (!isValidCodeArray(prerequisiteConflicts) || !isValidCodeArray(missingCompulsory)) {
      return "Invalid plan_validation payload";
    }
  }
  return null;
}

// Per-request tenant + membership resolution, memoised.
//
// Elements carry their own `tenant` slug (each batch element is exactly the
// old single-event body), so a batch that spans a client-side tenant switch
// resolves correctly instead of being dropped. In the overwhelmingly common
// single-tenant case both maps hold one entry and the query count is identical
// to the pre-batch handler's.
function makeScope(db, user) {
  const tenants = new Map();
  const roles = new Map();

  async function tenantFor(slug) {
    if (!slug) return null;
    if (!tenants.has(slug)) tenants.set(slug, await getTenant(slug));
    return tenants.get(slug);
  }

  // FINDING 2 — member/admin event types require a verified membership in the
  // target tenant; admin_*/coordinator_* additionally require an admin/advisor
  // role there. Anonymous (and auth-down) callers are limited to
  // PREAUTH_CLIENT_EVENTS, plus PUBLIC_PLANNER_EVENTS on a public-planner
  // tenant. Returns null when allowed, else the 403 message.
  async function denialFor(type, tenant) {
    if (PREAUTH_CLIENT_EVENTS.has(type)) return null;
    if (!user && tenant?.featureFlags?.publicPlanner === true && PUBLIC_PLANNER_EVENTS.has(type)) return null;
    if (!user || !tenant) return DENIED;

    if (!roles.has(tenant.id)) {
      const [membership] = await db
        .select({ role: schema.memberships.role })
        .from(schema.memberships)
        .where(and(eq(schema.memberships.userId, user.id), eq(schema.memberships.tenantId, tenant.id)))
        .limit(1);
      roles.set(tenant.id, membership?.role ?? null);
    }
    let role = roles.get(tenant.id);

    if (role === null) {
      if (isPrivilegedEventType(type)) return DENIED;
      // Same bootstrap api/plans.js already does on a signed-in user's first
      // load of a tenant — visiting the planner IS becoming a student member
      // of it, so a non-privileged event shouldn't hard-reject someone who
      // just hasn't hit /api/plans yet. Without this, `planner_opened` (fired
      // from a mount-time effect) races /api/plans's own ensureMembership call
      // and silently 403s on every brand-new visitor — trackEvent is
      // fire-and-forget, so the drop is permanent, not retried.
      // ensureMembership always grants "student" only, so this can never
      // self-elevate into an admin_*/coordinator_* event below.
      // Across the ID-account boundary it grants nothing and throws instead:
      // join_required on a pseudonymousStudents tenant (no self-enrolment
      // there), wrong_tenant for an ID account anywhere else. Both drop the
      // event as DENIED rather than 500ing (spec S4).
      try {
        await ensureMembership(db, user, tenant);
      } catch (err) {
        if (isPseudonymousTenantError(err)) return DENIED;
        throw err;
      }
      role = "student";
      roles.set(tenant.id, role);
    }
    if (isPrivilegedEventType(type) && !["admin", "advisor"].includes(role)) return DENIED;
    return null;
  }

  return { tenantFor, denialFor };
}

function eventRow(e, { tenant, user, req }) {
  const { type, payload = {} } = e;
  return {
    tenantId: tenant?.id || null,
    userId: user?.id || null,
    type,
    // The dedicated column, derived from the client's payload. eventPayload()
    // below strips this same field out of what lands in the jsonb `payload`
    // column, so the value lives in exactly one place — the client itself
    // still sends session_id inside its POST body; only server-side storage
    // is deduplicated.
    // Bounded to 64 to match varchar(64); a client can send anything.
    sessionId: typeof payload?.session_id === "string" ? payload.session_id.slice(0, 64) : null,
    payload: eventPayload(type, payload, req, { anonymous: !user }),
  };
}

async function handler(req, res) {
  if (handleCorsAndMethod(req, res, ["POST", "OPTIONS"])) return;
  try {
    const parsed = parseBody(req.body);

    // TIER 2 (backstop) first, because it is the only one that needs no I/O to
    // key. Everything below — the Clerk verification, the users row, the tenant
    // and membership lookups — is therefore already behind a limit, which is
    // what lets the identity tier come after them without becoming a way to
    // make the endpoint do unmetered database work.
    const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket?.remoteAddress || "unknown";
    if (!(await consumeIpBudget(ip, parsed.cost))) {
      // Nothing logged this before, which is how a limit that had been dropping
      // real student events for months stayed invisible. No identifier here:
      // the tier and the cost are what an operator needs.
      console.warn(`[/api/analytics] 429 ip tier (cost ${parsed.cost}/${ANALYTICS_IP_LIMIT} per 10m)`);
      return res.status(429).json({ error: "Too many analytics events" });
    }
    // Charged AFTER the burst tier so a caller already being refused for the
    // next ten minutes does not also spend its daily allowance — otherwise a
    // hammering client would exhaust a 24-hour budget it was never allowed to
    // use, and the address would stay locked out long after it went quiet.
    if (!(await consumeIpDailyBudget(ip, parsed.cost))) {
      console.warn(`[/api/analytics] 429 ip daily tier (cost ${parsed.cost}/${ANALYTICS_IP_DAILY_LIMIT} per 24h)`);
      return res.status(429).json({ error: "Too many analytics events" });
    }
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const checked = parsed.events.map((e) => ({ event: e, reason: validateEvent(e) }));
    // Single-event path keeps its exact contract: a validation failure is a
    // 400 for the whole request, as it always was.
    if (!parsed.batch && checked[0].reason) {
      return res.status(400).json({ error: checked[0].reason });
    }

    // Analytics is the crash-ingest path and must keep accepting events
    // precisely when auth is down (AuthServiceUnavailableError from auth.js
    // would otherwise become a 500 via the catch below) — treat any auth
    // failure as signed out (only the PREAUTH types are then accepted).
    let user = null;
    try {
      user = await getOrCreateUser(req); // may be null (signed out)
    } catch {
      user = null;
    }
    // TIER 1 (primary). Charged here rather than beside the IP tier because the
    // identity is not known until getOrCreateUser has run, and resolving it
    // earlier would mean doing that work before anything had rate-limited it.
    // A request must satisfy BOTH tiers; failing this one still leaves the IP
    // tokens spent, which is the correct way round — an abuser burns both
    // budgets, an honest client never reaches either.
    const identityKey = analyticsIdentityKey(user);
    if (identityKey && !(await consumeIdentityBudget(identityKey, parsed.cost))) {
      console.warn(`[/api/analytics] 429 identity tier (cost ${parsed.cost}/${ANALYTICS_IDENTITY_LIMIT} per 10m)`);
      return res.status(429).json({ error: "Too many analytics events" });
    }

    const db = getDb();
    const scope = makeScope(db, user);

    const rows = [];
    const rejected = [];
    for (const { event, reason } of checked) {
      if (reason) {
        rejected.push(`${event?.type ?? "?"}=${reason}`);
        continue;
      }
      const tenant = await scope.tenantFor(event.tenant);
      const denial = await scope.denialFor(event.type, tenant);
      if (denial) {
        if (!parsed.batch) return res.status(403).json({ error: denial });
        rejected.push(`${event.type}=${denial}`);
        continue;
      }
      const row = eventRow(event, { tenant, user, req });
      row.firstSessionAt = tenant ? await resolveFirstSessionAt(db, tenant.id, user?.id || null) : null;
      rows.push(row);
    }

    // One multi-row INSERT for a batch, not a loop of single inserts. The
    // single path still passes a bare object so its statement is byte-for-byte
    // what it was before W6.
    if (rows.length > 0) await db.insert(schema.events).values(parsed.batch ? rows : rows[0]);

    if (!parsed.batch) return res.status(202).json({ ok: true });
    // Batches drop bad elements instead of failing whole — but silently
    // dropping event types is exactly how nine of them stayed dead in
    // production for months. The client discards this response body
    // (fire-and-forget), so the runtime log is the surface that actually gets
    // read; warn there.
    if (rejected.length > 0) {
      console.warn(`[/api/analytics] rejected ${rejected.length}/${checked.length}:`, rejected.slice(0, 10).join(", "));
    }
    return res.status(202).json({ ok: true, accepted: rows.length, rejected: rejected.length });
  } catch (err) {
    console.error("[/api/analytics]", err);
    await reportIncident(err, req, "backend").catch(() => {});
    return res.status(500).json({ error: "Internal server error" });
  }
}

export default withErrorHandler(handler, { scope: "backend" });
