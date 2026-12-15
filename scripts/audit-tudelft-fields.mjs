#!/usr/bin/env node
// audit-tudelft-fields.mjs — read-only diff of ec / quarters+span / prereqs /
// tracks+profiles between our `tudelft` catalogue (src/data/courses.js) and TU
// Delft's published study guide. NEVER touches a database and has no write mode
// beyond the local JSON report below — every finding is Tier B: hand it to
// `/curriculum-data-fix` one course at a time. See
// docs/plans/2026-09-11-tudelft-full-catalogue-fields.md for the full plan.
//
// Usage: node scripts/audit-tudelft-fields.mjs [--year=YYYY-YYYY]
//
// `expectedKnowledge` is DB-only (not in src/data/courses.js), so this
// static-source script cannot diff it — reported as "not comparable" per course.
// The Tier A migration compares against live DB rows instead, not this file.

import { writeFileSync } from "node:fs";
import { COURSES } from "../src/data/courses.js";
import { buildIndex, HOLD, listYears, MATCH_RULES, matchCode, sweepYear } from "./lib/tudelft-studyguide.mjs";

const OUT = new URL("./catalogues/tudelft-fields-audit.json", import.meta.url);
const YEAR_ARG =
  process.argv
    .slice(2)
    .find((a) => a.startsWith("--year="))
    ?.slice("--year=".length) || null;

// ── Track / profile name mapping ────────────────────────────────────────────
// TU Delft exposes no stable code for these, only page display names
// (`programmaonderdelen` / `keuzeblok`). Derived 2026-09-11 by sampling every
// distinct label across our catalogue's 2026-2027 rows, then cross-referencing
// against the `tracks`/`profiles` codes actually used in src/data/courses.js.
// High confidence for the 5 tracks (1:1 numeric match). Profiles are high
// confidence where a track has one obvious profile-code pair (e.g. ASM ->
// MM/DSS/SFS, SP -> SE/SF/PE); FPP's AD/PS are inferred by elimination (FPP is
// the only track whose two profile codes don't otherwise appear anywhere in
// this map) — treat an AD/PS diff as needing a human double-check.
const TRACK_MAP = {
  "Track 1: Aerodynamics and Wind Energy": "AWE",
  "Track 2: Control and Operations": "CO",
  "Track 3: Space": "SP",
  "Track 4: Aerospace Structures and Materials": "ASM",
  "Track 5: Flight Performance and Propulsion": "FPP",
};

const PROFILE_MAP = {
  "Profile I: Aerodynamics": "AERO",
  "Profile II: Wind Energy": "WE",
  "Profile I: Control and Simulation": "CS",
  "Profile II: Operations and Environment": "OE",
  "Profile I: Space Engineering": "SE",
  "Profile II: Spaceflight Dynamics": "SF",
  "Profile III: Planetary Exploration": "PE",
  "Profile I: Materials and Manufacturing": "MM",
  "Profile II: Design and Safety of Structures": "DSS",
  "Profile III: Structures for Space": "SFS",
  "Profile I: Flight Performance": "AD",
  "Profile II: Power and Propulsion": "PS",
};

// "Preferred Electives Profile X" pages turned out (2026-09-11, verified by running
// the sweep) to list essentially every elective in that TRACK, not a narrow
// per-profile subset — nearly every ASM elective shows up under all three ASM
// "Preferred Electives" pages, for example. That makes it noise for a course-level
// profile-assignment diff, so it's intentionally excluded from PROFILE_MAP/the
// tracks/profiles comparison. Kept here only as a documented exclusion, not deleted
// silently, in case a future run wants a *track*-level "is this course anyone's
// preferred elective" signal instead.
const _PREFERRED_ELECTIVES_LABELS_EXCLUDED_AS_NOISE = [
  "Preferred Electives Profile Aerodynamics",
  "Preferred Electives Profile Wind Energy",
  "Preferred Electives Profile Control and Simulation",
  "Preferred Electives Profile Operations and Environment",
  "Preferred Electives Profile Materials and Manufacturing",
  "Preferred Electives Profile Design and Safety of Structures",
  "Preferred Electives Profile Structures for Space",
  "Preferred Electives Profile Flight Performance",
  "Preferred Electives Profile Power and Propulsion",
];

