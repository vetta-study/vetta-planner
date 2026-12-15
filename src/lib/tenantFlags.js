// Tenant-specific flags. Computed once from the URL at module load time as a
// safe pre-hydration default (matches current slug so first paint before the
// tenant fetch resolves looks right for tudelft/tum), then REASSIGNED by
// hydrateTenantConfig(tenant) once `/api/tenants` resolves — see App.jsx's
// boot effect. These are exported `var` bindings (not `const`): ESM named
// imports are live references, so reassigning here updates every import site
// automatically, no consumer changes needed. Do NOT destructure these into a
// local const anywhere — that would freeze the pre-hydration value.
//
// Phase 3 of docs/archive/multitenant-plan.md: hydration mechanism only. _isTUM/
// _isTUDelft are still slug-keyed (Phase 4 generalizes the curriculum-label
// consumers off these two booleans); what changes here is that
// _hideReviewDecisions/_hideCoachAI/_hideChat/_hideInbox/_isCorporate now
// come from the tenant's DB-backed feature_flags instead of being hardcoded
// to `_isTUM`.

import { getLocale, resetLocaleToEnglish, setCopyOverrides, t } from "./i18n.js";
import { baseCountOf, catalogueSlotOf, scaledWorkloadBand } from "./planStructure.js";
import { getActiveTenantSlug, MIST_SLUGS, mistThemeVariant, setThemeVariantAttribute } from "./tenant.js";
import { applyThemePalette } from "./theme.js";

// Multi-semester structure plan (docs/archive/multi-semester-structure-plan.md
// §8.3): the disposable `/tum-sandbox` tenant clones TUM's catalogue/config
// and needs every `_isTUM`-gated theme/lang/label fallback (chrome, WS/SS
// labels, categoryMinimums pre-hydration default, etc.) without being the
// literal `tum` slug. Purely additive — no existing tenant's slug changes.
var TUM_FAMILY = ["tum", "tum-sandbox"];

// Bilingual EN/DE toggle (docs plan "Bilingual EN/DE Toggle — TUM Tenant"
// Phase 1) — overlays displayConfig.i18n.de / rulesConfig.i18n.de onto the
// English label bundles before hydrateTenantConfig assigns the live
// bindings, so every consumer that reads _hydratedDisplayConfig/
// _hydratedRulesConfig (or the derived _thesisName/_termWord/qN/
// qSubN below) gets German transparently at locale "de" — same "resolve
// once at hydration, no reactive re-render" shape as the rest of this file.
// No-op (returns dc/rc unchanged) at locale "en" or when a tenant carries no
// `i18n.de` block, so tudelft (and TUM at locale "en") are unaffected.
//
// Shared by categoryMinimums/moduleColumns below: overlays a translated
// `label` from `deArray` onto the matching entry of `enArray`, matched by
// `keyField` (not array index, since a translated i18n.de subset may not
// cover every entry — see scripts/translate-en-to-de.js). Entries in
// `enArray` with no matching `deArray` label pass through unchanged.
function overlayArrayByKey(enArray, deArray, keyField) {
  var labelByKey = {};
  deArray.forEach((entry) => {
    if (entry[keyField]) labelByKey[entry[keyField]] = entry.label;
  });
  return enArray.map((entry) =>
    labelByKey[entry[keyField]] ? { ...entry, label: labelByKey[entry[keyField]] } : entry
  );
}

function overlayDeConfig(dc, rc) {
  if (getLocale() !== "de") return { dc, rc };

  var dcDe = dc.i18n?.de;
  var outDc = dc;
  if (dcDe) {
    outDc = { ...dc };
    if (dcDe.categoryLabels) outDc.categoryLabels = { ...dc.categoryLabels, ...dcDe.categoryLabels };
    if (dcDe.thesisName) outDc.thesisName = dcDe.thesisName;
    if (dcDe.termScheme?.labels) outDc.termScheme = { ...dc.termScheme, labels: dcDe.termScheme.labels };
    // _termWord feeds AI-prompt vocabulary (see plan risk #6:
    // "locale-follows-UI" for AI prompts) — not chrome copy, but still one of
    // the plan's named overlay targets. Only termWord is read; see the note on
    // aiPromptVocab.trackWord below.
    if (dcDe.aiPromptVocab) outDc.aiPromptVocab = { ...dc.aiPromptVocab, ...dcDe.aiPromptVocab };
  }

  var rcDe = rc.i18n?.de;
  var outRc = rc;
  if (rcDe) {
    outRc = { ...rc };
    if (Array.isArray(rcDe.categoryMinimums) && Array.isArray(rc.categoryMinimums)) {
      outRc.categoryMinimums = overlayArrayByKey(rc.categoryMinimums, rcDe.categoryMinimums, "category");
    }
    if (Array.isArray(rcDe.moduleColumns) && Array.isArray(rc.moduleColumns)) {
      outRc.moduleColumns = overlayArrayByKey(rc.moduleColumns, rcDe.moduleColumns, "key");
    }
  }

  return { dc: outDc, rc: outRc };
}

var _slug = getActiveTenantSlug();

export var _isTUDelft = _slug === "tudelft";
export var _isTUM = TUM_FAMILY.indexOf(_slug) >= 0;

// EC the student never plans but always earns: TU Delft's Year 2 is a fixed
// 45 EC thesis plus a 15 EC block, so every total a TU Delft student is shown
// is the whole degree — planned Year 1 plus this. Derived here, next to the
// booleans, so no component downstream has to branch on the tenant to print
// "108.0 / 120" where the raw validation numbers say 48.0 / 60.
export var _fixedExtraEC = _isTUDelft ? 60 : 0;

// TUM stakeholders don't use the approve/reject review workflow, the admin
// "Coach this plan" AI panel, or the supervisor<->student comment/reply
// thread — all three are TU Delft-only going forward (2026-07-08). Also the
// pre-hydration default: matches today's committed feature_flags for both
// tenants (see scripts/catalogues/{tum,tudelft}.config.json), so there's no
// visible flash between module load and hydration in the common case.
export var _hideReviewDecisions = _isTUM;
export var _hideCoachAI = _isTUM;
export var _hideChat = _isTUM;

