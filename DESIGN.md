# Design System — ae-planner

> Created by `/design-consultation` on 2026-06-21; split into per-tenant sections on
> 2026-09-11. The app is multi-tenant: brand primary/navy are swapped at runtime via
> `src/lib/theme.js → applyBranding()` from `tenants.branding`, and the *visual treatment*
> (radius, shadow, type, surface) is picked per tenant by a theme variant. Two variants
> are defined below; a tenant gets exactly one:
>
> | Variant | Where | Selector | Section |
> |---|---|---|---|
> | `mist` | **Every student surface** — `/tudelft`, `/tum`, `/tum-sandbox`, `/tudelft-ide` — **and every admin console** (`/admin/<slug>/*`, since 2026-09-29) | `html[data-theme="mist"]` | [Cool mist](#tu-delft--cool-mist) |
> | `flat` | TUM's non-student, non-admin routes | `html[data-tenant="tum"]:not([data-theme="mist"])` | [TUM Corporate Design](#tum-corporate-design) |
>
> **Changed 2026-09-11:** TUM's student surface moved to mist as well (founder's
> call). The variant is now decided per *route*, not per tenant: `MIST_SLUGS`
> lists both slugs, and `mistThemeVariant()` withholds mist from the neutral pages,
> where the flat treatment still applies. **Changed 2026-09-29:** the admin console
> follows its tenant's variant (admin redesign, `docs/design/admin-redesign-plan-2026-09-29.md`).
>
> The variant is derived in `src/lib/tenantFlags.js` (`_themeVariant`) from the tenant's
> `feature_flags`: `softTheme` → `mist`, else `corporateTheme` → `flat`, else `default`.
> Coordinator, owner, legal, changelog and security pages are tenant-neutral and
> never receive `data-theme` (see `mistThemeVariant()` in `src/lib/tenant.js`).

## Product Context
- **What this is:** AI-assisted MSc study planner — build a faithful plan (120 ECTS) with live category-minimum validation, prerequisite checks, and AI module suggestions.
- **Who it's for:** MSc Aerospace Engineering students at TUM and TU Delft; department/faculty stakeholders viewing demos.
- **Space/industry:** University degree-planning tools (uAchieve, Buckeye Degree Planner, OSU/Pitt planners).
- **Project type:** Institutional web app (data-dense planner grid) + a poster-style landing.

## Shared rules (both tenants)
- **Spacing:** base unit 8px (4px sub-step allowed). Scale 2xs(2) xs(4) sm(8) md(16) lg(24) xl(32) 2xl(48) 3xl(64). Compact inside the planner grid; comfortable on landing.
- **Layout:** planner = n period columns (4 by default, years-as-rows behind `featureFlags.multiSemester`) + a right validation rail (~300px). Max content width 1180px. Phone (≤700px): columns stack, the rail becomes a bottom sheet, every tap target ≥ 44×44px.
- **Motion:** minimal-functional. Easing enter `ease-out`, exit `ease-in`, move `ease-in-out`. Duration micro 50–100ms (hover/press) · short 150–250ms (selected state, validation update) · medium 250–400ms (overlay). No scroll-driven or decorative animation; `prefers-reduced-motion` removes transitions.
- **Motion exception (2026-09-18, founder-approved):** planner-arrival glide to the auto-opened Browse panel runs 1000 ms ease-in-out after a 700 ms hold (src/lib/animateScroll.js). Functional orientation, not decoration; reduced-motion jumps instantly.
- **Tokens in code:** colour comes from `P` in `src/lib/theme.js` (mutated per tenant by `applyBranding()` and, for `mist`, `applyThemePalette()`); geometry, shadow and font stacks come from `T` in the same file, each a `var(--…)` string resolved by `src/styles/tokens.css`. Components never hardcode a radius, a shadow, or a hex — a literal `borderRadius: 0` or `boxShadow: "0 1px …"` on the student surface is a defect.
- **Fonts are self-hosted** via `@fontsource` (`src/main.jsx` for Inter, `src/styles/corporateFonts.js` for Arimo + IBM Plex Mono, `src/styles/mistFonts.js` for DM Sans). The production CSP is `font-src 'self' data:`, so a `fonts.googleapis.com` link never loads in prod.
- **Print/PDF is frozen.** Every `mist` rule sits under `@media screen`; the `#print-plan` sheet in `index.html` keeps its own typography and tokens until the founder decides otherwise.
- **Vetta mark (2026-10-20, founder-approved):** Vetta's own brand is the mountain logo, `src/components/VettaMark.jsx` — navy `#1B1340` peaks with a violet `#6932EB` summit on light, white with a yellow `#FFD635` summit on dark; the favicon and touch icon put the dark version on a violet `#2A1470` tile. These are the one sanctioned hex literals: the mark is fixed artwork and must not follow `P`, which turns TUM blue on `/tum`. University logos (TUM, TU Delft) still lead every tenant header; the mark shows where Vetta itself speaks (generic header, admin rail, ID-account join page, browser tab).
- **Accessibility:** WCAG AA contrast for every ink × surface pair; a visible focus ring on every interactive element (token `--focus-ring`); `Escape` closes menus and modals.

