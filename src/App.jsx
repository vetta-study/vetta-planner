// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import {useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense} from "react";
import {TRACKS as TRACKS_STATIC, COURSES, defaultProfessionFor} from "./data/index.js";
import {professionsFor} from "./data/professionSets.js";
import {api} from "./lib/api.js";
import {apiFetch, getClerkToken} from "./lib/apiFetch.js";
import {downloadMyData} from "./lib/myDataExport.js";
import {FEEDBACK_URL} from "./lib/env.js";
import {storage} from "./lib/storage.js";
import {_g, saveStored, clearStored, forgetPlannerData} from "./lib/plannerStorage.js";
import {hasSeenGuide,hasSeenGuideCoachMark,markGuideCoachMarkSeen} from "./lib/guideSeen.js";
import {hasAskedExportFeedback, markExportFeedbackAsked} from "./lib/exportFeedback.js";
import {MARKETING_CONTACT_URL} from "./lib/contact.js";
import {getActiveTenantSlug, isExplicitTenant} from "./lib/tenant.js";
import {isPublicVisitor} from "./lib/publicPlanner.js";
var _isExplicitTenant = isExplicitTenant();
import { bd, hd, P, T, Z } from "./lib/theme.js";
import {localizeEntity, t} from "./lib/i18n.js";
import {_isTUDelft, _isTUM, showTumRedirect, _fixedExtraEC, _isCorporate, _themeVariant, _isDemo, _hideInbox, _hideReviewDecisions, _hideSubmit, _moduleColumnsPage, _bilingualDe, _prereqsEnforced, _exportAdvisoryOnly, _hidePlanB, _hidePrereqStrip, _guideAutoOpen, _hideProfileFilter, _browseDefaultOpen, _browseAlwaysOpen, _browseFit, _browseRememberFilters, _aiInBrowse, _resumeAtPlanner, _multiSemester, _timetable, getStepFlow, getPlanStructureConfig, isYearLayout, usesYearTabs, _hydratedRulesConfig, _hydratedDisplayConfig, _thesisName, _hideFeedback, _borrowedElectives} from "./lib/tenantFlags.js";
import { GENERIC_RULES_DEFAULTS } from "./lib/rulesDefaults.js";
import {sanitizePeriodCount, periodsOf, withSpanOverrides, isStretchedPlan, pinThesis, previewRestructureMoves, buildRestructuredPlan, remapPlacementsForOffset} from "./lib/planStructure.js";
// Stable empty list for the flag-off arm of effectiveSplitCodes — a fresh []
// per render would invalidate every useMemo keyed on it.
var NO_SPLIT_CODES=[];
// No completed-course source since the grade import was removed (2026-09-23).
// Module-level so the memo dependencies below stay stable.
var NO_COMPLETED_CREDITS=[];
var NO_COMPLETED_CODES=new Set();
import {StructurePicker} from "./components/StructurePicker.jsx";
import {RestructureDialog} from "./components/RestructureDialog.jsx";
var _logoName = _isTUM ? "Munich" : _isTUDelft ? "Delft" : "";
import {DemoHint} from "./components/DemoHint.jsx";
import {ChromeBar, LangToggle} from "./components/ChromeBar.jsx";
import {GuideButton} from "./components/GuideButton.jsx";
import {Logo} from "./components/Logo.jsx";
import {Btn} from "./components/ui/Btn.jsx";
import {AiSuggestionsProvider} from "./hooks/AiSuggestionsContext.jsx";
// Lazy-load modals + banner — they're not needed on the landing page (step 0)
// and together account for ~27 KB of JS we can defer until first use.
// Named-export → default-export shim so React.lazy can consume them.
const RulesModal = lazy(() => import("./components/RulesModal.jsx").then(m => ({default: m.RulesModal})));
const SubmitModal = lazy(() => import("./components/SubmitModal.jsx").then(m => ({default: m.SubmitModal})));
const InboxPanel = lazy(() => import("./components/InboxPanel.jsx").then(m => ({default: m.InboxPanel})));
const StudentGuide = lazy(() => import("./components/StudentGuide.jsx").then(m => ({default: m.StudentGuide})));
const ExportGateModal = lazy(() => import("./components/ExportGateModal.jsx").then(m => ({default: m.ExportGateModal})));
const ExportFeedbackPrompt = lazy(() => import("./components/ExportFeedbackPrompt.jsx").then(m => ({default: m.ExportFeedbackPrompt})));
import {useCatalogue} from "./hooks/useCatalogue.js";
import {useGuideHandoff} from "./hooks/useGuideHandoff.js";
import {usePlanSync} from "./hooks/usePlanSync.js";
import {useStepNav} from "./hooks/useStepNav.js";
import {useUrlParam} from "./hooks/useUrlParam.js";
import {usePlanAI} from "./hooks/usePlanAI.js";
import {useSubmissions} from "./hooks/useSubmissions.js";
import {useIntake} from "./hooks/useIntake.js";
import {IntakePicker} from "./components/IntakePicker.jsx";
import {IntakeBadge} from "./components/IntakeBadge.jsx";
import {GuideCoachMark} from "./components/GuideCoachMark.jsx";
import {CatalogueLoading, CatalogueError, LandingStep} from "./components/steps/LandingStep.jsx";
import {TumRedirectStrip} from "./components/TumRedirect.jsx";
import {ModuleColumnsStep} from "./components/steps/ModuleColumnsStep.jsx";
import {TrackStep} from "./components/steps/TrackStep.jsx";
import {CareerStep} from "./components/steps/CareerStep.jsx";
import {PlanBOverlay} from "./components/PlanBOverlay.jsx";
import {PlannerPeriodGrid} from "./components/PlannerPeriodGrid.jsx";
import {PrintPlan} from "./components/PrintPlan.jsx";
import {runValidation, getSubmissionGate, exportBlockingTypes, immovableEcInQuarter, totEcQ, ppdEcTotal, getConflicts, buildFixPrompt, getFixTargetCategories, isCompulsory, restoredEntryFlags} from "./lib/validation.js";
import {quarterBands} from "./lib/quarterBands.js";
import {moduleColumn} from "./lib/courseHelpers.js";
import {customEntryFromServerRow} from "./lib/customCourseHydration.js";
import {scopeRulesToTrack, trackEquivalentCodes} from "./lib/scopeRules.js";
import {hasLocalElectives, isPastWizard, yearForQuarter, remapPlanCourses, buildCourseByCode, mkCompulsoryEntry} from "./lib/planHelpers.js";
import {BrowseElectives} from "./components/BrowseElectives.jsx";
import {PlanChecklist} from "./components/PlanChecklist.jsx";
import {PhoneProgressBar} from "./components/PhoneProgressBar.jsx";
import {Sheet} from "./components/Sheet.jsx";
// ValidationReport (static, not lazy — it must be in the DOM before
// window.print() runs) is imported by components/PrintPlan.jsx.
import {PrereqIssues} from "./components/PrereqIssues.jsx";
import {ChoosePlanModal} from "./components/ChoosePlanModal.jsx";
import {QuarterEcStrip} from "./components/QuarterEcStrip.jsx";
import {AlertDialog} from "./components/ConfirmDialog.jsx";
import {ActionsMenu} from "./components/ActionsMenu.jsx";
import {animateScrollTo} from "./lib/animateScroll.js";
// Planner-arrival glide timings (docs/plans/2026-09-18-browse-arrival-scroll.md).
// 1000 ms sits outside DESIGN.md's 400 ms motion band on purpose — founder
// approved option A on 2026-09-18; DESIGN.md records it as a named exception.
var BROWSE_ARRIVAL_HOLD_MS=700;
var BROWSE_ARRIVAL_GLIDE_MS=1000;
// After an empty-semester reveal, put the cursor in Browse's search box.
// Skipped on touch screens: the keyboard would cover the list the student
// just scrolled to. preventScroll so focus does not fight the smooth scroll.
function focusBrowseSearch(panel){
  if(window.matchMedia?.("(pointer: coarse)")?.matches)return;
  var input=panel.querySelector("[data-browse-search]");
  if(input)input.focus({preventScroll:true});
}
import {AccountMenu} from "./components/AccountMenu.jsx";
import {PseudonymousTenantNotice} from "./components/PseudonymousTenantNotice.jsx";
import {isPseudonymousEmail} from "./lib/pseudonymous.js";
import {isPseudonymousTenantBlock,pseudoBlockReason,signOutIdAccount} from "./lib/pseudonymousSession.js";
import {msSincePageLoad} from "./lib/timing.js";
import {useAnalyticsSession} from "./hooks/useAnalyticsSession.js";
import {usePlanEdits} from "./hooks/usePlanEdits.js";
import {phIdentify} from "./lib/posthog.js";
// trackEvent moved out of this file (analytics-coverage-plan W3) so the Browse
// components can fire events without a prop threaded through three memo
// boundaries. Same function, same name, same 53 call sites below.
import {trackEvent} from "./lib/track.js";
import {useTimetable} from "./hooks/useTimetable.js";
import {academicYearLabel} from "./lib/academicYear.js";
import {TimetableLoadError,TimetableView} from "./components/timetable/TimetableView.jsx";
import {addCalendarCourses} from "./lib/timetable/personal.js";
import {TimetableToggle} from "./components/timetable/TimetableToggle.jsx";
import {TimetableClashContext} from "./components/timetable/clashContext.js";

// Module-level mutable catalogue — updated by the tenant-fetch effect in App.
// Courses are fetched from /api/courses (DB-as-source) on app load, with static
// fallback to COURSES if the API is unavailable. getComp / mkPlan reference
// this directly so they pick up the live data.
var C = COURSES;
var TRACKS = TRACKS_STATIC;

// STORAGE_KEY, loadStored, _g, saveStored, clearStored → ./lib/plannerStorage.js

// Smallest peer cohort we will ever put on screen (issue #124 W6). Mirrors
// MIN_STUDENTS in api/_lib/peerElectives.js, which already drops anything
// smaller before /api/peer-stats answers — this is the client-side belt on the
// same braces, not a second policy. Below three students a count plus a
// student's own knowledge of who is on their track starts to identify people,
// which is the entire reason the endpoint has a floor at all. Deliberately
// duplicated rather than fetched: a privacy floor that can arrive over the
// network is a privacy floor an outage can lower.
var PEER_MIN_SAMPLE=3;

// P, bd, hd, applyBranding → imported from ./lib/theme.js
// _isTUDelft, _isTUM, qN   → imported from ./lib/tenantFlags.js

// AI-suggestion state + transport (AI_MONTHLY_CAP, parseAIJson, callAI,
// callAgent, agentStepLabel) → moved to ./hooks/usePlanAI.js. AI_MONTHLY_CAP is
// imported by components/PlanBOverlay.jsx for the Plan B quota badge.


// isPickOne, pillBg, pillLabel                      → imported from ./lib/courseHelpers.js
// P, bd, hd, applyBranding                          → imported from ./lib/theme.js
// _isTUDelft, _isTUM, qN                            → imported from ./lib/tenantFlags.js
// Logo, Pill, Btn, PlanCard, BrowseCard, MiniCard,
// RulesModal                                        → imported from ./components/

// The tenant's career list (displayConfig.professionSet, IDE spec S9); the
// Aerospace list when unset. Read at call time: the config hydrates async.
function tenantProfessions(){return professionsFor(_hydratedDisplayConfig.professionSet);}
function getComp(t,p){return C.filter(function(c){return isCompulsory(c,t,p);});}
// totEcQ, ppdEcTotal, getConflicts, isCompulsory → imported from ./lib/validation.js (single source of truth)
// Shared by mkPlan and the TUM compulsory-backfill effect below so both agree
// on where a compulsory course lands: the thesis always goes in its last
// offered quarter (Sem 4), everything else in its first.
// mkCompulsoryEntry lives in planHelpers.js — it is pure, and it seeds in the
// STUDENT's column numbering rather than raw calendar slots. mkPlan stays here
// because getComp reads the module-level catalogue `C`.
// NOTE: never `.map(mkCompulsoryEntry)` — map passes (element, index, array),
// so the index would arrive as `periodCount` and the array as `offset`.
function mkPlan(t,p,periodCount,offset){return getComp(t,p).map(function(c){return mkCompulsoryEntry(c,periodCount,offset);});}
// [1..n] — replaces the hardcoded [1,2,3,4] literal at every n-aware total/
// loop site (docs/archive/multi-semester-structure-plan.md §4). n===4 (the
// flag-off default everywhere today) reproduces [1,2,3,4] exactly.
// Current academic year label (e.g. "2025-2026"). The academic year starts in
// September, so Jan–Aug belongs to the year that began the previous September.
// ADD_IGNORED_FINDINGS (AI-add tolerated findings) → ./hooks/usePlanEdits.js

// AiQualityText moved to ./components/ai/AiQualityText.jsx (2026-09-18) — the
// AI panel left this file and Plan B's AI list still renders the same score.
// ── Components extracted to src/components/ — see imports at top ─────────────
// Inline component definitions that were here have been moved. Keeping only:
//   getComp, mkPlan, callAI
//   Y2Q1Selector (TU Delft year-2 Q1 selector — App-specific)

// Y2Q1Selector — lazy-loaded (Year-2 planner only).
const Y2Q1Selector = lazy(() => import("./components/Y2Q1Selector.jsx").then(m => ({default: m.Y2Q1Selector})));

// RulesModal → imported from ./components/RulesModal.jsx

function useClickOutside(open, setOpen){
  useEffect(function(){
    if(!open)return;
    function handler(){setOpen(false);}
    // Deferred via setTimeout: attaching synchronously lets this same
    // effect-flush catch the very click that just set open=true (the click
    // is still bubbling to document when the passive effect runs), closing
    // the menu the instant it opens.
    var t=setTimeout(function(){document.addEventListener("click",handler);},0);
    return function(){clearTimeout(t);document.removeEventListener("click",handler);};
  },[open,setOpen]);
}

// A FUNCTION, not a frozen object. `bd` and `P.text` are live bindings that
// applyThemePalette() reassigns for the theme variant, and App.jsx is a static
// import — its module body runs BEFORE main.jsx's theming IIFE, so an object
// built here would capture Inter and the default ink and keep them for the
// life of the page. Live bindings only help readers that read at render time.
var menuItemStyle=function(){return {display:"block",width:"100%",textAlign:"left",padding:"8px 14px",fontSize:12,fontWeight:500,color:P.text,background:"none",border:"none",cursor:"pointer",fontFamily:bd};};
// Uniform height for every control in the planner toolbar (.hdr-btns) — overrides Btn's 44px a11y
// default there; 36px still clears the WCAG 2.5.8 AA floor of 24px.
var _hdrCtl={minHeight:36,padding:"5px 14px"};

