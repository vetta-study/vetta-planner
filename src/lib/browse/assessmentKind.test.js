// P0.1 (docs/plans/2026-10-01-browse-relevance-spec.md §1): the "Has an exam"
// / "No exam" classifier. Three things are proved here:
//
//   1. A fixture of real assessment texts (TUM + TU Delft, excerpts quoted
//      from the catalogues) lands on the kind a student would expect.
//   2. Locale independence: every TUM course gets the same kind whether the
//      app shows it in English or German.
//   3. No course is in both pills, over every checked-in catalogue.

import { describe, expect, it } from "vitest";
import tudelftIde from "../../../scripts/catalogues/tudelft-ide.json";
import tum from "../../../scripts/catalogues/tum.json";
import { ASSESSMENTS as TUDELFT_ASSESSMENTS, COURSES as TUDELFT_COURSES } from "../../data/index.js";
import { assessmentKind, assessmentText, classifyAssessmentText } from "./assessmentKind.js";
import { assessmentMatches } from "./filterPredicate.js";

// [code, excerpt, expected kind]. Codes are only labels for a failing test.
// biome-ignore format: one fixture row per line keeps the table scannable
const FIXTURE = [
  // Exam only, the common TUM shapes.
  ["MW0006", "In a written exam (90 min) the candidates are asked to apply the lecture content.", "exam"],
  ["MW0884", "Written examination (90 min). Students are permitted to use a scientific calculator.", "exam"],
  ["MW0470", "oral examination", "exam"],
  ["EI7383", "The exam (90 min) consists of tasks related to system identification.", "exam"],
  ["MW1475", "The exam takes 60 minutes and consists of a number of short questions.", "exam"],
  ["MW0837", "The exam form is a 90-minute closed book exam, whereby a non-programmable calculator is admissible.", "exam"],
  ["MW1817", "At the end of the semester, the examination is taken in written form (90 min).", "exam"],
  ["MW2185", "The exam is held orally and has a duration of about 30 minutes per candidate.", "exam"],
  ["MW0164", "The module examination is written. It consists of two parts: a theoretical part and a calculation part.", "exam"],
  ["MW2085", "The assessment consists of an exam, either written (60 minutes) or oral (30 minutes), depending on the number of participants.", "exam"],
  ["MW2228", "Students will be evaluated based on the final examination.", "exam"],
  // Exam + project counts as exam: the student's question is "will I sit one?"
  ["MW0063", "The examination of this course consists of two parts: 1) A project (40% of total grading) 2) Written exam (60% of total grading): Duration 90 min, up to 100 percent multiple choice possible.", "exam"],
  ["MW2130", "The examination comprises a written exam with a duration of 60 minutes on the lecture content and a project work as part of the seminar's tutorial, which includes four assignments and a final presentation.", "exam"],
  ["ED110186", "The module examination consists of a short report, accompanied by a presentation. Furthermore, a set of written questions will be asked during a 20 min exam using Moodle.", "exam"],
  ["MW1022", "The module examination takes the form of an exercise consisting of a written test (duration: 30 min), an assembly task, and a presentation (duration: 15 min).", "exam"],
  // TU Delft's short forms.
  ["AE4W13", "Written / digital exam + written group report.", "exam"],
  ["AE4903", "Exam + assignments.", "exam"],
  ["AE4465", "Individual exam (60%) + individual or group assignments (40%).", "exam"],
  ["AE4302", "Digital, closed-book exam on campus.", "exam"],
  ["ME46125", "Group project + oral presentation/exam.", "exam"],
  // "module examination ... project work": the bare word is evidence of nothing.
  ["LRG0004", "The module examination is carried out in the form of a project work (including written documentation and presentation).", "noexam"],
  ["LRG0003", "The module examination consists of a scientific paper resulting from a team project (individual exam): In writing the paper on their team project, students demonstrate their skills.", "noexam"],
  ["ED110117", "The examination will be in form of a project report.", "noexam"],
  ["ED150023", "The module examination is a presentation (100% of the module grade).", "noexam"],
  ["BGU64010", "The examination consists of a group homework assignment for a maximum of five participants. It includes the preparation of a written report on one of the six experiments.", "noexam"],
  ["MW0305", "The module exam has to be accomplished in form of a written report and through an oral presentation.", "noexam"],
  // A stated absence is not evidence, nor is the pandemic boilerplate.
  ["CME4400", "Group report. No final exam.", "noexam"],
  ["SC42035", "There is no written exam. The final grade is determined on the basis of a written report (50% of the grade).", "noexam"],
  ["MW1381", "The module examination is conducted in the form of project work. If the framework conditions (hygiene and social distancing rules, etc.) for an in-person examination are not met, the planned examination format can be converted to an online-based written or oral remote examination, in accordance with §13a APSO.", "noexam"],
  ["(mixed)", "Written exam (90 minutes); due to the corona pandemic the exam may be held as an online-supported written or oral remote examination.", "exam"],
  // Neither: honest unknown, matches no pill.
  ["MW0687", "6 successfully completed experiments", "unknown"],
  ["MW1104", "Progress monitoring based on the created models and evaluations (written / oral). Examination type dependent on the number of participants.", "unknown"],
  ["(empty)", "", "unknown"],
  // German-only text: the raw-string fallback.
  ["(de)", "Klausur (90 Minuten) am Ende des Semesters.", "exam"],
  ["(de)", "Die Modulprüfung besteht aus einem schriftlichen Bericht und einer Präsentation.", "noexam"],
];