// Student header Inbox button: with review decisions hidden for TUM, the
// inbox only ever surfaces empty/dead state — hide it too (2026-07-08).
export var _hideInbox = _isTUM;

// "Submit the Plan" header button + submit-for-review modal: TUM students
// share their plan by exporting it to PDF instead of routing it through an
// admin review queue (2026-08-03) — consistent with _hideReviewDecisions
// already being TUM-only (there's no reviewer inbox to submit into on this
// tenant). UI-only, same as the flags above: the submission API routes stay
// reachable, only the entry point is hidden.
export var _hideSubmit = _isTUM;

// Whether unmet prerequisites block/red-flag a plan (TU Delft) or are
// advisory-only (TUM). Pre-hydration default false for TUM, true everywhere
// else — matches today's committed feature_flags for both tenants.
export var _prereqsEnforced = !_isTUM;

// TU Delft smoothing pass (2026-09-18, docs/plans/2026-09-18-tudelft-smoothing.md).
// Each is one boolean per behaviour, off by default so every other tenant
// keeps today's behaviour; TU Delft opts in through its feature_flags row.
// Export PDF never opens the gate modal; findings print on the PDF instead.
export var _exportAdvisoryOnly = false;
// Every Plan B entry point hidden (data untouched).
export var _hidePlanB = false;
// Consolidated validation strip hidden when its only content is prereqs.
export var _hidePrereqStrip = false;
// Student guide opens by itself on first arrival at the planner.
export var _guideAutoOpen = true;
// Browse "My profile" toggle removed and Browse sees filterProfile=false.
export var _hideProfileFilter = false;
// Browse opens once, after plan hydration, when the plan has no electives.
export var _browseDefaultOpen = false;
// Widens _browseDefaultOpen: drop its "plan has no electives" condition, so
// Browse auto-opens on every first planner arrival. Meaningless on its own —
// the auto-open effect still bails when _browseDefaultOpen is off.
export var _browseAlwaysOpen = false;
// "Will it count?" fit line on every Browse card plus the "Best fit" default
// order (docs/plans/2026-10-01-browse-relevance-spec.md §6). Off unless a
// tenant's feature_flags set it; flag-off renders byte-identically.
export var _browseFit = false;
// Reason shelves ("Closes your gap", "Matches your goals", ...) above the
// Browse list on the empty-box view (browse-relevance spec §7, P2.1). Off
// unless a tenant's feature_flags set it.
export var _browseShelves = false;
// Browse EC pills mean "up to N EC" instead of exactly N (spec §7, P2.4).
export var _browseEcUpTo = false;
// Browse keeps its filters across closing and reopening it in the same tab
// (spec §7, P2.4); only meaningful where Browse can close (not browseAlwaysOpen).
export var _browseRememberFilters = false;
// AI suggestions live inside Browse: a "✦ Suggest for me" button in the filter
// bar + a "Suggested for you" block above the results
// (docs/plans/2026-09-18-ai-in-browse.md).
//
// DEFAULTS ON, and deliberately so. This used to be an opt-in that swapped one
// surface for another — off meant the "AI Recommendations" accordion above
// Browse. That accordion was deleted on 2026-09-22, so "off" no longer falls
// back to anything: it now means a tenant has NO AI surface at all. A new
// tenant row that simply never mentions the key must not land there silently,
// so absence reads as on and only an explicit `false` turns the AI off.
export var _aiInBrowse = true;
// A returning student who already has electives saved locally lands on the
// planner instead of on the wizard step they happened to leave off at. Only
// after tenant hydration, only when the URL carried no explicit ?step=, and
// one-shot — a later Home/Back click is never fought.
export var _resumeAtPlanner = false;
// Toolbar "Give feedback" link hidden (post-export feedback prompt untouched).
export var _hideFeedback = false;

// Borrowed electives: a course that is compulsory for one track or profile is
// a selectable elective for every student it is NOT compulsory for.
//
// This lives here and not on rulesConfig because /api/tenants ships the raw
// rules_config column — a value surfaced server-side inside getServerRulesConfig
// reaches the agent route and nothing else, so the client would never see it.
// The server reads the same featureFlags key via api/_lib/rulesConfig.js.
// DEFAULT OFF for every tenant; only TU Delft opts in.
export var _borrowedElectives = false;

// Student-facing EN/DE toggle (TUM only, feature_flags.bilingualDe). Gates
// the ChromeBar segmented control; also hard-confirmed against the locale
// module in hydrateTenantConfig below so a stale `de` selection can never
// render on a tenant where the flag is off. Pre-hydration default false —
// matches every current tenant config, so no flash. See docs plan
// "Bilingual EN/DE Toggle — TUM Tenant", Phase 0.
export var _bilingualDe = false;

// SPO Appendix-1 "master-module columns" onboarding page (student picks
// elective master's modules per column before About You). Config-driven —
// gates on feature_flags.moduleColumnsPage, NOT on _isTUM, so any tenant can
// opt in via config alone. Pre-hydration default false (no flash: the page
// only ever appears after hydration confirms the flag).
export var _moduleColumnsPage = false;

// Multi-semester plan structure (full-time/part-time/custom semester counts,
// docs/archive/multi-semester-structure-plan.md). OFF for every current tenant
// (tum, tudelft); ON only for the disposable `/tum-sandbox` test tenant.
// Pre-hydration default false — with the flag off every planner surface must
// render byte-identical to today (the plan's non-negotiable regression
// contract), so there is no flash to guard against either way.
export var _multiSemester = false;

// Timetable (docs/superpowers/specs/2026-09-27-timetable-design.md §5). The
// server also requires rulesConfig.timetable.slotsPerYear; the client only
// needs the flag to decide whether to ask the API at all.
export var _timetable = false;

