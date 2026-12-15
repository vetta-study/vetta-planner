#!/usr/bin/env node
// fetch-tudelft-descriptions.mjs — pull official course descriptions for the
// `tudelft` tenant from the TU Delft study guide.
//
// Usage:
//   node scripts/fetch-tudelft-descriptions.mjs              # dry run, prints a report
//   node scripts/fetch-tudelft-descriptions.mjs --write      # writes the JSON artifact
//   node scripts/fetch-tudelft-descriptions.mjs --year=2026-2027
//
// studiegids.tudelft.nl is a Nuxt SPA in front of a public JSON API; the old
// a101_displayCourse.do?course_id= URLs are gone. Everything here comes from:
//
//   GET  {API}/filters                          -> the `jaar` (year) dropdown
//   POST {API}/items/search?type_canonical_name=modules&size=&offset=
//        body {query:"", filters:{jaar:[year]}, language:"en"}
//
// `type_canonical_name` MUST be a query-string param. Passed in the body it is
// ignored, the search index falls back to programme records only, and every
// course query returns an empty result set — which is what makes this API look
// unusable from the outside.
//
// The search response carries each course's full attribute set, so one sweep
// per year is all the network traffic there is. Pages are filtered down to the
// catalogue's own codes as they arrive; the rest of TU Delft is never retained.
//
// Fields taken from that payload: `vakbeschrijving` -> desc, `studiepunten_ects`
// -> ects, `cr_expected_prior_knowledge_nld` -> expectedKnowledge, `toetsing` ->
// assessment (added 2026-09-11). All four are additive/display-only — none of
// them feed src/lib/validation.js gate math or the plan solver.

import { writeFileSync } from "node:fs";
import { COURSES } from "../src/data/courses.js";
import { buildIndex, HOLD, listYears, MATCH_RULES, matchCode, sweepYear } from "./lib/tudelft-studyguide.mjs";

const API = "https://curriculum.tudelft.nl/publisher/api/v0/opleidingen";
const OUT = new URL("./catalogues/tudelft-descriptions.json", import.meta.url);

const args = process.argv.slice(2);
const WRITE = args.includes("--write");
const YEAR_ARG = args.find((a) => a.startsWith("--year="))?.slice("--year=".length) || null;

// Some Delft service courses (the WM philosophy/ethics block) are taught in
// Dutch and the study guide publishes no English text — the `en` field carries
// the Dutch string verbatim. A wall of Dutch in an English-facing planner reads
// as a bug, so those keep their English summary and get reported instead.
const DUTCH_MARKERS = [" de ", " het ", " een ", " van ", " worden ", " wordt ", " voor ", " deze ", " niet ", " met "];
const ENGLISH_MARKERS = [" the ", " of ", " and ", " to ", " is ", " for ", " with ", " this "];

function looksDutch(text) {
  const t = ` ${text.toLowerCase().replace(/[\n\r]/g, " ")} `;
  const count = (words) => words.reduce((sum, w) => sum + (t.split(w).length - 1), 0);
  return count(DUTCH_MARKERS) > count(ENGLISH_MARKERS);
}

function holdReason(code, desc) {
  if (HOLD[code]) return HOLD[code];
  if (looksDutch(desc)) return "study guide publishes no English text for this Dutch-taught course";
  return null;
}

// ── HTML → text ──────────────────────────────────────────────────────────────

const ENTITIES = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  deg: "°",
  bull: "•",
  middot: "·",
  times: "×",
  divide: "÷",
  plusmn: "±",
  micro: "µ",
  frac12: "½",
  frac14: "¼",
  sup2: "²",
  sup3: "³",
  euro: "€",
  pound: "£",
  copy: "©",
  reg: "®",
  trade: "™",
  szlig: "ß",
};

// Dutch and German names in the study guide arrive as named accent entities
// (&euml;, &auml;, &iuml;, &eacute; …). Generating the family beats maintaining
// the list by hand and mangling a lecturer's name when one is missed.
const ACCENTS = {
  grave: "̀",
  acute: "́",
  circ: "̂",
  tilde: "̃",
  uml: "̈",
  ring: "̊",
  cedil: "̧",
};
for (const letter of "aeiouyncAEIOUYNC") {
  for (const [name, mark] of Object.entries(ACCENTS)) {
    ENTITIES[`${letter}${name}`] = (letter + mark).normalize("NFC");
  }
}

