#!/usr/bin/env node
/**
 * Extract per-module enrichment (English name, description, assessment,
 * prerequisites, offering frequency) from the TUM Modulhandbuch PDF, for every
 * module code identified by extract-tum-xlsx.js.
 *
 * The Modulhandbuch covers many TUM study programs, not just Aerospace, so
 * we only look up the codes we need (all catalogue codes). Each module entry starts with a
 * "Module Description\n<CODE>: <EN name> | <DE name> [tag]" marker; recurring
 * page header/footer noise ("Module Catalog of the study program M.Sc.
 * Aerospace Generated on DD.MM.YYYY", page number, form-feed, and a stray
 * repeated title line per page break) is stripped before field parsing.
 *
 * Usage: node scripts/extract-tum-modulhandbuch.js
 * Reads: scripts/catalogues/.tum-xlsx-extract.json (for the pillar 1-6 code list)
 * Output: scripts/catalogues/.tum-modulhandbuch-extract.json
 */
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PDF_PATH = join(
  import.meta.dirname,
  "..",
  "TUM_files",
  "Modulhandbuch_MScAerospace_SPO-202401_EN_2026-01-26.pdf"
);
const XLSX_EXTRACT_PATH = join(import.meta.dirname, "catalogues", ".tum-xlsx-extract.json");
const OUT_PATH = join(import.meta.dirname, "catalogues", ".tum-modulhandbuch-extract.json");

const FOOTER_RE =
  /Module Catalog of the study program M\.Sc\. Aerospace Generated on \d{2}\.\d{2}\.\d{4}\r?\n\r?\n\d+ of 2554\r?\n\r?\n\f?/g;

const ENTRY_START_RE =
  /Module Description\r?\n([A-Za-z0-9-]+): ([^|\r\n]+?)\s*\|\s*([^\r\n]+?)(?:\s*\[([^\]\r\n]+)\])?\r?\n/g;

// Field labels in the order they appear in a typical entry. Used as splitters
// — text between one label's match-end and the next label's match-start (in
// document order) is that field's value, so missing/reordered fields are
// handled without assuming a fixed layout.
const FIELD_LABELS = [
  "Version of module description:",
  "Module Level:",
  "Language:",
  "Duration:",
  "Frequency:",
  "Credits:\\*",
  "Total Hours:",
  "Self-study Hours:",
  "Contact Hours:",
  "Description of Examination Method:",
  "Repeat Examination:",
  "\\(Recommended\\) Prerequisites:",
  "Content:",
  "Intended Learning Outcomes:",
  "Teaching and Learning Methods:",
  "Media:",
  "Reading List:",
  "Responsible for Module:",
  "Courses \\(Type of course, Weekly hours per semester\\), Instructor:",
];
const LABEL_SPLIT_RE = new RegExp(`(${FIELD_LABELS.join("|")})`, "g");

const FREQUENCY_TO_QUARTERS = {
  "winter semester": [1, 3],
  "summer semester": [2, 4],
  "winter/summer semester": [1, 2, 3, 4],
};

function cleanText(s) {
  return s
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/Number of credits may vary according to degree program\. Please see Transcript of Records\.\n?/g, "")
    .trim();
}

function parseFields(body) {
  const labelMatches = [...body.matchAll(LABEL_SPLIT_RE)];
  const fields = {};
  for (let i = 0; i < labelMatches.length; i++) {
    const label = labelMatches[i][1].replace(/\\\(|\\\)|\\\*/g, (m) => m[1] || m[0].slice(1));
    const start = labelMatches[i].index + labelMatches[i][0].length;
    const end = i + 1 < labelMatches.length ? labelMatches[i + 1].index : body.length;
    fields[label] = cleanText(body.slice(start, end));
  }
  return fields;
}

function main() {
  const { modules } = JSON.parse(readFileSync(XLSX_EXTRACT_PATH, "utf8"));
  const wantedCodes = new Set(modules.map((m) => m.code));
  console.log(`[extract-tum-modulhandbuch] looking up ${wantedCodes.size} codes`);

  const tmp = mkdtempSync(join(tmpdir(), "tum-mh-"));
  const txtPath = join(tmp, "modulhandbuch.txt");
  try {
    execSync(`pdftotext -enc UTF-8 "${PDF_PATH}" "${txtPath}"`, { stdio: "pipe" });
    const raw = readFileSync(txtPath, "utf8");
    const text = raw.replace(FOOTER_RE, "");

    const starts = [...text.matchAll(ENTRY_START_RE)];
    const enrichment = {};
    const seenCodes = new Set();

    for (let i = 0; i < starts.length; i++) {
      const m = starts[i];
      const [, code, nameEn, nameDe, tag] = m;
      if (!wantedCodes.has(code) || seenCodes.has(code)) continue; // skip irrelevant / duplicate (keep first)
      seenCodes.add(code);

      const bodyStart = m.index + m[0].length;
      const bodyEnd = i + 1 < starts.length ? starts[i + 1].index : text.length;
      let body = text.slice(bodyStart, bodyEnd);

      // Strip stray repeated title lines left by page breaks within this entry.
      const titleLine = `${code}: ${nameEn.trim()} | ${nameDe.trim()}${tag ? ` [${tag.trim()}]` : ""}`;
      body = body
        .split("\n")
        .filter((line) => line.trim() !== titleLine)
        .join("\n");

      const fields = parseFields(body);
      const frequency = (fields["Frequency:"] || "").trim();
      const desc = [fields["Content:"], fields["Intended Learning Outcomes:"]].filter(Boolean).join("\n\n");

      enrichment[code] = {
        code,
        name_en: nameEn.trim(),
        name_de: nameDe.trim(),
        tag: tag ? tag.trim() : null,
        ec: fields["Credits:*"] ? Number.parseFloat(fields["Credits:*"]) : null,
        frequency,
        quarters: FREQUENCY_TO_QUARTERS[frequency] || null,
        desc: desc || null,
        assessment: fields["Description of Examination Method:"] || null,
        expectedKnowledge: fields["(Recommended) Prerequisites:"] || null,
      };
    }

    const missing = [...wantedCodes].filter((c) => !enrichment[c]);
    writeFileSync(OUT_PATH, JSON.stringify({ enrichment, missing }, null, 2));
    console.log(
      `[extract-tum-modulhandbuch] enriched ${Object.keys(enrichment).length}/${wantedCodes.size}; missing: ${missing.length}`
    );
    if (missing.length) console.log("[extract-tum-modulhandbuch] missing codes:", missing);
    console.log(`[extract-tum-modulhandbuch] wrote ${OUT_PATH}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

main();