// Whole-catalogue timetable (docs/plans/2026-10-04-timetable-next-spec.md T6):
// the student "All courses" view inside the timetable, and the admin "All
// courses" tab + GET /api/admin/timetable-catalogue (404 when off). Off in
// every tenant config until the founder flips it with /tenant-flag.
export var _timetableCatalogue = false;
// Calendar subscription link in the timetable's calendar sheet
// (docs/plans/2026-10-04-timetable-next-spec.md §6.2/§8, T2). Off unless the
// tenant row says exactly `true`; the server 404s the feed routes on the same
// flag, so this only decides whether the block renders.
export var _calendarFeed = false;
// "Connect your TUMonline calendar" (docs/integrations/03-spec.md §I3): the
// connect sheet beside the subscription link and the "TUMonline" overlay layer.
// Off unless exactly `true`; /api/personal-calendar 404s on the same flag (and
// without rulesConfig.personalCalendar.hosts), so this only decides rendering.
export var _personalCalendarImport = false;

// Private study guide (docs/studyguide/06-spec.md S-21). Off everywhere until
// the founder flips it per tenant with /tenant-flag; the server enforces the
// same flag (api/_lib/courseRows.js canReadCatalogue, surface "studyguide").
export var _studyguide = false;

// Autumn/spring intake picker + all offset arithmetic. Default false, so a
// tenant that has not opted in is exactly as it is today even if a membership
// row somehow carries 'spring' — this flag is the kill switch.
var _intakeChoice = false;

// Which VISUAL treatment this tenant's student surface renders in — the single
// source of truth, so no invalid combination ("flat AND mist") can exist:
//   "flat"    dark chrome bar/header, mono figures, zero radius/shadow, Helvetica
//   "mist"    glass chrome, DM Sans, soft radii, real shadows (DESIGN.md)
//   "default" the neutral Inter/white look every other tenant has always had
// Distinct from _isTUM/_isTUDelft, which carry curriculum semantics (Sem-vs-Q
// labels, EC totals, category rules) that the two universities do NOT share
// even where they once shared a look. Derived from two independent tenant
// flags, `softTheme` winning, so flipping either one can never produce a
// half-applied theme. Pre-hydration default matches the URL's slug.
// What the TENANT is entitled to, from its slug pre-hydration and its
// feature_flags after. Not what the current page renders — see below.
var _tenantThemeVariant = MIST_SLUGS.includes(_slug) ? "mist" : _isTUM ? "flat" : "default";

// What THIS page renders in: the tenant's variant narrowed by the route. The
// two must never disagree, because the CSS is keyed off the route (via
// <html data-theme>) while these bindings drive the JSX. A tenant-level "mist"
// on /legal, /changelog, /security or /owner would render mist components under
// the frozen flat stylesheet — chips and glass with every radius forced to 0.
export var _themeVariant = _tenantThemeVariant === "mist" ? (mistThemeVariant() ?? "default") : _tenantThemeVariant;

// Back-compat alias for the flat treatment. Kept because ~28 call sites in
// App.jsx read it as "is this the dark institutional chrome"; it is now
// strictly `_themeVariant === "flat"`.
export var _isCorporate = _themeVariant === "flat";

/** Put <html data-theme> and P's palette in agreement with BOTH the confirmed
 * tenant variant and the current route. Must run on every route change, not
 * just at hydration: the app is a single page, so a student who navigates from
 * /tudelft to /owner or /legal keeps whatever attribute the first paint set,
 * and those pages are deliberately tenant-neutral. The route check also means
 * a mist tenant's /owner and /legal pages never inherit the student look. (The
 * admin console is the exception: /admin/<mist slug> is mist, see mistThemeVariant.) */
export function syncThemeAttribute() {
  var variant = _tenantThemeVariant === "mist" ? mistThemeVariant() : null;
  // Re-derive the effective variant here, not just the attribute: the JSX
  // branches and the stylesheet have to agree about the page you are on.
  _themeVariant = _tenantThemeVariant === "mist" ? (variant ?? "default") : _tenantThemeVariant;
  _isCorporate = _themeVariant === "flat";
  setThemeVariantAttribute(variant);
  applyThemePalette(variant);
  // Fonts follow the route too, in both directions. main.jsx only loads the
  // face the FIRST painted route needed, so a session that starts on /legal
  // and navigates to /tudelft would ask for DM Sans and get the system
  // fallback, and one that starts on /tudelft and opens the admin console
  // would ask for Arimo and get Arial. Both are their own Vite chunk and the
  // browser caches them, so nobody pays for a face they never render.
  if (typeof document === "undefined" || !_isTUDelft) return;
  var face = variant === "mist" ? import("../styles/mistFonts.js") : import("../styles/corporateFonts.js");
  face.catch(() => {
    /* non-fatal: both fallback stacks are metric-compatible */
  });
}

// The tenant row's raw rules_config/feature_flags/display_config, set by
// hydrateTenantConfig once the real tenant loads. `{}` pre-hydration so
// consumers that read a specific key just see `undefined` (falsy) rather
// than throwing on a null tenant.
export var _hydratedRulesConfig = {};
export var _hydratedDisplayConfig = {};

// Display-config-driven UI copy (Phase 4 of docs/archive/multitenant-plan.md).
// Defaults match today's hardcoded tum/tudelft copy exactly, so there's no
// pre-hydration flash and unconfigured tenants get a sane generic fallback.
// _thesisName is null pre-hydration/when unset — App.jsx falls back to its
// own track-name-based thesis title in that case (tudelft has no fixed name).
export var _thesisName = null;
export var _termWord = "quarter";

// Formats a 1-based term index as its display label ("Sem 3" / "Q3" / ...).
// Uses rules_config.quarterLabel (already hydrated) rather than a separate
// display_config field: single-letter labels ("Q") render with no space,
// word labels ("Sem") render with one — matches every current tenant's
// convention without needing a new per-tenant format string.
export function periodUnit() {
  return _hydratedRulesConfig.quarterLabel || (_isTUM ? "Sem" : "Q");
}

