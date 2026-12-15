# Catalogue JSON Schema

Used by `scripts/seed-tenant.js` to onboard a new university in one command.

## Full schema

```json
{
  "tenant": {
    "name": "University Name — Programme Name",
    "branding": {
      "primary": "#87003B",
      "navy": "#1A1A2E"
    },
    "rulesConfig": {
      "configVersion": 1,
      "minTotalEC": 60,
      "maxTotalEC": 65,
      "quarterLabel": "Q",
      "intake": { "springOffset": 2 },
      "checkCompulsoryCodes": false,
      "aiHeuristics": { "codePrefix": "AE" },
      "categoryMinimums": [{ "category": "core", "label": "Core modules", "min": 30, "tracks": ["TRACK_CODE"] }],
      "personalCalendar": { "hosts": ["campus.tum.de"], "maxEvents": 3000 }
    },
    "featureFlags": {
      "configVersion": 1,
      "hideReviewDecisions": false,
      "hideCoachAI": false,
      "hideChat": false,
      "hideInbox": false,
      "corporateTheme": false,
      "softTheme": false,
      "demo": false,
      "intakeChoice": false,
      "timetableCatalogue": false,
      "studyguide": false,
      "calendarFeed": false,
      "integrations": false,
      "archiveOfferings": false,
      "catalogueDbMaster": false,
      "studyguideProgrammes": false,
      "studyguideYears": false,
      "lti": false,
      "personalCalendarImport": false,
      "publicApi": false,
      "publicPlanner": false
    },
    "displayConfig": {
      "configVersion": 1,
      "termScheme": { "count": 4, "label": "Q", "labels": ["Q1", "Q2", "Q3", "Q4"], "y1y2Split": false },
      "categoryLabels": {},
      "categoryColors": {},
      "thesisName": "MSc Thesis",
      "aiPromptVocab": { "termWord": "quarter", "trackWord": "specialisation" },
      "feedbackUrl": "https://docs.google.com/forms/d/e/.../viewform",
      "pageTitle": "Study Planner — University",
      "professionSet": "aerospace",
      "officialCourseUrl": "https://studyguide.example.edu/courses/{externalId}",
      "studyguide": { "academicYear": "2026-27" },
      "rulesNotes": ["One extra bullet at the end of the rules window."],
      "copy": { "Select your Track": "Select your programme" }
    }
  },
  "tracks": {
    "TRACK_CODE": {
      "name": "Full track name",
      "profiles": {
        "PROFILE_CODE": "Profile display name"
      }
    }
  },
  "courses": [
    {
      "code": "COURSE-001",
      "name": "Course Full Name",
      "ec": 6,
      "quarters": [1],
      "span": 1,
      "type": "core",
      "tracks": ["TRACK_CODE"],
      "profiles": ["PROFILE_CODE"],
      "tags": ["aerodynamics"],
      "prereqs": [],
      "desc": "Short course description.",
      "assessment": "Written exam.",
      "expectedKnowledge": "BSc-level fluid mechanics.",
      "regRequired": false,
      "category": null,
      "id": null,
      "i18n": { "de": { "name": "...", "desc": "...", "assessment": "...", "expectedKnowledge": "..." } }
    }
  ]
}
```

## Bilingual content (`i18n`)

Optional, additive field for the bilingual EN/DE toggle (docs plan "Bilingual
EN/DE Toggle — TUM Tenant" Phase 1; feature-gated by `featureFlags.bilingualDe`,
TUM-only as of Phase 1). Shape: `{"de": {"<field>": "<German text>"}}` — only
the locales/fields you have translations for; anything omitted falls back to
the English value at render time via `src/lib/i18n.js`'s `localizeEntity()`.
Absent entirely ⇒ the DB column stays untouched by `scripts/seed-tenant.js`
(see its `i18n !== undefined` checks) — **a catalogue with no `i18n` field
needs zero edits and behaves exactly as before this feature existed.**