function htmlToText(html) {
  return (
    String(html || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|tr)>/gi, "\n\n")
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<\/li>/gi, "")
      .replace(/<[^>]+>/g, "")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
      // Digits matter: &frac12; and &sup2; are named entities too.
      .replace(/&([a-z][a-z0-9]*);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
      .replace(/[ \t ]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const years = YEAR_ARG ? [YEAR_ARG] : await listYears();
  if (years.length === 0) throw new Error("study guide published no academic years");
  console.log(`[fetch] published years: ${years.join(", ")}`);

  const wanted = new Set(COURSES.map((c) => c.code));
  // Suffix rules can point at a differently-spelled code, so the sweep filter has
  // to accept every spelling a rule could produce, not just the catalogue's own.
  for (const c of COURSES) for (const [, t] of MATCH_RULES) wanted.add(t(c.code));

  const resolved = new Map();
  const held = new Map();
  const usedYears = [];
  for (const year of years) {
    const outstanding = COURSES.filter((c) => !resolved.has(c.code) && !held.has(c.code));
    if (outstanding.length === 0) break;
    const { kept, total } = await sweepYear(year, wanted);
    const available = new Set(kept.keys());
    const looseIndex = buildIndex(available);
    let hits = 0;
    for (const course of outstanding) {
      const m = matchCode(course.code, available, looseIndex);
      if (!m) continue;
      const { id, data } = kept.get(m.sgCode);
      const desc = htmlToText(data.vakbeschrijving?.en || data.vakbeschrijving?.nl);
      if (!desc) continue;
      // Free with the same payload (docs/plans/2026-09-10-tudelft-full-descriptions.md
      // §7): the soft AI-context hint at `expected_knowledge`, never enforced as a gate.
      // Genuinely sparse — most courses publish nothing here, hence the `|| null`.
      const expectedKnowledge =
        htmlToText(data.cr_expected_prior_knowledge_nld?.en || data.cr_expected_prior_knowledge_nld?.nl) || null;
      // `toetsing` -> `assessment` (2026-09-11, per docs/plans/2026-09-11-tudelft-full-catalogue-fields.md
      // §1 Tier A): display-only, feeds browse search ranking the same way `desc` does
      // (src/lib/search/fields.js) but never reaches the AI pipeline
      // (verified: not read by assembleContext.js) and never gates anything.
      const assessment = htmlToText(data.toetsing?.en || data.toetsing?.nl) || null;
      const entry = {
        itemId: Number(id),
        sgCode: m.sgCode,
        matchRule: m.rule,
        year,
        name: data.course_name_2?.en || data.name || null,
        ects: data.studiepunten_ects ?? null,
        expectedKnowledge,
        assessment,
        desc,
      };
      const reason = holdReason(course.code, desc);
      if (reason) {
        held.set(course.code, { ...entry, heldBecause: reason });
        continue;
      }
      resolved.set(course.code, entry);
      hits++;
    }
    usedYears.push(year);
    console.log(
      `[fetch] ${year}: ${total} courses published, ${hits} matched (${resolved.size}/${COURSES.length} total)`
    );
  }

  const unresolved = COURSES.filter((c) => !resolved.has(c.code) && !held.has(c.code)).map((c) => c.code);
  const lens = [...resolved.values()].map((v) => v.desc.length).sort((a, b) => a - b);
  const shorter = [...resolved.entries()].filter(([code, v]) => {
    const cur = COURSES.find((c) => c.code === code);
    return v.desc.length < (cur?.desc || "").length;
  });
  const ecDrift = [...resolved.entries()].filter(([code, v]) => {
    const cur = COURSES.find((c) => c.code === code);
    return v.ects != null && cur && Number(v.ects) !== Number(cur.ec);
  });

  console.log(`\n[report] resolved ${resolved.size}/${COURSES.length}`);
  console.log(`[report] held for a human (${held.size}):`);
  for (const [code, v] of held) console.log(`           ${code} — ${v.heldBecause}`);
  console.log(`[report] desc length min/p50/max: ${lens[0]}/${lens[Math.floor(lens.length / 2)]}/${lens.at(-1)}`);
  console.log(`[report] unresolved (${unresolved.length}): ${unresolved.join(" ") || "none"}`);
  console.log(`[report] shorter than current (${shorter.length}): ${shorter.map(([c]) => c).join(" ") || "none"}`);
  console.log(
    `[report] EC differs from study guide (${ecDrift.length}): ${ecDrift.map(([c, v]) => `${c} local=${COURSES.find((x) => x.code === c).ec} sg=${v.ects}`).join(", ") || "none"}`
  );
  const byRule = {};
  for (const v of resolved.values()) byRule[v.matchRule] = (byRule[v.matchRule] || 0) + 1;
  console.log(`[report] match rules: ${JSON.stringify(byRule)}`);

  if (!WRITE) {
    console.log("\n[dry-run] nothing written — pass --write to save the artifact");
    return;
  }

  const courses = {};
  for (const code of [...resolved.keys()].sort()) courses[code] = resolved.get(code);
  const heldOut = {};
  for (const code of [...held.keys()].sort()) heldOut[code] = held.get(code);
  const artifact = {
    _note:
      "Generated by scripts/fetch-tudelft-descriptions.mjs — do not hand-edit. Server-side only: seed/migration read this, the client bundle does not. Only `courses` is applied; `held` is parked for a human decision.",
    generatedAt: new Date().toISOString(),
    source: API,
    years: usedYears,
    counts: { catalogue: COURSES.length, resolved: resolved.size, held: held.size, unresolved: unresolved.length },
    unresolved,
    held: heldOut,
    courses,
  };
  writeFileSync(OUT, `${JSON.stringify(artifact, null, 2)}\n`);
  console.log(`\n[write] ${OUT.pathname.replace(/^\//, "")} — ${resolved.size} descriptions`);
}

main().catch((err) => {
  console.error(`[fatal] ${err.message}`);
  process.exit(1);
});