export function qLabel(q) {
  var label = periodUnit();
  return label.length > 1 ? `${label} ${q}` : `${label}${q}`;
}

// Single source of truth for the onboarding "Step X of Y" flow, so the three
// render sites in App.jsx (track select, About You, module-columns) can
// derive their label instead of each hardcoding its own numerator/
// denominator. Mirrors the actual step-gating conditions in App.jsx exactly:
// track selection only renders for `!isTUM` (TUM tenants skip straight to
// About You), and the columns step only exists when `moduleColumnsPage` is
// on (TUM-only in every current tenant config — see
// scripts/catalogues/tum.config.json).
export function getStepFlow(isTUM, moduleColumnsPage) {
  if (!isTUM) return ["track", "aboutYou", "planner"];
  return moduleColumnsPage ? ["aboutYou", "columns", "planner"] : ["aboutYou", "planner"];
}

// Called from App.jsx's tenant-fetch boot effect as soon as `/api/tenants`
// resolves, before the first post-loading-gate render (App.jsx gates all
// rendering behind `catalogueLoading`, so there is no pre-hydration paint to
// worry about beyond the loading screen itself).
export function hydrateTenantConfig(tenant) {
  if (!tenant) return;
  _isTUDelft = tenant.slug === "tudelft";
  _isTUM = TUM_FAMILY.indexOf(tenant.slug) >= 0;
  var ff = tenant.featureFlags || {};
  _hideReviewDecisions = ff.hideReviewDecisions ?? _isTUM;
  _hideCoachAI = ff.hideCoachAI ?? _isTUM;
  _hideChat = ff.hideChat ?? _isTUM;
  _hideInbox = ff.hideInbox ?? _isTUM;
  _hideSubmit = ff.hideSubmit ?? _isTUM;
  _prereqsEnforced = ff.prereqsEnforced ?? !_isTUM;
  _exportAdvisoryOnly = ff.exportAdvisoryOnly === true;
  _hidePlanB = ff.hidePlanB === true;
  _hidePrereqStrip = ff.hidePrereqStrip === true;
  _guideAutoOpen = ff.guideAutoOpen ?? true;
  _hideProfileFilter = ff.hideProfileFilter === true;
  _browseDefaultOpen = ff.browseDefaultOpen === true;
  _browseAlwaysOpen = ff.browseAlwaysOpen === true;
  _browseFit = ff.browseFit === true;
  _browseShelves = ff.browseShelves === true;
  _browseEcUpTo = ff.browseEcUpTo === true;
  _browseRememberFilters = ff.browseRememberFilters === true;
  // `!== false`, not `=== true`: see the declaration. Every other flag here is
  // boolean-only-truthy because a junk value should not turn a surface ON; this
  // one is inverted because a junk value must not turn the only AI surface OFF.
  _aiInBrowse = ff.aiInBrowse !== false;
  _resumeAtPlanner = ff.resumeAtPlanner === true;
  _hideFeedback = ff.hideFeedback === true;
  _borrowedElectives = ff.borrowedElectives === true;
  _moduleColumnsPage = ff.moduleColumnsPage ?? false;
  _bilingualDe = !!ff.bilingualDe;
  _multiSemester = !!ff.multiSemester;
  _intakeChoice = !!ff.intakeChoice;
  _timetable = !!ff.timetable;
  _timetableCatalogue = ff.timetableCatalogue === true;
  _calendarFeed = ff.calendarFeed === true;
  _personalCalendarImport = ff.personalCalendarImport === true;
  _studyguide = ff.studyguide === true;
  // Hard-confirm the locale module against the just-hydrated flag before the
  // catalogueLoading gate lifts (see useCatalogue.js) — if this tenant
  // doesn't have the flag on, force any stale localStorage `de` selection
  // back to English so German chrome can never flash on an unsupported
  // tenant.
  if (!_bilingualDe) resetLocaleToEnglish();
  // Re-sync <html lang> to the now-confirmed locale. main.jsx's
  // applyTenantChrome() IIFE only sets this pre-hydration (module load,
  // before this tenant fetch resolves), scoped to slug==="tum" so a stray
  // ?lang=de can't mistag a non-bilingual tenant — but on TUM itself, if
  // bilingualDe is off, the reset above corrects the internal locale
  // without correcting this DOM attribute already set from the stale
  // pre-hydration value. Re-applying it here keeps assistive tech in sync
  // with the confirmed state for every tenant, not just TUM.
  if (typeof document !== "undefined" && document.documentElement) document.documentElement.lang = getLocale();
  // Theme variant, hard-confirmed against the tenant row (see the declaration
  // above). `softTheme` wins over `corporateTheme`, so a row carrying both can
  // still only produce one look. main.jsx guessed from the URL pre-hydration;
  // this is where a flag flip actually lands — including taking the mist
  // attribute and palette back off when softTheme is turned off, which the URL
  // alone cannot know. The attribute is only ever set on a route the URL
  // already entitles to it (mistThemeVariant()), so hydration on
  // /owner or /legal can never paint them in mist.
  var softTheme = ff.softTheme ?? MIST_SLUGS.includes(_slug);
  _tenantThemeVariant = softTheme ? "mist" : (ff.corporateTheme ?? _isTUM) ? "flat" : "default";
  // Narrows the tenant variant to this route and reassigns _themeVariant /
  // _isCorporate from it.
  syncThemeAttribute();
  // Overlay German label bundles (categoryLabels, termScheme.labels,
  // thesisName, aiPromptVocab, categoryMinimums[].label, moduleColumns[].label)
  // onto the raw rules/display config before assigning the live bindings
  // below — see overlayDeConfig above. locale is already hard-confirmed
  // against _bilingualDe just above, so this is a no-op for every tenant
  // except a bilingual one currently toggled to "de".
  var overlaid = overlayDeConfig(tenant.displayConfig || {}, tenant.rulesConfig || {});
  var dc = overlaid.dc;
  _hydratedRulesConfig = overlaid.rc;
  _hydratedDisplayConfig = dc;
  // Bilingual EN/DE toggle Phase 3: German document.title. main.jsx's
  // applyTenantChrome() IIFE sets the English title pre-hydration (before
  // this tenant fetch resolves) and is left alone for locale "en" — this
  // only overrides for TUM at locale "de", using display_config.i18n.de.title
  // once a tenant row seeds it (not yet — see
  // docs/archive/bilingual-rollout-checklist.md), else a hardcoded fallback that
  // mirrors main.jsx's hardcoded EN title. Runs before useCatalogue's
  // catalogueLoading gate lifts, so there's no English-title flash.
  if (_isTUM && getLocale() === "de" && typeof document !== "undefined") {
    document.title = dc.i18n?.de?.title || "TUM MSc AE Studienplaner";
  }
  // IDE spec S8.4: a tenant's own browser-tab title. Unset for every tenant
  // but tudelft-ide, which keeps index.html's title (or the German one above).
  if (typeof dc.pageTitle === "string" && dc.pageTitle && typeof document !== "undefined") {
    document.title = dc.pageTitle;
  }
  // IDE spec S8.1: per-tenant English wording, read by i18n.js's t(). Always
  // called, so a tenant without `copy` resets any earlier tenant's map.
  setCopyOverrides(dc.copy || {});
  qN = dc.termScheme?.labels || defaultTermLabels();
  _qNFromTenant = !!dc.termScheme?.labels;
  qSubN = dc.termScheme?.subLabels || (_isTUM ? TUM_QSUB_N : []);
  // Null (not the "MSc Thesis" module default) when unset, so App.jsx can
  // fall back to its own track-name-based thesis title for tenants (like
  // tudelft) that don't override it via display_config.thesisName.
  _thesisName = dc.thesisName || null;
  var vocab = dc.aiPromptVocab || {};
  _termWord = vocab.termWord || (_isTUM ? "semester" : "quarter");
  // aiPromptVocab.trackWord is deliberately NOT hydrated into a module var.
  // It used to set a _trackWord export that nothing ever read: the word the
  // admin UI actually renders ("pillar" / "specialisation" / "track") comes
  // from useAdminTenant, fed by the server, and every consumer
  // (src/pages/Admin.jsx, AdminPlans.jsx, AdminUsers.jsx, AdminPlanDetail.jsx,
  // AdminCohort.jsx, Coordinator.jsx) reads it from there. Two
  // sources for one word, one of them dead, is how they come to disagree —
  // knip had flagged the dead one since before the intake work.
  // Re-derive URL-param flags too — they read _isTUM/_isTUDelft, which just changed.
  _isDemo = (_isTUM || _isTUDelft) && _demoParam === "1";
}