| Location | Shape | Fields |
|---|---|---|
| `courses[].i18n` | `{"de": {...}}` | `name`, `desc`, `assessment`, `expectedKnowledge` |
| `tracks[code].i18n` | `{"de": {...}}` | `name` |
| `tracks[code].profilesI18n` | `{"de": {"<profileCode>": "German name"}}` | one entry per `profiles[code]` — a sibling map, not nested per-profile, since `profiles` itself is a flat `{code: name}` map |
| `tenant.displayConfig.i18n` (in `<slug>.config.json`) | `{"de": {"categoryLabels": {...}, "termScheme": {"labels": [...]}, "thesisName": "..."}}` | mirrors the English fields of the same name |
| `tenant.rulesConfig.i18n` (in `<slug>.config.json`) | `{"de": {"categoryMinimums": [{"category","label"}], "moduleColumns": [{"key","label"}]}}` | matched back onto the English arrays by `category`/`key`, not array index |

Populated by `scripts/recover-tum-de.js` (git-recovered original German text,
TUM-specific one-off) and `scripts/translate-en-to-de.js` (Gemini MT for
whatever's left); consumed by `scripts/migrations/0005-tum-de-backfill.js`
(DB backfill) and, for the config-block `i18n`, directly by
`scripts/seed-tenant.js`/the tenant-config migrations (no extra plumbing —
`api/_lib/tenantConfigSchema.js`'s `validateTenantConfig` passes unknown
fields through untouched).

## Field reference

### tenant
| Field | Type | Required | Notes |
|---|---|---|---|
| name | string | ✅ | Shown in UI header |
| branding.primary | hex string | — | Header/accent colour — drives `P.cyan`/`P.cyanDk`/`P.cyanLt`/`P.cyanMd` |
| branding.navy | hex string | — | Header background — drives `P.navy`/`P.navyLt`/`P.ink` |
| branding.green | hex string | — | Full institutional accent set (TUM Corporate Design) — drives `P.green`/`P.greenLt`/`P.greenBd` |
| branding.warn | hex string | — | Drives `P.warn`/`P.warnLt`/`P.warnBd` |
| branding.sand | hex string | — | Drives `P.sand` (neutral institutional background tone) |
| branding.blueL | hex string | — | Drives `P.blueL` (secondary light-blue accent) |
| branding.blueLL | hex string | — | Drives `P.blueLL` (tertiary, lighter-blue accent) |
| branding.chrome | hex string | — | Drives `P.chrome` (dark chrome bar/header background) |
| rulesConfig | object | — | EC/workload rules block — see full schema above. Default `{}` (generic 60-65 EC fallback applies) |
| rulesConfig.planStructure | object | — | Multi-semester plan structure config: `{ "modes": ["fullTime","partTime","custom"], "baseCount": 4, "partTimeCount": 8, "customMin": 4, "customMax": 12, "splittableCourseCodes": [] }` — only read when `featureFlags.multiSemester` is on; absent block disables the feature entirely (`src/lib/planStructure.js`). Optional `periodsPerYear` (integer 2-6): on a non-TUM tenant with `multiSemester` on, it switches the planner to the year layout — one year tab per `periodsPerYear` periods, slot labels inside a tab, `Y{y} Q{q}` wherever a period shows without a year (`isYearLayout()` in `src/lib/tenantFlags.js`, IDE spec S3). Absent → today's layout; TUM-family tenants ignore it |
| rulesConfig.categoryMinimums[].tracks | string[] | — | Scopes one minimum to students on these tracks (`src/lib/scopeRules.js`, applied by the client `getRulesConfig`, the server `getServerRulesConfig`, Browse "What I still need" and admin coverage). Absent or `[]` = every track. When any entry names tracks, the scoped rules also carry `trackCode`, which turns on the `not_open_to_track` warning. Only `tudelft-ide` sets it (IDE spec S4.1) |
| rulesConfig.checkCompulsoryCodes | boolean | — | Computes `expectedCompulsoryCodes` (so `missing_compulsory` fires) even when `categoryMinimums` is set. Default `false`: a tenant with `categoryMinimums` skips that check, as TUM does (IDE spec S4.2) |
| rulesConfig.aiHeuristics.codePrefix | string | — | Course-code prefix the AI prompt names as real codes (1-8 uppercase letters/digits), on both `/api/chat` and `/api/agent`. Default `"AE"`; TUM-family (`quarterLabel: "Sem"`) always says `"MW"` (IDE spec S10) |
| rulesConfig.search | object | — | Ranked course search in Browse: `{ "enabled": false, "weights": { "code": 10, "name": 6, "tags": 4, "desc": 1.5, "assessment": 1, "expectedKnowledge": 0.5 } }`. `enabled` is the rollout switch, and it lives here rather than in `featureFlags` on purpose: `hydrateTenantConfig` enumerates flags into named exports and never hands the student client a generic bag, so a new flag key would read `undefined` forever. `weights` is a partial override merged over the defaults in `src/lib/search/fields.js`; unknown keys are ignored, and a translated field (`desc_de`) inherits its base field's weight. Absent block = search off, legacy substring matching. `docs/course-search-plan.md` §6.1, §14 |
| featureFlags | object | — | UI feature toggles (booleans only) — see full schema above. Default `{}` |
| featureFlags.multiSemester | boolean | — | Enables the multi-semester plan structure (variable period count, structure picker, thesis split). Default `false`; requires a `rulesConfig.planStructure` block to take effect |
| featureFlags.softTheme | boolean | — | Renders this tenant's *student* surface in the "Cool mist" variant — DM Sans, soft radii, real shadows, glass chrome, category chips (`DESIGN.md` → "TU Delft · Cool mist", `src/styles/tokens.css`). On for `tudelft`, `tum` and `tum-sandbox` — i.e. every slug in `MIST_SLUGS`, so each one has an explicit switch rather than relying on the fallback. **Wins over `corporateTheme`**, so a row carrying both still produces exactly one look and no half-applied combination exists (`src/lib/tenantFlags.js`'s `hydrateTenantConfig`). Turning it off is the rollback: TU Delft falls back to `corporateTheme`'s flat look, which is what it shipped with. Pre-hydration the URL decides instead, from `MIST_SLUGS` in `src/lib/tenant.js` — so the key is a kill switch, not the enabler, and deleting it leaves `tudelft` on mist. Scoped to student routes only: `/admin/*`, `/owner`, `/legal`, `/changelog`, `/security` and `/shared/*` stay flat whatever this says (`mistThemeVariant()`) |
| featureFlags.advisorRecovery | boolean | — | Enables the advisor "Pacing risk" tab and its `pacing-risk`/`recovery-plan` admin API actions (`docs/archive/advisor-recovery-workflow-plan.md`). Default `false`; on only for `tum-sandbox` today |
| rulesConfig.advisorRosterMode | `"submitted"` \| `"all_plans"` \| `"opt_in"` | — | Which students appear in the advisor pacing-risk roster (`api/_lib/pacingRisk.js`'s `resolveRosterMode`). Default `"submitted"` (only students who submitted a plan — the pre-existing cohort-view privacy model); `"all_plans"` shows every plan with ≥1 course, no submission required (needed on `tum-sandbox` since TUM's `hideSubmit:true` means students rarely submit); `"opt_in"` reads a per-plan consent marker, query implemented but no student-facing UI ships it yet |
| rulesConfig.intake | object | — | Autumn/spring intake: `{ "springOffset": 2 }`. The offset is HALF A YEAR EXPRESSED IN THIS TENANT'S OWN PERIODS — 1 for a 2-semester year (TUM), 2 for a 4-quarter year (TU Delft) — and re-anchors a spring student's plan columns onto the catalogue's fixed calendar slots (`src/lib/planStructure.js`'s `intakeOffset`). Declared per tenant, never derived from the calendar. A missing block, or a non-integer/negative value, means offset 0 — the tenant behaves exactly as it did before intakes existed, rather than half-shifting. Only read when `featureFlags.intakeChoice` is on |
| featureFlags.prereqsEnforced | boolean | — | Unmet prerequisites block export/submit and render red (`true`) or are advisory amber notes (`false`). Absent → `!isTUM`. Read by the client (`src/lib/tenantFlags.js`) and the server AI (`api/_lib/rulesConfig.js`). `tudelft` set to `false` on 2026-09-18: the scraped prereqs are TU Delft "recommended prior knowledge", not rules |
| featureFlags.exportAdvisoryOnly | boolean | — | Export PDF never opens the gate modal; open findings print on the PDF under "Remarks" and an incomplete plan gets a DRAFT banner. Also shows the header Export button. Default `false` (TUM keeps the modal) |
| featureFlags.hidePlanB | boolean | — | Hides every Plan B entry point (ActionsMenu item, split trigger). Plan B data and `activeVariant` untouched. Default `false` |
| featureFlags.timetable | boolean | — | Turns on the student timetable (`api/timetable.js` 404s when off). Needs `rulesConfig.timetable.slotsPerYear` too. The admin editor ignores it. Default `false` |
| featureFlags.timetableCatalogue | boolean | — | Whole-catalogue timetable (timetable spec 2026-10-04 T6): the admin Timetable page's "All courses" tab with `GET /api/admin/timetable-catalogue` (404 when off, checked before any read), and the student "All courses" view inside the timetable (needs `timetable` on too). Exactly `true` turns it on. Default `false` in every config; flip with `/tenant-flag` |
| featureFlags.calendarFeed | boolean | — | Timetable calendar subscription (`docs/plans/2026-10-04-timetable-next-spec.md` §6.2, T2): `GET /api/calendar/<token>.ics` and the `feed-create`/`feed-revoke` actions of `api/timetable.js` 404 unless it is `true` (and `featureFlags.timetable` + `rulesConfig.timetable.slotsPerYear` hold); the student "Subscribe" block in the calendar sheet only renders with it. Absent = off. Turning it off kills every existing link at once (the links stay stored and work again when it is turned back on; "New link"/"Turn off link" revoke individually). `false` on every tenant; the founder flips it with `/tenant-flag` |
| featureFlags.integrations | boolean | — | Integration core (`docs/integrations/03-spec.md` §I1): the admin Settings → Integrations page and every `/api/admin/integrations-*` admin action (404 unless exactly `true`, checked before any read), and whether the integrations cron (`/api/admin/integrations-cron`, every 10 min) processes this tenant's connections. Connections and their secrets are created only with `scripts/integration-connection.mjs`. `false` on every tenant; the founder flips it with `/tenant-flag`, `tum-sandbox` first |
| featureFlags.personalCalendarImport | boolean | — | Student "Connect your TUMonline calendar" (`docs/integrations/03-spec.md` §I3): the connect sheet in the timetable's calendar sheet, the "TUMonline" overlay layer, and `/api/personal-calendar` (404 unless exactly `true` **and** `rulesConfig.personalCalendar.hosts` is non-empty, checked before any read). Needs `PERSONAL_FEED_KEY_V1`/`_CURRENT` and `PERSONAL_FEED_FP_KEY` in the environment (503 `personal_feed_key_missing` otherwise). Stores the student's link AES-GCM sealed; links unused for 180 days are deleted by the integrations cron. `false` on every tenant; the founder flips it with `/tenant-flag`, `tum-sandbox` first, after the live proof |
| rulesConfig.personalCalendar | object | — | `{ hosts: string[], maxEvents?: int }` for I3. `hosts` is the SSRF allowlist for students' pasted feed links (lowercase DNS names only, ≤ 10; no IP literal, port or scheme — validated in `api/_lib/tenantConfigSchema.js`); the exact TUMonline feed host is unverified until read from a real published link (`cal.tum.app` is a third-party proxy and must NOT be listed). `maxEvents` (1–10000, default 3000) caps the parsed events per feed (`too_many_events`). `tum`/`tum-sandbox`: `["campus.tum.de"]`, 3000; absent elsewhere (= feature off) |
| featureFlags.publicApi | boolean | — | Public read API (`docs/integrations/03-spec.md` §I4, contract `docs/integrations/openapi.yaml`): `GET /api/v1/*` answers 404 for every key of this tenant unless it is exactly `true` (checked right after the key, before any read), and the admin "API keys" tab of Settings → Integrations with `/api/admin/integrations-api-key*` (which also need `integrations`). Keys are issued there or with `scripts/api-key.mjs`, only to the tenant's own university (F6). Flipping it on needs the university's written OK, the same posture as `tenants.mcp_public`. `false` on every tenant; the founder flips it with `/tenant-flag`, `tum-sandbox` first |
| featureFlags.publicPlanner | boolean | — | Public planner (cold-outreach demo): the planner opens without sign-in. Server-only authority: `canReadCatalogue` (`api/_lib/courseRows.js`) serves `/api/courses` to a signed-out caller only when it is exactly `true` (per-IP rate key); the study guide, AI, plan saving and peer stats stay sign-in only, so a visitor's plan lives in their browser. The client also needs the slug on `PUBLIC_PLANNER_SLUGS` (`src/lib/publicPlanner.js`) or `SignInGuard` still redirects. `true` on `tudelft-ide` only (founder, 2026-10-21; the IDE pilot was cancelled); absent elsewhere |
| rulesConfig.timetable.slotsPerYear | int | — | Catalogue slots per academic year for the timetable anchor maths: `tum`/`tum-sandbox` 2 (WS=1, SS=2), `tudelft`/`tudelft-ide` 4 (Q1..Q4). Read in `api/_lib/timetableData.js`, never inferred |
| featureFlags.hidePrereqStrip | boolean | — | Hides the planner's consolidated validation strip when its only content is prerequisite conflicts; a timetable clash or the demo hint still renders it. Default `false` |
| featureFlags.guideAutoOpen | boolean | — | Whether the student guide opens by itself on first arrival at the planner. Default `true` for tenants with a guide; the GuideButton is unaffected |
| featureFlags.hideProfileFilter | boolean | — | Removes the Browse "My profile / All profiles" toggle and passes `filterProfile=false` to Browse, so nothing is hidden by profile. The persisted `filterProfile` value is left alone. Default `false` |
| featureFlags.browseDefaultOpen | boolean | — | Opens the Browse panel once, after the saved plan has loaded, when the plan holds no electives. Emits `browse_opened {from:"auto_empty_plan"}`. Default `false` |
| featureFlags.browseAlwaysOpen | boolean | — | Widens `browseDefaultOpen`: drops its "plan holds no electives" condition, so Browse auto-opens on every first planner arrival. No effect unless `browseDefaultOpen` is also on. The auto-open still fires at most once per mount and still emits `browse_opened`, with `from:"auto_arrival"` when the plan already had electives and `from:"auto_empty_plan"` when it did not. Default `false` |
| featureFlags.aiInBrowse | boolean | — | Moves the AI suggestions into the Browse panel: a "✦ Suggest for me" button in the filter bar and a "Suggested for you" block above the results, using the same Add button as every other Browse card. The separate "AI Recommendations" accordion above Browse is hidden. Plan B's own AI block is unaffected. Default `false` (today's accordion) |
| featureFlags.resumeAtPlanner | boolean | — | On entry with no explicit `?step=` in the URL, sends a returning student whose saved plan already holds at least one elective straight to the planner (step 3) instead of the wizard step they last left. One-shot per mount; a deep link, Back/Forward, or a Home click always wins. Default `false` |
| featureFlags.hideFeedback | boolean | — | Hides the toolbar "Give feedback" link (planner header). The post-export `ExportFeedbackPrompt` is unaffected — this only gates the always-visible toolbar entry point. Default `false` |
| featureFlags.intakeChoice | boolean | — | Enables the first-run autumn/spring picker and the admin intake correction. Default `false`; requires a `rulesConfig.intake` block to do anything. **Set the offset before turning this on** — a student who answers while `springOffset` is missing is recorded as spring but planned at offset 0. Since 2026-09-08 they can re-answer themselves, so this is recoverable rather than an admin ticket, but the plan is still silently mis-anchored until someone notices |
| displayConfig | object | — | Term labels, category labels/colors, thesis name, AI-prompt vocabulary — see full schema above. Default `{}`. **`aiPromptVocab.trackWord` is currently read by nothing** (verified 2026-09-08): it used to hydrate a `_trackWord` export in `src/lib/tenantFlags.js` that had no consumers, and that export has been removed. The word the admin UI actually renders comes from `useAdminTenant`, fed by the server. Setting it here has no effect — it is kept in the tenant configs only so the block stays a faithful record of the tenant's vocabulary. `aiPromptVocab.termWord` IS live (`src/App.jsx:2166,2502`) |
| displayConfig.feedbackUrl | string | — | Per-tenant override for the "Give feedback" / "Share feedback" links and the post-export feedback prompt, which otherwise all share the single `VITE_FEEDBACK_URL` env var. Read via `_hydratedDisplayConfig.feedbackUrl` in `src/App.jsx` and `src/components/SubmitModal.jsx`; falls back to `VITE_FEEDBACK_URL` when unset. No pre-hydration default needed — the env var already covers the pre-hydration case |
| displayConfig.pageTitle | string | — | Browser tab title, set once the tenant hydrates (`hydrateTenantConfig`). Absent → the title `index.html` ships (IDE spec S8.4) |
| displayConfig.copy | object | — | Per-tenant English wording: `{ "<English source string passed to t()>": "<replacement>" }`. Loaded into `src/lib/i18n.js` through `setCopyOverrides`; `t()` looks the source up here first, then applies the German bundle and `{var}` interpolation as usual. Every key must be a literal `t("…")` argument somewhere under `src/` (IDE catalogue test 7) |
| displayConfig.rulesNotes | string[] | — | Extra bullets at the end of the rules window (`RulesModal.jsx`), rendered as given (IDE spec S8.2) |
| displayConfig.professionSet | `"aerospace"` \| `"ide"` | — | Which career list the About You step and the planner read (`src/data/professionSets.js`). Absent → `"aerospace"` (IDE spec S9) |
| displayConfig.officialCourseUrl | string | — | https template for a course's page on the university's own site, with `{externalId}` replaced by the course's external id. The study guide's "Official page" link uses it when no imported source URL exists (`api/_lib/studyguide/guideData.js`). Absent → no link. Validated: https and must contain `{externalId}` |
| displayConfig.studyguide.academicYear | string | — | The academic year the study guide shows, e.g. `"2026-27"` (four digits, dash, two digits). Absent or invalid → the planner's clock rule (turns in September), `src/lib/studyguide/academicYear.js` (studyguide spec §4.6) |
| displayConfig.studyguide.legacyTrackRedirects | object | — | Old study-guide track URLs → the programme/regulation page that replaced them, e.g. `{ "DFI": "programme/dfi", "SPD24": "programme/spd/regulation/TER-2026-27-SPD2024" }` (`tudelft-ide` only; studyguide-next spec §5.2, slugs and code from archive spec §17.1 A-4). Read by the guide's `track` action only while `featureFlags.studyguideProgrammes`, `archiveRegulations` **and** `archiveOfferings` are on; it then answers `{ "redirect": { "path": … } }` whether or not a `tracks` row exists (`api/_lib/studyguide/programmeData.js`). Validated: keys are track codes, values match `programme/<slug>[/regulation/<code>]` |
| featureFlags.studyguide | boolean | — | Turns on the private study guide at `/:slug/guide` (client `_studyguide`, server `canReadCatalogue` surface `studyguide`). Off → the guide 404s. Flip with `/tenant-flag` (studyguide spec §13) |
| featureFlags.lti | boolean | — | Turns on the LTI 1.3 tool (Moodle / Brightspace launch + deep linking, `docs/integrations/03-spec.md` §I5) for this tenant's registered `lti_platforms` rows. Server-only: read by `api/_lib/lti/platforms.js` (`isPlatformUsable`) on every `/api/lti/*` request, never by the student client. Off (or absent) → `login`, `launch` and every later step answer the same 404 as an unknown platform. Never takes effect on a `pseudonymousStudents` tenant (v1 scope). `false` on every tenant; flipping it needs the university's written OK (same posture as `tenants.mcp_public`) and a `live` platform registered with `scripts/lti-platform.mjs` |
| featureFlags.archiveOfferings | boolean | — | Server-only (never reaches the student client). Turns on the course-archive timetable link writers: the admin timetable term save, course save and `scripts/timetable-import.mjs` append `timetableLinkStatements` (`api/_lib/archive/timetableLinks.js`) to their batch, so every timetable term carries its `academic_term_id` and every session/exam its `offering_id` (archive spec §5.3, §6 A3). Off → today's writes, new rows keep NULL links. **Flip only after migrations 0060, 0061 and 0062 ran on that database** — the writers name the 0062 columns — **and run `node scripts/migrations/0062-timetable-archive-links.js --relink --tenant <slug>` right before the flip** (mandatory: with the flag off, a term whose year/slot changed keeps stale links; --relink recomputes all of them). Default `false` |
| featureFlags.catalogueDbMaster | boolean | — | Reserved, no reader yet (archive spec §7 A3, decision 5): with it on, the database becomes the catalogue master and `scripts/catalogues/<slug>.json` a snapshot. The DB-master wiring (`catalogue-patch.mjs` DB mode, `catalogue-export.mjs`, the seed script's refusal) is not built yet. It never decides whether a write is logged: every admin course/details write appends a `course_changes` row whatever it says. Default `false` |
| featureFlags.studyguideProgrammes | boolean | — | Study guide S2 (studyguide-next spec §6.2, §8.2): programme and regulation pages, the landing's programme list, and "Part of" / "Offered" on course pages, read from the archive tables (`programmes`, `regulations`, `regulation_courses`, `academic_terms`, `course_offerings`) with raw tenant-scoped SQL in `api/_lib/studyguide/programmeData.js`. Needs `featureFlags.archiveRegulations` and `featureFlags.archiveOfferings` on as well (regulation rules are empty until archive A2; `archiveOfferings` is the only machine-checkable sign that archive A3's `academic_terms`/`course_offerings` exist — fail closed rather than 500). Off (or either archive flag off) → every guide response byte-identical to before S2, the `programme`/`regulation` actions 404, no archive table is read. **Flip only after archive migrations 0053–0055, 0057–0059 and 0060–0062 ran on that database**, in the archive's order (`tum-sandbox` → `tudelft` → `tum` → `tudelft-ide`); the index cache makes a flip visible within 300 s. Default `false` |
| featureFlags.studyguideYears | boolean | — | Study guide S3 (studyguide-next spec §6.3, §8.3): `?year=YYYY-YY` on the course, programme and regulation pages — a course as of the end of an academic year, rebuilt from `course_changes` (only the fields the guide shows), the offerings of that year from `course_offerings`, the programme regulation for students starting then, and the year switcher with its "no record" states. Needs `featureFlags.archiveOfferings` on as well (archive A3 created `course_changes`, `academic_terms` and `course_offerings` together; fail closed rather than 500); programme and regulation years also need S2's three flags. Off (or `archiveOfferings` off) → `year` is ignored and every guide response is byte-identical to before S3 (`api/_lib/studyguide/yearData.js`, `api/studyguide/[action].test.js`). **Turn on only for a tenant whose `course_changes` baseline exists** (`0061 --baseline`); years before it answer "no record". Server-only. Default `false` |

