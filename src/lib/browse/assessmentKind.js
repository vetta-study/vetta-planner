// Assessment classification for the Browse "Has an exam" / "No exam" pills
// (docs/plans/2026-10-01-browse-relevance-spec.md §1, plan W1).
//
// The question a student asks of this filter is "will I sit an exam?", so a
// course is one of three kinds:
//
//   exam     — a timed written or oral exam is part of the assessment, alone
//              or next to a project. Exam + project counts as `exam`.
//   noexam   — assessed only by project work, a report, a presentation, an
//              assignment, a portfolio, lab work, ...
//   unknown  — no text, or text that names neither. Matches neither pill.
//
// The previous rule (src/lib/assessmentKinds.js EXAM_RE) treated the bare word
// "examination" as an exam. Almost every TUM assessment text opens with "The
// module examination consists of ...", including project-only ones, so that
// word is evidence of nothing and none of the patterns below accept it alone.
//
// LOCALE-INDEPENDENT ON PURPOSE (spec invariant 4). At locale "de" App.jsx
// overwrites `assessment` with the German text and stashes the English under
// `i18n.en` first (App.jsx applyCourses). Classifying the English text in both
// locales is what makes a German student see the same pills as an English one;
// the regexes below are English-only and must stay that way. The small German
// pair at the bottom runs only when a course carries no English evidence at
// all, on the raw string — never through lexicon.tokenize, which splits
// umlaut words ("Prüfung" -> "pr" + "fung").
//
// Pure: no React, no DOM, no tenant state.

const ASSESSMENT_KIND = Object.freeze({ EXAM: "exam", NOEXAM: "noexam", UNKNOWN: "unknown" });

// The words that say what form an exam takes. Shared by the first pattern so
// "written", "digital" and friends can also combine ("written/online exam").
const EXAM_FORM = String.raw`(?:wr?itten|oral|digital|online|electronic|computer(?:[\s-]based)?|theoretical|on[\s-]site|final|short|practical|essay|(?:closed|open)[\s-]book)`;

// A timed written or oral exam. Every alternative names the exam itself, or a
// duration attached to it — never the word "examination" on its own.
const TIMED_EXAM_RE = new RegExp(
  [
    // An exam named by its form: "written exam", "written examinations",
    // "written final examination", "oral exam", "digital exam", "electronic
    // exam", "computer-based exam", "Written / digital exam", "Written on-site
    // exam", "Online examination", "Theoretical exam", "four short exams",
    // "a practical exam (3 h)", "final exam", "90-minute closed book exam",
    // "witten test" (sic). "oral distance examination" only ever appears in
    // the pandemic note, which COVID_NOTE_RE removes first. "individual exam"
    // is NOT a form ("team project (individual exam)" is a paper); TU Delft's
    // "Individual exam (60%)" is caught by the weighted-exam rule below.
    String.raw`\b${EXAM_FORM}(?:\s*(?:\/|,|or|and)\s*${EXAM_FORM})?(?:\s+${EXAM_FORM})?\s+exam(?:ination)?s?\b`,
    // "final test", "written short tests", "four written, equally weighted tests"
    String.raw`\b(?:final|wr?itten(?:\s+short|,\s+equally\s+weighted)?)\s+tests?\b`,
    // "Exam + assignments", "examination (40%)", "Individual exam (60%)",
    // "oral presentation/exam"
    String.raw`\bexam(?:ination)?s?\s*(?:\+|\(\s*\d+\s*%)`,
    String.raw`\/\s*exam(?:ination)?s?\b`,
    // "exam (90 min)", "examination (duration 60 minutes", "exam of 60 min",
    // "exam (written / on the computer)"
    String.raw`\bexam(?:ination)?s?\s*(?:\(|of\s+)\s*(?:duration:?\s*|written|oral|\d+\s*-?\s*min)`,
    // "exam takes 60 minutes", "examination duration is 90 minutes"
    String.raw`\bexam(?:ination)?s?\s+(?:takes|lasts|duration\s+is)\s+(?:about\s+)?\d+\s*-?\s*min`,
    // "60-minute written exam", "90 min exam", "20 min exam using Moodle"
    String.raw`\b\d+\s*-?\s*min(?:ute)?s?\.?\s+(?:written\s+|oral\s+)?exam`,
    // "either written (60 minutes) or oral", "written (duration 90 min)"
    String.raw`\b(?:written|oral)\s*\(\s*(?:duration:?\s*)?\d+\s*-?\s*min`,
    // "the exam is held in written form", "examination in written form",
    // "the exam will be in an oral form of 45 minutes", "exam is held orally"
    String.raw`\bexam(?:ination)?s?\b[^.]{0,40}\b(?:in\s+(?:an?\s+)?(?:written|oral)\s+(?:form|format|manner|manor)|orally)\b`,
    // "the module examination is written."
    String.raw`\bexam(?:ination)?\s+is\s+written\b`,
    // "processing time: 60 min" — TUM's Bearbeitungszeit, only ever an exam's
    String.raw`\bprocessing\s+time\b[^.]{0,25}?\d+\s*-?\s*min`,
    // "multiple choice", "multiple-choice"
    String.raw`\bmultiple[\s-]choice\b`,
  ].join("|"),
  "i"
);