// Pitch-mode gate for the TUM and TU Delft tenants: strips auth prompts and
// beta/MVP signaling, adds light in-flow guidance, for showing the product to
// university decision-makers. Defaults off (standard full-featured flow);
// append `?demo=1` to the tenant URL to enable pitch mode.
var _demoParam = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("demo");
export var _isDemo = (_isTUM || _isTUDelft) && _demoParam === "1";

// Temporary (2026-10-09): TUM students were sent the TU Delft link and signed
// up there, so the TU Delft landing and planner offer a way to /tum
// (src/components/TumRedirect.jsx). Remove once the TUM pilot week is over.
// A function for the same live-binding reason as defaultTermLabels below.
export function showTumRedirect() {
  return _isTUDelft;
}

// The term labels a tenant gets when display_config.termScheme.labels is unset.
//
// ONE definition, called from two places: here at module init (pre-hydration,
// so the first paint is not blank) and again inside hydrateTenantConfig() once
// the real display_config arrives. It was written out verbatim in both, which
// is a live bug class rather than untidiness: a new tenant whose labels are
// added to one copy and not the other renders one set of column headers before
// hydration and a different set after — a visible flash that looks like a
// rendering glitch and is actually a config fork.
//
// A function, not a captured constant, because _isTUM/_isTUDelft are REASSIGNED
// by hydrateTenantConfig(); a constant would freeze the pre-hydration guess.
// Returns a fresh array each call so a caller mutating qN cannot reach TUM_QN.
const TUM_TERM_LABELS = ["WS (Sem 1)", "SS (Sem 2)", "WS (Sem 3)", "SS (Sem 4)"];
function defaultTermLabels() {
  if (_isTUDelft) return ["Sep-Nov", "Nov-Jan", "Feb-Apr", "Apr-Jun"];
  if (_isTUM) return [...TUM_TERM_LABELS];
  return ["Q1", "Q2", "Q3", "Q4"];
}

export var qN = defaultTermLabels();

// Did `qN` come from display_config.termScheme.labels, or from defaultTermLabels()?
// subLabelForPeriod tells the two apart by comparing qSubN against the shared
// TUM_QSUB_N reference, but that trick cannot work for qN: defaultTermLabels()
// returns a fresh array on every call, so identity is never equal. Tracked
// explicitly instead. Not exported — nothing outside this module needs it.
var _qNFromTenant = false;

// TUM-only WS/SS labels, independent of the active URL slug — for surfaces
// (e.g. SharedPlan) that render a specific plan's tenant rather than the
// current page's tenant.
export var TUM_QN = [...TUM_TERM_LABELS];

// Per-term secondary label shown under qLabel/qN in the quarter grid (e.g.
// SemesterGrid's "WS Year 1" under "Sem 1"). Config-driven via
// display_config.termScheme.subLabels (see hydrateTenantConfig above), with
// TUM's pre-hydration default matching its committed tum.config.json so
// there's no flash. Non-TUM tenants have no distinct sublabel today —
// consumers fall back to qN in that case.
var TUM_QSUB_N = ["WS Year 1", "SS Year 1", "WS Year 2", "SS Year 2"];
export var qSubN = _isTUM ? TUM_QSUB_N : [];

