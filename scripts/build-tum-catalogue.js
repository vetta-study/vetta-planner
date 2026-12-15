#!/usr/bin/env node
/**
 * Compose scripts/catalogues/tum.json from the two extraction artifacts:
 *   - .tum-xlsx-extract.json        (module list: code, ECTS, category bucket, pillar)
 *   - .tum-modulhandbuch-extract.json (pillar 1-6 enrichment: EN name, desc, assessment,
 *     expectedKnowledge, quarters)
 *
 * Maps the real SPO-2024 structure onto the existing catalogue schema
 * (scripts/catalogues/SCHEMA.md): the 6 Mastermodule pillars (1-6) become
 * selectable tracks; the 6 SPO-2024 credit buckets become `category` (carries
 * the real per-bucket minimums via src/lib/validation.js's categoryMinimums).
 * Tracks and categories are orthogonal — see docs/archive/tum-demo-plan.md.
 *
 * Usage: node scripts/build-tum-catalogue.js
 *   (run extract-tum-xlsx.js and extract-tum-modulhandbuch.js first)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CATALOGUES_DIR = join(import.meta.dirname, "catalogues");
const XLSX_EXTRACT_PATH = join(CATALOGUES_DIR, ".tum-xlsx-extract.json");
const MH_EXTRACT_PATH = join(CATALOGUES_DIR, ".tum-modulhandbuch-extract.json");
const OUT_PATH = join(CATALOGUES_DIR, "tum.json");

// Pillar (xlsx `pillar` value) -> track code + display name. Pillar 7
// ("flexibilisierung") and non-Mastermodule buckets get no track (tracks: []).
const PILLAR_TRACK = {
  gesamtsystem: { code: "GESAMT", name: "Gesamtsystem (Aerospace Systems Design)" },
  antriebssysteme: { code: "ANTRIEB", name: "Antriebssysteme (Propulsion Systems)" },
  fluid_aerodynamik: { code: "FLUID", name: "Fluid-/Aerodynamik (Fluid & Aerodynamics)" },
  struktur: { code: "STRUKTUR", name: "Struktur (Structures)" },
  dynamik_regelung: { code: "DYNAMIK", name: "Dynamik/Regelung (Dynamics & Control)" },
  studiengangspezifisch: { code: "STUDSPEZ", name: "Studiengangspezifische Modulwahl (Programme-Specific Electives)" },
};
const ALL_TRACK_CODES = Object.values(PILLAR_TRACK).map((t) => t.code);

// German category/pillar slugs -> English search tags. `category` itself stays
// German (it's the data key consumed by src/lib/validation.js's categoryMinimums),
// but `tags` is keyword-search-only (src/components/BrowseElectives.jsx), so it's
// translated for English-speaking students searching by keyword.
const TAG_EN = {
  mastermodule: "core-module",
  ergaenzungen: "supplementary",
  hochschulpraktika: "lab-course",
  forschungspraxis: "research-practice",
  schluesselkompetenzen: "key-skills",
  thesis: "thesis",
  gesamtsystem: "systems",
  antriebssysteme: "propulsion",
  fluid_aerodynamik: "aerodynamics",
  struktur: "structures",
  dynamik_regelung: "dynamics-control",
  studiengangspezifisch: "programme-specific",
  flexibilisierung: "free-elective",
};

function buildCourse(mod, enrich) {
  const isThesis = mod.code === "THESIS";

  const base = {
    code: mod.code,
    name: enrich?.name_en || mod.name_de,
    ec: enrich?.ec ?? mod.ec,
    quarters: enrich?.quarters || [1, 2, 3, 4],
    span: 1,
    type: isThesis ? "core" : "elective",
    tracks: isThesis ? ALL_TRACK_CODES : mod.tracks,
    tags: [mod.category, mod.pillar].filter(Boolean).map((slug) => TAG_EN[slug] || slug),
    prereqs: [],
    category: mod.category,
  };

  if (enrich) {
    if (enrich.desc) base.desc = enrich.desc;
    if (enrich.assessment) base.assessment = enrich.assessment;
    if (enrich.expectedKnowledge) base.expectedKnowledge = enrich.expectedKnowledge;
  }

  return base;
}

// A handful of modules are genuinely cross-listed in the xlsx — eligible
// towards more than one pillar/bucket (e.g. an Ergänzungen module also
// offered as a Mastermodule pillar-7 elective). The DB enforces a unique
// course code per tenant and the schema models one `category` per course, so
// we merge same-category duplicates (union their `tracks`) and, for the rarer
// cross-bucket case, keep the first-listed (xlsx row order) bucket only —
// logged so the trade-off is visible rather than silent.
function dedupeModules(modules) {
  const byCode = new Map();
  const crossBucket = [];
  for (const mod of modules) {
    const existing = byCode.get(mod.code);
    if (!existing) {
      byCode.set(mod.code, { ...mod, tracks: mod.track ? [mod.track] : [] });
      continue;
    }
    if (existing.category === mod.category) {
      if (mod.track && !existing.tracks.includes(mod.track)) existing.tracks.push(mod.track);
    } else {
      crossBucket.push({ code: mod.code, kept: existing.category, dropped: mod.category });
    }
  }
  if (crossBucket.length)
    console.log("[build-tum-catalogue] cross-bucket duplicates, kept first listing:", crossBucket);
  return [...byCode.values()];
}

function main() {
  const { modules: rawModules } = JSON.parse(readFileSync(XLSX_EXTRACT_PATH, "utf8"));
  const { enrichment } = JSON.parse(readFileSync(MH_EXTRACT_PATH, "utf8"));
  const modules = dedupeModules(rawModules);

  const tracks = {};
  for (const { code, name } of Object.values(PILLAR_TRACK)) tracks[code] = { name };

  const courses = modules.map((mod) => buildCourse(mod, enrichment[mod.code]));

  const enrichedCount = courses.filter((c) => c.desc).length;
  const byCategory = {};
  for (const c of courses) byCategory[c.category] = (byCategory[c.category] || 0) + 1;

  const catalogue = {
    _note:
      "Built from TUM_files/ (SPO-2024) via scripts/extract-tum-xlsx.js + " +
      "extract-tum-modulhandbuch.js + build-tum-catalogue.js — see docs/archive/tum-demo-plan.md. " +
      "Source: FPSO (22.02.2024) for the credit-bucket rules; " +
      "'Overview MSC AS modules and ECTS.xlsx' for the module list/ECTS/category; " +
      "Modulhandbuch (generated 2026-01-26) for enrichment (desc/assessment/" +
      "expectedKnowledge) across all catalogue codes present in it. 120 ECTS total: mastermodule >=60, ergaenzungen >=9, " +
      "hochschulpraktika >=8, forschungspraxis =11 (pick one of 3 alternatives), " +
      "schluesselkompetenzen >=2, thesis =30. The 6 Mastermodule pillars (1-6) are " +
      "modeled as tracks (a focus pick); the 6 credit buckets are modeled as `category` " +
      "(orthogonal — drives validation). Pillar 7 (Ingenieurwissenschaftliche " +
      "Flexibilisierung) and all non-Mastermodule buckets carry category but no track. " +
      "`prereqs` is intentionally empty: the Modulhandbuch's '(Recommended) Prerequisites' " +
      "text is soft guidance, not an enforced ordering per the FPSO — kept in " +
      "`expectedKnowledge` as free text rather than fabricated as a hard course-code chain. " +
      "31 codes have no Modulhandbuch entry (THESIS, plus newly-added/not-yet-published or " +
      "cross-listed-elsewhere modules — see .tum-modulhandbuch-extract.json's `missing` list) " +
      "and carry code+name(DE)+ec+category+track only.",
    tenant: {
      name: "TU Munich — MSc Aerospace Engineering",
      branding: { primary: "#0065BD", navy: "#003359" },
    },
    tracks,
    courses,
  };

  writeFileSync(OUT_PATH, `${JSON.stringify(catalogue, null, 2)}\n`);
  console.log(`[build-tum-catalogue] wrote ${OUT_PATH}`);
  console.log(`[build-tum-catalogue] ${courses.length} courses, ${enrichedCount} enriched, by category:`, byCategory);
}

main();
