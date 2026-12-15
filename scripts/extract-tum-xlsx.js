#!/usr/bin/env node
/**
 * Extract the TUM MSc Aerospace module list + ECTS + category structure from
 * `TUM_files/Overview MSC AS modules and ECTS.xlsx`.
 *
 * The xlsx has one sheet (Tabelle1, A1:C623): col A = "[CODE] Name" or a bare
 * section-header name, col B = "Ja"/"Nein" (part of curriculum), col C = ECTS.
 * Section headers (no [CODE] prefix) establish the current credit bucket and,
 * within "Mastermodule", the current pillar — both inherited by subsequent
 * module rows until the next header. See docs/archive/tum-demo-plan.md for the
 * verified row-range mapping this logic encodes.
 *
 * Usage: node scripts/extract-tum-xlsx.js
 * Output: scripts/catalogues/.tum-xlsx-extract.json (intermediate artifact,
 *         consumed by extract-tum-modulhandbuch.js / build-tum-catalogue.js)
 */
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const XLSX_PATH = join(import.meta.dirname, "..", "TUM_files", "Overview MSC AS modules and ECTS.xlsx");
const OUT_PATH = join(import.meta.dirname, "catalogues", ".tum-xlsx-extract.json");

// ── XML helpers ────────────────────────────────────────────────────────────

function decodeXmlEntities(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&amp;/g, "&"); // must be last to avoid double-decoding
}

function parseSharedStrings(xml) {
  const sst = [];
  const siRe = /<si>(.*?)<\/si>/gs;
  let m;
  while ((m = siRe.exec(xml))) {
    const tMatches = [...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)];
    sst.push(decodeXmlEntities(tMatches.map((x) => x[1]).join("")));
  }
  return sst;
}

function parseSheetRows(xml, sst) {
  const rowRe = /<row[^>]*r="(\d+)"[^>]*>(.*?)<\/row>/gs;
  const cellRe = /<c r="([A-C])(\d+)"([^>]*)>(?:<v>([^<]*)<\/v>)?<\/c>/g;
  const rows = [];
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const rowNum = Number(rm[1]);
    const cells = {};
    let cm;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(rm[2]))) {
      const [, col, , attrs, val] = cm;
      const isStr = /t="s"/.test(attrs);
      cells[col] = val == null ? null : isStr ? sst[Number(val)] : val;
    }
    rows.push({ row: rowNum, A: cells.A ?? null, B: cells.B ?? null, C: cells.C ?? null });
  }
  return rows;
}

// ── Section-header → bucket/pillar/track mapping ───────────────────────────
// Order matters: first match wins. `track` is null for buckets/pillars that
// don't map to a selectable demo track (long tail).