// TUM SPO-2024 per-category credit minimums (FPSO 22.02.2024, § 35(2)): 120 ECTS
// total = Master's modules >=60 + Supplementary modules >=9 + Lab courses
// >=8 + Research practice =11 (one of three alternatives) +
// Key skills >=2 + Thesis =30. The thesis is a fixed, unconditional 30 EC
// requirement (not elective/varying), so it's excluded from the validated
// category buckets below — there's nothing to check it against.
// See docs/archive/tum-demo-plan.md and src/lib/validation.js (categoryMinimums).
export var TUM_CATEGORY_MINIMUMS = [
  { category: "mastermodule", label: "Master's modules", min: 60 },
  { category: "ergaenzungen", label: "Supplementary modules", min: 9 },
  { category: "hochschulpraktika", label: "Lab courses", min: 8 },
  { category: "forschungspraxis", label: "Research practice", min: 11, max: 11 },
  { category: "schluesselkompetenzen", label: "Key skills", min: 2 },
];

// SPO Appendix-1 elective master's-module columns (§37(2)): the 60 EC
// mastermodule minimum above is split across 7 columns, each with its own
// bound. `track` matches the course's `tracks[]` entry in tum.json; `track:
// null` = column 7 (Engineering Flexibilization — mastermodule courses with
// no track tag). Pre-hydration fallback only; DB-backed
// rulesConfig.moduleColumns (scripts/catalogues/tum.config.json) is the
// runtime source of truth once hydrated.
export var TUM_MODULE_COLUMNS = [
  { key: "GESAMT", n: 1, track: "GESAMT", label: "Overall System", min: 5, max: null },
  { key: "ANTRIEB", n: 2, track: "ANTRIEB", label: "Propulsion Systems", min: 5, max: null },
  { key: "FLUID", n: 3, track: "FLUID", label: "Fluid Dynamics & Aerodynamics", min: 5, max: null },
  { key: "STRUKTUR", n: 4, track: "STRUKTUR", label: "Structure", min: 5, max: null },
  { key: "DYNAMIK", n: 5, track: "DYNAMIK", label: "Dynamics and Control", min: 5, max: null },
  { key: "STUDSPEZ", n: 6, track: "STUDSPEZ", label: "Degree Program-specific Selection", min: 0, max: 35 },
  { key: "FLEX", n: 7, track: null, label: "Engineering Flexibilization", min: 0, max: 15 },
];
var TUM_MODULE_COLUMN_MIN_TOTAL = 60;
// FPSO §38(2): at least one exam from columns 1-6 must be passed by the end
// of semester 2.
var TUM_MODULE_COLUMN_DEADLINE_QUARTER = 2;

// Full TUM rulesConfig (src/lib/validation.js), independent of the active URL
// slug — for surfaces that validate a specific plan's tenant.
// Workload thresholds per semester (TUM semesters span ~20 weeks vs. TU
// Delft's ~10-week quarters, so the overload/underload bands are roughly
// double): underload below 25 EC, overload above 35 EC.
export var TUM_RULES_CONFIG = {
  minTotalEC: 120,
  maxTotalEC: 120,
  maxTotalECHard: 124,
  // Advice ceiling only (adviceMaxOf): the AI plans to 122, the submission gate
  // still accepts a hand-built 124 EC plan.
  maxTotalECAdvice: 122,
  y1Only: false,
  quarterLabel: "Sem",
  categoryMinimums: TUM_CATEGORY_MINIMUMS,
  quarterOverloadEC: 35,
  quarterUnderloadEC: 25,
  moduleColumns: TUM_MODULE_COLUMNS,
  moduleColumnMinTotal: TUM_MODULE_COLUMN_MIN_TOTAL,
  moduleColumnDeadlineQuarter: TUM_MODULE_COLUMN_DEADLINE_QUARTER,
  // Ranked course search (docs/course-search-plan.md §6.1, §14). Kept in step
  // with scripts/catalogues/tum.config.json. This constant has no runtime
  // consumer today, but letting the two copies drift is how the next reader
  // ends up trusting the wrong one. Enabled for TUM 2026-09-12, after TU
  // Delft; only `tags` differs from the defaults in src/lib/search/fields.js,
  // because TUM carries 14 tags across the whole catalogue where TU Delft
  // carries 311.
  search: { enabled: true, weights: { tags: 3 } },
  // Read server-side only (api/_lib/timetableData.js); WS=1, SS=2.
  timetable: { slotsPerYear: 2 },
  // Read server-side only (api/_lib/personalCalendar/fetch.js): the SSRF
  // allowlist for students' pasted TUMonline calendar links.
  personalCalendar: { hosts: ["campus.tum.de"], maxEvents: 3000 },
};

// ── Multi-semester plan structure (docs/archive/multi-semester-structure-plan.md) ──

// rulesConfig.planStructure — modes/baseCount/partTimeCount/customMin/
// customMax/splittableCourseCodes. Reads through the already-hydrated
// _hydratedRulesConfig (same pattern every other rules_config-driven consumer
// in this file uses), filling in safe defaults for any field a tenant left
// out. Returns null when the tenant carries no `planStructure` block at all —
// the "empty rulesConfig (backfill trap)" states-table row: picker hidden,
// fullTime/4 default, no crash, even if `featureFlags.multiSemester` were
// mistakenly on.
export function getPlanStructureConfig() {
  var raw = _hydratedRulesConfig.planStructure;
  if (!raw || typeof raw !== "object") return null;
  return {
    modes: Array.isArray(raw.modes) && raw.modes.length ? raw.modes : ["fullTime"],
    baseCount: Number.isInteger(raw.baseCount) ? raw.baseCount : 4,
    partTimeCount: Number.isInteger(raw.partTimeCount) ? raw.partTimeCount : 8,
    customMin: Number.isInteger(raw.customMin) ? raw.customMin : 4,
    customMax: Number.isInteger(raw.customMax) ? raw.customMax : 12,
    splittableCourseCodes: Array.isArray(raw.splittableCourseCodes) ? raw.splittableCourseCodes : [],
    // Only present when the tenant sets it, so every existing tenant's object
    // keeps exactly the shape it had (IDE spec S3.1).
    ...(Number.isInteger(raw.periodsPerYear) ? { periodsPerYear: raw.periodsPerYear } : {}),
  };
}