function App(){
  // Catalogue + tenant-config hydration (loading/ready/error gate + tenantName +
  // the mount fetch of /api/courses + /api/tenants) lives in useCatalogue. The
  // live C/TRACKS remain module-level vars here — the hook writes them back via
  // the applyCourses/applyTracks closures so getComp/mkPlan keep reading them.
  // Bilingual EN/DE toggle (docs plan "Bilingual EN/DE Toggle — TUM Tenant"
  // Phase 1): localizeEntity() is a no-op at locale "en" or when a
  // course/track carries no `i18n` override, so this choke point is safe for
  // every non-bilingual tenant — courses/tracks come out byte-identical to
  // the fetched payload. TRACKS profiles is a flat {code: name} string map
  // (every consumer reads it as a bare string), so it can't carry a nested
  // `i18n` field per entry — api/tenants.js instead ships a sibling
  // `profilesI18n:{code:{de:{name}}}` map per track, which is overlaid onto
  // a fresh `profiles` map below via the same pseudo-object localizeEntity()
  // trick, keeping the flat-string shape every consumer expects.
  // Per-tenant override for the global feedback link (display_config.feedbackUrl,
  // e.g. tudelft's own Google Form) — falls back to the shared VITE_FEEDBACK_URL
  // env var for every tenant that hasn't configured one.
  var _effectiveFeedbackUrl=_hydratedDisplayConfig.feedbackUrl||FEEDBACK_URL;
  var {catalogueReady,catalogueLoading,catalogueError,tenantName}=useCatalogue({
    applyCourses:function(courses){
      // localizeEntity OVERWRITES name/desc/assessment/expectedKnowledge with
      // the German values at locale "de" and the English originals are then
      // gone from the object. Course search indexes what it finds on the
      // course (docs/course-search-plan.md §5), so without this a German
      // student could never find a course by its English term — and half the
      // TUM catalogue's searchable text is English.
      //
      // Stash the English under i18n.en BEFORE localizing, so the object
      // carries every language it has regardless of which one is displayed.
      // Inert for every existing consumer: localizeEntity returns early at
      // locale "en" and otherwise reads only i18n[locale], so an "en" key is
      // never looked at by the display path.
      C=courses.map(function(c){
        var withEn=c.i18n?{...c,i18n:{...c.i18n,en:{name:c.name,desc:c.desc,assessment:c.assessment,expectedKnowledge:c.expectedKnowledge}}}:c;
        return localizeEntity(withEn,["name","desc","assessment","expectedKnowledge"]);
      });
    },
    applyTracks:function(tracks){
      var localized={};
      Object.keys(tracks).forEach(function(code){
        var localizedTrack=localizeEntity(tracks[code],["name"]);
        var locProfiles;
        if(localizedTrack.profilesI18n){
          locProfiles={};
          Object.keys(localizedTrack.profiles||{}).forEach(function(pCode){
            locProfiles[pCode]=localizeEntity({name:localizedTrack.profiles[pCode],i18n:localizedTrack.profilesI18n[pCode]},["name"]).name;
          });
          localizedTrack={...localizedTrack,profiles:locProfiles};
        }
        localized[code]=localizedTrack;
      });
      TRACKS=localized;
    },
  });

  // track/profile declared ahead of `step` — sanitizeStep (below) closes over them.
  // Async per-tenant whitelist: TRACKS is not the static import — it's
  // overwritten by the catalogue-fetch effect above once catalogueReady flips
  // (see gotTracks/hydrateTenantConfig above). sanitizeTrack/sanitizeProfile
  // pass a URL-provided code through unchanged until then (never clobber a
  // valid deep link with "" before the real per-tenant whitelist is known);
  // the clamp effect further down re-validates once the catalogue is ready.
  function sanitizeTrack(code){
    if(!code)return "";
    if(!catalogueReady)return code;
    return TRACKS[code]?code:"";
  }
  function sanitizeProfile(code){
    if(!code)return "";
    if(!catalogueReady)return code;
    var t=TRACKS[track];
    return (t?.profiles?.[code])?code:"";
  }
  // Track/profile selection replaces (not pushes) into the URL — Back should
  // walk wizard *steps*, not undo individual track/profile picks within a
  // step. Also the deep-link source (?track=&profile=) for a shareable plan
  // setup; localStorage (_g) remains the same-session fallback when bare.
  var {value:track,setValue:setTrack}=useUrlParam("track",{fallback:_g("track",""),sanitize:sanitizeTrack,defaultReplace:true});
  var {value:profile,setValue:setProfile}=useUrlParam("profile",{fallback:_g("profile",""),sanitize:sanitizeProfile,defaultReplace:true});
  // Valid step values: 0 landing, 1 track (non-TUM only), 2 about-you, 3 planner,
  // 5 columns (no 4). Re-run on every URL read (initial + every Back/Forward) so a
  // stale/hand-typed ?step= can never land on a screen its prerequisites don't support —
  // mirrors the planner's own "no track/profile" guard further down.
  function sanitizeStep(n){
    if([0,1,2,3,5].indexOf(n)===-1)return 0;
    if(n>=2&&!track&&!_isTUM)return 0;
    return n;
  }
  var {step,navStep,entryHadStep}=useStepNav({fallback:_g("step",0),sanitize:sanitizeStep});
  // Columns page (step 5): which SPO Appendix-1 master's-module column's
  // course list is currently shown in the middle pane. Not persisted — the
  // page always opens on the first configured column.
  var [selectedColumn,setSelectedColumn]=useState("");
  var [ambitions,setAmbitions]=useState(_g("ambitions",""));
  var [ambitionCode,setAmbitionCode]=useState(_g("ambitionCode",""));
  var [ambitionDetail,setAmbitionDetail]=useState(_g("ambitionDetail",""));
  // Off-list career ambition, looked up via /api/professions-lookup (see
  // api/professions-lookup.js) — shaped like a PROFESSIONS entry so the rest
  // of the ambition pipeline (_selProf, _ambitionsBlock) treats it identically.
  var [customProfession,setCustomProfession]=useState(_g("customProfession",null));
  var [customAmbitionOpen,setCustomAmbitionOpen]=useState(false);
  var [customAmbitionText,setCustomAmbitionText]=useState("");
  var [customAmbitionLoading,setCustomAmbitionLoading]=useState(false);
  var [customAmbitionError,setCustomAmbitionError]=useState("");
  // Built-in (src/data/professions.js) rows fetched from the professions DB
  // table by code, same shape/provenance as a custom lookup (skillsMeta,
  // sourceUrls, source) — see api/professions-lookup.js's shapeRow and
  // scripts/backfill-professions-agent.mjs, which runs the same agent that
  // handles off-list ambitions against every seeded built-in profession so
  // "About You" shows one consistent source instead of hardcoded skills.
  // Keyed by code; a code without a DB row yet (fresh/unbackfilled tenant)
  // just falls back to the static PROFESSIONS entry below.
  var [dbProfCache,setDbProfCache]=useState({});
  function findProfession(code){
    if(customProfession&&customProfession.code===code)return customProfession;
    if(dbProfCache[code])return dbProfCache[code];
    return tenantProfessions().find(function(p){return p.code===code;});
  }
  // Rehydration fix: customProfession only ever lived in localStorage, but
  // ambitionCode is server-synced (usePlanSync.js). On a fresh device the
  // code survives but the profession card/skills vanished. Re-fetch it from
  // the (AI-free, cache-only) GET endpoint whenever a code is selected that
  // resolves to neither the seed list nor the already-loaded custom one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-fetch keyed on ambitionCode only — customProfession is read but deliberately excluded, since this effect is what sets it (including it would re-trigger the effect on its own write)
  useEffect(function(){
    if(!ambitionCode)return;
    if(tenantProfessions().some(function(p){return p.code===ambitionCode;}))return;
    if(customProfession&&customProfession.code===ambitionCode)return;
    if(isPublicVisitor())return; // sign-in only endpoint
    api.getProfessionByCode(getActiveTenantSlug(),ambitionCode).then(function(prof){
      if(prof)setCustomProfession(prof);
    }).catch(function(){/* no-op — card just stays hidden, same as before this fix */});
  },[ambitionCode]);
  // Same fetch, but for a built-in code — pulls the agent-verified DB row
  // (see comment on dbProfCache above) instead of using the static object.
  // biome-ignore lint/correctness/useExhaustiveDependencies: dbProfCache is read but deliberately excluded, since this effect is what writes it
  useEffect(function(){
    if(!ambitionCode)return;
    if(!tenantProfessions().some(function(p){return p.code===ambitionCode;}))return;
    if(dbProfCache[ambitionCode])return;
    if(isPublicVisitor())return; // sign-in only endpoint; the static entry is used
    api.getProfessionByCode(getActiveTenantSlug(),ambitionCode).then(function(prof){
      if(prof)setDbProfCache(function(prev){return Object.assign({},prev,{[ambitionCode]:prof});});
    }).catch(function(){/* no-op — falls back to the static PROFESSIONS entry */});
  },[ambitionCode]);
  // Preselected career target (W7): the track — and, where it genuinely narrows
  // the role, the profile — that the student already chose implies a typical
  // destination, so seed it instead of making them decide from cold. The map is
  // explicit in src/data/professions.js; there was no track->profession
  // relationship anywhere in the codebase to derive one from. Tenants whose
  // track codes are not in that map (TUM pillars) get no preselection.
  // Stamped once per track+profile BEFORE the already-chosen check, so clearing
  // the preselected card stays cleared instead of being re-seeded next render.
  var ambitionDefaultRef=useRef("");
  useEffect(function(){
    if(step!==2)return;
    var key=(track||"")+"|"+(profile||"");
    if(ambitionDefaultRef.current===key)return;
    ambitionDefaultRef.current=key;
    if(ambitionCode)return;
    var defCode=defaultProfessionFor(track,profile);
    var def=tenantProfessions().find(function(x){return x.code===defCode;});
    if(!def)return;
    setAmbitionCode(def.code);
    setAmbitions(def.name);
  },[step,track,profile,ambitionCode]);
  var [profInfoOpen,setProfInfoOpen]=useState(false);
  var profInfoRef=useRef(null);
  useEffect(function(){
    if(!profInfoOpen)return;
    function onOutsideTouch(e){if(profInfoRef.current&&!profInfoRef.current.contains(e.target))setProfInfoOpen(false);}
    document.addEventListener("touchstart",onOutsideTouch);
    return function(){document.removeEventListener("touchstart",onOutsideTouch);};
  },[profInfoOpen]);
  var [skills,setSkills]=useState(_g("skills",""));
  // Has the student already been through "About You" (either button — filled it
  // in, or "Skip AI suggestions")? Persisted, because the step-0 CTA uses it to
  // resume a returning student past the steps they already finished. `step`
  // itself cannot answer this: it is saved on every render, so by the time the
  // student is looking at the landing page the stored step is 0 again.
  var [aboutDone,setAboutDone]=useState(function(){return _g("aboutDone",false)===true;});
  // The "About You" answers, assembled for Browse's Level-0 preference ranking
  // (GitHub issue #124 W7). Until now this text was read once by the AI
  // suggestion call and then thrown away; Browse never saw it.
  // ONE newline-separated string, because src/lib/browse/preference.js
  // tokenizes each line separately — the shared lexicon's phrase->acronym step
  // reads a window of adjacent tokens, and a phrase must not be allowed to
  // form across two unrelated fields. Order matters too: what the student typed
  // comes before the role skills we derived for them, so the term cap in that
  // module truncates the derived tail first.
  // A plain expression rather than a useMemo on purpose — the value is a
  // STRING, so React.memo on BrowseElectives compares it by value and a fresh
  // identity every render costs nothing.
  var preferenceText=[ambitions,ambitionDetail,skills].concat(findProfession(ambitionCode)?.skills||[]).filter(function(s){return typeof s==="string"&&s.trim();}).join("\n");
  var [planA,setPlanA]=useState(_g("planA",[]));
  var planARef=useRef(planA);
  var [planB,setPlanB]=useState(_g("planB",null));
  var [activePlan,setActivePlan]=useState(_g("activePlan","A"));
  // Multi-semester plan structure (docs/archive/multi-semester-structure-plan.md
  // §2): plan-level, covers both Plan A and Plan B. periodCount is the RAW
  // stored value — always run it through sanitizePeriodCount(rules) before
  // using it as an array length. structureMode is null until the student
  // picks one in StructurePicker — or, when the picker can never show because
  // the plan already has student-placed courses, a one-shot effect below
  // silently defaults it to "fullTime" so the first remote save isn't gated
  // forever (usePlanSync's shouldGateCreation). splitCourseCodes is the
  // thesis-split opt-in list (workload-display only, see effectiveSpan).
  var [periodCount,setPeriodCount]=useState(_g("periodCount",4));
  var [structureMode,setStructureMode]=useState(_g("structureMode",null));
  var [splitCourseCodes,setSplitCourseCodes]=useState(_g("splitCourseCodes",[]));
  var [restructureOpen,setRestructureOpen]=useState(false);
  var [configureOpen,setConfigureOpen]=useState(false);
  // Unified Plan-B overlay tab: "build" (PlanBSetup / edit Plan B) or
  // "compare" (embedded ComparePlans). Replaces the old separate
  // configureOpen/compareOpen overlays — see docs plan "Planner upper-half
  // redesign + Plan B / Compare unification".
  var [planBTab,setPlanBTab]=useState("build");
  var configureCloseRef=useRef(null);
  useEffect(function(){if(configureOpen)configureCloseRef.current?.focus();},[configureOpen]);
  var [trackB,setTrackB]=useState(_g("trackB",null));
  var [profileB,setProfileB]=useState(_g("profileB",null));
  var [choosingPlan,setChoosingPlan]=useState(null);
  var [toast,setToast]=useState("");
  useEffect(function(){
    if(!toast)return;
    var t=setTimeout(function(){setToast("");},6000);
    return function(){clearTimeout(t);};
  },[toast]);
  // Neutral "Removed {name} · Undo" toast (docs/qa/2026-10-22-student-friction-audit.md
  // finding 7): a manual remove is one click with no confirm, and the red
  // error toast above is the wrong register for a successful action.
  // {text, undo} | null; `undo` restores the exact pre-removal plan array.
  var [undoToast,setUndoToast]=useState(null);
  useEffect(function(){
    if(!undoToast)return;
    var t=setTimeout(function(){setUndoToast(null);},6000);
    return function(){clearTimeout(t);};
  },[undoToast]);
  // `restore` re-inserts that one entry (usePlanEdits.js), so an add or move
  // made inside the 6 s window survives the undo.
  var onCourseRemoved=useCallback(function(entry,restore){
    setUndoToast({text:t("Removed {name}",{name:localizeEntity(entry.course,["name"]).name||entry.course.code}),undo:function(){restore();setUndoToast(null);}});
  },[]);
  var [browse,setBrowse]=useState(false);
  // revealBrowse: the empty-semester "+ Browse electives" buttons. On TUM
  // Browse is usually already open, so setBrowse(true) alone changes nothing
  // and the scroll effect below never re-ran — 35 dead clicks in the pilot.
  // The tick is what makes a repeat click scroll again.
  var [browseRevealTick,setBrowseRevealTick]=useState(0);
  var revealBrowse=useCallback(function(){
    setBrowse(true);
    setBrowseRevealTick(function(n){return n+1;});
  },[]);
  var lastRevealTickRef=useRef(0);
  var [filterProfile,setFilterProfile]=useState(_g("filterProfile",true));
  // hideProfileFilter (TU Delft, 2026-09-18): Browse must never filter by
  // profile when the toggle is gone, or a persisted `true` would hide courses
  // invisibly. Derived here, not written back — the raw state still round-trips
  // through saveStored/usePlanSync, so re-enabling the toggle restores the
  // student's old choice.
  var browseFilterProfile=_hideProfileFilter?false:filterProfile;
  // browseDefaultOpen: set once the server hydration effect below has settled
  // (or was never going to run), so the "plan has no electives" check cannot
  // read the pre-hydration local plan and open Browse for a student whose
  // saved plan has electives.
  var [planHydrated,setPlanHydrated]=useState(false);
  // Bumped to re-run the sign-in hydration (see onStaleClient below).
  var [rehydrateTick,setRehydrateTick]=useState(0);
  var browseAutoOpenedRef=useRef(false);
  var resumeJumpedRef=useRef(false);
  // Planner-arrival glide (docs/plans/2026-09-18-browse-arrival-scroll.md):
  // "auto" marks a Browse open the app did by itself, so the scroll effect
  // below can hold on the plan first and glide down slowly; every click path
  // leaves it "click" and keeps the fast native scroll.
  var browseOpenSourceRef=useRef("click");
  var plannerArrivedAtRef=useRef(0);
  var [yv,setYv]=useState(_g("yv",1));
  var [yvB,setYvB]=useState(1); // Configure overlay Plan B year tab (TUM only) — not persisted, resets on close.
  var [rulesOpen,setRulesOpen]=useState(false);
  // Student guide (TUM and TU Delft — StudentGuide carries a section set for
  // each). Replaces rulesOpen's modal on those tenants; anyone else still gets
  // RulesModal. Permanently reachable from the "?" button in every header
  // (GuideButton: chrome bar, About You, module columns, planner toolbar) plus
  // the landing text link, and auto-opened once on first arrival at the
  // planner (the effect below).
  var [guideOpen,setGuideOpen]=useState(false);
  // W6 part 3 (2026-09-22): the one-time hint that replaced the guide's
  // self-opening modal on guideAutoOpen tenants. See components/GuideCoachMark.jsx.
  var [coachMarkOpen,setCoachMarkOpen]=useState(false);
  // Deliberately does NOT mark the guide seen — StudentGuide does that on mount,
  // so an open request that never reaches the screen (catalogue still loading,
  // catalogue failed, no track selected) does not burn the one-time auto-open.
  var openGuide=useCallback(function(from){setGuideOpen(true);trackEvent("guide_opened",{from:from});},[]);
  // Which tenants have a written guide. Recomputed every render rather than
  // hoisted to module scope: _isTUM/_isTUDelft are live bindings that
  // hydrateTenantConfig reassigns, and a frozen copy would show the "?" button
  // to the wrong tenant. Keep this list in step with sectionsForTenant() in
  // components/StudentGuide.jsx — a tenant gated in here with no section set
  // would open the TU Delft copy under its own name.
  var _hasGuide=_isTUM||_isTUDelft;
  // There used to be an `aiOptedOut` flag here, guarding the module-columns
  // Continue so a student who chose "Skip AI suggestions" did not get an AI
  // call anyway. It is gone because the thing it guarded is gone (#124 W8):
  // NO path now generates the elective suggestion list on its own, so there is
  // no auto-call left to opt out of. Whether the student skipped is still
  // recorded — `optedOut` on the profile_completed event — it just no longer
  // changes behaviour. (The module-columns Continue does still call
  // fetchColumnSuggestions(); that is the Columns page's own feature, not the
  // suggestion panel, and `askedAi` on that event reports it honestly.)
  var closeGuide=useCallback(function(){setGuideOpen(false);},[]);
  var [confirmRemove,setConfirmRemove]=useState(null);
  var [y2q1A,setY2q1A]=useState(_g("y2q1A","internship"));
  var [y2q1B,setY2q1B]=useState(_g("y2q1B","internship"));
  // Submissions + inbox concern (state + status/inbox effects + submit handlers)
  // lives in useSubmissions — called below, after getRulesConfig/plan state and
  // usePlanSync's _remoteId are in scope.
  var [clerkUser,setClerkUser]=useState(null);
  // ID-account boundary (docs/plans/2026-09-23-pseudonymous-pilot-accounts.md S6):
  // "join_required"/"wrong_tenant" once the server refuses this account here
  // (the pseudonymous_tenant 403), else null — always null for a TUM or TU
  // Delft student. While set, the notice replaces the planner and the syncing
  // hooks see no signed-in user, so they stop polling instead of failing.
  var [pseudoBlocked,setPseudoBlocked]=useState(null);
  var _syncUser=pseudoBlocked?null:clerkUser;
  // Declared HERE, right after clerkUser and catalogueReady (its only inputs),
  // rather than lower down beside useSubmissions: `var` hoists but does not
  // assign, so the compulsory-seeding effects below — which sit above that old
  // position — could not name `intakeOffset` in their dependency arrays without
  // capturing `undefined`. Must stay above `if(step===0)return`
  // (App.stepHookOrder.dom.test.jsx) and above useSubmissions, which reads it.
  // W6 part 2 (2026-09-22): `needsChoice` is deliberately NOT read any more.
  // It used to force the IntakePicker open, blocking and uncancellable, on the
  // first arrival at the planner. Almost every student is a September starter,
  // so the question cost everyone a forced decision to confirm the default.
  // September (offset 0) is now simply the default — which is exactly what the
  // hook already returns for an unanswered student — and the question is
  // reachable in one click from the always-visible IntakeBadge. Nothing is
  // written on first run, so a saved answer can never be overwritten by the
  // default. The hook still exposes needsChoice for any future caller.
  var {offset:intakeOffset,intake:studentIntake,intakeSetAt:studentIntakeSetAt,enabled:intakeEnabled,offsetKnown:intakeOffsetKnown,offsetSettled:intakeOffsetSettled,setIntake:setStudentIntake}=useIntake(getActiveTenantSlug(),!!_syncUser,catalogueReady);
  var [userMenuOpen,setUserMenuOpen]=useState(false);
  var [checklistSheetOpen,setChecklistSheetOpen]=useState(false);
  var [actionsMenuOpen,setActionsMenuOpen]=useState(false);
  var [validationStripOpen,setValidationStripOpen]=useState(false);
  // Which course card to scroll-into-view + outline after a click on a
  // prerequisite-conflict code (banner / sidebar checklist). Cleared after
  // the pulse animation so re-clicking the same code re-triggers it.
  var [focusCode,setFocusCode]=useState(null);
  var [aiPanelOpen,setAiPanelOpen]=useState(false);
  var [deleteConfirm,setDeleteConfirm]=useState(false);
  var [clearConfirm,setClearConfirm]=useState(false);
  var [deleteBConfirm,setDeleteBConfirm]=useState(false);
  var [plannerView,setPlannerView]=useState("plan");
  var [deleteLoading,setDeleteLoading]=useState(false);
  var [peerCourses,setPeerCourses]=useState([]); // [{courseCode, studentCount}]
  var [uniCtaOpen,setUniCtaOpen]=useState(false);
  var [uniCtaUniversity,setUniCtaUniversity]=useState("");
  var [uniCtaProgramme,setUniCtaProgramme]=useState("");
  var [uniCtaDone,setUniCtaDone]=useState(function(){return storage.get("aePlanner.uniCtaDone")==="1";});

  useEffect(function(){planARef.current=planA;},[planA]);

  // ── Funnel analytics ──────────────────────────────────────────────────────
  // page_view once per mount; planner_opened once when the planner (step 3) is
  // first reached. _plannerSeen guards against re-firing on later step changes
  // (e.g. navigating back to setup and returning).
  // render_ms (W4): navigation start -> this effect, i.e. the first React
  // commit. Time-to-first-usable-screen, not the cost of a render pass — see
  // lib/timing.js. Null on an engine without performance.now().
  useEffect(function(){trackEvent("page_view",{render_ms:msSincePageLoad()});},[]);// eslint-disable-line react-hooks/exhaustive-deps
  var _plannerSeen=useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: one-shot funnel event gated on step reaching 3 and the _plannerSeen ref; track/profile are read only for the event payload and must not re-trigger this on later changes
  useEffect(function(){
    if(step===3&&!_plannerSeen.current){
      _plannerSeen.current=true;
      trackEvent("planner_opened",{track:track,profile:profile});
      // "First value moment" signal — the student has reached the planner.
      // NOTHING LISTENS FOR THIS as of 2026-09-10: CookieBanner used to, and now
      // opens on mount instead (consent is asked as soon as a student is signed
      // in). Kept because it is free and is the only broadcast of this moment,
      // but do not assume the consent prompt is driven from here. knip does not
      // track window events, so nothing would flag a wrong assumption.
      try{window.dispatchEvent(new CustomEvent("aePlanner:activated"));}catch(_){}
    }
  },[step]);

  // localStorage persistence effect (reads AI-suggestion state from usePlanAI)
  // is declared after the usePlanAI() call below so the AI values are in scope.

  // On mount: clear stale mid-generation Plan B state (empty planB with trackB set means
  // the tab was closed while AI was generating — return user to setup modal instead of stuck empty view).
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only by design — cleans up mid-generation Plan B state left over from a previous session
  useEffect(function(){
    if(planB&&planB.length===0&&trackB!==null){setPlanB(null);setTrackB(null);setProfileB(null);}
  },[]);

  // On mount: if we land directly on a non-zero step (external deep link,
  // e.g. shared URL landing on step=3), the deep-linked URL is the ONLY
  // history entry — browser Back would exit the site instead of walking back
  // through the wizard. Seed a step=0 entry beneath it so Back returns to the
  // wizard start first.
  //
  // Marker lives in history.state (not a sessionStorage sentinel) because the
  // question is per-entry, not per-tab: a sessionStorage flag set by an
  // earlier visit in this tab (even a plain step=0 landing) would wrongly
  // suppress seeding for a LATER, unrelated deep link opened in the same tab
  // (e.g. leave to another site, come back via a different step=3 link) —
  // that later entry never gets a step=0 beneath it and Back exits straight
  // to the referrer. history.state is tied to the current history entry
  // itself: fresh navigations (deep link, typed URL) always start with a
  // null state, while entries WE push/replace below carry `aeSeeded`, so a
  // reload of an already-seeded chain correctly no-ops.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only by design — seeds one history entry beneath a deep-linked step; navStep is unstable (fresh identity every render, see useUrlParam.js) so it must never be a dependency
  useEffect(function(){
    var marked,target;
    try{
      marked=window.history.state?.usr?.aeSeeded;
      if(!marked&&step>0){
        target=step;
        navStep(0,{replace:true,state:{aeSeeded:true}});
        navStep(target,{state:{aeSeeded:true}});
      }
    }catch(_e){}
  },[]);// eslint-disable-line react-hooks/exhaustive-deps

  // Self-healing for TUM: track should always be silently auto-assigned by
  // the step-0 CTA (no student-facing picker, see App.jsx step0 render), but
  // a session saved from before that logic existed (stale localStorage, or a
  // deep link landing straight on step 2/3) can resume with track="" and hit
  // the "No track or profile selected" guard below. Backfill it here instead
  // of showing that error to a TUM student who never had a picker to use.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `n` is read inside the callback but CANNOT be a dependency — it is declared further down the component body, so naming it here captures the hoisted `undefined`. The callback runs after the body has, so the read is sound; the only consequence is that the seed does not re-run when the period count changes, which is the behaviour it already had.
  useEffect(function(){
    var t;
    if(_isTUM&&step>=2&&!track&&Object.keys(TRACKS).length>0){
      t=Object.keys(TRACKS)[0];
      setTrack(t);
      setPlanA(function(prev){return (prev&&prev.length>0)?prev:mkPlan(t,null,n,intakeOffset);});
    }
    // `n` is read but cannot be a dependency: it is declared further down, so
    // naming it here captures the hoisted `undefined`. Reading it inside the
    // callback is sound — the effect runs after the whole body has.
  },[step,track,setTrack,intakeOffset]);

  // One-shot deep-link validation once the per-tenant catalogue is ready: a
  // URL-provided track/profile was accepted provisionally by sanitizeTrack/
  // sanitizeProfile (see above) because the real whitelist wasn't known yet.
  // Now clamp anything that doesn't actually exist for this tenant — compute
  // the validated track FIRST so an invalid track short-circuits profile
  // validation in the same tick instead of validating profile against a
  // stale/about-to-be-cleared track.
  // biome-ignore lint/correctness/useExhaustiveDependencies: one-shot validation gated on catalogueReady only, by design
  useEffect(function(){
    if(!catalogueReady)return;
    var vt=sanitizeTrack(track);
    var vp=vt?sanitizeProfile(profile):"";
    if(vt!==track)setTrack(vt);
    if(vp!==profile)setProfile(vp);
  },[catalogueReady]);

  // One-shot remap of stale plan-entry course objects onto the freshly
  // localized catalogue `C` (e.g. after a locale toggle reload) — see
  // docs/archive/bilingual-de-details-fix-plan.md Gap 1.
  useEffect(function(){
    if(!catalogueReady)return;
    var m=buildCourseByCode(C);
    setPlanA(function(prev){return remapPlanCourses(prev,m);});
    setPlanB(function(prev){return remapPlanCourses(prev,m);});
  },[catalogueReady]);

  // Backfill any TUM compulsory course (e.g. THESIS) missing from planA once
  // the real TUM catalogue is loaded. Guards two gaps the seed effects above
  // don't cover: (1) the step-0 CTA / self-heal seed can run before
  // catalogueReady, when module-level C/TRACKS still hold the TU Delft static
  // fallback, so mkPlan seeds no TUM compulsories; (2) a persisted
  // (localStorage) plan predating a catalogue change never gets reconciled —
  // TUM has no profile-continue step to do it like TU Delft's does. Idempotent:
  // only appends courses not already present, never disturbs existing entries.
  // biome-ignore lint/correctness/useExhaustiveDependencies: gated on catalogueReady/_isTUM/track only, by design
  useEffect(function(){
    if(!catalogueReady||!_isTUM||!track)return;
    setPlanA(function(prev){
      var have=new Set((prev||[]).map(function(p){return p.course.code;}));
      var missing=getComp(track,null).filter(function(c){return !have.has(c.code);});
      if(missing.length===0)return prev;
      // Explicit arrow, NOT `.map(mkCompulsoryEntry)`: map would pass the
      // index as `periodCount` and the array as `offset`.
      return [...(prev||[]),...missing.map(function(c){return mkCompulsoryEntry(c,n,intakeOffset);})];
    });
  },[catalogueReady,_isTUM,track,intakeOffset]);


  // Multi-semester plan structure (docs/archive/multi-semester-structure-plan.md).
  // Declared ABOVE usePlanSync so the sync hook can gate the first remote
  // create on the picker actually being pending (showStructurePicker below).
  // planStructureConfig is null whenever the tenant carries no
  // rulesConfig.planStructure block at all — the "empty config" states-table
  // row: every derived value below then collapses to today's fixed 4-semester
  // behavior even if featureFlags.multiSemester were mistakenly on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: catalogueReady gates a read of mutable module-level tenant config (same pattern as _columnsRC below) — getPlanStructureConfig's identity is stable but its underlying data hydrates asynchronously
  var planStructureConfig=useMemo(function(){return getPlanStructureConfig();},[catalogueReady]);
  // TUM-family (docs/archive/multi-semester-structure-plan.md §8.3), or a
  // non-TUM tenant on the year layout — one that also says how many periods
  // make a year (planStructure.periodsPerYear, IDE spec S3.2). A tenant that
  // flips the flag without either still never reaches the generalized
  // grid/tabs/PDF paths.
  var multiSemesterActive=_multiSemester&&!!planStructureConfig&&usesYearTabs();
  // n: the plan's actual period count. Stays the literal 4 whenever the
  // feature isn't active for this tenant — the single choke point every
  // n-aware call site below reduces through for the flag-off regression
  // contract.
  var n=multiSemesterActive?sanitizePeriodCount(periodCount,planStructureConfig):4;
  // Flag-gated split list: splitCourseCodes/spanOverride state persists
  // unconditionally (localStorage + plan state), but with the feature off the
  // grid renders raw course.span — so EVERY validation/EC/AI consumer must
  // read this effective list (empty when off; withSpanOverrides' strict mode
  // then strips any persisted stale spanOverride) or validation diverges
  // visibly from the render after a flag flip-off. Raw splitCourseCodes stays
  // only for persistence (usePlanSync/saveStored) and the toggle UI.
  var effectiveSplitCodes=multiSemesterActive?splitCourseCodes:NO_SPLIT_CODES;
  // TUM's own year cadence (2 semesters/year), unless the tenant is on the
  // year layout, which names its own (IDE: 4 quarters/year).
  var periodsPerYear=(isYearLayout()&&planStructureConfig?.periodsPerYear)||2;
  var totalYears=multiSemesterActive?Math.ceil(n/periodsPerYear):2;
  // "Empty plan" for the structure-picker first-run rule: no course the
  // student placed themselves — compulsory courses are auto-seeded by
  // mkPlan()/mkCompulsoryEntry() before the student ever sees the planner, so
  // they don't count as "placed". Covers both plan variants per the plan's
  // atomic-restructure contract.
  var planIsEmptyForStructure=(planA||[]).every(function(p){return p.compulsory;})&&(!planB||planB.every(function(p){return p.compulsory;}));
  // A single-mode tenant (IDE) has nothing to choose, so the picker never
  // shows — and never gates the first save through structureChoicePending.
  var singleStructureMode=!!planStructureConfig&&planStructureConfig.modes.length===1;
  var showStructurePicker=multiSemesterActive&&!!track&&!structureMode&&planIsEmptyForStructure&&!singleStructureMode;
  // Silent structure default for the picker's blind spot: a flag-on student
  // whose plan is already populated (guest plan predating the flag, or a
  // rollback-and-back-on) never sees StructurePicker — the only structureMode
  // setter — so without this their structureMode stays null forever, hiding
  // the "Change structure" button and (before shouldGateCreation moved to the
  // pending-flag) deadlocking the first remote create. One-shot per gap:
  // stamps the fullTime default so the synced state carries an explicit mode.
  // A single-mode tenant is stamped even on an all-compulsory plan: there is
  // no picker to wait for.
  useEffect(function(){
    if(!multiSemesterActive||!track||structureMode||(planIsEmptyForStructure&&!singleStructureMode))return;
    setStructureMode("fullTime");
  },[multiSemesterActive,track,structureMode,planIsEmptyForStructure,singleStructureMode]);
  // Surfaces a debounced-save rejection (definitive 4xx from api/plans.js —
  // e.g. a stale tab posting placements past the server's periodCount) via
  // the existing toast idiom instead of a console-only error. useCallback:
  // it sits in usePlanSync's debounce-effect dep array, so a fresh identity
  // every render would re-arm the 700ms timer on every unrelated re-render.
  var onSyncRejected=useCallback(function(err){
    var reason=(err?.message)||"";
    setToast(reason?t("Could not save your plan: {reason}",{reason:reason}):t("Could not save your plan."));
  },[]);
  // The server refused an id-less, empty save that would have wiped this
  // user's existing plan (api/plans.js 409 stale_client). Re-run the sign-in
  // hydration: with no local courses it loads that server plan and adopts its
  // id. planHydrated drops back to false meanwhile, which holds any create.
  var onStaleClient=useCallback(function(){
    setPlanHydrated(false);
    setRehydrateTick(function(n){return n+1;});
  },[]);

  // Server sync — debounced writes to /api/plans, extracted to usePlanSync hook.
  // _remoteId: ref holding the server plan ID.
  // hasRemoteId/setHasRemoteId: reactive state used to show/hide the Share button.
  var {_remoteId, hasRemoteId, setHasRemoteId, commitPlanChange, resetSync, syncState, markServerStateAdopted, hasUnsavedLocalWork, forgetPersisted} = usePlanSync({
    planA, planB, activePlan, track, profile, ambitionCode, ambitionDetail, ambitions, skills, yv, filterProfile, clerkUser:_syncUser,
    // Multi-semester structure state, serialized into the plan's `state`
    // jsonb by usePlanSync (raw values — the server re-sanitizes against the
    // tenant's own config on every write). structureChoicePending gates the
    // FIRST remote create on the picker actually being on screen; onSyncRejected
    // surfaces a definitive server 400 on the debounced save to the student.
    periodCount, structureMode, splitCourseCodes,
    structureChoicePending: showStructurePicker,
    // No first create until sign-in hydration has adopted (or ruled out) the
    // plan this user already has — otherwise every new session minted a row.
    planHydrated,
    onSyncRejected,
    onStaleClient,
  });

  useEffect(function(){
    function onKey(e){if(e.key==="Escape"){if(actionsMenuOpen)setActionsMenuOpen(false);else if(choosingPlan)setChoosingPlan(null);else if(guideOpen)closeGuide();else if(configureOpen)setConfigureOpen(false);else if(restructureOpen)setRestructureOpen(false);else if(confirmRemove)setConfirmRemove(null);else if(rulesOpen)setRulesOpen(false);else if(clearConfirm)setClearConfirm(false);else if(deleteConfirm)setDeleteConfirm(false);else if(deleteBConfirm)setDeleteBConfirm(false);}}
    window.addEventListener("keydown",onKey);
    return function(){window.removeEventListener("keydown",onKey);};
  },[actionsMenuOpen,choosingPlan,guideOpen,closeGuide,configureOpen,restructureOpen,confirmRemove,rulesOpen,clearConfirm,deleteConfirm,deleteBConfirm]);

  // W6 part 3 (2026-09-22): this effect used to call
  // openGuide("auto_first_planner") — the whole StudentGuide modal, thrown open
  // on first arrival at the planner. Same conditions, different outcome: it now
  // raises the coach mark under the "?" button, which blocks nothing.
  // _guideAutoOpen is untouched on purpose (the tenants row is shared with live
  // TUM, so flipping it would change production immediately); only what the
  // flag does has changed.
  //
  // Step 3 (not the landing page) because that is where the grid, the pills and
  // the requirements panel first exist to be pointed at. Suppressed in ?demo=1
  // pitch mode, where an unprompted hint would land in the middle of a live
  // walkthrough.
  //
  // Two "already knows" checks, both required: hasSeenGuide() covers a student
  // who opened the guide by ANY route (StudentGuide marks it seen on mount), and
  // hasSeenGuideCoachMark() covers one who dismissed the hint without opening it.
  //
  // catalogueReady gates this: _guideAutoOpen is a live binding hydrated by
  // useCatalogue AFTER /api/tenants resolves, and it defaults to true, so a
  // returning student whose persisted step is already 3 would otherwise get
  // the hint on the mount flush, before the tenant's flag lands.
  useEffect(function(){
    if(!catalogueReady)return;
    if(!_hasGuide||_isDemo||!_guideAutoOpen)return;
    if(step!==3)return;
    if(hasSeenGuide()||hasSeenGuideCoachMark())return;
    setCoachMarkOpen(true);
  },[step,_hasGuide,catalogueReady]);

  // Opening the guide by any route retires the hint for good — it exists only
  // to say where the guide is, and that question is now answered.
  useEffect(function(){
    if(!guideOpen||!coachMarkOpen)return;
    markGuideCoachMarkSeen();
    setCoachMarkOpen(false);
  },[guideOpen,coachMarkOpen]);

  // When the browse panel opens in the main planner (not the Compare overlay),
  // scroll it into view — it renders below the grid + AI panel, so clicking
  // "Browse Electives" otherwise gives no visible feedback.
  // Arriving at the planner: start at the top of the plan. Nothing else resets
  // scroll between steps, so the planner otherwise mounted wherever the About
  // You form's Continue button had left the window — and with browseDefaultOpen
  // the student saw Browse before ever seeing the plan.
  useEffect(function(){
    if(step!==3)return;
    plannerArrivedAtRef.current=(typeof performance!=="undefined"?performance.now():Date.now());
    window.scrollTo({top:0,behavior:"auto"});
  },[step]);

  useEffect(function(){
    var el,timer,cancelGlide,measure,reduce,now,hold;
    var manualReveal=browseRevealTick!==lastRevealTickRef.current;
    lastRevealTickRef.current=browseRevealTick;
    // Plan B's overlay is its own scroll container, so window.scrollTo below
    // would move the page behind it.
    if(browse&&configureOpen&&manualReveal){
      el=document.getElementById("browse-panel-b");
      if(!el)return;
      timer=setTimeout(function(){
        reduce=window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches===true;
        el.scrollIntoView({block:"start",behavior:reduce?"auto":"smooth"});
        focusBrowseSearch(el);
      },60);
      return function(){clearTimeout(timer);};
    }
    if(browse&&!configureOpen){
      el=document.getElementById("browse-panel");
      if(!el)return;
      // scrollIntoView({block:"start"}) parks the panel under the sticky
      // header, hiding its search field and filter row — and the header is
      // 99-140px tall depending on how many toolbar buttons the signed-in
      // state renders, so it has to be measured rather than assumed.
      //
      // QuarterEcStrip sticks under the SAME header, so it reads the same
      // measurement through --planner-header-h rather than carrying a literal
      // of its own: 76px looks right on a signed-out TU Delft screen and parks
      // the strip underneath the header on signed-in TUM. One measurement, two
      // consumers — deliberately not a second effect.
      measure=function(){
        var hdr=document.querySelector(".plan-header");
        var h=hdr?hdr.getBoundingClientRect().height:0;
        if(h>0)document.documentElement.style.setProperty("--planner-header-h",h+"px");
        return el.getBoundingClientRect().top+window.scrollY-(h+8);
      };
      // Once up front: the auto-open path holds for BROWSE_ARRIVAL_HOLD_MS
      // before it calls measure, and the strip is on screen for all of it.
      measure();
      // A click during the arrival hold must not wait out the hold.
      if(manualReveal)browseOpenSourceRef.current="click";
      if(browseOpenSourceRef.current==="auto"){
        browseOpenSourceRef.current="click";
        // Hold on the plan, then glide. The hold counts from planner arrival,
        // not from the auto-open: server plan hydration already delays the
        // open by a variable amount, and a fixed total keeps the feel steady.
        // Reduced motion: animateScrollTo jumps, and there is no hold.
        reduce=window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches===true;
        now=(typeof performance!=="undefined"?performance.now():Date.now());
        hold=reduce?0:Math.max(0,BROWSE_ARRIVAL_HOLD_MS-(now-plannerArrivedAtRef.current));
        timer=setTimeout(function(){
          cancelGlide=animateScrollTo(measure,{duration:BROWSE_ARRIVAL_GLIDE_MS});
        },hold);
      }else{
        timer=setTimeout(function(){
          reduce=window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches===true;
          window.scrollTo({top:measure(),behavior:reduce?"auto":"smooth"});
          if(manualReveal)focusBrowseSearch(el);
        },60);
      }
    }
    return function(){
      if(timer)clearTimeout(timer);
      if(cancelGlide)cancelGlide();
    };
  },[browse,configureOpen,browseRevealTick]);

  useClickOutside(userMenuOpen,setUserMenuOpen);
  useClickOutside(actionsMenuOpen,setActionsMenuOpen);

  // Detect Clerk signed-in user (non-blocking — Clerk loads async).
  // Polls for ~30s then gives up so we don't burn CPU if Clerk isn't configured.
  useEffect(function(){
    var attempts=0;
    var t=setInterval(function(){
      var cu;
      attempts++;
      // Public demo: local-only, so no account, no sync, no identify; the local plan is the settled plan.
      if(isPublicVisitor()){setPlanHydrated(true);clearInterval(t);return;}
      if(window.Clerk?.user){
        cu=window.Clerk.user;
        setClerkUser(cu);
        clearInterval(t);
        // Identify this user in PostHog (consent-gated inside phIdentify).
        try{
          phIdentify(
            cu.id,
            // NO email, NO name. The consent dialog tells the student we do not
            // send identifying data, and this is the call site that would make
            // that a lie — it shipped both until 2026-09-10, harmless only
            // because nobody had ever consented so nothing was ever sent.
            // cu.id is Clerk's opaque id: pseudonymous, and enough to join one
            // person's sessions. Anyone who needs the mapping back to a human
            // has it in our own database; the analytics processor does not.
            // src/lib/posthog.js's sanitize_properties is the backstop, not the
            // fix — do not rely on it and re-add fields here.
            {
              tenant: getActiveTenantSlug(),
              signup_at: cu.createdAt||null,
            }
          );
          trackEvent("auth_sign_in",{tenant:getActiveTenantSlug()});
        }catch(_){}
      }else{
        // Signed-out student (Clerk loaded, no user) or Clerk never came up:
        // nothing will hydrate, so the local plan is the settled plan
        // (browseDefaultOpen). Polling continues so a later sign-in is seen.
        if(window.Clerk?.loaded||attempts>60)setPlanHydrated(true);
        if(attempts>60)clearInterval(t);
      }
    },500);
    return function(){clearInterval(t);};
  },[]);

// Phase 2 hydration: load the user's most recent plan from the server
  // the moment they sign in. Only runs when backend is enabled AND clerkUser
  // transitions from null → a user object. Uses the local C[] catalogue to
  // reconstruct full course objects from the stored course codes.
  //
  // Strategy:
  //   - User has NO local plan (no track set): always hydrate from server.
  //   - User has a local plan already: only record the remote ID so the share
  //     button works; don't overwrite their in-progress local work.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fires once per sign-in transition (null -> user) by design, plus once per rehydrateTick bump (onStaleClient); track/_remoteId/setTrack/setProfile/setHasRemoteId are read but deliberately excluded so this doesn't re-run when they change, and navStep is unstable (fresh identity every render, see useUrlParam.js) so it must never be a dependency
  useEffect(function(){
    if(!api.backendEnabled){setPlanHydrated(true);return;}
    if(!clerkUser)return;
    var slug=getActiveTenantSlug();
    (async function(){
      var plans,newest,_hasElectives,resp,remotePlan,remoteCourses,courseMap,hydA,hydB;
      try{
        ({plans}=await api.listPlans(slug));
        // No row on the server (never created, or "Start over" elsewhere):
        // whatever this device remembers as already saved is not, or the
        // dedupe in usePlanSync would never create the row again.
        if(!plans?.length){forgetPersisted();return;}
        // Pick the most recently updated plan.
        newest=plans.slice().sort(function(a,b){return new Date(b.updatedAt)-new Date(a.updatedAt);})[0];
        // If user already has electives in their local plan, keep local work
        // and just register the remote ID. If they only have mandatory courses
        // (just finished the wizard, signed in before adding anything), hydrate
        // from server — mkPlan() always populates mandatory courses so we can't
        // use planARef.current.length as the guard.
        _hasElectives=hasLocalElectives(planARef.current);
        // ...but only while that local work is actually unsaved. A device that
        // holds a fully-saved (possibly older) copy adopts the server plan,
        // which is either identical or newer — a laptop opened after a week of
        // planning on the phone used to keep its stale copy and overwrite the
        // phone's plan on the first edit (2026-10-22 friction audit, finding 2).
        if(track && _hasElectives && hasUnsavedLocalWork()){
          _remoteId.current=newest.id;
          setHasRemoteId(true);
          return;
        }
        // No local plan — fetch full plan + enriched courses from server.
        resp=await api.getPlan(slug,newest.id);
        remotePlan=resp.plan;
        remoteCourses=resp.courses||[];
        if(!remotePlan?.trackCode)return;
        // Build a lookup from the local catalogue (same dataset as the frontend
        // already uses) so we get full course objects with all metadata.
        courseMap=buildCourseByCode(C);
        function buildVariant(variant){
          return remoteCourses
            .filter(function(pc){return pc.variant===variant||(variant==="A"&&!pc.variant);})
            .map(function(pc){
              var course=courseMap[pc.courseCode];
              // A custom course is never in the catalogue: rebuild it from the
              // row's own columns instead of dropping it (and, 700ms later,
              // deleting it on the server with the first save — the fresh-device
              // data loss in docs/qa/2026-10-22-student-friction-audit.md).
              if(!course)return customEntryFromServerRow(pc);
              // Both fields must come from the SAME derivation, or they
              // disagree after a track change: the saved row still says
              // "elective" while isCompulsory now says true, and the two halves
              // of the AI apply-guard then contradict each other — the server
              // verifies a removal (isRemovable reads displayType) that
              // aiAddDecision refuses to make (it reads .compulsory).
              // restoredEntryFlags is also what the server's saved-plan
              // hydrator uses, so both sides restore the same displayType.
              var flags=restoredEntryFlags(course,pc.displayType,remotePlan.trackCode,remotePlan.profileCode);
              return{
                course:course,
                assignedQ:pc.assignedQ,
                displayType:flags.displayType,
                compulsory:flags.compulsory,
              };
            })
            .filter(Boolean);
        }
        hydA=buildVariant("A");
        hydB=buildVariant("B");
        // Apply hydrated state — batch all setters in one render. The sync
        // hook records that render as already persisted (it IS the server
        // plan), so opening the page no longer POSTs the plan straight back.
        markServerStateAdopted();
        setTrack(remotePlan.trackCode);
        setProfile(remotePlan.profileCode||"");
        setAmbitions(remotePlan.ambitions||"");
        setAmbitionCode(remotePlan.ambitionCode||"");
        setAmbitionDetail(remotePlan.ambitionDetail||"");
        setSkills(remotePlan.skills||"");
        setActivePlan(remotePlan.activeVariant||"A");
        setPlanA(hydA);
        if(hydB.length>0)setPlanB(hydB);
        if(remotePlan.state){
          if(remotePlan.state.yv!==undefined)setYv(remotePlan.state.yv);
          if(remotePlan.state.filterProfile!==undefined)setFilterProfile(remotePlan.state.filterProfile);
          // Multi-semester structure state — without this, a saved 8-semester
          // plan opened on a fresh device renders at the local default n=4 and
          // the debounced save posts periodCount=4 with assignedQ 5..8, which
          // api/plans.js rejects (400) on every save: permanently unsavable.
          // Same sanitize the render path applies (getPlanStructureConfig is
          // the tenant's rulesConfig.planStructure block, hydrated by now —
          // this effect only runs signed-in, well after tenant hydration).
          if(remotePlan.state.periodCount!==undefined)setPeriodCount(sanitizePeriodCount(remotePlan.state.periodCount,getPlanStructureConfig()));
          if(typeof remotePlan.state.structureMode==="string"&&remotePlan.state.structureMode)setStructureMode(remotePlan.state.structureMode);
          if(Array.isArray(remotePlan.state.splitCourseCodes))setSplitCourseCodes(remotePlan.state.splitCourseCodes.filter(function(c){return typeof c==="string";}));
        }
        setAboutDone(true); // a saved server plan is already past the wizard — Resume must not walk it through About You again
        navStep(3,{replace:true}); // skip wizard, land directly on the planner view — not a Back target
        _remoteId.current=remotePlan.id;
        setHasRemoteId(true);
      }catch(err){
        if(isPseudonymousTenantBlock(err)){setPseudoBlocked(pseudoBlockReason(clerkUser?.primaryEmailAddress?.emailAddress));return;}
        console.warn("[App] server hydration failed (localStorage kept):",err.message);
      }finally{
        // Every exit of this function — early return, success, failure — means
        // the plan is as settled as it is going to get (browseDefaultOpen).
        setPlanHydrated(true);
      }
    })();
  },[clerkUser,rehydrateTick]); // fires on null → signed-in user, and again when onStaleClient asks

  // Fetch peer stats when the user reaches the planner step so we can show
  // "popular among students like you" social proof.
  //
  // ONE request per tenant/track/profile combination, not one per visit to
  // step 3 (issue #124 W6). `step` has to stay in the dependency list — the
  // request cannot go out before the student has picked a track — but it also
  // changes every time they walk back to "About You" and forward again, and
  // without the ref below each of those round trips re-ran an identical
  // aggregate query. The ref is the request log, not a data cache: the answer
  // still lands in `peerCourses` state, and a key already in the ref means the
  // response for it is either rendered or in flight.
  //
  // Deliberately never cleared. Peer counts move on the timescale of a cohort
  // editing their plans, not of one planning session, and a student who wanted
  // fresher numbers reloads the page — which drops the ref with the component.
  var _peerStatsFetched=useRef(new Set());
  useEffect(function(){
    // Signed out (public planner) the endpoint can only 401.
    if(step!==3||!track||!api.backendEnabled||_isTUM||pseudoBlocked||isPublicVisitor())return;
    var slug=getActiveTenantSlug();
    if(!slug)return;
    var key=slug+"|"+track+"|"+(profile||"");
    if(_peerStatsFetched.current.has(key))return;
    _peerStatsFetched.current.add(key);
    api.fetchPeerStats(slug,track,profile).then(function(r){
      setPeerCourses((r?.courses)||[]);
    }).catch(function(){
      // Let a failed attempt be retried on the next visit to the planner —
      // a transient 500 must not blank the badge for the rest of the session.
      _peerStatsFetched.current.delete(key);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[step,track,profile,pseudoBlocked]);

  // code -> peer count, for BrowseCard's "Popular in your track" badge (#124
  // W6). The k>=3 anonymity floor is applied HERE as well as in
  // api/_lib/peerElectives.js: this map is the only thing Browse sees, so
  // filtering at the boundary means no component downstream can render a
  // count of one or two even if the endpoint's floor were ever relaxed.
  // Memoised on `peerCourses` alone, whose identity changes only when a fetch
  // resolves — BrowseElectives is memo'd and a fresh Map every render would
  // defeat that.
  var peerCountByCode=useMemo(function(){
    return new Map(
      peerCourses
        .filter((ps)=>ps&&typeof ps.courseCode==="string"&&Number.isFinite(ps.studentCount)&&ps.studentCount>=PEER_MIN_SAMPLE)
        .map((ps)=>[ps.courseCode,ps.studentCount])
    );
  },[peerCourses]);

  // Tenant-specific rules config — shared by the share gate, the AI coach and
  // the live plan-health strip so they all validate against the same rules.
  // Reads the DB-hydrated rules_config (Phase 3 of docs/archive/multitenant-plan.md)
  // when present, falling back to the pre-hydration static shape for the
  // brief window before /api/tenants resolves (App.jsx gates render behind
  // catalogueLoading, so in practice this fallback is never rendered).
  // expectedCompulsoryCodes is client-only (depends on live track/profile +
  // course catalogue state the server doesn't have) and is only meaningful
  // for tenants that validate against a fixed compulsory-course list rather
  // than per-category EC minimums — mirrors api/_lib/rulesConfig.js's Phase 2
  // decision: computed whenever the tenant's categoryMinimums is empty.
  var getRulesConfig=useCallback(function(){
    // Pre-hydration fallback (before /api/tenants resolves) is genuinely
    // transient — App.jsx gates all rendering behind catalogueLoading, so
    // this branch is never actually painted. It only needs to be safe
    // generic values, not tenant-accurate ones; see src/lib/rulesDefaults.js.
    var cfg = (_hydratedRulesConfig && Object.keys(_hydratedRulesConfig).length)
      ? _hydratedRulesConfig
      : GENERIC_RULES_DEFAULTS;
    // IDE spec S4.1: keep only the minimums for this student's track. A no-op
    // (same object back) for every tenant whose rules name no tracks. When it
    // scopes, it stamps trackCode, and the not_open_to_track check (S8.5) also
    // needs the borrowed-electives flag and the successor exemptions that the
    // server puts on its own copy (api/_lib/rulesConfig.js).
    var scoped=scopeRulesToTrack(cfg,track);
    if(scoped!==cfg)cfg={...scoped,borrowedElectives:_borrowedElectives,trackEquivalentCodes:trackEquivalentCodes(C,track)};
    // S4.2: checkCompulsoryCodes keeps the compulsory-code check on alongside
    // categoryMinimums. No tenant but tudelft-ide sets it.
    if(cfg.categoryMinimums&&cfg.categoryMinimums.length>0&&!cfg.checkCompulsoryCodes)return cfg;
    var _compCodes = getComp(track, profile).map(function(c){return c.code;});
    return { ...cfg, expectedCompulsoryCodes: _compCodes };
  },[track,profile]);

  // Autumn/spring intake (docs/superpowers/specs/2026-09-08-intake-autumn-spring-design.md).
  // `intakeOffset` is 0 for every autumn student and for every tenant with the
  // featureFlags.intakeChoice kill switch off, which is today's behaviour
  // everywhere. It re-anchors placement legality, the quarter picker, the
  // column labels and the AI apply-guard to a student's own first term.
  // Whether the student reopened the intake question from the planner badge.
  // Separate from needsIntakeChoice: that one is the unanswered first run and
  // cannot be dismissed, this one can.
  var [intakeChangeOpen,setIntakeChangeOpen]=useState(false);

  // Submissions + inbox concern (submit-for-review, submission status, message
  // inbox/unread counts) — state + clerkUser-keyed effects + submit handlers.
  // Dependency-injected with the plan/track/profile/rules state it reads and
  // usePlanSync's _remoteId, so App stays the single source of truth for those.
  var {
    pendingSubmission, submitModalOpen, submitLoading, submitValidation, justSubmitted, resubmitConfirmPending,
    inboxOpen, inboxMessages, unreadCount, approvedSubmissions,
    setPendingSubmission, setSubmitModalOpen, setSubmitValidation, setJustSubmitted, setResubmitConfirmPending, setInboxOpen,
    refreshInbox, doCreateSubmission, handleSubmit,
  }=useSubmissions({
    clerkUser:_syncUser, _remoteId, planA, planB, activePlan, track, profile,
    getRulesConfig, setToast,
    // Same n + effective split list the live plan-health strip validates
    // with, so the submit gate can never disagree with it (F4). `offset` is
    // part of that parity: without it the gate judges a spring student's plan
    // under autumn numbering and disagrees with the strip about which columns
    // are legal. This is why useIntake is called ABOVE this hook — `var`
    // hoists, so a call site above the declaration would read `undefined`.
    periodCount:n, splitCourseCodes:effectiveSplitCodes, offset:intakeOffset,
  });

  // AI-suggestion concern (state + /api/agent handlers) lives in
  // usePlanAI. Called here — after getRulesConfig/tenantName/plan state are all
  // in scope — so the handlers close over the current values. C/TRACKS are the
  // live module-level catalogue vars (reassigned by the tenant-fetch effect).
  var {
    colSug, colSugLoading, colSugError, aiSug, aiR, aiReasonings, aiTargetQ, aiProvenance, aiQuality, aiRemoveSug, aiMoveSug,
    loading, aiProgress, aiError, refinePrompt, aiCallsLeft, aiCourseStats, aiNotice, aiPromptVersion,
    setColSug, setAiSug, setAiR, setAiReasonings, setAiTargetQ, setAiProvenance, setAiQuality, setAiRemoveSug, setAiMoveSug, setAiError, setRefinePrompt, setAiNotice,
    resetSuggestions, askAI, fetchColumnSuggestions, reconcileAfterAccept, dismissSuggestion,
  }=usePlanAI({
    planA, planB, track, profile, trackB, profileB,
    skills, ambitions, ambitionDetail, ambitionCode,
    tenantName, C, TRACKS, getRulesConfig, findProfession,
    initialColSug:_g("colSug",{}),
    initialAiSug:_g("aiSug",[]),
    initialAiR:_g("aiR",""),
    initialAiReasonings:_g("aiReasonings",{}),
    initialAiRemoveSug:_g("aiRemoveSug",[]),
    initialAiMoveSug:_g("aiMoveSug",[]),
    initialAiTargetQ:_g("aiTargetQ",{}),
    initialAiProvenance:_g("aiProvenance",{}),
    initialAiQuality:_g("aiQuality",{}),
    initialAiPromptVersion:_g("aiPromptVersion",null),
    periodCount:n,
    splitCourseCodes:effectiveSplitCodes,
    // Client apply-guard parity: the same offset the server passes to
    // suggestionVerifier, so the two can never disagree about legality.
    offset:intakeOffset,
    // Only the stale-tab guard reads this: it must not treat useIntake's
    // fallback-to-0 (read failed, or still in flight) as a real disagreement
    // with the server, which would hard-block AI for a spring student.
    offsetKnown:intakeOffsetKnown,
  });

  // localStorage persistence (relocated below the usePlanAI() call so aiSug/aiR/
  // aiReasonings/colSug/aiRemoveSug are in scope). Behaviour identical to before.
  useEffect(function(){
    saveStored({step:step,track:track,profile:profile,aboutDone:aboutDone,ambitions:ambitions,ambitionCode:ambitionCode,ambitionDetail:ambitionDetail,customProfession:customProfession,skills:skills,planA:planA,planB:planB,activePlan:activePlan,y2q1A:y2q1A,y2q1B:y2q1B,yv:yv,filterProfile:filterProfile,trackB:trackB,profileB:profileB,aiSug:aiSug,aiR:aiR,aiReasonings:aiReasonings,aiTargetQ:aiTargetQ,aiProvenance:aiProvenance,aiQuality:aiQuality,aiPromptVersion:aiPromptVersion,colSug:colSug,aiRemoveSug:aiRemoveSug,aiMoveSug:aiMoveSug,periodCount:periodCount,structureMode:structureMode,splitCourseCodes:splitCourseCodes});
  },[step,track,profile,aboutDone,ambitions,ambitionCode,ambitionDetail,customProfession,skills,planA,planB,activePlan,y2q1A,y2q1B,yv,filterProfile,trackB,profileB,aiSug,aiR,aiReasonings,aiTargetQ,aiProvenance,aiQuality,aiPromptVersion,colSug,aiRemoveSug,aiMoveSug,periodCount,structureMode,splitCourseCodes]);

  // Export gate + post-export feedback ask. exportGate holds the validation
  // result (with .gate) while the gate modal is open; null when closed.
  var [exportGate,setExportGate]=useState(null);
  var [feedbackPromptOpen,setFeedbackPromptOpen]=useState(false);

  // The export itself, past the gate. Never call this directly from a button —
  // go through handlePrint so the gate always applies.
  var doExport=useCallback(function(meta){
    setExportGate(null);
    // `meta` is optional so ExportGateModal's onConfirmExport={doExport} call
    // site stays as it is; exportAdvisoryOnly passes {draft, findings}.
    trackEvent("plan_exported_pdf",Object.assign({track:track,profile:profile,plan_variant:activePlan},meta||{}));
    // Browsers default the "Save as PDF" filename to document.title — swap in a
    // plan-specific name for the duration of the print dialog so the exported
    // file isn't named after the app shell. Restored on "afterprint" (fires for
    // both save-as-PDF and cancel) rather than a timer, so a slow print dialog
    // can't restore the title before the file is actually written.
    var _prevTitle=document.title;
    var _slugify=function(s){return String(s||"").normalize("NFKD").replace(/[̀-ͯ]/g,"").replace(/[^a-zA-Z0-9]+/g,"-").replace(/^-+|-+$/g,"");};
    document.title=[_slugify(tenantName||"study-plan"),_slugify(track),_slugify(profile),"plan"].filter(Boolean).join("-").toLowerCase();
    var _restore=function(){
      document.title=_prevTitle;
      window.removeEventListener("afterprint",_restore);
      // Same afterprint caveat as above: the browser never tells us whether the
      // student saved the PDF or cancelled the dialog, so a cancel can trigger
      // the ask too. Acceptable because the prompt is one-shot per browser —
      // worst case is a single mistimed ask, not repeated nagging.
      if(_effectiveFeedbackUrl&&!isPublicVisitor()&&!hasAskedExportFeedback()){
        markExportFeedbackAsked();
        setFeedbackPromptOpen(true);
        trackEvent("feedback_prompt_shown",{from:"export"});
      }
    };
    window.addEventListener("afterprint",_restore);
    window.print();
  },[track,profile,activePlan,tenantName,_effectiveFeedbackUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clear plan: wipe localStorage AND delete from server so the hydration
  // effect does not restore the plan on next load.
  // biome-ignore lint/correctness/useExhaustiveDependencies: track/profile/clerkUser are the only real deps (plan_cleared payload + the server-delete gate, see comment below) — resetSync, every setter and the _remoteId ref are stable and never need to be listed, and navStep is unstable (fresh identity every render, see useUrlParam.js) so it must never be a dependency
  var handleClearPlan=useCallback(async function(){
    clearAiUndo();
    trackEvent("plan_cleared",{had_remote_id:!!_remoteId.current,track:track,profile:profile});
    // Delete from server (best-effort — swallow errors so local clear still happens).
    // ALL of this user's plans in the tenant, not just _remoteId: deleting only
    // the current one let hydration restore an older duplicate on next load.
    // Runs whenever signed in, even with no _remoteId held yet.
    // resetSync first: drops queued/debounced/retrying saves and waits out the
    // one in flight, so no save from before Start over can recreate a row
    // after the delete below.
    await resetSync();
    try{
      if(api.backendEnabled&&clerkUser){
        await api.deleteAllPlans(getActiveTenantSlug()).catch(function(){});
      }
    }catch(_e){}
    // Clear localStorage immediately.
    clearStored();
    // Reset all React state inline instead of reloading the page.
    // Reloading would re-trigger the hydration effect (listPlans) which could
    // restore the plan from the DB if the delete failed silently, sending the
    // user back to step 3. Resetting state inline avoids that race.
    setPlanA([]);
    setPlanB(null);
    setPeriodCount(4);
    setStructureMode(null);
    setSplitCourseCodes([]);
    setTrack("");
    setProfile("");
    setAmbitions("");
    setAmbitionCode("");
    setAmbitionDetail("");
    setCustomProfession(null);
    setSkills("");
    setAboutDone(false);
    setYv(1);
    setY2q1A("internship");
    setY2q1B("internship");
    setFilterProfile(true);
    setActivePlan("A");
    setPendingSubmission(null);
    setJustSubmitted(false);
    setAiSug([]);
    setAiR("");
    setAiReasonings({});
    setAiTargetQ({});
    setAiProvenance({});
    setAiQuality({});
    setColSug({});
    setAiRemoveSug([]);
    setAiMoveSug([]);
    _remoteId.current=null;
    setHasRemoteId(false);
    navStep(0,{replace:true}); // full reset — not a Back target
  },[track,profile,clerkUser]); // track/profile are read into the plan_cleared payload, clerkUser gates the server delete — all must stay fresh

  var handleDownloadData=useCallback(async function(){
    setUserMenuOpen(false);
    try{await downloadMyData();}
    catch(err){setToast(t("Could not download your data: {error}",{error:err.message}));}
  },[]);

  var handleDeleteAccount=useCallback(async function(){
    var slug;
    setDeleteLoading(true);
    try{
      await apiFetch("/api/delete-account",{method:"DELETE",getToken:getClerkToken});
      // Clear all local data.
      slug=typeof getActiveTenantSlug==="function"?getActiveTenantSlug():"";
      forgetPlannerData();
      // Sign out of Clerk, then reload.
      // An ID account signs out to its join page, device cleaned, no reload
      // (a reload racing the redirect can land back on the planner).
      if(isPseudonymousEmail(window.Clerk?.user?.primaryEmailAddress?.emailAddress)){await signOutIdAccount("/"+slug+"/join");return;}
      if(window.Clerk?.signOut){await window.Clerk.signOut();}
      window.location.reload();
    }catch(err){
      setDeleteLoading(false);
      setDeleteConfirm(false);
      setToast(t("Could not delete account: {error}",{error:err.message}));
    }
  },[]);

  // Main view always edits Plan A. Plan B is only accessible in the Configure overlay.
  var plan=planA;
  var setPlan=setPlanA;
  var y2q1=y2q1A;
  var setY2q1=setY2q1A;
  var completedCredits=NO_COMPLETED_CREDITS, completedInPlanCodes=NO_COMPLETED_CODES, completedCodes=NO_COMPLETED_CODES;
  var conflicts=useMemo(function(){return getConflicts(plan,completedCodes,n,intakeOffset);},[plan,completedCodes,n,intakeOffset]);
  // Shared by the validation strip and the stats5 conflicts tile below — both
  // used to independently re-derive this same boolean in their own closures.
  var conflictsBlocking=conflicts.length>0&&_prereqsEnforced;
  // Timetable (docs/superpowers/specs/2026-09-27-timetable-design.md §8): a
  // view of the live plan. Its clashes are warnings (context → PlanCard,
  // prop → PlanChecklist) and never feed `conflicts` or the submit gate.
  // offsetKnown: the timetable waits only while the intake read is in flight. A failed read settles at offset 0 (today's
  // behaviour), and a signed-out visitor makes no read at all, so both count as settled or the view would wait forever.
  var tt=useTimetable({enabled:_timetable,slug:getActiveTenantSlug(),planId:hasRemoteId?_remoteId.current:null,plan:plan,n:n,offset:intakeOffset,offsetKnown:intakeOffsetSettled||!_syncUser});
  var showTimetable=tt.available&&plannerView==="timetable";
  // resumeAtPlanner: a student who already has electives saved locally is past
  // the wizard, so send them to the plan rather than to whichever step they
  // happened to leave off at (a TUM session sitting on step 2 "About You" with
  // 21 courses in it is the reported case). Guards:
  //   - catalogueReady: _resumeAtPlanner is false until useCatalogue hydrates
  //     the tenant flags, same live-binding trap as _browseDefaultOpen below.
  //   - entryHadStep: a deep link, a Back/Forward walk, or a Home click all put
  //     ?step= in the URL. Those are deliberate — never override them. It comes
  //     from useUrlParam's first render because the hook's own mount effect
  //     stamps the fallback into the URL before any effect here can read it.
  //   - step>=3: already on the planner or the columns page, nothing to do.
  //   - isPastWizard: mkPlan() pre-fills compulsory courses, so plan length is
  //     not a signal; a saved elective (or aboutDone) is.
  // One-shot ref, and `step` is deliberately NOT a dependency: the decision
  // belongs to the catalogueReady transition, and re-running it on a later step
  // change would only ever hit the burnt ref. Navigating back to the wizard
  // inside the session is never fought.
  // biome-ignore lint/correctness/useExhaustiveDependencies: decided once at the catalogueReady transition — step/aboutDone are read at that moment on purpose, and navStep is unstable (fresh identity every render, see useUrlParam.js) so it must never be a dependency
  useEffect(function(){
    if(!catalogueReady||!_resumeAtPlanner)return;
    if(resumeJumpedRef.current)return;
    resumeJumpedRef.current=true;
    if(entryHadStep||step>=3)return;
    if(!isPastWizard(planARef.current,aboutDone))return;
    navStep(3,{replace:true}); // resumed, not walked to — not a Back target
  },[catalogueReady]);

  // browseDefaultOpen (TU Delft, 2026-09-18): 23 of 50 students reached the
  // planner and only 9 found Browse behind its toggle. Open it once, on the
  // first planner arrival after the plan has settled (planHydrated). One-shot
  // per mount: a student who closes it is not fought.
  //
  // browseAlwaysOpen widens that to every arrival. TU Delft only auto-opens on
  // a plan with nothing but the pre-filled compulsory courses, on the reasoning
  // that a student who already built a plan does not need to be shown where
  // courses live. TUM asked for the opposite: Browse is the main working
  // surface there (it is where the AI lives once aiInBrowse is on), so it opens
  // on arrival regardless of what the plan already holds.
  //
  // The event keeps reporting what was actually true of the plan, so the TU
  // Delft "auto_empty_plan" series stays comparable across the change.
  // catalogueReady: both flags are false until useCatalogue hydrates the tenant
  // config, and planHydrated can flip first on a signed-out cold start.
  useEffect(function(){
    if(!catalogueReady||!_browseDefaultOpen||!planHydrated||step!==3)return;
    if(browseAutoOpenedRef.current)return;
    browseAutoOpenedRef.current=true;
    var emptyPlan=!hasLocalElectives(plan);
    if(!emptyPlan&&!_browseAlwaysOpen)return;
    trackEvent("browse_opened",{from:emptyPlan?"auto_empty_plan":"auto_arrival"});
    browseOpenSourceRef.current="auto";
    setBrowse(true);
  },[catalogueReady,planHydrated,step,plan]);
  // Click-to-focus: a prerequisite-conflict code in the banner/checklist
  // switches to the year tab containing that course, then PlanCard scrolls
  // itself into view + pulses an outline (see `focused` prop below).
  var focusCourse=useCallback(function(code){
    var entry=plan.find(function(p){return p.course.code===code;});
    if(entry)setYv(yearForQuarter(usesYearTabs(),entry.assignedQ,periodsPerYear));
    setFocusCode(code);
    setTimeout(function(){setFocusCode(null);},2500);
  },[plan,periodsPerYear]);
  var prevConflictCodesRef=useRef("");
  useEffect(function(){
    var codes=conflicts.map(function(c){return c.code;}).join(",");
    if(codes&&codes!==prevConflictCodesRef.current)setValidationStripOpen(true);
    prevConflictCodesRef.current=codes;
  },[conflicts]);
  // Live plan-health — deterministic, recomputed only when the plan or rules
  // config actually change (both are replaced-by-reference, never mutated in
  // place — see setPlanA/setPlanB call sites). Drives the health strip on the
  // planner step (no AI call needed). Also avoids re-running the O(n^2)
  // validation scan inside runValidation on every unrelated render.
  // One split-normalized copy of the active plan per render (F7): the
  // multi-semester grid, the PDF export, the EC chips and liveValidation all
  // read this single wrap — never re-wrap per card/quarter. Uses
  // effectiveSplitCodes (F8), so with the flag off the strict [] wrap strips
  // any persisted stale spanOverride and validation matches the raw-span
  // flag-off render.
  var displayPlan=useMemo(function(){return withSpanOverrides(plan,effectiveSplitCodes);},[plan,effectiveSplitCodes]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: catalogueReady gates a read of mutable module-level tenant config via getRulesConfig() (same pattern as _columnsRC below) — getRulesConfig's identity is stable but its underlying data hydrates asynchronously
  var liveValidation=useMemo(function(){return runValidation(displayPlan,getRulesConfig(),completedCredits,completedCodes,n,intakeOffset);},[displayPlan,getRulesConfig,completedCredits,completedCodes,catalogueReady,n,intakeOffset]);
  // Export entry point for every "Export PDF" control (header button and both
  // ActionsMenu items). Lives here rather than beside doExport above because it
  // reads liveValidation, which is declared on the line above — a useCallback
  // dep list evaluated earlier in the render would capture undefined.
  //
  // The gate is the one that guards Submit (useSubmissions.handleSubmit), except
  // that too many credits only asks for confirmation (exportBlockingTypes).
  // On TUM there is no review queue, so the exported PDF is what reaches a
  // coordinator by email; leaving export ungated made it the one route by
  // which an invalid plan escapes the rules. A clean plan still exports in a
  // single click and never sees the modal.
  // Derived once so handlePrint, the export event and the printed DRAFT
  // banner all read the same verdict.
  var exportGateState=useMemo(function(){return getSubmissionGate(liveValidation,{blockPrereqOrdering:_prereqsEnforced,blockingTypes:exportBlockingTypes(_exportAdvisoryOnly)});},[liveValidation]);
  // Per-quarter EC that compulsory courses alone pin in place — the same
  // immovableEcInQuarter number validation.js puts on workload_overload items,
  // but computed for EVERY quarter (the finding only exists above the cap) and
  // on displayPlan, which is what the grid renders. Feeds bandFor so a quarter
  // the student cannot lighten is never painted red, and is handed to
  // useAnalyticsSession so the friction metric reads the identical map.
  var pinnedEcByQuarter=useMemo(function(){
    var out={};
    periodsOf(n).forEach(function(q){out[q]=immovableEcInQuarter(displayPlan,q);});
    return out;
  },[displayPlan,n]);
  var handlePrint=useCallback(function(){
    var gate=exportGateState;
    var findingTypes=(liveValidation.findings||[]).map(function(f){return f.type;});
    // exportAdvisoryOnly (TU Delft, 2026-09-18): export is the highest-intent
    // action and used to refuse on an incomplete plan. The findings now travel
    // on the PDF itself (DRAFT banner + Remarks) instead of a blocking modal.
    if(_exportAdvisoryOnly){
      doExport({draft:gate.status!=="ok",findings:findingTypes});
      return;
    }
    if(gate.status==="blocked"||gate.status==="acknowledge"){
      if(gate.status==="blocked")trackEvent("plan_export_blocked",{track:track,profile:profile,plan_variant:activePlan,findings:findingTypes});
      setExportGate(Object.assign({},liveValidation,{gate:gate}));
      return;
    }
    doExport();
  },[liveValidation,exportGateState,doExport,track,profile,activePlan]);
  var totECA=useMemo(function(){return periodsOf(n).reduce(function(s,q){return s+totEcQ(planA,q);},0);},[planA,n]);
  var totECB=useMemo(function(){return planB?periodsOf(n).reduce(function(s,q){return s+totEcQ(planB,q);},0):0;},[planB,n]);
  var totEC=totECA;
  // TUM: split total EC into Year 1 (Q1+Q2) and Year 2 (Q3+Q4) buckets.
  var tumY1EC=useMemo(function(){return _isTUM?[1,2].reduce(function(s,q){return s+totEcQ(plan,q);},0):totEC;},[plan,totEC]);
  var tumY2EC=useMemo(function(){return _isTUM?[3,4].reduce(function(s,q){return s+totEcQ(plan,q);},0):0;},[plan]);
  // displayPlan + n (not the raw plan / default 4): the PPD chip must count
  // split spans and periods past 4 exactly like liveValidation's ppd gate.
  var ppdEC=useMemo(function(){return ppdEcTotal(displayPlan,[],n);},[displayPlan,n]);

  // ── Analytics instrumentation: session_ended (W2) + friction (W5) ────────
  // Extracted to src/hooks/useAnalyticsSession.js. It calls seven hooks in the
  // order the inline block did and sits where the block sat, so the render-time
  // hook sequence is byte-for-byte what it was — see the React #310 note below.
  useAnalyticsSession({step:step,plan:plan,totEC:totEC,liveValidation:liveValidation,conflicts:conflicts,n:n,getRulesConfig:getRulesConfig,prereqsEnforced:_prereqsEnforced,pinnedEcByQuarter:pinnedEcByQuarter});
  // TUM's pillar is auto-assigned internally (no student choice, see step-0
  // CTA) — never surface it as if the student picked it.
  var thName=_thesisName||(track&&TRACKS[track]?"MSc Thesis - "+TRACKS[track].name:"MSc Thesis");
  var trackName=_isTUM?"":(track&&TRACKS[track]?TRACKS[track].name:"");
  var profileName=track&&profile&&TRACKS[track]?.profiles[profile]?TRACKS[track].profiles[profile]:"";
  // Only the non-empty parts: a track with no profiles (IDE) must not print
  // a dangling " · ".
  var _trackProfileLabel=_isTUM?"":[trackName,profileName].filter(Boolean).join(" · ");
  var effectiveTrackB=trackB||track;
  var effectiveProfileB=profileB||profile;
  var conflictsPlanB=useMemo(function(){return configureOpen&&planB?getConflicts(planB,completedCodes,n,intakeOffset):[];},[configureOpen,planB,completedCodes,n,intakeOffset]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: catalogueReady gates a read of mutable module-level tenant config via getRulesConfig() (same pattern as _columnsRC below) — getRulesConfig's identity is stable but its underlying data hydrates asynchronously
  var validationB=useMemo(function(){return configureOpen&&planB?runValidation(withSpanOverrides(planB,effectiveSplitCodes),getRulesConfig(),completedCredits,completedCodes,n,intakeOffset):null;},[configureOpen,planB,getRulesConfig,completedCredits,completedCodes,catalogueReady,n,intakeOffset,effectiveSplitCodes]);
  // Master-module "Columns" page (SPO Appendix-1) — config-gated, never on
  // `_isTUM`. Student picks real elective master's modules column-by-column
  // before "About You"; picks lock on the planner (BrowseElectives.jsx /
  // PlanCard.jsx gate the same _moduleColumnsPage flag).
  // Recompute once catalogue hydration completes as well as on track/profile
  // changes. getRulesConfig's identity is otherwise stable during hydration,
  // while its live `_hydratedRulesConfig` input changes underneath it; omitting
  // catalogueReady leaves this memo permanently stuck on generic defaults.
  // HOISTED above the `if(step===0)return(...)` guard further down: these are
  // hooks, and hooks must run on every render of this component, not only
  // when step!==0 — declaring them after that early return meant the
  // step===0 render called two fewer hooks than every other render, so the
  // very first transition away from the landing page in a session threw
  // React #310 ("Rendered more hooks than during the previous render"). See
  // incident notes (2026-07-24). The derived (non-hook) `_columns*` values
  // below still live at their original spot — only the hook calls moved.
  // biome-ignore lint/correctness/useExhaustiveDependencies: catalogueReady is intentional here, not extraneous — see the comment above
  var _columnsRC=useMemo(function(){return getRulesConfig();},[getRulesConfig,catalogueReady]);
  // Wrapped once and shared by _colValidation AND the per-column EC chips on
  // the module-columns page (moduleColumnEcTotal) — same one-wrap-per-render
  // rule as displayPlan above.
  var _colPlanA=useMemo(function(){return withSpanOverrides(planA,effectiveSplitCodes);},[planA,effectiveSplitCodes]);
  var _colValidation=useMemo(function(){return runValidation(_colPlanA,_columnsRC,completedCredits,completedCodes,n,intakeOffset);},[_colPlanA,_columnsRC,completedCredits,completedCodes,n,intakeOffset]);

  // Plan-edit handlers (add/remove/move for Plan A and Plan B, AI accept +
  // undo, thesis split, restructure) → ./hooks/usePlanEdits.js. Called here,
  // above every early return, because it calls hooks (App.stepHookOrder).
  var {aiUndoAvailable,undoLastAiChange,clearAiUndo,addToPlan,addManyToPlan,previewAddEntry,tryRemove,confirmYes,applyAiMove,chQ,addToPlanB,removePlanBEntry,chQPlanB,onAddCustom,acceptSuggestion,acceptRemoval,toggleThesisSplit,confirmRestructure,restructureAnnouncement,restructureSeed,setRestructureSeed}=usePlanEdits({
    plan,setPlan,planA,setPlanA,planB,setPlanB,activePlan,yv,yvB,n,intakeOffset,effectiveSplitCodes,getRulesConfig,completedCredits,completedCodes,aiSug,aiRemoveSug,setAiRemoveSug,setAiNotice,aiPromptVersion,aiQuality,aiProvenance,aiTargetQ,setAiSug,setAiMoveSug,reconcileAfterAccept,confirmRemove,setConfirmRemove,splitCourseCodes,setSplitCourseCodes,periodCount,setPeriodCount,structureMode,setYv,periodsPerYear,hasRemoteId,commitPlanChange,setToast,setRefinePrompt,setRestructureOpen,setBrowse,onCourseRemoved
  });
  // Browse "Will it count?" (docs/plans/2026-10-01-browse-relevance-spec.md §6).
  // Null unless the tenant's browseFit flag is on, so flag-off Browse is
  // untouched. One memoised prop so the memo'd BrowseElectives re-renders only
  // when a fit can change: the sidebar's own plan, rules and before-validation
  // (displayPlan / getRulesConfig() / liveValidation), and the real add's
  // placement (previewAddEntry). Plan A panel only: Plan B's Browse places with
  // yvB and validates with Plan A's rules, so it gets no fit lines.
  // biome-ignore lint/correctness/useExhaustiveDependencies: catalogueReady gates a read of mutable module-level tenant config via getRulesConfig(), same as liveValidation above
  var browseFitContext=useMemo(function(){return _browseFit?{plan:displayPlan,before:liveValidation,rulesConfig:getRulesConfig(),splitCodes:effectiveSplitCodes,makeEntry:previewAddEntry}:null;},[displayPlan,liveValidation,getRulesConfig,catalogueReady,effectiveSplitCodes,previewAddEntry]);
  // Links back from the study guide (?add, ?shortlist, ?view=timetable&course,
  // ?restoreBrowse) → ./hooks/useGuideHandoff.js. ?add reuses the restructure
  // seed path into Browse, so a course is only added by the student's own
  // click on Add, through the same validation as any other add.
  var sgHandoff=useGuideHandoff({catalogueReady:catalogueReady,step:step,courses:C,timetableAvailable:tt.available,setBrowse:setBrowse,setSearchSeed:setRestructureSeed,setPlannerView:setPlannerView});
  // ── Multi-semester plan structure: thesis split + restructure (§6/§11) ──────
  // toggleThesisSplit/confirmRestructure/restructureAnnouncement → usePlanEdits.
  var [expandedEmptyYears,setExpandedEmptyYears]=useState({});
  var splittableCourseCodes=(planStructureConfig?.splittableCourseCodes)||[];
  // useCallback: passed as `onFilterProfileToggle` into React.memo'd BrowseElectives
  // (both Plan A and Plan B panels use the shared filterProfile flag).
  var toggleFilterProfile=useCallback(function(){setFilterProfile(function(v){return !v;});},[]);
  function deletePlanB(){setPlanB(null);setTrackB(null);setProfileB(null);setActivePlan("A");setConfigureOpen(false);}

  // Single "which plan do you want to keep?" action, shared by ChoosePlanModal,
  // the unified Plan-B overlay's footer choose-strip, and the embedded
  // ComparePlans tab — previously triplicated across all three call sites.
  //
  // W5's other intent event, plan_b_compared, fires from here rather than from
  // the Compare tab's onClick, because `variant_chosen` does not exist until a
  // choice is made — at tab-open time it would be null on every row. `compared`
  // carries whether the student actually opened the side-by-side view before
  // deciding, so "did comparing change what they picked" is still answerable
  // from one event. Opening Compare and then abandoning without choosing is
  // deliberately not counted here: that is abandonment, which session_ended
  // (W2) already measures, and giving it a second home would put two different
  // populations under one event name.
  // Reset on OPEN, not on close. There are five exits from the Plan B overlay
  // (Escape, deletePlanB, chooseA, chooseB, the Close button) and only one
  // entrance, so resetting here is the single point that cannot be bypassed.
  // Resetting only in chooseA/chooseB leaked a stale true across an
  // open -> Compare -> close-without-choosing -> reopen -> choose sequence,
  // reporting compared:true for a decision Compare was never part of — which
  // corrupts the one question this event exists to answer.
  var comparedRef=useRef(false);
  function chooseA(){
    trackEvent("plan_b_compared",{variant_chosen:"A",compared:comparedRef.current});
    comparedRef.current=false;
    setPlanB(null);setTrackB(null);setProfileB(null);setConfigureOpen(false);setChoosingPlan(null);setActivePlan("A");
  }
  function chooseB(){
    trackEvent("plan_b_compared",{variant_chosen:"B",compared:comparedRef.current});
    comparedRef.current=false;
    setPlanA([...planB]);setTrack(effectiveTrackB);setProfile(effectiveProfileB);setTrackB(null);setProfileB(null);setPlanB(null);setConfigureOpen(false);setChoosingPlan(null);setActivePlan("A");
  }

  // askAI, fetchColumnSuggestions → moved to ./hooks/usePlanAI.js
  // (returned by the usePlanAI() call above). fixConflicts/fixConflictsB
  // remain here — thin wrappers that build a prompt from the live validation and
  // delegate to the hook's askAI.

  // Ask the AI to fix the live plan-health findings. Turns the deterministic
  // findings into a targeted instruction and reuses the askAI suggestion
  // pipeline so the student gets concrete edits without an advisor.
  // useCallback: passed as `onFixConflicts` into React.memo'd PlanChecklist.
  var fixConflicts=useCallback(function(){
    // With aiInBrowse on there is no accordion left on the planner: every AI
    // output — suggestions, the "nothing to fix" notice below, an error — only
    // has somewhere to render once Browse is open. Firing an ask into a closed
    // Browse would spend a monthly AI call for a blank screen. Before the
    // early return on purpose: the noop notice is invisible too.
    // browseOpenSourceRef is deliberately left at "click": "auto" means the
    // planner-arrival hold + 1000 ms glide, which is not what a fix click wants.
    if(_aiInBrowse)setBrowse(true);
    var prompt=buildFixPrompt(liveValidation);
    if(!prompt){
      trackEvent("ai_fix_conflicts_noop",{track:track,profile:profile});
      setAiError(t("Nothing here needs an AI fix. Your plan already meets the AI-fixable requirements."));
      return;
    }
    trackEvent("ai_fix_conflicts_run",{track:track,profile:profile});
    // Routes through the Plan-coach agent (validate -> search -> re-validate)
    // when the Phase 2 agent is enabled — this is exactly the iterative case
    // tools earn their keep on. Falls back to the one-shot chat.js path
    // otherwise (agentMode is ignored there).
    askAI(prompt,false,undefined,undefined,"coach",getFixTargetCategories(liveValidation));
  // setBrowse is not listed: it is a useState setter with a React-guaranteed
  // stable identity, and biome rejects it here as an unnecessary dependency.
  },[liveValidation,track,profile,setAiError,askAI]);

  // Same as fixConflicts, scoped to Plan B's own live validation — backs the
  // "Fix Plan B issues" action in the Configure overlay's Plan B checklist.
  // useCallback: passed as `onFixConflicts` into React.memo'd PlanChecklist (Plan B).
  var fixConflictsB=useCallback(function(){
    var prompt=buildFixPrompt(validationB);
    if(!prompt){
      trackEvent("ai_fix_conflicts_noop",{track:effectiveTrackB,profile:effectiveProfileB,plan_variant:"B"});
      setAiError(t("Nothing here needs an AI fix. Plan B already meets the AI-fixable requirements."));
      return;
    }
    trackEvent("ai_fix_conflicts_run",{track:effectiveTrackB,profile:effectiveProfileB,plan_variant:"B"});
    askAI(prompt,true,effectiveTrackB,effectiveProfileB,"coach",getFixTargetCategories(validationB));
  },[validationB,effectiveTrackB,effectiveProfileB,setAiError,askAI]);

  // ── AI suggestions context (docs/plans/2026-09-18-ai-in-browse.md §1) ──────
  // The peer-chip group label is resolved HERE and travels as a string: TRACKS
  // is a mutable module-level var in this file (useCatalogue rewrites it when
  // the locale changes), so no component outside App can import it safely.
  var _peerGroupLabel=TRACKS[track]?.profiles?.[profile]||TRACKS[track]?.name||t("students like you");
  // Declared above every early return below — a hook may not sit behind one.
  // The value changes on every App render by construction (undoLastAiChange,
  // acceptRemoval and applyAiMove are plain declarations, so their identity is new
  // each time); the memo is here to keep the dependency set explicit, not to
  // promise stability. The three consumers are small and none of them is memo'd
  // on it — BrowseElectives deliberately does NOT read this context, so its own
  // memo still holds. setAiPanelOpen is the one value in the object that is NOT
  // in the list: it is a useState setter declared in this component, so React
  // guarantees its identity and biome rejects it as an extra dependency.
  var aiCtx=useMemo(function(){
    return {
      aiSug,aiR,aiReasonings,aiTargetQ,setAiTargetQ,aiProvenance,aiQuality,aiRemoveSug,aiMoveSug,
      loading,aiProgress,aiError,aiCallsLeft,aiCourseStats,aiNotice,aiPromptVersion,
      refinePrompt,setRefinePrompt,askAI,dismissSuggestion,
      aiPanelOpen,setAiPanelOpen,clerkUser,aiUndoAvailable,undoLastAiChange,
      acceptSuggestion,acceptRemoval,applyAiMove,
      peerCourses,peerGroupLabel:_peerGroupLabel,feedbackUrl:_effectiveFeedbackUrl,
    };
  // (No biome-ignore needed since these moved to usePlanEdits: biome cannot see that they change identity.) undoLastAiChange/acceptRemoval/applyAiMove ARE new on every render — that is the point of listing them. Each closes over live plan state, so dropping them from the deps would hand the panel a stale plan for the rest of the session. The memo is a correctness-shaped dependency record here, not a render optimisation.
  },[aiSug,aiR,aiReasonings,aiTargetQ,setAiTargetQ,aiProvenance,aiQuality,aiRemoveSug,aiMoveSug,loading,aiProgress,aiError,aiCallsLeft,aiCourseStats,aiNotice,aiPromptVersion,refinePrompt,setRefinePrompt,askAI,dismissSuggestion,aiPanelOpen,clerkUser,aiUndoAvailable,undoLastAiChange,acceptSuggestion,acceptRemoval,applyAiMove,peerCourses,_peerGroupLabel,_effectiveFeedbackUrl]);

  if(pseudoBlocked)return(<PseudonymousTenantNotice reason={pseudoBlocked} slug={getActiveTenantSlug()}/>);
  if(catalogueLoading)return(<CatalogueLoading/>);

  if(catalogueError)return(<CatalogueError/>);

  // Rendered into every step branch that can reach it (landing, module columns,
  // planner) rather than just one — RulesModal lives inside the step-0 return
  // only, which is exactly why a student can never re-open it once they start.
  var guideEl=guideOpen&&(<Suspense fallback={null}><StudentGuide open={true} onClose={closeGuide}/></Suspense>);

  // Cool mist reshapes the period columns and the chips inside them; read the
  // live binding once here rather than at thirty call sites.
  var _mist=_themeVariant==="mist";
  // Below the sticky header, never on it: on the mist theme the header is a
  // backdrop-filter glass surface and toast text over the plan title was
  // unreadable. The header is 56px signed-out but 99-140px on a signed-in
  // phone, so the toast reads the measured --planner-header-h (written when
  // Browse opens); 64px + 8 = the old 72px is the unmeasured fallback.
  var undoToastEl=undoToast&&(<div role="status" aria-live="polite" style={{position:"fixed",top:"calc(var(--planner-header-h, 64px) + 8px)",left:"50%",transform:"translateX(-50%)",zIndex:Z.toast,background:P.card,border:"1px solid "+P.border,borderRadius:T.rMd,padding:"8px 8px 8px 16px",fontSize:13,color:P.text,fontFamily:bd,boxShadow:T.shadowMenu,display:"flex",alignItems:"center",gap:8,maxWidth:"calc(100vw - 32px)"}}>
    <span>{undoToast.text}</span>
    <button type="button" onClick={undoToast.undo} style={{background:"none",border:"none",color:P.cyan,cursor:"pointer",fontSize:13,fontWeight:700,fontFamily:bd,padding:"8px 10px",minHeight:44}}>{t("Undo")}</button>
    <button type="button" onClick={function(){setUndoToast(null);}} aria-label={t("Dismiss")} style={{background:"none",border:"none",color:P.text3,cursor:"pointer",fontSize:16,lineHeight:1,padding:0,minWidth:44,minHeight:44,display:"flex",alignItems:"center",justifyContent:"center"}}>×</button>
  </div>);
  var toastEl=toast&&(<div role="alert" style={{position:"fixed",top:"calc(var(--planner-header-h, 64px) + 8px)",left:"50%",transform:"translateX(-50%)",zIndex:Z.toast,background:P.redLt,border:"1px solid "+P.redBd,borderRadius:T.rMd,padding:"10px 16px",fontSize:13,color:P.red,fontFamily:bd,boxShadow:T.shadowMenu,display:"flex",alignItems:"center",gap:12,maxWidth:"calc(100vw - 32px)"}}>
    <span>{toast}</span>
    <button type="button" onClick={function(){setToast("");}} aria-label={t("Dismiss")} style={{background:"none",border:"none",color:P.red,cursor:"pointer",fontSize:16,lineHeight:1,padding:0,minWidth:44,minHeight:44,display:"flex",alignItems:"center",justifyContent:"center"}}>×</button>
  </div>);

  // Where the landing CTA sends the student. A first-timer walks the whole
  // wizard; a returning one ("Resume Planning") skips every step already
  // answered — track/profile picked -> straight to About You, About You
  // answered or skipped -> straight to the planner grid. A tenant whose track
  // has profiles needs BOTH picked, or step 3's own "No track or profile
  // selected" guard would bounce them right back.
  // Both helpers below are hoisted from further down the body (the "Step n of
  // N" counter and step 3's own track/profile guard) rather than re-derived:
  // each re-derivation would be another `_isTUM` branch site, which
  // tests/tenant-coupling-guard.test.js ratchets down, and two copies of the
  // "does this track have profiles" rule are two copies that can drift.
  var _stepFlow=getStepFlow(_isTUM,_moduleColumnsPage);
  // TUM has no student-chosen track/profile (see the step-0 CTA) — some pillars
  // do carry a "profiles" sub-object in tenant config (e.g. GESAMT has
  // FLUGZEUG/RAUMFAHRT/HUBSCHR), but since students never see a profile picker
  // for TUM, that data must not gate this screen.
  var _step3HasProfiles=!_isTUM&&Object.keys((TRACKS[track]?.profiles)||{}).length>0;
  var _resumePlan=planA&&planA.length>0;
  var _resumeTrackDone=!!track&&(!_step3HasProfiles||!!profile);
  // Same "past the wizard" question the resumeAtPlanner effect above asks, so
  // the landing CTA and the automatic jump can never disagree. Flag-gated: the
  // wider predicate is the new behaviour, and tenants without resumeAtPlanner
  // keep today's aboutDone-only routing.
  var _pastWizard=_resumeAtPlanner?isPastWizard(planA,aboutDone):aboutDone===true;
  var _resumeStep=(_resumePlan&&_resumeTrackDone)?(_pastWizard?3:2):(_stepFlow[0]==="track"?1:2);

  if(step===0)return(<LandingStep tenantName={tenantName} _hasGuide={_hasGuide} openGuide={openGuide} toastEl={toastEl} rulesOpen={rulesOpen} setRulesOpen={setRulesOpen} RulesModal={RulesModal} guideEl={guideEl} _logoName={_logoName} _isExplicitTenant={_isExplicitTenant} track={track} TRACKS={TRACKS} setTrack={setTrack} setPlanA={setPlanA} mkPlan={mkPlan} n={n} intakeOffset={intakeOffset} navStep={navStep} _resumeStep={_resumeStep} planA={planA} setClearConfirm={setClearConfirm} clearConfirm={clearConfirm} handleClearPlan={handleClearPlan} uniCtaDone={uniCtaDone} setUniCtaOpen={setUniCtaOpen} uniCtaOpen={uniCtaOpen} uniCtaUniversity={uniCtaUniversity} setUniCtaUniversity={setUniCtaUniversity} uniCtaProgramme={uniCtaProgramme} setUniCtaProgramme={setUniCtaProgramme} setUniCtaDone={setUniCtaDone}/>);

  // Master-module "Columns" page (SPO Appendix-1) — config-gated, never on
  // `_isTUM`. Student picks real elective master's modules column-by-column
  // before "About You"; picks lock on the planner (BrowseElectives.jsx /
  // PlanCard.jsx gate the same _moduleColumnsPage flag).
  // `_columnsRC`/`_colValidation` (the two useMemo hooks) are declared above
  // the `if(step===0)return(...)` guard — see comment there. Everything below
  // is plain derived JS (not a hook), so it's fine to keep it here.
  var _columns=_columnsRC.moduleColumns||[];
  var _activeColKey=selectedColumn||(_columns[0]?.key)||"";
  var _activeCol=_columns.find(function(c){return c.key===_activeColKey;})||_columns[0];
  var _colCourses=_activeCol?C.filter(function(c){return c.category==="mastermodule"&&moduleColumn(c)&&moduleColumn(c).key===_activeCol.key;}).sort(function(a,b){return a.name.localeCompare(b.name);}):[];
  // Combined 60-EC module total (column_total_low) is deferred to the final
  // planner — Continue here only gates on each column's own min. Over a
  // column's max is a warning only (the surplus does not count, founder
  // decision 2026-10-09), same as the export gate.
  var _colBlockTypes=["column_low"];
  var _colBlockers=(_colValidation.findings||[]).filter(function(f){return _colBlockTypes.indexOf(f.type)>=0;});
  var _colContinueDisabled=_colBlockers.length>0;
  var _colReason=(function(){
    var f=_colBlockers[0];
    if(!f)return "";
    var d=f.data||{};
    if(f.type==="column_low")return t("{label} needs {ec} more EC",{label:d.label,ec:(d.min-d.ec).toFixed(1)});
    return "";
  })();
  // Single source of truth for "Step X of Y" labels — see getStepFlow's
  // doc comment in tenantFlags.js for the flow logic per tenant/flag combo.
  if(step===5&&_moduleColumnsPage)return(<ModuleColumnsStep navStep={navStep} tenantName={tenantName} _logoName={_logoName} _isExplicitTenant={_isExplicitTenant} _hasGuide={_hasGuide} openGuide={openGuide} guideEl={guideEl} _stepFlow={_stepFlow} _mist={_mist} colSugLoading={colSugLoading} colSugError={colSugError} colSug={colSug} _columns={_columns} _colPlanA={_colPlanA} n={n} _activeColKey={_activeColKey} setSelectedColumn={setSelectedColumn} _colCourses={_colCourses} planA={planA} tryRemove={tryRemove} addToPlan={addToPlan} _colValidation={_colValidation} _colContinueDisabled={_colContinueDisabled} _colReason={_colReason}/>);

  // Intentional: IntakePicker only renders at step 3 — steps 1 and 2 return
  // before it, so the intake question is not reachable until the planner. Since
  // W6 part 2 it is not reachable there either until the student asks for it
  // from the IntakeBadge; September is simply the default.
  if(step===1&&!_isTUM)return(<TrackStep navStep={navStep} tenantName={tenantName} _logoName={_logoName} _isExplicitTenant={_isExplicitTenant} _stepFlow={_stepFlow} TRACKS={TRACKS} track={track} setTrack={setTrack} profile={profile} setProfile={setProfile} mkPlan={mkPlan} n={n} intakeOffset={intakeOffset} planA={planA} setPlanA={setPlanA}/>);

  // Where "About You"'s Back goes: the Columns page when it's in the flow
  // (module-columns tenants), else the pre-refactor TUM home / track-select
  // targets — unchanged for tenants that don't have the flag on.
  var _aboutYouBackStep=_isTUM?0:1;
  // Same as the step-1 return above: IntakePicker doesn't render until step 3.
  if(step===2)return(<CareerStep navStep={navStep} _aboutYouBackStep={_aboutYouBackStep} tenantName={tenantName} _logoName={_logoName} _isExplicitTenant={_isExplicitTenant} _hasGuide={_hasGuide} openGuide={openGuide} _stepFlow={_stepFlow} profInfoRef={profInfoRef} profInfoOpen={profInfoOpen} setProfInfoOpen={setProfInfoOpen} ambitionCode={ambitionCode} setAmbitionCode={setAmbitionCode} setAmbitions={setAmbitions} customProfession={customProfession} setCustomProfession={setCustomProfession} customAmbitionOpen={customAmbitionOpen} setCustomAmbitionOpen={setCustomAmbitionOpen} customAmbitionText={customAmbitionText} setCustomAmbitionText={setCustomAmbitionText} customAmbitionLoading={customAmbitionLoading} setCustomAmbitionLoading={setCustomAmbitionLoading} customAmbitionError={customAmbitionError} setCustomAmbitionError={setCustomAmbitionError} findProfession={findProfession} skills={skills} setSkills={setSkills} profile={profile} setAboutDone={setAboutDone} fetchColumnSuggestions={fetchColumnSuggestions}/>);

  if(!track||(_step3HasProfiles&&!profile))return(<main id="main" style={{minHeight:"100vh",background:P.bg,display:"flex",flexDirection:"column"}}><ChromeBar tenantName={tenantName}/><div style={{flex:1,display:"flex",alignItems:"center",justifyContent:"center"}}><div style={{textAlign:"center"}}><p style={{fontFamily:bd,color:P.text2,marginBottom:16}}>{t("No track or profile selected.")}</p><Btn primary onClick={function(){navStep(_isTUM?0:1);}}>{t("Go Back")}</Btn></div></div></main>);

  // Header "Browse Electives" colours. The branches are keyed off WHAT THE BAR
  // BEHIND THE BUTTON IS, not off the tenant: under Cool mist the chrome bar is
  // white glass, so the on-dark treatment (white ink on a translucent overlay)
  // that the TUM-navy / TU-Delft-cyan bars needed renders white on white. Mist
  // takes the brand pair instead — Btn's own brand-fill primary when the panel
  // is closed, and this cyan tint as the pressed/open state.
  // _browseOnBar is now the TOGGLE-ON state (the electives panel is open), not
  // "Submit is also on the bar": Submit and Export are ghosts since the
  // one-filled-primary-per-region pass, so Browse is the bar's single fill.
  var _browseOnBar=_mist
    ?{background:P.cyanLt,color:P.cyanDk,border:"1px solid "+P.cyanMd}
    :_isTUM?{color:"#fff",background:"rgba(255,255,255,.12)",border:"1px solid rgba(255,255,255,.45)"}
    :_isTUDelft?{color:"#fff",background:"rgba(0,0,0,.15)",border:"1px solid rgba(255,255,255,.6)"}
    :{background:P.bg,color:P.text,border:"1px solid "+P.border};
  // Read at render time: tenant flags are live bindings hydrated after mount.
  var _actionsRedundant=!_isTUM&&_hidePlanB&&(_hideSubmit||_exportAdvisoryOnly);
  // Mist leaves the fill to Btn's own primary (P.brandFill — the brand hue
  // darkened past WCAG AA, see theme.js); the flat bars keep their own CTA.
  var _browseFilled=_mist?undefined:_isTUM?{background:P.cyan,color:"#fff"}:_isTUDelft?{background:P.navy,color:"#fff"}:undefined;
  // One Total-EC figure for the rail tile and the phone progress bar.
  var _ecNow=totEC+_fixedExtraEC;
  var _ecTarget=(getRulesConfig().minTotalEC??60)+_fixedExtraEC;
  // Rendered in the rail and, on phones, inside the requirements sheet. A tap
  // on a row there closes the sheet first so the course it points at is visible.
  var checklistProps={liveValidation:liveValidation,loading:loading,ppdEc:_isTUDelft?ppdEC:null,timetableClashes:tt.clashList,vertical:true};
  // Outer wrapper is a div: the planner's own <main id="main"> sits inside it,
  // and two nested main landmarks with one id broke the skip link.
  return(<AiSuggestionsProvider value={aiCtx}><div style={{minHeight:"100vh",background:P.bg}}>
    {deleteConfirm&&(
      <AlertDialog zIndex={Z.modal} title={t("Delete account?")} titleColor={P.red} cancelLabel={t("Cancel")} confirmLabel={deleteLoading?t("Deleting…"):t("Yes, delete everything")} onCancel={function(){setDeleteConfirm(false);}} onConfirm={handleDeleteAccount} busy={deleteLoading}>
        <p style={{fontSize:13,color:P.text2,fontFamily:bd,lineHeight:1.7,marginBottom:24}}>{t("This will permanently delete your account, all saved plans, and all data. This action cannot be undone.")}</p>
      </AlertDialog>
    )}

    {confirmRemove&&(
      <AlertDialog zIndex={Z.modalAlt} title={t("Remove mandatory course?")} titleColor={P.navy} cancelLabel={t("No, keep it")} confirmLabel={t("Yes, remove it")} onCancel={function(){setConfirmRemove(null);}} onConfirm={confirmYes}>
        <p style={{fontSize:13,color:P.text2,fontFamily:bd,lineHeight:1.7,marginBottom:8}}><strong style={{color:P.ink}}>{confirmRemove.course.name}</strong></p>
        <p style={{fontSize:13,color:P.text2,fontFamily:bd,lineHeight:1.7,marginBottom:24}}>{t("Are you sure? We strongly advise against removing mandatory courses.")}</p>
      </AlertDialog>
    )}

    {/* role="banner" kept explicit: two Biome a11y rules disagree on this element — useAriaPropsSupportedByRole rejects aria-label without an explicit role (it doesn't credit <header>'s implicit banner role), while noInteractiveElementToNoninteractiveRole below objects to the explicit role. <header> is not actually interactive, so the explicit role plus a targeted ignore satisfies both in practice. */}
    {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: see comment above — role="banner" is required for aria-label to pass useAriaPropsSupportedByRole */}
    <header role="banner" aria-label={t("Planner toolbar")} style={{background:_isCorporate?(_isTUM?P.chrome:P.cyan):T.chromeBg,borderBottom:_isCorporate?"none":"1px solid "+P.border,padding:"0 20px",height:56,display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,position:"sticky",top:0,zIndex:Z.sticky,boxShadow:T.shadowChrome}} className="plan-header app-print-hide">
      <div style={{display:"flex",alignItems:"center",gap:16}} className="plan-header-left">
        {/* Direct "Back" to setup (step 2) — replaces the old Actions ▾ >
            "Back to setup" menu item, which on TUM was the only thing behind
            that caret on desktop. */}
        <button type="button" className="tap-44" onClick={function(){navStep(2);}} aria-label={t("Back to setup")} style={{background:"none",border:"none",cursor:"pointer",display:"flex",alignItems:"center",gap:4,color:_isCorporate?"rgba(255,255,255,.85)":P.text2,fontSize:13,fontFamily:bd,fontWeight:600,padding:0}}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M9 3L5 7L9 11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg><span className="hide-mobile">{t("Back")}</span></button>
        <div style={{width:1,height:28,background:_isCorporate?"rgba(255,255,255,.25)":P.border}} className="hide-mobile"/>
        <button type="button" onClick={function(){navStep(0);}} aria-label={t("Go to home page")} style={{background:"none",border:"none",cursor:"pointer",padding:0,display:"flex",alignItems:"center"}}><Logo name={_logoName||(_isExplicitTenant?tenantName:"")} dark={_isCorporate}/></button><div style={{width:1,height:28,background:_isCorporate?"rgba(255,255,255,.25)":P.border}} className="hide-mobile"/>
        <div><div style={{fontSize:14,fontWeight:700,color:_isCorporate?"#fff":P.navy,fontFamily:hd}}>{t("Study Plan {year}",{year:academicYearLabel()})}</div><div style={{fontSize:11,color:_isCorporate?"rgba(255,255,255,.65)":P.text2,fontFamily:bd,marginTop:1}} className="hide-mobile">{_trackProfileLabel}</div></div>
        {/* Save-state indicator. A trust signal, not an alert: the plan is
            upserted 700ms after every change and, before this, nothing on
            screen said so — a student building a plan for 25 minutes had no
            evidence the work persisted. Stays absent for anonymous and
            backend-off sessions, where usePlanSync never attempts a server
            save and syncState stays "idle"; claiming "Saved" there would be a
            lie. Deliberately NOT hide-mobile — phone is where the reassurance
            matters most. */}
        {syncState!=="idle"&&<div aria-live="polite" style={{fontSize:12,fontFamily:bd,whiteSpace:"nowrap",fontWeight:syncState==="error"||syncState==="retrying"?600:400,color:syncState==="error"||syncState==="retrying"?(_isCorporate?"rgba(255,255,255,.95)":P.danger):(_isCorporate?"rgba(255,255,255,.65)":P.text2)}}>{syncState==="saving"?t("Saving…"):syncState==="saved"?t("Saved"):syncState==="retrying"?t("Not saved — retrying"):t("Not saved")}</div>}
      </div>
      <div className="hdr-btns">
        {/* Primary "Browse Electives": see _browseFilled/_browseOnBar above for the per-bar colours.
            It is the toolbar's ONE filled button (DESIGN.md → Buttons); it drops to the tinted
            toggle-on state only while the electives panel is open. Submit and Export beside it are
            ghosts, so nothing competes with it for the eye.
            _hdrCtl caps every toolbar control at a uniform 36px — the desktop-toolbar compromise between
            Btn's 44px a11y default and the old 28px Actions button (WCAG 2.5.8 AA floor is 24px). */}
        <Btn small primary={!browse} onClick={function(){if(!browse)trackEvent("browse_opened",{from:"header"});setBrowse(!browse);}} style={{..._hdrCtl,...(browse?_browseOnBar:_browseFilled)}} className="hdr-btn-full">{browse?t("Close Electives"):t("Browse Electives")}</Btn>
        {/* Ghost. The old green/amber fills read as two more primaries and put a
            category colour on a control; "awaiting review" now says so in warn
            ink on the same hairline shell, which is the semantic part. */}
        {!_hideSubmit&&api.backendEnabled&&hasRemoteId&&<Btn small onClick={handleSubmit} disabled={submitLoading} style={{..._hdrCtl,background:P.card,color:pendingSubmission&&!_hideReviewDecisions?P.warn:P.text,border:"1px solid "+P.border}} className="hdr-btn-full">{submitLoading?"…":pendingSubmission?(_hideReviewDecisions?t("Plan Submitted"):t("Submitted, awaiting review")):t("Submit the Plan")}</Btn>}
        {/* TUM has no review queue to submit into — sharing happens by exporting
            the plan to PDF, so that action takes the primary CTA slot the Submit
            button occupies elsewhere (2026-08-03). */}
        {(_hideSubmit||_exportAdvisoryOnly)&&api.backendEnabled&&hasRemoteId&&<Btn small onClick={handlePrint} style={{..._hdrCtl,background:P.card,color:P.text,border:"1px solid "+P.border}} className={_actionsRedundant?"hdr-btn-full":"hdr-btn-full hide-mobile"}>{t("Export Plan (PDF)")}</Btn>}
        {/* Actions ▾ overflow menu: Plan B (build/compare) / Export PDF.
            Single entry point for the unified Plan-B overlay — replaces the old
            standalone header "Compare A/B" button. "Back to setup" used to live
            here too, but on TUM (splitPrimary) it was the only item behind the
            caret on desktop — a dropdown for one action. It now lives as a
            direct button in the header's top-left corner instead. */}
        {/* actionsRedundant (TU Delft, 2026-09-18): with Plan B hidden, no SIS
            import and Export already a direct header button, the menu held one
            item — a duplicate of Export PDF. It goes, and the direct Export
            button drops its hide-mobile so phones keep an export path. */}
        {!_actionsRedundant&&<ActionsMenu open={actionsMenuOpen} onToggle={function(){setActionsMenuOpen(function(o){return !o;});}} onPlanB={function(){setActionsMenuOpen(false);comparedRef.current=false;setConfigureOpen(true);}} planBLabel={planB&&planB.length>0?t("Plan B"):t("Build Plan B")} onExportPdf={function(){setActionsMenuOpen(false);handlePrint();}} canExportPdf={api.backendEnabled&&hasRemoteId} canPlanB={!_hidePlanB} isCorporate={_isCorporate} hdrCtl={_hdrCtl} menuItemStyle={menuItemStyle()} splitPrimary={_isTUM}/>}
        {/* Inbox: icon-only button with unread badge */}
        {!_hideInbox&&api.backendEnabled&&clerkUser&&<button type="button" className="tap-44" aria-label={unreadCount>0?t("Inbox, {n} unread",{n:unreadCount}):t("Inbox")} onClick={function(){setInboxOpen(true);trackEvent("inbox_opened",{unread_count:unreadCount});}} style={{position:"relative",background:"none",border:"none",cursor:"pointer",padding:"6px",display:"flex",alignItems:"center",justifyContent:"center",color:_isCorporate?"rgba(255,255,255,.8)":P.text2}}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
          {unreadCount>0&&<span aria-hidden="true" style={{position:"absolute",top:2,right:2,background:P.danger,color:"#fff",borderRadius:"50%",width:14,height:14,fontSize:8,fontWeight:700,display:"flex",alignItems:"center",justifyContent:"center",lineHeight:1}}>{unreadCount}</span>}
        </button>}
        {_bilingualDe&&<LangToggle compact/>}
        {/* Same "?" as every other header, at the toolbar's 36px control size —
            this is the guide's permanent home on the planner (it used to be a
            "Guide" text button down in the year-tabs row). */}
        {/* The relative wrapper is the coach mark's anchor — it hangs under
            this exact button with an arrow pointing at it (W6 part 3). It is
            absolutely positioned, so it adds no width at 390px and covers no
            header control; it hangs BELOW the 56px bar, over plan content. */}
        {_hasGuide&&<div style={{position:"relative",display:"inline-flex",flexShrink:0}}>
          <GuideButton compact onClick={function(){openGuide("planner_toolbar");}} dark={_isCorporate}/>
          {coachMarkOpen&&<GuideCoachMark
            /* A source string of its own, so the funnel can tell a hint-led
               open apart from the old forced "auto_first_planner" one. */
            onOpen={function(){openGuide("coach_mark");}}
            onDismiss={function(){markGuideCoachMarkSeen();setCoachMarkOpen(false);}}
          />}
        </div>}
        {clerkUser&&<AccountMenu clerkUser={clerkUser} open={userMenuOpen} onToggle={function(){setUserMenuOpen(function(o){return !o;});}} isTUDelft={_isTUDelft} menuItemStyle={menuItemStyle()} onAccountSettings={function(){setUserMenuOpen(false);window.Clerk?.openUserProfile();}} onSignOut={function(){setUserMenuOpen(false);trackEvent("auth_sign_out",{tenant:getActiveTenantSlug()});if(isPseudonymousEmail(clerkUser.primaryEmailAddress?.emailAddress)){signOutIdAccount("/"+getActiveTenantSlug()+"/join");return;}forgetPlannerData();window.Clerk?.signOut?.().then(function(){window.location.reload();});}} onDownloadData={handleDownloadData} onDeleteAccount={function(){setUserMenuOpen(false);setDeleteConfirm(true);}}/>}
      </div>
    </header>
    {showTumRedirect()&&<TumRedirectStrip/>}
    {submitModalOpen &&<Suspense fallback={null}><SubmitModal submitted={justSubmitted||!!pendingSubmission} confirmResubmit={resubmitConfirmPending} hideReview={_hideReviewDecisions} validation={submitValidation} onConfirmSubmit={doCreateSubmission} onClose={function(){setSubmitModalOpen(false);setSubmitValidation(null);setResubmitConfirmPending(false);}} /></Suspense>}
    {exportGate && <Suspense fallback={null}><ExportGateModal validation={exportGate} onConfirmExport={doExport} onClose={function(){setExportGate(null);}} /></Suspense>}
    {feedbackPromptOpen && _effectiveFeedbackUrl && <Suspense fallback={null}><ExportFeedbackPrompt url={_effectiveFeedbackUrl} onAccept={function(){trackEvent("feedback_prompt_accepted",{from:"export"});setFeedbackPromptOpen(false);}} onDismiss={function(){trackEvent("feedback_prompt_dismissed",{from:"export"});setFeedbackPromptOpen(false);}} /></Suspense>}
    {inboxOpen && <Suspense fallback={null}><InboxPanel messages={inboxMessages} approvedSubmissions={approvedSubmissions} onClose={function(){
      setInboxOpen(false);
      var unreadMsgs=inboxMessages.filter(function(m){return !m.readAt;});
      var unreadIds=unreadMsgs.map(function(m){return m.id;});
      if(unreadIds.length){
        // Track each message read (latency = time since decision, computed client-side).
        unreadMsgs.forEach(function(m){
          var latencyHours=m.createdAt?Math.round((Date.now()-new Date(m.createdAt).getTime())/3600000):null;
          trackEvent("inbox_message_read",{submission_id:m.submissionId||null,latency_from_decision_hours:latencyHours});
        });
        api.markRead(getActiveTenantSlug(),unreadIds).then(refreshInbox).catch(function(){});
      }
    }} /></Suspense>}
    {/* W6 part 2 (2026-09-22): the intake question no longer opens itself.
        It used to render blocking and uncancellable on the first arrival at
        the planner (enabled={needsIntakeChoice||intakeChangeOpen}), which made
        every September starter — nearly all of them — confirm the default
        before they could see a single course. September (offset 0) is the
        default now, and this dialog only ever appears because the student
        clicked "Change" on the IntakeBadge in the utility row below. It is
        therefore always cancellable. See src/components/IntakePicker.jsx. */}
    <IntakePicker
      enabled={intakeEnabled&&intakeChangeOpen}
      /* The student's real answer state, so the copy tells the truth: null
         ("you can change it later") for someone who has never answered,
         non-null ("courses will be moved") for someone who has. */
      intakeSetAt={studentIntakeSetAt}
      open={intakeChangeOpen}
      current={studentIntake}
      onCancel={function(){setIntakeChangeOpen(false);}}
      onChoose={function(v){
      setIntakeChangeOpen(false);
      // The server re-places existing courses onto the columns that match the
      // declared intake. Say so — a plan that rearranges itself the instant you
      // answer a question reads as a bug unless you are told why. A rejected
      // write is louder than a silent revert: the hook rolls the value back, so
      // without this the picker would just close and nothing would change.
      setStudentIntake(v).then(function(r){
        if(!r||r.ok===false){setToast(t("Could not save your start term. Please try again"));return;}
        // Re-place the LOCAL plan the same way the server just did, with the
        // same shared function (api/_lib/intakeRemap.js). Without this the
        // client keeps its old columns under the new offset, and the next
        // edit's debounced usePlanSync save writes them straight back over the
        // server's remap. remapPlacementsForOffset computes from the ABSOLUTE
        // offset and is idempotent, so doing it on both ends converges rather
        // than double-shifting. `r.offset` comes back from useIntake because
        // `intakeOffset` in this closure is still the pre-click value.
        if(Number.isInteger(r.offset)){
          setPlanA(function(prev){return prev?remapPlacementsForOffset(prev,n,r.offset,effectiveSplitCodes).plan:prev;});
          setPlanB(function(prev){return prev?remapPlacementsForOffset(prev,n,r.offset,effectiveSplitCodes).plan:prev;});
        }
        // Every AI suggestion on screen was computed for the OLD start term:
        // its reasoning names columns that mean different calendar terms now,
        // and its `q` was validated against the old offset. mkPlanEntry would
        // still place an accepted card legally, so this is not a correctness
        // hole — but the card would land somewhere its own reason does not
        // describe, which is worse than no card. Cleared, not re-asked: an
        // automatic re-ask would spend one of the student's monthly AI calls on
        // a question they did not ask (product decision 2026-09-10).
        // resetSuggestions() rather than a list of setters spelled out here:
        // four of the fields it clears (aiPromptVersion among them, which this
        // file persists to localStorage) have no exported setter, so a local
        // copy of the list cannot finish the job. setAiNotice runs AFTER it —
        // the reset blanks the notice too.
        if(aiSug.length>0||aiRemoveSug.length>0||aiMoveSug.length>0||aiR||Object.keys(colSug).length>0){
          resetSuggestions();
          setColSug({});
          setAiNotice(t("Your AI suggestions were written for your old start term. Ask again to get ones that match."));
        }
        // Courses with NO legal column under the new start term. They stay in
        // the plan (the student may still want to plan one and finish late) but
        // must be NAMED: the plan otherwise looks untouched and the only other
        // signal is a warning chip they have to go hunting for.
        if(r.stranded&&r.stranded.length>0){
          setToast(t("{codes} is not offered in your new start term. It would run past the end of your plan. Still in your plan; move or remove it.",{codes:r.stranded.join(", ")}));
        }
        else if(r.moved>0)setToast(t("Moved {n} courses to match your start date",{n:r.moved}));
      });
    }}/>
    {choosingPlan&&<ChoosePlanModal choosing={choosingPlan} onConfirm={function(choice){if(choice==="A")chooseA();else chooseB();}} onCancel={function(){setChoosingPlan(null);}}/>}

    {/* ── Unified Plan-B overlay (Build | Compare) ──────────────────────── */}
    {configureOpen&&(
      <PlanBOverlay planB={planB} planBTab={planBTab} setPlanBTab={setPlanBTab} comparedRef={comparedRef} configureCloseRef={configureCloseRef} setConfigureOpen={setConfigureOpen} setAiSug={setAiSug} setAiR={setAiR} setAiError={setAiError} setTrackB={setTrackB} setProfileB={setProfileB} intakeEnabled={intakeEnabled} studentIntake={studentIntake} planA={planA} totECA={totECA} trackName={trackName} profileName={profileName} effectiveTrackB={effectiveTrackB} effectiveProfileB={effectiveProfileB} setPlanB={setPlanB} mkPlan={mkPlan} askAI={askAI} totECB={totECB} setDeleteBConfirm={setDeleteBConfirm} deleteBConfirm={deleteBConfirm} deletePlanB={deletePlanB} TRACKS={TRACKS} n={n} intakeOffset={intakeOffset} yvB={yvB} setYvB={setYvB} loading={loading} aiError={aiError} conflictsPlanB={conflictsPlanB} removePlanBEntry={removePlanBEntry} chQPlanB={chQPlanB} C={C} browse={browse} setBrowse={setBrowse} revealBrowse={revealBrowse} browseFilterProfile={browseFilterProfile} toggleFilterProfile={toggleFilterProfile} addToPlanB={addToPlanB} completedCodes={completedCodes} completedCredits={completedCredits} preferenceText={preferenceText} peerCountByCode={peerCountByCode} aiCallsLeft={aiCallsLeft} clerkUser={clerkUser} aiProgress={aiProgress} aiSug={aiSug} aiRemoveSug={aiRemoveSug} aiMoveSug={aiMoveSug} aiR={aiR} validationB={validationB} fixConflictsB={fixConflictsB} aiProvenance={aiProvenance} aiQuality={aiQuality} aiPromptVersion={aiPromptVersion} aiTargetQ={aiTargetQ} setAiTargetQ={setAiTargetQ} refinePrompt={refinePrompt} setRefinePrompt={setRefinePrompt} applyAiMove={applyAiMove} setAiRemoveSug={setAiRemoveSug} setAiMoveSug={setAiMoveSug} effectiveSplitCodes={effectiveSplitCodes} liveValidation={liveValidation} setChoosingPlan={setChoosingPlan}/>
    )}

    {/* ── Consolidated validation strip ─────────────────────────────────
        One bar for prerequisite conflicts (and the demo hint): expandable
        for full detail. */}
    {(function(){
      var hasIssues=conflicts.length>0;
      if(_hidePrereqStrip&&!_isDemo)return null;
      if(!hasIssues&&!_isDemo)return null;
      var color=conflictsBlocking?P.red:P.warn;
      var bg=conflictsBlocking?P.redLt:P.warnLt;
      var borderCol=conflictsBlocking?P.redBd:P.warnBd;
      return (<div style={{padding:"0 20px"}}>
        {hasIssues&&(
          <div style={{background:bg,border:"1px solid "+borderCol,borderRadius:T.rMd,padding:"10px 14px",marginTop:10,fontFamily:bd}}>
            <button type="button" onClick={function(){setValidationStripOpen(function(o){return !o;});}} aria-expanded={validationStripOpen} style={{all:"unset",display:"flex",width:"100%",boxSizing:"border-box",gap:10,alignItems:"center",cursor:"pointer"}}>
              <span style={{width:8,height:8,borderRadius:T.rSm,background:color,flexShrink:0}}/>
              <span style={{fontSize:12,color:color,flex:1,textAlign:"left"}}><strong>{t("Prerequisite conflict")}</strong></span>
              <span style={{fontSize:11,color:color,fontWeight:700,flexShrink:0}}>{validationStripOpen?t("Hide details ▴"):t("Details ▾")}</span>
            </button>
            {validationStripOpen&&(<div style={{marginTop:8,display:"flex",flexDirection:"column",gap:8}}>
              <div><PrereqIssues items={conflicts} catalogue={C} onFocusCourse={focusCourse} variant="full" color={color}/></div>
            </div>)}
          </div>
        )}
        {_isDemo&&<DemoHint id="validation-strip" style={{margin:hasIssues?"8px 0 0":"10px 0 0"}}>{_isTUM?t("Live check against the 120-ECTS, per-category TUM SPO-2024 rules. Updates as you add modules."):t("Live check against the TU Delft MSc AE rules (60–65 EC, PPD, prerequisites). Updates as you add courses.")}</DemoHint>}
      </div>);
    })()}

    <main id="main" aria-label={t("Study plan")} className="app-print-hide" style={{maxWidth:1180,margin:"0 auto",padding:"18px 16px"}}>
      <TimetableClashContext.Provider value={tt.clashCodes}>
      {toastEl}
      {undoToastEl}
      {guideEl}
      <div role="status" aria-live="polite" className="sr-only">{restructureAnnouncement}</div>
      {showStructurePicker&&(
        <StructurePicker
          config={planStructureConfig}
          rules={getRulesConfig()}
          loading={!catalogueReady}
          onChoose={function(mode,count){
            setStructureMode(mode);
            setPeriodCount(count);
            // Carry the thesis to the last semester of the structure just
            // chosen — picking part-time otherwise leaves it in Sem 4.
            setPlanA(function(prev){return pinThesis(prev,count,splitCourseCodes,intakeOffset);});
            setPlanB(function(prev){return prev?pinThesis(prev,count,splitCourseCodes,intakeOffset):prev;});
            trackEvent("structure_selected",{mode:mode,periodCount:count});
          }}
        />
      )}
      {restructureOpen&&(
        <RestructureDialog
          n={n}
          config={planStructureConfig}
          rules={getRulesConfig()}
          completedCredits={completedCredits}
          completedCodes={completedCodes}
          planA={planA}
          planB={planB}
          splitCourseCodes={splitCourseCodes}
          previewMoves={previewRestructureMoves}
          offset={intakeOffset}
          buildPlan={buildRestructuredPlan}
          runValidation={runValidation}
          onConfirm={confirmRestructure}
          onClose={function(){setRestructureOpen(false);}}
        />
      )}
      <div className="planner-cols" style={{display:"flex",gap:20,alignItems:"flex-start"}}>
      <div style={{flex:1,minWidth:0}}>
      <div className="utility-row" style={{display:"flex",gap:14,flexWrap:"wrap",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
        <div style={{display:"flex",gap:14,alignItems:"center",flexWrap:"wrap"}}>
          {tt.available&&<TimetableToggle value={plannerView} onChange={function(v){setPlannerView(v);}}/>}
          {tt.loadFailed&&<TimetableLoadError onRetry={tt.retry}/>}
          {!showTimetable&&(<div
            className="year-tabs"
            role="tablist"
            aria-label={t("Year")}
            onKeyDown={function(e){
              if(e.key!=="ArrowRight"&&e.key!=="ArrowLeft")return;
              e.preventDefault();
              var dir=e.key==="ArrowRight"?1:-1;
              var next=((yv-1+dir+totalYears)%totalYears)+1;
              setYv(next);
              var btn=document.getElementById("year-tab-"+next);
              if(btn)btn.focus();
            }}
            style={{display:"inline-flex",background:P.card,borderRadius:T.rMd,border:"1px solid "+P.borderLt,overflow:"hidden",maxWidth:multiSemesterActive&&totalYears>2?"none":380,flexWrap:multiSemesterActive&&totalYears>2?"wrap":"nowrap"}}
          >{periodsOf(totalYears).map(function(y){return(<button type="button" key={y} id={"year-tab-"+y} role="tab" aria-selected={yv===y} tabIndex={yv===y?0:-1} onClick={function(){setYv(y);}} style={{flex:multiSemesterActive&&totalYears>2?"0 0 auto":1,padding:"10px 16px",fontSize:13,fontWeight:700,cursor:"pointer",border:"none",fontFamily:bd,background:yv===y?P.navy:P.card,color:yv===y?"#fff":P.text2,whiteSpace:"nowrap"}}>{t("Year {n}",{n:y})}</button>);})}</div>)}
          {!_hideFeedback&&!isPublicVisitor()&&_effectiveFeedbackUrl&&<a href={_effectiveFeedbackUrl} target="_blank" rel="noopener noreferrer" onClick={function(){trackEvent("feedback_opened",{from:"planner_toolbar"});}} style={{padding:"10px 18px",background:"#00E676",color:"#04210F",fontSize:13,fontWeight:700,fontFamily:bd,borderRadius:T.rMd,textDecoration:"none",whiteSpace:"nowrap",display:"inline-flex",alignItems:"center",gap:6,border:"1px solid #00C853",boxShadow:"0 0 0 3px rgba(0,230,118,0.25)"}}>{t("Give feedback")}</a>}
          {/* Which term column 1 actually is. Permanently on screen because
              every period label above depends on it. See IntakeBadge.jsx. */}
          <IntakeBadge enabled={intakeEnabled} intake={studentIntake} onChange={function(){setIntakeChangeOpen(true);}}/>
          {multiSemesterActive&&!!structureMode&&planStructureConfig.customMin!==planStructureConfig.customMax&&(
            <button type="button" onClick={function(){setRestructureOpen(true);}} style={{padding:"9px 16px",background:P.card,color:P.text,fontSize:12,fontWeight:700,fontFamily:bd,borderRadius:T.rSm,border:"1px solid "+P.border,cursor:"pointer",whiteSpace:"nowrap"}}>{t("Change structure")}</button>
          )}
        </div>
      </div>

      {showTimetable
        ? <TimetableView tt={tt} courses={C} highlightCode={sgHandoff.highlightCode} planName={t("My plan")} tenantName={tenantName||getActiveTenantSlug().toUpperCase()} onAddCourses={function(items){return addCalendarCourses(items,{catalogue:C,planCodes:tt.planCodes,addManyToPlan:addManyToPlan});}}/>
        : <PlannerPeriodGrid multiSemesterActive={multiSemesterActive} n={n} baseCount={planStructureConfig?.baseCount??4} yv={yv} periodsPerYear={periodsPerYear} displayPlan={displayPlan} expandedEmptyYears={expandedEmptyYears} setExpandedEmptyYears={setExpandedEmptyYears} getRulesConfig={getRulesConfig} pinnedEcByQuarter={pinnedEcByQuarter} _mist={_mist} intakeOffset={intakeOffset} browse={browse} revealBrowse={revealBrowse} conflicts={conflicts} tryRemove={tryRemove} chQ={chQ} C={C} completedInPlanCodes={completedInPlanCodes} focusCode={focusCode} splitCourseCodes={splitCourseCodes} splittableCourseCodes={splittableCourseCodes} toggleThesisSplit={toggleThesisSplit} plan={plan} Y2Q1Selector={Y2Q1Selector} y2q1={y2q1} setY2q1={setY2q1} thName={thName}/>}

      {/* The "AI Recommendations" accordion that used to sit here is gone
          (AiSuggestionsPanel.jsx, deleted 2026-09-22). Plan A's AI now lives
          entirely inside Browse: the ✦ button in the filter bar asks, and
          AiSuggestionsBlock renders the answer above the results. */}

      {/* Browse sits below the whole period grid, so adding a course means
          scrolling away from the numbers that say whether it fits. The strip
          keeps them on screen — reading the SAME quarterBands() call the
          column headers read, never its own sum (§2 of the W12 plan).
          displayPlan, matching the memo pinnedEcByQuarter is built from; it is
          identical to `plan` on every branch where the Year-1 grid renders
          (App.jsx's own note above that grid).
          #browse-panel-b deliberately gets NO strip: its SemesterGrid sits
          directly above it in the same column, so the numbers are never
          scrolled off; it would need a planB-scoped pinned map that nothing
          memoizes, which is the second-path-to-the-same-number problem this
          strip exists to avoid; and Plan B is hidden entirely on the one
          tenant that auto-opens Browse (hidePlanB). */}
      {browse&&(<div id="browse-panel"><QuarterEcStrip rows={quarterBands({plan:displayPlan,quarters:periodsOf(n),rules:getRulesConfig(),n:n,pinnedEcByQuarter:pinnedEcByQuarter,stretched:isStretchedPlan(getRulesConfig(),n)})} n={n} offset={intakeOffset}/><DemoHint id="browse-electives">{_isTUM?t("Filter the full SPO-2024 module catalogue by category, ECTS, and semester."):t("Filter the full elective catalogue by category, EC, and quarter.")}</DemoHint><BrowseElectives courses={C} plan={plan} filterProfile={browseFilterProfile} onFilterProfileToggle={toggleFilterProfile} track={track} profile={profile} _isTUDelft={_isTUDelft} _isTUM={_isTUM} onAdd={addToPlan} onAddCustom={onAddCustom} passedCodes={completedCodes} completedCredits={completedCredits} periodCount={n} offset={intakeOffset} preferenceText={preferenceText} fitContext={browseFitContext} rememberFilters={_browseRememberFilters&&!_browseAlwaysOpen} peerCounts={peerCountByCode} seedSearch={restructureSeed} onSeedConsumed={setRestructureSeed} seedCodes={sgHandoff.seedCodes} onSeedCodesCleared={sgHandoff.setSeedCodes} initialState={sgHandoff.initialState} onInitialStateConsumed={sgHandoff.setInitialState}/></div>)}
      </div>
      <aside className="validation-sidebar" style={{width:300,flexShrink:0,position:"sticky",top:76,display:"flex",flexDirection:"column",gap:12}}>
        <PlanChecklist {...checklistProps} onFixConflicts={fixConflicts} onFocusCourse={focusCourse}/>
        {(function(){var statTiles=[{v:_ecNow.toFixed(1)+" / "+_ecTarget,l:t("Total EC")}].concat(_isTUDelft?[{v:ppdEC.toFixed(1),l:t("PPD EC")}]:[]);return(<div className="stats5" style={{background:P.card,borderRadius:T.rCard,padding:14,border:"1px solid "+P.borderLt,display:"grid",gridTemplateColumns:"repeat("+statTiles.length+",1fr)",gap:10}}>{statTiles.map(function(item){return(<div key={item.l} style={{textAlign:"center"}}><div className="tum-num" style={{fontSize:18,fontWeight:700,color:P.navy,fontFamily:bd,lineHeight:1,letterSpacing:-0.5}}>{item.v}</div><div style={{fontSize:9,color:P.text3,fontFamily:bd,fontWeight:600,marginTop:4,letterSpacing:0.6,textTransform:"uppercase"}}>{item.l}</div></div>);})}</div>);})()}
        {!_isDemo&&pendingSubmission&&<div style={{background:P.card,borderRadius:T.rMd,padding:"10px 12px",border:"1px solid "+P.borderLt}}>
          <p style={{fontSize:11,color:P.text2,fontFamily:bd,margin:0}}>{t("Plan submitted. Is your programme office using this?")} <a href={MARKETING_CONTACT_URL} target="_blank" rel="noopener noreferrer" onClick={function(){trackEvent("cta_university_contact",{from:"post_submit"});}} style={{color:P.cyanDk,textDecoration:"underline",textUnderlineOffset:2}}>{t("Tell us")}</a></p>
        </div>}
      </aside>
      </div>
      </TimetableClashContext.Provider>
    </main>
    {/* Hidden printable plan — only visible via @media print */}
    <PrintPlan tenantName={tenantName} academicYearLabel={academicYearLabel} _trackProfileLabel={_trackProfileLabel} multiSemesterActive={multiSemesterActive} n={n} baseCount={planStructureConfig?.baseCount??4} exportGateState={exportGateState} totalYears={totalYears} periodsPerYear={periodsPerYear} displayPlan={displayPlan} intakeOffset={intakeOffset} plan={plan} liveValidation={liveValidation} totEC={totEC} tumY1EC={tumY1EC} tumY2EC={tumY2EC}/>

    <div style={{textAlign:"center",padding:"10px 0 8px",fontSize:10,color:P.text3,fontFamily:bd,borderTop:"1px solid "+P.border,marginTop:8}}>
      &copy; 2025&ndash;{new Date().getFullYear()} Alessandro Miccolo &middot; {t("All rights reserved")} &nbsp;&middot;&nbsp;
      <a href="/legal" style={{color:P.text3,textDecoration:"underline"}}>{t("Privacy & Terms")}</a>
    </div>
    <PhoneProgressBar ec={_ecNow} target={_ecTarget} onOpen={function(){setChecklistSheetOpen(true);}}/>
    {checklistSheetOpen&&(
      <Sheet title={t("Requirements")} onClose={function(){setChecklistSheetOpen(false);}}>
        <div style={{marginTop:12}}>
          <PlanChecklist {...checklistProps} onFixConflicts={function(){setChecklistSheetOpen(false);fixConflicts();}} onFocusCourse={function(code){setChecklistSheetOpen(false);focusCourse(code);}}/>
        </div>
      </Sheet>
    )}
  </div></AiSuggestionsProvider>);
}

export default App;