describe("classifyAssessmentText — real catalogue texts", () => {
  it.each(FIXTURE)("%s -> %s", (_code, text, kind) => {
    expect(classifyAssessmentText(text)).toBe(kind);
  });

  it("treats a missing or non-string text as unknown", () => {
    expect(classifyAssessmentText(undefined)).toBe("unknown");
    expect(classifyAssessmentText(null)).toBe("unknown");
    expect(classifyAssessmentText("   ")).toBe("unknown");
  });
});

describe("assessmentText", () => {
  it("prefers the English text App.jsx stashes under i18n.en", () => {
    const course = { assessment: "Projektarbeit", i18n: { en: { assessment: "Written exam (60 min)" } } };
    expect(assessmentText(course)).toBe("Written exam (60 min)");
    expect(assessmentKind(course)).toBe("exam");
  });

  it("falls back to the course's own field", () => {
    expect(assessmentText({ assessment: "Group report" })).toBe("Group report");
    expect(assessmentText({})).toBe("");
    expect(assessmentText(null)).toBe("");
  });
});

// The localized array App.jsx builds at locale "de" (applyCourses): English
// stashed under i18n.en, then name/desc/assessment overwritten with German.
function localizeLikeAppDe(course) {
  if (!course.i18n) return course;
  const withEn = { ...course, i18n: { ...course.i18n, en: { assessment: course.assessment } } };
  const de = course.i18n.de || {};
  return de.assessment === undefined ? withEn : { ...withEn, assessment: de.assessment };
}

describe("locale independence", () => {
  it("gives every TUM course the same kind in English and German", () => {
    const mismatches = tum.courses.filter((c) => assessmentKind(c) !== assessmentKind(localizeLikeAppDe(c)));
    expect(mismatches.map((c) => c.code)).toEqual([]);
  });

  it("actually exercises German text (the test would be vacuous otherwise)", () => {
    const withGerman = tum.courses.filter((c) => c.i18n?.de?.assessment && c.i18n.de.assessment !== c.assessment);
    expect(withGerman.length).toBeGreaterThan(400);
  });
});

describe("no course is in both pills", () => {
  const tudelft = TUDELFT_COURSES.map((c) => ({ ...c, assessment: TUDELFT_ASSESSMENTS[c.code] || c.assessment }));
  const catalogues = { tum: tum.courses, tudelft, "tudelft-ide": tudelftIde.courses };

  // Through the predicate the list and the facet counts both use, not the
  // classifier, so a later change to either cannot reintroduce the old
  // overlap (197 TUM courses were both "Exam" and "Project").
  it.each(Object.keys(catalogues))("%s: no course matches both Has an exam and No exam", (slug) => {
    const both = catalogues[slug].filter((c) => assessmentMatches(c, "exam") && assessmentMatches(c, "noexam"));
    expect(both.map((c) => c.code)).toEqual([]);
  });

  it("TUM at locale de: no course matches both pills either", () => {
    const both = tum.courses
      .map(localizeLikeAppDe)
      .filter((c) => assessmentMatches(c, "exam") && assessmentMatches(c, "noexam"));
    expect(both).toEqual([]);
  });

  it("splits TUM into a usable exam / no-exam / unknown share", () => {
    const counts = { exam: 0, noexam: 0, unknown: 0 };
    for (const course of tum.courses) counts[assessmentKind(course)] += 1;
    // Wide bands, not exact numbers: a catalogue fix may move a course, but
    // the old rule's 469 "exam" + 245 "project" (197 in both) must not return.
    expect(counts.exam).toBeGreaterThan(300);
    expect(counts.exam).toBeLessThan(469);
    expect(counts.noexam).toBeGreaterThan(80);
    expect(counts.unknown).toBeLessThan(100);
  });
});