// The "year layout" (IDE spec, Conventions): a non-TUM multi-semester tenant
// that says how many periods make one academic year. It gets one year tab per
// periodsPerYear periods, slot labels inside a tab, and "Y2 Q3" wherever a
// period shows without a year around it. The ONE check for it — components and
// hooks call this; pure lib/ functions take it as a boolean parameter.
export function isYearLayout() {
  return _multiSemester && !_isTUM && Number.isInteger(_hydratedRulesConfig.planStructure?.periodsPerYear);
}

// Whether periods are chunked into year tabs at all: TUM's semester pairs, or
// the year layout. Everything else shows its four quarters in one view. This
// is the first argument quartersForYear/yearForQuarter expect.
export function usesYearTabs() {
  return _isTUM || isYearLayout();
}

function yearLayoutPeriodsPerYear() {
  return _hydratedRulesConfig.planStructure?.periodsPerYear || 4;
}

// Position of period `p` inside its own year, 1-based.
function slotInYear(p) {
  return ((p - 1) % yearLayoutPeriodsPerYear()) + 1;
}

// Year-layout labels. Inside a year tab the heading is the slot ("Q3") and the
// sub-label the tenant's term name for that slot ("Feb-Apr"); the tab already
// says which year it is.
export function yearSlotLabel(p) {
  return qLabel(slotInYear(p));
}

export function yearSlotSubLabel(p) {
  return qN[slotInYear(p) - 1] || "";
}

// A period shown with no year tab around it (Browse confirmation, move chips,
// the EC strip, the custom-course dialog): "Y2 Q3".
export function periodDisplayLabel(p) {
  return t("Y{y} {label}", { y: Math.ceil(p / yearLayoutPeriodsPerYear()), label: yearSlotLabel(p) });
}

// The period at calendar `slot` in the same year as `anchor` — an AI card's
// chip re-pick keeps the suggestion in the year the server placed it. No
// anchor means year 1.
export function periodInYearOf(anchor, slot) {
  var ppy = yearLayoutPeriodsPerYear();
  return (anchor ? (Math.ceil(anchor / ppy) - 1) * ppy : 0) + slot;
}

// The one "which label does period `s` show" rule. Outside the year layout:
// labelForPeriod. Inside it: "Y2 Q3" where no year tab is around the label;
// `inYearTab` gives just the slot ("Q3") since the tab already names the year,
// and `withTerm` appends the slot's term name ("Q3 · Feb-Apr", the PDF column).
export function periodLabelFor(s, n, offset = 0, opts = {}) {
  if (!isYearLayout()) return labelForPeriod(s, n, offset);
  if (!opts.inYearTab) return periodDisplayLabel(s);
  return opts.withTerm ? `${yearSlotLabel(s)} · ${yearSlotSubLabel(s)}` : yearSlotLabel(s);
}

// periodLabelFor's sub-label twin, for a heading inside a year tab.
export function periodSubLabelFor(s, n, periodsPerYear, offset = 0) {
  return isYearLayout() ? yearSlotSubLabel(s) : subLabelForPeriod(s, n, periodsPerYear, offset);
}

// A span inside one year reads "Y2 Q3-4"; one that crosses a year boundary
// spells out both ends. Outside the year layout: "Q3-4".
export function periodRangeLabel(from, to) {
  if (!isYearLayout()) return `${qLabel(from)}-${to}`;
  var ppy = yearLayoutPeriodsPerYear();
  if (Math.ceil(from / ppy) !== Math.ceil(to / ppy)) return `${periodDisplayLabel(from)}-${periodDisplayLabel(to)}`;
  return `${periodDisplayLabel(from)}-${slotInYear(to)}`;
}

// rulesConfig.intake + featureFlags.intakeChoice, read through the already
// hydrated config — the same pattern getPlanStructureConfig() uses. Returns a
// zero offset for any tenant that has not configured one, so an unconfigured
// tenant behaves exactly like today. Client-side only: the server never reads
// module state for this (see api/_lib/hydratePlan.js's resolveOwnerOffset).
// Returns ONLY `enabled`. It deliberately does not expose a springOffset:
// the offset a student is actually planned under comes from GET /api/intake,
// which resolves it server-side from that student's own membership. A second
// copy here would be a tenant-wide number that looks authoritative, is not tied
// to any student, and would quietly disagree with the server for anyone whose
// intake is autumn. Use the offset `useIntake` returns.
export function getIntakeConfig() {
  return { enabled: !!_intakeChoice };
}