---

## TUM Corporate Design

North star: **"this looks like sanctioned TUM software, not a startup tool."**

**Scope narrowed 2026-09-11.** This section now governs TUM's **admin console,
coordinator workspace and non-student routes** — everywhere `data-theme="mist"`
is absent. TUM's student surface renders [Cool mist](#tu-delft--cool-mist) like
TU Delft's. Everything below still describes the flat treatment accurately; only
where it applies has changed. `src/styles/tum-theme.css` carries a
`:not([data-theme="mist"])` guard on every selector for exactly this reason —
its rules win with `!important` and would otherwise cancel mist outright.

### Aesthetic Direction
- **Direction:** Institutional / Utilitarian — TUM Corporate Design.
- **Decoration level:** Minimal. Flat color blocks only. **No shadows, no gradients, no texture.**
- **Mood:** Serious, precise, official. Engineering rigor over friendliness. Each choice removes a "startup tell" (rounded corners, soft shadows, trendy display fonts).
- **Reference sites:** https://www.tum.de/en/ (chrome, wordmark, flat color blocks, Helvetica); TUM Corporate Design palette.

### Typography
- **Display/Hero:** Arimo 700 — metric-identical to Helvetica/Neue Helvetica (TUM's real typeface), license-free.
- **Body:** Arimo 400/500 — same family; institutional, neutral grotesque.
- **UI/Labels:** same as body (Arimo 600 for emphasis).
- **Data/Tables:** IBM Plex Mono (tabular figures) — for ECTS credits, module codes, totals. Precise, engineering character.
- **Code:** IBM Plex Mono.
- **TUM tenant stack:** `"Helvetica Neue", Arimo, Helvetica, Arial, sans-serif` — renders true Helvetica where present (exactly TUM's look); Arimo is the webfont fallback.
- **Loading:** self-hosted `@fontsource/arimo` (400/500/600/700) + `@fontsource/ibm-plex-mono` (400/500/600), imported dynamically by `src/styles/corporateFonts.js` for the TUM tenant only.
- **Scale (px):** 12 (caption/code) · 13 (UI/meta) · 15 (body) · 16 (lead) · 20 (h4) · 24 (h2) · 30–38 (hero). Headings 700, `letter-spacing:-0.01em`, `line-height:1.1`.

### Color
- **Approach:** Balanced. TUM blue anchors; accents are rare and meaningful.
- **Primary:** `#0065BD` (TUM Blue) — primary actions, links, selected/active, module left-borders.
- **Secondary / chrome / ink:** `#072140` (dark) for the top chrome bar and headings ink; `#005293` (Dark Blue) for the thesis accent / secondary dark.
- **Light blues:** `#64A0C8`, `#98C6EA` — fills, hovers, light selected states.
- **Neutrals:** `#FFFFFF` surface · `#F4F5F7` bg · `#D7DCE2` line · `#DAD7CB` warm sand (column headers) · ink `#0B1F33` / `#46586B` / `#73818F`.
- **Semantic:** success / valid `#A2AD00` (TUM green) · warning `#E37222` (TUM orange) · error `#B91C1C` · info `#0065BD`.
- **Dark mode:** redesign surfaces (`bg #0A1626`, surface `#0F2238`, line `#1E3A57`, ink `#EAF1F8`); keep TUM blue/green/orange but lower pill-background saturation.

### Layout
- **Chrome:** persistent **dark-blue chrome bar** (height ~60px) carrying the angular **TUM** wordmark + program title on every screen.
- **Border radius:** **0 everywhere.** Sharp rectangles are the signature. (No `full` pills, no rounded cards.) Enforced by `html[data-tenant="tum"] *` in `src/styles/tum-theme.css` and by every `--r-*` token resolving to `0px`.
- **Borders/elevation:** 1px solid lines instead of shadows. Category status encoded as a 4px colored **left border** on module cards.

#### TUM wordmark
Angular block: TUM blue bg, white bold letters, notched lower-right corner
(`clip-path: polygon(0 0,100% 0,100% 70%,92% 100%,0 100%)`), `border-radius:0`.

### Implementation notes
- TUM brand set in `scripts/catalogues/tum.json` → `branding` (primary `#0065BD`, navy `#072140`, plus the green/orange/sand/light-blue/chrome accent set consumed by `applyBranding()`).
- `src/styles/tum-theme.css` is **TUM-only**: font stack, radius 0, shadow none, `.tum-num` Plex Mono. It must contain no `tudelft` selector (guarded by `src/styles/tokens.dom.test.jsx`).

---

## TU Delft · Cool mist

North star: **"calm, soft, precise — a planner you would leave open all semester."**
Applies to the student surface of **both** tenants since 2026-09-11 — `/tudelft`,
`/tum` and `/tum-sandbox` (`MIST_SLUGS` in `src/lib/tenant.js`), never to an
admin console. Each tenant keeps its own brand colour: `applyBranding()` runs
after `applyThemePalette()`, so TUM stays TUM blue and TU Delft stays cyan.
Approved on the design
canvas "Study Planner Refresh" (Direction C · DM Sans · Cool mist):
https://claude.ai/code/artifact/15cf1731-c5a7-4e7e-bed9-641370368414 — 66 artboards,
regenerated by `node docs/design/planner-look/gen.mjs`.

### Aesthetic Direction
- **Direction:** Soft-institutional. Cool grey mist surfaces, white cards floating on tinted columns, one cyan brand accent.
- **Decoration level:** Low. Real but restrained shadows, no gradients, no texture, no illustration.
- **Mood:** Calm and orderly. Rounded but not playful; the grid still reads as an engineering tool.

### Typography
- **Family:** DM Sans Variable (self-hosted `@fontsource-variable/dm-sans` via `src/styles/mistFonts.js`). Stack: `"DM Sans Variable", "DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif`.
- **Weights:** 400 body · 500 UI · 600 labels/buttons · 700 headings and numbers.
- **Numbers:** DM Sans 700 with `font-variant-numeric: tabular-nums` via the `.tum-num` / `[data-num]` hook (replaces Plex Mono under mist).
- **Scale (px):** 11 (chip/meta, ≥12 for any text in `#5F666D`) · 12 (caption) · 13 (UI) · 14 (body) · 16 (lead) · 18 (h4) · 22 (h2) · 28–34 (hero). Headings 700, `letter-spacing:-0.01em`.

### Color
**Palette A — IBM Carbon cool-grey family, adopted 2026-09-18 (founder decision after evidence review).**
| Token | Value | Use |
|---|---|---|
| `--brand` | `#00A6D6` (from `tenants.branding.primary`) | primary buttons, links, active tab, logo tile, focus ring |
| navy | `#0C2340` | headings on landing, thesis card accent pairs |
| thesis | `#7B3FA0` | thesis category chip |
| Plan B | `#7B3FA0` | Plan B chip background tint + text |
| warn | `#7D5107` | warnings (on `#7D51071A`) |
| red | `#A2191F` | conflicts: 1.5px ring + chip |
| ok | `#0E6027` on `#0E60271A` | satisfied requirement |
| custom | `#0F6E7A` on `#0F6E7A1A` (border `#0F6E7A40`) | custom-course chip + the "+ Custom course" control in Browse |
| `--page-bg` | `#F2F4F8` | page |
| `--col-bg` | `#E4E8EF` | period column panel (radius 16, padding 10) |
| `--card-bg` | `#FFFFFF` | cards, chrome, modals |
| `--ink` / `--ink-2` / `--ink-3` | `#121619` / `#4D5358` / `#5F666D` | primary / secondary / meta ink |
| `--line` / `--line-soft` | `rgba(20,35,60,.08)` / `rgba(20,35,60,.06)` | hairlines (dividers only) |
| interactive border | `#C1C7CD` | ghost-button / input hairline (Carbon cool-gray-30) |
| tab track | `#DDE1E6` | segmented tab background; active tab white |

Contrast: `#4D5358` on `#F2F4F8` ≥ 7:1; `#5F666D` on `#E4E8EF` (panel) is 4.74:1, on `#F2F4F8` (page) is 5.29:1 — both clear AA, so `#5F666D` is usable only for ≥12px meta text as before; every status chip pairs its ink with its own `1A` tint (warn ink `#7D5107` on its tint over the panel column background is 4.88:1, so every status chip clears AA on the panel as well as on white).

### Geometry & elevation
| Token | Value |
|---|---|
| `--r-sm` | 8px (small inner elements, inputs' inner chips) |
| `--r-md` / `--r-btn` | 10px (buttons, inputs, small boxes) |
| `--r-card` | 14px (cards, menus) |
| `--r-lg` / `--r-modal` | 18px (modals; 22px top corners on the phone bottom sheet) |
| `--r-col` | 18px (period column panel — same as `--r-lg` by design; see Decisions Log 2026-09-11) |
| `--r-pill` | 999px (chips, tabs, pills) |
| `--shadow-card` | `0 1px 2px rgba(20,35,60,.04), 0 4px 14px rgba(20,35,60,.05)` |
| `--shadow-card-hover` | `0 2px 4px rgba(20,35,60,.05), 0 12px 28px rgba(20,35,60,.10)` |
| `--shadow-menu` | `0 12px 32px rgba(20,35,60,.16), 0 2px 6px rgba(20,35,60,.06)` |
| `--shadow-modal` | `0 24px 64px rgba(20,35,60,.22), 0 4px 12px rgba(20,35,60,.08)` |

### States
- **Hover:** `rgba(20,35,60,.06)` overlay on rows and ghost buttons; cards lift to `--shadow-card-hover` (120ms). **Press:** `rgba(20,35,60,.10)`.
- **Disabled:** bg `#E4E8EF`, ink `#5F666D`, no shadow.
- **Focus:** `0 0 0 2px #fff, 0 0 0 4px var(--brand)` — visible on glass, tint and white.
- **Loading / empty / error:** as on the canvas "States" board — spinner in brand cyan, catalogue error card with retry, AI thinking row, AI cap notice, "No results" and 404 as centred white cards.

### Components
- **Chrome bar:** glass — `rgba(255,255,255,.82)` + `backdrop-filter: blur(12px) saturate(180%)`, hairline bottom, ink `#121619`, the university wordmark in its own colours on the light bar, ghost buttons, one cyan primary. Opaque white on phone, when `backdrop-filter` is unsupported, or under `prefers-reduced-transparency`.
- **Period columns:** `--col-bg` panel, radius 16, padding 10; cards white, radius 14, `--shadow-card`. Empty column = 1.5px dashed `--line` slot with a brand "+ Browse electives" link.
- **Module card — three signals, each its own channel:** category → tinted pill chip (replaces the coloured left stripe); conflict → 1.5px red ring + red chip; Plan B → chip background tint. Never a second stripe. **Provenance pill hue:** core/profile/elective (how the course entered the plan) share ONE brand hue and are told apart by weight, not colour — core = filled (`P.brandFill`, white text), profile = outlined (`P.cyanLt` tint, 1px `P.cyanDk` border, `P.cyanDk` text), elective = plain tint (`P.cyanLt` bg, `P.cyanDk` text, no border). PPD and ME keep their own distinct hue — they're counted against a rule, not a record of how the course arrived — using the Cool-mist desaturated tokens (`P.warn`/`P.warnLt`/`P.warnBd` family for PPD, `P.me`/`P.meLt`/`P.meBd` purple for ME).
- **Buttons** radius 10. **One filled button per view region** (toolbar, panel, modal): fill = `P.brandFill` — the tenant's brand hue darkened by `applyBranding()` until a white label clears WCAG AA 4.5:1 (TU Delft's published `#00A6D6` is 2.83:1; it fills at `#007DA1`, 4.72:1 — TUM's `#0065BD` already passes at 5.84:1 and is untouched) — plus the soft cyan glow. Everything else is **ghost**: `P.card` or transparent, 1px `P.border` hairline, `P.text`/`P.textSub` label, hover `rgba(20,35,60,.06)`. A **semantic** fill only where the control *is* the semantic event — a destructive confirm is red; "Ask AI to fix this" is not (it is the way out of the problem, so it is secondary brand: card bg, `P.cyanDk` ink and hairline). Documented exceptions: **"What I still need"** keeps its warn tint because it names an unmet requirement, and **Custom course** keeps `P.custom` teal, its own dedicated channel. Category identity never goes on an interactive fill — every active filter chip uses the same `P.brandFill`. **Chips/tabs/pills** 999.
- **Menus** radius 14 + `--shadow-menu`. **Modals** radius 18 + `--shadow-modal`. **Toast** dark `#121619`, radius 12.
- **Right rail:** the Conflicts stat turns red at full size when non-zero; the first warning row is tinted; on phone the rail is a bottom sheet (22px top corners).
- **Sign-in:** Clerk `appearance.variables` = `{ colorPrimary: brand, fontFamily: DM Sans stack, borderRadius: "10px" }`.

### Surfaces TU Delft does not have
TUM carries five student surfaces TU Delft never renders, so the 2026-09-11 pass
specified none of them. They are **specified here, in the mist language, and
implemented behind `_themeVariant === "mist"`** — inert while TUM is `flat`
(`MIST_SLUGS` in `src/lib/tenant.js` still lists `tudelft` only), so flipping
TUM after the October pilot no longer lands a half-styled product.

| Surface | Gate | Mist treatment |
|---|---|---|
| **Master's Modules** (`/columns`, wizard step 5) | `featureFlags.moduleColumnsPage` | Column picker: white cards, `--r-card`, `--shadow-card`, no outline; the selected column fills navy and drops its shadow. EC readout is semantic, not decorative — `ok` once the column minimum is met, `warn` while short, `red` past its max. Course rows: white cards with `--shadow-card`; selection is a 1.5px inset brand ring over a brand 5% tint, never a border. AI-coach notice: brand tint, borderless, `--r-card`. |
| **Year 2 · WS/SS semesters** | `displayConfig.termScheme.y1y2Split` | Same panel as Year 1: `--col-bg` at `--r-col`, padding 10, no border; header a 16/700 label with a `--ink-3` sub-label and the EC total as a pill. |
| **DE / EN toggle** | `featureFlags.bilingualDe` | Segmented pill on a `--tab-track` groove (3px padding, `--r-pill`): active half a white pill at weight 700 with `0 1px 3px rgba(20,35,60,.12)`, inactive half `--ink-2`. The flat variant's white-hairline-on-brand control is invisible on glass chrome. |
| **Six-category chips** | `displayConfig.categoryColors` / `categoryLabels` | No new rule: `PlanCard` already renders every configured category as its tinted pill, so TUM's six inherit the mist card unchanged. |
| **TUMonline consent / SIS import** | removed 2026-09-23 | Founder decision: no grade import. The component is deleted; board `TumConsent.dc.html` is history only. |

The same pass corrected three period-column details that were missed on **both**
tenants: the thesis cards in Year 2 (stripe → purple category chip on a floated
white card), the workload notice (tinted row, no outline), and the empty-column
slot (1.5px dashed `--line`, per "Period columns" above).

### Study guide (`/:slug/guide`)
The private course guide (studyguide spec §4.5, S-24), behind `featureFlags.studyguide`. Mist only; it reuses the planner's tokens — `P.brandFill` for the one filled button, active filter chips and active pips; `T.rCard` + `T.shadowCard` cards; the shared `Sheet` (`T.rModal`, 22px phone corners); glass chrome, opaque on phone; `--ink-3` for counts and the academic-year line; `#C1C7CD` hairlines; `--focus-ring`. Three new elements, each a recorded deviation:

| Element | Rule |
|---|---|
| **Period pips** | One pip per term: active = `P.brandFill`, inactive = `#C1C7CD` outline. Never colour alone — each pip carries visually hidden text ("Runs in Q2"). |
| **`GuideSpinner`** | The repo's first spinner: a brand-colour ring, `role="status"` with a label, static under `prefers-reduced-motion`. First load only; a re-filter updates the status count instead. |
| **Prose measure** | Long-form course text is 16px / line-height 1.55 at `max-width: 68ch`; tables sit in an `overflow-x: auto` wrapper. |

"Counts toward" pills are the plain `P.cyanLt` / `P.cyanDk` tint, not `pillBg`: `pillBg` would pull the static seed data into the guide chunk.

### Phone (390px)
Columns stack; chrome bar opaque white; two sticky bottom actions; chips `nowrap` in a horizontal scroll row; modals become full-width sheets.

---

## Decisions Log
| Date | Decision | Rationale |
|------|----------|-----------|
| 2026-10-20 | **Vetta mountain mark** replaces the "AE" favicons and the "Study Planner" placeholder wordmark | Founder chose the logo for the TEF Ignition application and asked for it on the marketing site and the app; university logos stay first in tenant chrome |
| 2026-09-30 | **Study guide surface added** (period pips, `GuideSpinner`, 68ch prose measure; "Counts toward" as plain brand-tint pills) | Studyguide spec §4.5 lists these three deviations for this row; each reuses existing tokens, and none applies outside `/:slug/guide`. The pill exception keeps the guide chunk free of the planner's seed data |
| 2026-09-29 | **Every admin console renders in Cool mist**, for every tenant in `MIST_SLUGS`; supersedes "TUM Corporate Design governs TUM's admin console" | Founder's call with the admin redesign: one system across student and admin surfaces. The navy rail stays as the admin's one dark surface (canvas note, 2026-09-11). `legacy-flat.css` and `tum-theme.css` switch off by their existing `:not([data-theme="mist"])` guards and still style `/legal`, `/changelog`, `/owner` |
| 2026-06-21 | Adopt TUM Corporate Design for the TUM tenant (flat, sharp, Helvetica/Arimo, TUM palette) | "Looks official" north star; mirrors tum.de so the demo reads as sanctioned, not a startup tool |
| 2026-06-21 | Zero border-radius, no shadows/gradients (TUM) | The single biggest signal of institutional vs. startup software |
| 2026-06-21 | Arimo (Helvetica substitute) as primary; IBM Plex Mono for ECTS/credits (TUM) | Authenticity to TUM's real typeface; mono gives credit math an engineering/aerospace feel |
| 2026-08-21 | Planner grid generalized from "4 semester columns" to n periods rendered as stacked year rows (years-as-rows, calendar-year headers, year tablist on phone) behind `featureFlags.multiSemester` | Part-time (8) and custom (4–12) structures cannot fit a fixed 4-column row; stacking whole years keeps the WS/SS cadence legible at any n while the flag-off 4-column layout stays byte-identical for TUM/TU Delft |
| 2026-08-21 | EC number is the visual primary on semester cards; the per-semester target ("Target ≈ n EC") is muted secondary; semesters beyond 4 carry an "Advisory — offering not guaranteed" marker | Display hierarchy decision from the four-voice plan review: the student's actual load is the datum, the scaled target is advice, and stretched placements must be visibly provisional |
| 2026-09-11 | **TUM's student surface moved to Cool mist** (`MIST_SLUGS` now lists `tum` and `tum-sandbox`); its admin console and neutral routes stay flat | Founder's call, taken with the October pilot in view and reversible without a deploy: `featureFlags.softTheme` is now an explicit key on TUM, so flipping it to `false` via `/tenant-flag` returns the tenant to flat. Three things had to move with the list, because the flat treatment is enforced with `!important` and would otherwise have cancelled mist silently while every test stayed green — `tum-theme.css` guarded with `:not([data-theme="mist"])`, `main.jsx` loading DM Sans instead of Arimo on a mist route, and the guard test in `tokens.dom.test.jsx` now requiring that `:not()` |
| 2026-09-11 | `--r-col` is 18px, equal to `--r-lg`/`--r-modal`, not the 16px DESIGN.md carried | The approved canvas draws the period column panel at 18px in 64 places across 24 boards — the same radius it gives modals. The 16px was written into the spec table, never chosen; "the token should differ from `--r-lg`" is not a design reason, and a named token is allowed to share a value so the column panel can diverge later without moving every dialog |
| 2026-09-11 | The five TUM-only student surfaces (Master's Modules, Year-2 WS/SS, DE/EN toggle, six-category chips, TUMonline consent) are specified and implemented in mist, but TUM stays `flat`: `MIST_SLUGS` is the gate and still lists `tudelft` only | The mist pass followed TU Delft's path through the app, so every surface only TUM renders was left un-styled — a future `MIST_SLUGS` flip would have shipped a half-mist product. Writing the rules now costs nothing today (the branches are dead under `flat`) and makes MIST-TUM-DECISION a one-line change instead of a second design project |
| 2026-09-11 | TU Delft leaves the shared flat treatment for its own "Cool mist" variant (DM Sans, radius 10/14/18, real shadows, glass chrome, category chips); TUM stays flat and byte-identical; one derived `_themeVariant` replaces per-tenant CSS forks; admin/owner/legal pages stay tenant-neutral | Founder chose Direction C on the design canvas after reviewing all 66 boards; TUM is held back until after the October pilot; a single variant avoids an invalid "flat + mist" combination and keeps the PDF export frozen (`@media screen`) |
| 2026-09-15 | **Custom-course colour is `#0F6E7A` with `1A`/`40` tints, added to `MIST_PALETTE`** (`src/lib/theme.js`), replacing the flat-era `#0D7377` on solid `#E6F4F4` for mist tenants | Re-enabling the Custom Course feature (commit `9ade74b`) put the CUSTOM chip back on screen for the first time since 0b2c8c7, and `custom`/`customLt`/`customBd` were never in `MIST_PALETTE` — so the chip painted a flat-era pastel onto a mist card, reading as a different component class. A solid tint is the one thing a mist status chip never is: the rule in "Cool mist · Color" is that every status colour pairs its own ink with its own `1A` tint, so the token had to be restated in that form rather than carried across. `#0F6E7A` is a deepened teal chosen to clear AA on its own 10% tint and to sit far enough from `link` (`#0077A3`) and the TU Delft brand cyan (`#00A6D6`) that a CUSTOM chip is never mistaken for a control. The flat palette keeps the original `#0D7377` — TUM is still `flat` only in the sense that `MIST_PALETTE` is layered on top, so a tenant reverted via `featureFlags.softTheme` gets the old pair back unchanged |