All 3 blocks are validated via `api/_lib/tenantConfigSchema.js` (`validateTenantConfig`) before insert; an invalid block logs a warning and falls back to `{}` rather than failing the whole seed. See `db/schema.js` (`tenants.rulesConfig`/`featureFlags`/`displayConfig`, jsonb columns) and `docs/archive/multitenant-plan.md` Phase 1. All three blocks are consumed today: `branding.*` by `src/lib/theme.js`'s `applyBranding()`, `rulesConfig`/`displayConfig` by the client rules/labels layer (`src/lib/validation.js`, `courseHelpers.js`, `tenantFlags.js`) and admin reports, and — since v0.22.0.0 — `featureFlags.multiSemester` + `rulesConfig.planStructure` by both client (`src/lib/tenantFlags.js`, `src/lib/planStructure.js`) and server (`api/plans.js`, `api/_lib/chatHandler.js`, `api/_lib/agentHandler.js`).

### tracks[code]
| Field | Type | Required | Notes |
|---|---|---|---|
| name | string | ✅ | |
| profiles[code] | string | — | Map of profile code → display name |
| i18n | object | — | Bilingual override for `name`, see "Bilingual content" below |
| profilesI18n | object | — | Bilingual overrides for `profiles[code]`, see "Bilingual content" below |

