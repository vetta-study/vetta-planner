#!/usr/bin/env node
// One-time dev tool: scan the student-facing surface files for t("...")/t('...')
// call sites and emit the deduplicated list of English keys those calls use.
//
// This is a simple regex scan, not a real AST parse — deliberately, per the
// bilingual EN/DE toggle plan (Phase 2, "UI chrome string migration"): this
// repo has no AST-parser devDependency, and a one-off extraction utility
// doesn't warrant adding one. The regex only needs to reliably match this
// codebase's actual `t(` call-site style (see src/lib/i18n.js), which is:
//   t("some string")
//   t('some string')
//   t("some string {param}", {param: value})
// It intentionally does NOT try to evaluate template literals or
// concatenated strings passed to t() — none of the hand-migrated call sites
// use those forms (the migration always used a plain string literal as the
// first argument), so this heuristic is complete for this codebase's style.
//
// Usage: node scripts/extract-i18n-strings.js [--json] [--out <file>]
//   --json        print machine-readable JSON array instead of one-per-line text
//   --out <file>  write output to <file> instead of stdout
//
// Cross-check tool: scripts/audit-i18n.js flags JSX text that looks
// user-facing but is NOT wrapped in t() — run both when auditing coverage.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Student-facing surface only (matches the v1 bilingual-toggle scope — admin
// UI, emails, and admin-authored review text are explicitly out of scope,
// see docs plan "Bilingual EN/DE Toggle — TUM Tenant").
export const STUDENT_SURFACE_FILES = [
  "src/App.jsx",
  "src/components/steps/LandingStep.jsx",
  "src/components/steps/ModuleColumnsStep.jsx",
  "src/components/steps/TrackStep.jsx",
  "src/components/steps/CareerStep.jsx",
  "src/components/PlanBOverlay.jsx",
  "src/components/PlannerPeriodGrid.jsx",
  "src/components/PhoneProgressBar.jsx",
  "src/components/PrintPlan.jsx",
  "src/main.jsx",
  "src/components/SubmitModal.jsx",
  "src/components/ExportGateModal.jsx",
  "src/components/ExportFeedbackPrompt.jsx",
  "src/components/RulesModal.jsx",
  "src/components/BrowseElectives.jsx",
  "src/components/browse/FitLine.jsx",
  "src/components/browse/ResultList.jsx",
  "src/components/browse/Shelves.jsx",
  "src/components/InboxPanel.jsx",
  "src/components/ConfirmDialog.jsx",
  "src/components/cards/PlanCard.jsx",
  "src/components/ChromeBar.jsx",
  "src/components/AccountMenu.jsx",
  "src/components/PseudonymousTenantNotice.jsx",
  "src/pages/PseudonymousJoin.jsx",
  "src/pages/UniversityLogin.jsx",
  "src/pages/SsoComplete.jsx",
  "src/components/ChoosePlanModal.jsx",
  "src/components/ActionsMenu.jsx",
  "src/components/DemoHint.jsx",
  "src/components/SemesterGrid.jsx",
  "src/components/StructurePicker.jsx",
  "src/components/RestructureDialog.jsx",
  "src/components/PlanBSetup.jsx",
  "src/components/ComparePlans.jsx",
  "src/components/PlanChecklist.jsx",
  "src/components/timetable/CalendarSheet.jsx",
  "src/components/timetable/CalendarSubscribe.jsx",
  "src/components/timetable/TumonlineCalendarSheet.jsx",
  "src/components/timetable/TimetableView.jsx",
  "src/components/timetable/parts.jsx",
  "src/components/ValidationReport.jsx",
  "src/lib/findingText.js",
  "src/components/CookieBanner.jsx",
  "src/components/UnofficialDisclaimer.jsx",
  "src/components/ai/AiQualityText.jsx",
  "src/components/browse/AiSuggestButton.jsx",
  "src/components/browse/AiSuggestionsBlock.jsx",
  "src/hooks/useSubmissions.js",
  "src/hooks/usePlanAI.js",
  "src/hooks/usePlanEdits.js",
  "src/lib/applySuggestions.js",
  "src/components/timetable/TimetableView.jsx",
  "src/components/timetable/TimetableToggle.jsx",
  "src/components/timetable/AnchorPrompt.jsx",
  "src/components/timetable/StatsBar.jsx",
  "src/components/timetable/WeekGrid.jsx",
  "src/components/timetable/DayList.jsx",
  "src/components/timetable/BlockDetailSheet.jsx",
  "src/components/timetable/CalendarSheet.jsx",
  "src/components/timetable/Sheet.jsx",
  "src/components/timetable/parts.jsx",
  "src/components/timetable/TermCatalogue.jsx",
  // TUM student guide. guide/tudelftSections.jsx is deliberately absent: TU
  // Delft has no bilingualDe flag, so its guide only ever renders in English.
  // Section labels and legend blurbs go through t(variable) and are invisible
  // to this regex; guide/guideLabels.test.js covers those.
  "src/components/StudentGuide.jsx",
  "src/components/guide/guidePrimitives.jsx",
  "src/components/GuideButton.jsx",
  // Study guide S2 (studyguide-next spec §8.2, §8.5)
  "src/components/studyguide/GuideLanding.jsx",
  "src/components/studyguide/GuideProgrammePage.jsx",
  "src/components/studyguide/GuideRegulationPage.jsx",
  "src/components/studyguide/CoursePartOf.jsx",
  "src/components/studyguide/CourseOfferings.jsx",
];