const HEADER_RULES = [
  {
    test: (t) => /^Master.s Thesis/.test(t),
    bucket: "thesis",
    pillar: null,
    track: null,
    synthesize: { code: "THESIS", name_de: "Master's Thesis", ec: 30 },
  },
  { test: (t) => t.startsWith("Forschungspraxis"), bucket: "forschungspraxis", pillar: null, track: null },
  {
    test: (t) => t === "Mastermdoule" || t.startsWith("Mastermodule ("),
    bucket: "mastermodule",
    pillar: null,
    track: null,
  },
  { test: (t) => t === "Gesamtsystem", bucket: "mastermodule", pillar: "gesamtsystem", track: "GESAMT" },
  { test: (t) => t === "Antriebssysteme", bucket: "mastermodule", pillar: "antriebssysteme", track: "ANTRIEB" },
  { test: (t) => t === "Fluid-/Aerodynamik", bucket: "mastermodule", pillar: "fluid_aerodynamik", track: "FLUID" },
  { test: (t) => t === "Struktur", bucket: "mastermodule", pillar: "struktur", track: "STRUKTUR" },
  { test: (t) => t === "Dynamik/Regelung", bucket: "mastermodule", pillar: "dynamik_regelung", track: "DYNAMIK" },
  {
    test: (t) => t === "Studiengangspezifische Modulwahl",
    bucket: "mastermodule",
    pillar: "studiengangspezifisch",
    track: "STUDSPEZ",
  },
  // Pillar 7 long tail — no demo track.
  {
    test: (t) => t === "Ingenieurwissenschaftliche Flexibilisierung",
    bucket: "mastermodule",
    pillar: "flexibilisierung",
    track: null,
  },
  {
    test: (t) => t === "Allgemeine Mastermodule aus dem Maschinenwesen",
    bucket: "mastermodule",
    pillar: "flexibilisierung",
    track: null,
  },
  {
    test: (t) => t === "Interdisziplinäre Mastermodule",
    bucket: "mastermodule",
    pillar: "flexibilisierung",
    track: null,
  },
  { test: (t) => t === "Anerkannte Mastermodule", bucket: "mastermodule", pillar: "flexibilisierung", track: null },
  { test: (t) => t.startsWith("Hochschulpraktika"), bucket: "hochschulpraktika", pillar: null, track: null },
  { test: (t) => t.startsWith("Ergänzungsfächer"), bucket: "ergaenzungen", pillar: null, track: null },
  { test: (t) => t === "Schlüsselkompetenzen", bucket: "schluesselkompetenzen", pillar: null, track: null },
  // Schlüsselkompetenzen sub-groups — stay in the same bucket, no track.
  {
    test: (t) =>
      [
        "Angebote Kontextstudium",
        "Data Perspectives",
        "Empathy & Personality",
        "Entrepreneurship",
        "Human & Society",
        "Regulatory & Governance",
        "Sustainable Development",
        "Angebote Sprachenzentrum",
        "Anerkannte Sprachkurse",
        "Angebote Carl-von-Linde-Akademie",
        "Allgemeine Angebote",
      ].includes(t),
    bucket: "schluesselkompetenzen",
    pillar: null,
    track: null,
  },
  // Explicitly excluded from the curriculum (B = "Nein").
  { test: (t) => t.startsWith("Double Degree"), bucket: "excluded", pillar: null, track: null },
];

function matchHeader(text) {
  for (const rule of HEADER_RULES) if (rule.test(text)) return rule;
  return null;
}

// ── Main extraction ─────────────────────────────────────────────────────────

function main() {
  const tmp = mkdtempSync(join(tmpdir(), "tum-xlsx-"));
  try {
    execSync(`unzip -o "${XLSX_PATH}" -d "${tmp}"`, { stdio: "pipe" });
    const sst = parseSharedStrings(readFileSync(join(tmp, "xl", "sharedStrings.xml"), "utf8"));
    const rows = parseSheetRows(readFileSync(join(tmp, "xl", "worksheets", "sheet1.xml"), "utf8"), sst);

    const modules = [];
    const skippedNoEc = [];
    let bucket = null;
    let pillar = null;
    let track = null;

    for (const r of rows) {
      const text = (r.A || "").trim();
      if (!text) continue;

      const codeMatch = text.match(/^\[([^\]]+)\]\s*(.+)$/);
      if (!codeMatch) {
        const rule = matchHeader(text);
        if (rule) {
          bucket = rule.bucket;
          pillar = rule.pillar;
          track = rule.track;
          if (rule.synthesize) {
            modules.push({ ...rule.synthesize, category: bucket, pillar, track, inCurriculum: true, row: r.row });
          }
        }
        // Unrecognized header text: keep current bucket/pillar (defensive; none
        // expected per the verified row dump, but don't silently misfile modules).
        continue;
      }

      if (bucket === "excluded" || r.B !== "Ja") continue; // not part of the curriculum
      if (bucket === null) continue; // program-total row ([20241] Aerospace, 120 ECTS) — not a module

      const [, code, name_de] = codeMatch;
      const ec = r.C != null && r.C !== "" ? Number(r.C) : null;
      if (ec == null || Number.isNaN(ec)) {
        skippedNoEc.push({ code, name_de: name_de.trim(), row: r.row });
        continue;
      }

      modules.push({
        code,
        name_de: name_de.trim(),
        ec,
        category: bucket,
        pillar,
        track,
        inCurriculum: true,
        row: r.row,
      });
    }

    writeFileSync(OUT_PATH, JSON.stringify({ modules, skippedNoEc }, null, 2));
    console.log(
      `[extract-tum-xlsx] ${modules.length} modules extracted, ${skippedNoEc.length} skipped (no ECTS value).`
    );
    console.log(`[extract-tum-xlsx] wrote ${OUT_PATH}`);

    const byCategory = {};
    for (const m of modules) byCategory[m.category] = (byCategory[m.category] || 0) + 1;
    console.log("[extract-tum-xlsx] by category:", byCategory);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

main();