### courses[]
| Field | Type | Required | Notes |
|---|---|---|---|
| code | string | ✅ | Unique within tenant. Use department codes. |
| name | string | ✅ | |
| ec | number | ✅ | Credits (ECTS, credits, units — use native system) |
| quarters | int[] | ✅ | Which quarters/semesters the course runs in (1-based) |
| span | int | — | How many quarters it spans (default 1) |
| type | "core" \| "profile" \| "elective" | ✅ | |
| tracks | string[] | — | Track codes this course belongs to |
| profiles | string[] | — | Profile codes this course belongs to |
| tags | string[] | — | Keywords for AI suggestions |
| prereqs | string[] | — | Course codes that must come earlier |
| desc | string | — | 1-2 sentence description |
| assessment | string | — | How the course is assessed |
| expectedKnowledge | string | — | Prior knowledge students need |
| category | "ppd" \| "me" \| null | — | Special course category |
| regRequired | boolean | — | Mandatory for all students |
| id | int | — | External ID from university course guide |
| discontinued | boolean | — | Retired by the university: never offered as new, kept in saved plans (`src/lib/courseLifecycle.js`). Omitted ⇒ the column is left as is on a re-seed |
| replaces | string[] | — | Predecessor codes this course succeeds. One code = a rename/equivalence; two or more = a merge. Omitted ⇒ the column is left as is on a re-seed |
| meta | object | — | Free-form per-course extras, e.g. `{"earliestPeriod": 7}` for a graduation project. Omitted ⇒ `{}` on insert, left as is on a re-seed |
| i18n | object | — | Bilingual overrides, see "Bilingual content" below. Default: column untouched |