// Matches `t("...")` / `t('...')` call sites, capturing the quoted string.
// Handles escaped quotes inside the literal (\" or \'). Does not match
// `t(someVariable)` or template-literal args (by design — see header).
const CALL_RE = /\bt\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;

function unquote(literal) {
  var inner = literal.slice(1, -1);
  var quote = literal[0];
  // Un-escape \" \' \\ — the only escapes the migration agents used.
  return inner.replace(/\\(.)/g, (_m, ch) => {
    if (ch === quote || ch === "\\") return ch;
    return `\\${ch}`;
  });
}

export function extractFromSource(source) {
  var found = [];
  var match;
  CALL_RE.lastIndex = 0;
  while ((match = CALL_RE.exec(source))) {
    found.push(unquote(match[1]));
  }
  return found;
}

function main() {
  var args = process.argv.slice(2);
  var asJson = args.includes("--json");
  var outIdx = args.indexOf("--out");
  var outFile = outIdx !== -1 ? args[outIdx + 1] : null;

  var repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
  var seen = new Set();
  var perFile = {};

  STUDENT_SURFACE_FILES.forEach((relPath) => {
    var absPath = resolve(repoRoot, relPath);
    var source;
    try {
      source = readFileSync(absPath, "utf8");
    } catch (_e) {
      console.error(`extract-i18n-strings: could not read ${relPath}, skipping`);
      return;
    }
    var strings = extractFromSource(source);
    perFile[relPath] = strings.length;
    strings.forEach((s) => {
      seen.add(s);
    });
  });

  var unique = Array.from(seen).sort();
  var output = asJson ? JSON.stringify(unique, null, 2) : unique.join("\n");

  if (outFile) {
    writeFileSync(outFile, `${output}\n`, "utf8");
    console.error(`Wrote ${unique.length} unique keys to ${outFile}`);
  } else {
    console.log(output);
  }

  console.error("Per-file call-site counts:");
  Object.keys(perFile).forEach((f) => {
    console.error(`  ${f}: ${perFile[f]}`);
  });
  console.error(`Total unique keys: ${unique.length}`);
}

// Only run as a CLI entry point — importing STUDENT_SURFACE_FILES/
// extractFromSource from another script (e.g. scripts/audit-i18n.js) must
// not trigger this script's own stdout/exit side effects.
var isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) main();