// Assessment by work handed in or presented rather than sat.
const NON_EXAM_RE =
  /\b(?:project|projects|report|reports|seminar paper|scientific paper|term paper|paper|presentation|presentations|assignment|assignments|portfolio|lab(?:oratory)? work|poster|homework|coursework|essay|thesis|written elaboration|documentation)\b/i;

// The 2020-2021 pandemic boilerplate several TUM texts still carry ("... the
// planned examination format can be changed to an online-based written or
// oral distance examination in accordance with §13a APSO"). It describes a
// contingency, not the assessment. Only that one clause is removed — never
// the sentence around it, which may hold the real exam description.
const COVID_NOTE_RE =
  /\bonline[\s-](?:based|supported)\s+written\s+or\s+oral\s+(?:remote|distance)\s+exam(?:ination)?s?\b/gi;

// "No final exam.", "no conventional exam": a stated absence, not evidence.
const NO_EXAM_RE = /\bno\s+(?:\w+\s+)?exam(?:ination)?s?\b/gi;

// German fallback, raw string, only when the English patterns found nothing.
// "schriftlich" alone is not evidence: "schriftlicher Bericht" is a report.
const DE_EXAM_RE = /\b(?:klausur|klausuren)\b|mündliche[nr]?\s+prüfung/i;
const DE_NOEXAM_RE = /projektarbeit|hausarbeit|\bbericht|präsentation|seminararbeit/i;

/**
 * The assessment text to classify: the English original when App.jsx stashed
 * one (locale "de"), else the course's own field.
 * @returns {string}
 */
export function assessmentText(course) {
  const en = course?.i18n?.en?.assessment;
  if (typeof en === "string" && en.trim()) return en;
  return typeof course?.assessment === "string" ? course.assessment : "";
}

/**
 * Raw assessment text -> kind. Exported for the fixture test; callers with a
 * course object use assessmentKind().
 * @returns {"exam" | "noexam" | "unknown"}
 */
export function classifyAssessmentText(text) {
  if (typeof text !== "string" || !text.trim()) return ASSESSMENT_KIND.UNKNOWN;
  const a = text.replace(COVID_NOTE_RE, " ").replace(NO_EXAM_RE, " ");
  if (TIMED_EXAM_RE.test(a)) return ASSESSMENT_KIND.EXAM;
  if (NON_EXAM_RE.test(a)) return ASSESSMENT_KIND.NOEXAM;
  if (DE_EXAM_RE.test(a)) return ASSESSMENT_KIND.EXAM;
  if (DE_NOEXAM_RE.test(a)) return ASSESSMENT_KIND.NOEXAM;
  return ASSESSMENT_KIND.UNKNOWN;
}

/**
 * @returns {"exam" | "noexam" | "unknown"}
 */
export function assessmentKind(course) {
  return classifyAssessmentText(assessmentText(course));
}