## Quarter mapping

Map your university's schedule to 1–4 quarters. Example for a semester-based system:

```
Q1 → Semester 1 (Sep–Jan)
Q2 → Semester 1 (Sep–Jan) — same quarter, different period
Q3 → Semester 2 (Feb–Jun)
Q4 → Semester 2 (Feb–Jun) — same quarter, different period
```

Or for trimester:
```
Q1 → Period 1 (Oct–Dec)
Q2 → Period 2 (Jan–Mar)
Q3 → Period 3 (Apr–Jun)
Q4 → (reserve for thesis / internship)
```

## Example: minimal POLIMI stub

```json
{
  "tenant": {
    "name": "Politecnico di Milano — MSc Aerospace Engineering",
    "branding": { "primary": "#87003B" }
  },
  "tracks": {
    "AEROSP": {
      "name": "Aeronautical Engineering",
      "profiles": {
        "ASD": "Aeronautical Systems Design",
        "AVD": "Aeronautical Vehicle Design"
      }
    },
    "SPACE": {
      "name": "Space Engineering",
      "profiles": {
        "SPE": "Space Propulsion"
      }
    }
  },
  "courses": [
    {
      "code": "AER-004",
      "name": "Aerodynamics",
      "ec": 8,
      "quarters": [1],
      "type": "core",
      "tracks": ["AEROSP"],
      "prereqs": [],
      "desc": "Subsonic and transonic aerodynamics fundamentals.",
      "tags": ["aerodynamics", "CFD"]
    }
  ]
}
```

Seed it with:
```bash
node scripts/seed-tenant.js polimi scripts/catalogues/polimi.json
```