// Semester label generator for period `s` (1-indexed) out of a plan-level
// total `n`. Reproduces today's qN[] fallback array for s <= qN.length
// exactly (byte-identical at n=4/flag-off); beyond that it generates:
// TUM family alternates WS/SS by parity (Sem 1/3/5.. = WS, Sem 2/4/6.. = SS),
// matching TUM_QN's own odd/even convention. Non-TUM tenants (never flagged
// on today, but kept general per the plan) fall back to the tenant's
// quarterLabel ("Q" by default).
// `offset` (the student's intake, 0 = autumn) re-anchors the label the same
// way it re-anchors placement: the SEASON comes from the calendar slot the
// student's column `s` actually lands in, the ORDINAL stays `s` — their own
// numbering. See the spec, §6. At offset 0 slot === ((s-1)%4)+1, which is
// exactly today's indexing, so every label is byte-identical.
//
// TUM's built-in labels embed both parts ("WS (Sem 1)"), so they are composed
// from the two halves rather than read out of the array. A TENANT-SUPPLIED
// display_config.termScheme.labels array describes the tenant's own calendar
// and is therefore indexed by SLOT, verbatim — mirrors the qSubN !==
// TUM_QSUB_N test subLabelForPeriod already uses to tell the two apart.
export function labelForPeriod(s, _n, offset = 0) {
  // offset 0 (autumn, and every tenant with intakeChoice off) runs the old
  // code path unchanged rather than a generalisation of it — the two are
  // provably equal, but only one of them is the one already in production.
  var fallback = _hydratedRulesConfig.quarterLabel || "Q";
  var generated = fallback.length > 1 ? `${fallback} ${s}` : `${fallback}${s}`;
  if (!offset) {
    if (s <= qN.length && qN[s - 1]) return qN[s - 1];
    if (_isTUM) return `${s % 2 === 1 ? "WS" : "SS"} (Sem ${s})`;
    return generated;
  }
  var slot = catalogueSlotOf(s, 4, offset);
  // Tenant-supplied labels win, exactly as they do on the offset-0 path above —
  // which checks qN BEFORE _isTUM. Testing _isTUM first here inverted that
  // precedence, so a TUM tenant that had configured its own termScheme.labels
  // silently lost them (and their German overlay) the moment a student had a
  // non-zero intake offset.
  if (_qNFromTenant && slot <= qN.length && qN[slot - 1]) return qN[slot - 1];
  if (_isTUM) return `${slot % 2 === 1 ? "WS" : "SS"} (Sem ${s})`;
  if (slot <= qN.length && qN[slot - 1]) return qN[slot - 1];
  return generated;
}

// Secondary/sub-label for period `s` (e.g. SemesterGrid's "WS Year 1" under
// "Sem 1"). Mirrors qSubN[]'s existing fallback-to-qN behavior for s <=
// qSubN.length; beyond that, TUM family derives "WS Year k"/"SS Year k" from
// the same parity + year-of-period math as yearForQuarter (periodsPerYear
// defaults to 2, TUM's own cadence).
// `offset` follows labelForPeriod's rule: season from the calendar slot, YEAR
// from the student's own column. offset 0 is the old code path verbatim.
export function subLabelForPeriod(s, n, periodsPerYear, offset = 0) {
  // A tenant-supplied display_config.termScheme.subLabels array is verbatim
  // data (arbitrary per-tenant wording) — rendered as given, never translated.
  // The built-in TUM fallback is OURS, so it composes through t() instead: it
  // used to concatenate the literal "WS Year ", printing "WS Year 4" in the
  // middle of an otherwise German planner.
  // A tenant-supplied subLabels array describes the tenant's CALENDAR, so it is
  // indexed by slot once an intake shifts the student's columns off it.
  var slot = offset ? catalogueSlotOf(s, 4, offset) : s;
  if (qSubN !== TUM_QSUB_N && slot <= qSubN.length && qSubN[slot - 1]) return qSubN[slot - 1];
  var p = periodsPerYear || 2;
  var year = Math.floor((s - 1) / p) + 1;
  if (_isTUM) return t(slot % 2 === 1 ? "WS Year {n}" : "SS Year {n}", { n: year });
  return labelForPeriod(s, n, offset);
}

// Single source of truth for the per-period EC "traffic light" (ok/warn/
// heavy/exceeds-cap) shown on every semester card — replaces the
// thrice-duplicated ternary (App.jsx's two inline grids + SemesterGrid.jsx).
//
// Byte-identical-at-flag-off guarantee: TUM's boundaries (ok 20-35, heavy
// >=33) are UI-only literals, NOT derived from rulesConfig.quarter{Over,
// Under}loadEC (TUM's config values are 25/35, which don't match the UI's 20
// lower bound) — re-deriving them from the config would silently change
// today's TUM band. For every other tenant 12-19 (heavy >=17, i.e. cap - 2)
// are only the DEFAULTS when the tenant sets neither key; a tenant that sets
// quarterOverloadEC/quarterUnderloadEC (IDE: 20/10) gets its own cap. TU Delft
// sets neither. This then scales those numbers by the ratio
// scaledWorkloadBand(rules,n)/scaledWorkloadBand(rules,baseCount) —
// mathematically just (baseCount/n) since the same quarterOverloadEC cancels
// out of both — so at n===baseCount (the default, flag-off case) scale===1
// and every boundary reproduces exactly today's numbers regardless of what
// `rules` contains.
//
// `pinnedEc` (optional, default 0): EC in this period that compulsory courses
// alone pin in place (validation.js workload_overload items[].pinnedEC). When
// the pinned load already reaches a threshold the student has no move against
// it, so the red cap flag and the amber "heavy" nudge are both withheld — the
// checklist row explains the situation instead. Pure function of numbers on
// purpose: this module must not import validation.js.
export function bandFor(ec, rules, n, pinnedEc) {
  var period = Number.isInteger(n) && n > 0 ? n : 4;
  var pinned = Number.isFinite(pinnedEc) && pinnedEc > 0 ? pinnedEc : 0;
  // At n === baseCount scaledWorkloadBand's scale is exactly 1, so `base` is
  // the tenant's own unscaled band — its defaults and baseCount read live
  // only in planStructure.js.
  var base = scaledWorkloadBand(rules, baseCountOf(rules));
  var atN = scaledWorkloadBand(rules, period).overload;
  var scale = base.overload > 0 ? atN / base.overload : 1;
  var hi = _isTUM ? 35 : base.overload;
  var lo = _isTUM ? 20 : base.underload;
  var okLo = lo * scale;
  var okHi = hi * scale;
  var heavyAt = (_isTUM ? 33 : hi - 2) * scale;
  var ok = ec >= okLo && ec <= okHi;
  var warn = ec > 0 && !ok;
  var heavy = ec >= heavyAt && pinned < heavyAt;
  var overCap = !_isTUM && ec > okHi && pinned <= okHi;
  return { ok, warn, heavy, overCap, okLo, okHi };
}