function officialTracksProfiles(rows) {
  const tracks = new Set();
  const profiles = new Set();
  for (const { data } of rows) {
    for (const label of data.programmaonderdelen || []) {
      if (TRACK_MAP[label]) tracks.add(TRACK_MAP[label]);
      if (PROFILE_MAP[label]) profiles.add(PROFILE_MAP[label]);
    }
  }
  return { tracks: [...tracks].sort(), profiles: [...profiles].sort() };
}

function setDiff(a, b) {
  return { onlyA: a.filter((x) => !b.includes(x)), onlyB: b.filter((x) => !a.includes(x)) };
}

// AE4ASM105-Q3 + AE4ASM105-Q4 is a deliberate local split of one TU Delft
// course; compare the summed group EC, not each half against the whole.
const baseCode = (code) => code.replace(/-Q\d$/i, "");

async function main() {
  const years = YEAR_ARG ? [YEAR_ARG] : await listYears();
  console.log(`[audit] published years: ${years.join(", ")}`);

  const wanted = new Set(COURSES.map((c) => c.code));
  for (const c of COURSES) for (const [, t] of MATCH_RULES) wanted.add(t(c.code));

  // Same fallback as fetch-tudelft-descriptions.mjs: a course not in the newest
  // year (retired/renumbered) may still resolve against an older published edition.
  const matches = new Map(); // code -> { m, rows, year }
  for (const year of years) {
    const outstanding = COURSES.filter((c) => !matches.has(c.code));
    if (outstanding.length === 0) break;
    const { kept } = await sweepYear(year, wanted, { keepAll: true });
    const available = new Set(kept.keys());
    const looseIndex = buildIndex(available);
    let hits = 0;
    for (const course of outstanding) {
      const m = matchCode(course.code, available, looseIndex);
      if (!m) continue;
      matches.set(course.code, { m, rows: kept.get(m.sgCode), year });
      hits++;
    }
    console.log(`[audit] ${year}: ${hits} matched (${matches.size}/${COURSES.length} total)`);
  }

  const ourCodeSet = new Set(COURSES.map((c) => c.code));
  const ourLooseIndex = buildIndex(ourCodeSet);

  const ecGroupSum = new Map();
  const quartersGroupUnion = new Map();
  for (const c of COURSES) {
    const base = baseCode(c.code);
    ecGroupSum.set(base, (ecGroupSum.get(base) || 0) + c.ec);
    const set = quartersGroupUnion.get(base) || new Set();
    for (const q of c.quarters) set.add(q);
    quartersGroupUnion.set(base, set);
  }

  const results = [];
  const distinctLabelsSeen = new Set();

  for (const course of COURSES) {
    if (HOLD[course.code]) {
      results.push({ code: course.code, matched: false, held: HOLD[course.code] });
      continue;
    }
    const found = matches.get(course.code);
    if (!found) {
      results.push({ code: course.code, matched: false });
      continue;
    }
    const { m, rows, year } = found;
    const first = rows[0].data;
    for (const { data } of rows) for (const label of data.programmaonderdelen || []) distinctLabelsSeen.add(label);

    // EC — compare against the -Q\d group sum (a no-op sum when not split).
    const base = baseCode(course.code);
    const ourEc = ecGroupSum.get(base);
    const sgEc = first.studiepunten_ects != null ? Number(first.studiepunten_ects) : null;
    const ecDiff =
      sgEc != null && Math.abs(ourEc - sgEc) > 0.01
        ? { ours: ourEc, studyGuide: sgEc, ...(base !== course.code ? { groupedAs: base } : {}) }
        : null;

    // Quarters/span — union periodes across every duplicate row for this code.
    // Compared against the GROUP's union of quarters (a no-op union when not
    // split), same reasoning as the EC group sum above: AE4ASM105-Q3/-Q4 both
    // resolve to one merged study-guide course, so each half must be compared
    // against the group's combined quarters, not its own slice alone.
    const periodSet = new Set();
    for (const { data } of rows) for (const p of data.periodes || []) periodSet.add(p);
    const sgQuarters = [...periodSet].sort();
    const sgSpan = sgQuarters.length || null;
    const ourQuartersGroup = [...quartersGroupUnion.get(base)].sort();
    const ourSpanGroup = base !== course.code ? ourQuartersGroup.length : course.span;
    const quartersDiff =
      sgQuarters.length && (sgSpan !== ourSpanGroup || JSON.stringify(sgQuarters) !== JSON.stringify(ourQuartersGroup))
        ? {
            ours: {
              quarters: ourQuartersGroup,
              span: ourSpanGroup,
              ...(base !== course.code ? { groupedAs: base } : {}),
            },
            studyGuide: { quarters: sgQuarters, span: sgSpan },
          }
        : null;

    // Prereqs — TU Delft's own codes, mapped through matchCode against OUR catalogue.
    const sgPrereqRaw = new Set();
    for (const { data } of rows)
      for (const p of data.cr_required_course?.en || data.cr_required_course?.nl || []) sgPrereqRaw.add(p);
    const sgPrereqMatched = [];
    const sgPrereqUnmatched = [];
    for (const raw of sgPrereqRaw) {
      const mm = matchCode(raw, ourCodeSet, ourLooseIndex);
      if (mm) sgPrereqMatched.push(mm.sgCode);
      else sgPrereqUnmatched.push(raw);
    }
    const prereqSetDiff = setDiff(course.prereqs || [], sgPrereqMatched);
    const prereqDiff =
      prereqSetDiff.onlyA.length || prereqSetDiff.onlyB.length || sgPrereqUnmatched.length
        ? {
            weOnlyHave: prereqSetDiff.onlyA,
            studyGuideOnlyHas: prereqSetDiff.onlyB,
            studyGuideUnmatchedCodes: sgPrereqUnmatched,
          }
        : null;

    // Tracks/profiles.
    const official = officialTracksProfiles(rows);
    const tracksDiff = setDiff(course.tracks || [], official.tracks);
    const profilesDiff = setDiff(course.profiles || [], official.profiles);
    const tracksProfiles =
      tracksDiff.onlyA.length || tracksDiff.onlyB.length || profilesDiff.onlyA.length || profilesDiff.onlyB.length
        ? {
            tracks: { weOnlyHave: tracksDiff.onlyA, studyGuideOnlyHas: tracksDiff.onlyB },
            profiles: { weOnlyHave: profilesDiff.onlyA, studyGuideOnlyHas: profilesDiff.onlyB },
          }
        : null;

    results.push({
      code: course.code,
      matched: true,
      matchRule: m.rule,
      sgCode: m.sgCode,
      year,
      rowCount: rows.length,
      ec: ecDiff,
      quartersSpan: quartersDiff,
      prereqs: prereqDiff,
      tracksProfiles,
      expectedKnowledge: "not comparable from static src/data/courses.js — DB-only field",
    });
  }

  const unmatched = results.filter((r) => !r.matched && !r.held);
  const held = results.filter((r) => r.held);
  const withEc = results.filter((r) => r.ec);
  const withQuarters = results.filter((r) => r.quartersSpan);
  const withPrereqs = results.filter((r) => r.prereqs);
  const withTracksProfiles = results.filter((r) => r.tracksProfiles);

  const trackOrProfileShaped = [...distinctLabelsSeen].filter((l) => /^(Track \d+:|Profile [IVX]+:)/.test(l));
  const unmappedShaped = trackOrProfileShaped.filter((l) => !TRACK_MAP[l] && !PROFILE_MAP[l]);

  const matchedCount = results.filter((r) => r.matched).length;
  console.log(`\n[report] matched ${matchedCount}/${COURSES.length}`);
  console.log(`[report] unmatched (${unmatched.length}): ${unmatched.map((r) => r.code).join(" ") || "none"}`);
  console.log(
    `[report] held — known code collision, skipped rather than diffed (${held.length}): ${held.map((r) => `${r.code} (${r.held})`).join(" | ") || "none"}`
  );
  console.log(
    `[report] EC diffs (${withEc.length}): ${withEc.map((r) => `${r.code} ours=${r.ec.ours} sg=${r.ec.studyGuide}`).join(", ") || "none"}`
  );
  console.log(
    `[report] quarters/span diffs (${withQuarters.length}): ${withQuarters.map((r) => r.code).join(" ") || "none"}`
  );
  console.log(`[report] prereq diffs (${withPrereqs.length}): ${withPrereqs.map((r) => r.code).join(" ") || "none"}`);
  console.log(`[report] tracks/profiles diffs (${withTracksProfiles.length}):`);
  for (const r of withTracksProfiles) {
    console.log(
      `           ${r.code}: tracks weOnly=${JSON.stringify(r.tracksProfiles.tracks.weOnlyHave)} sgOnly=${JSON.stringify(r.tracksProfiles.tracks.studyGuideOnlyHas)} | profiles weOnly=${JSON.stringify(r.tracksProfiles.profiles.weOnlyHave)} sgOnly=${JSON.stringify(r.tracksProfiles.profiles.studyGuideOnlyHas)}`
    );
  }
  console.log(
    "\n[note] the profiles half of the tracks/profiles diff is large and expected to stay large: TU Delft's " +
      "Profile I/II/III curriculum pages list most of a track's elective pool under every profile in that " +
      "track, not a narrow per-profile subset, while our `profiles` tagging is a deliberate editorial " +
      "narrowing. Read this list qualitatively per /curriculum-data-fix, not as a bulk-apply candidate. " +
      "The tracks half is SMALLER but not automatically cleaner: AE4ASM003 (tagged ASM-only here) shows up " +
      "under Track 3/Track 5 pages too, because a course can be a genuine cross-track elective while still " +
      "being core in its home track — the same 'listed elsewhere as an elective' breadth problem, just rarer " +
      "at the track level. Read every track diff before treating it as a data error."
  );
  if (unmappedShaped.length) {
    console.log(
      `\n[warn] track/profile-shaped labels with no mapping entry (extend TRACK_MAP/PROFILE_MAP): ${unmappedShaped.join(" | ")}`
    );
  }

  writeFileSync(
    OUT,
    `${JSON.stringify(
      {
        _note:
          "Generated by scripts/audit-tudelft-fields.mjs — read-only diagnostic, regenerate rather than hand-edit. Every finding is Tier B: route through /curriculum-data-fix, never bulk-applied. The profiles half of tracksProfiles diffs is expected to be large/noisy (see console [note]) — read qualitatively, not as a bulk-apply candidate.",
        generatedAt: new Date().toISOString(),
        years,
        counts: {
          catalogue: COURSES.length,
          matched: matchedCount,
          unmatched: unmatched.length,
          held: held.length,
          ecDiffs: withEc.length,
          quartersSpanDiffs: withQuarters.length,
          prereqDiffs: withPrereqs.length,
          tracksProfilesDiffs: withTracksProfiles.length,
        },
        unmappedTrackProfileLabels: unmappedShaped,
        results,
      },
      null,
      2
    )}\n`
  );
  console.log(`\n[write] ${OUT.pathname.replace(/^\//, "")}`);
}

main().catch((err) => {
  console.error(`[fatal] ${err.message}`);
  process.exit(1);
});
