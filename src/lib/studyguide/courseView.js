// The course page's view model (06-spec §4.3). Pure: no React, no window, no
// module-level locale. The caller injects `tr(str, params)` (the client passes
// t()), so the same model can later feed a server renderer (Appendix A).
//
// Order follows the student's questions, not the source's field order:
// what is it · does it count for me · when · how assessed · can I take it.

import { distinctProgrammes } from "./programmeView.js";

export const SECTION_ORDER = [
  { key: "description", anchor: "description", heading: "Description" },
  { key: "objectives", anchor: "objectives", heading: "Learning objectives" },
  { key: "assessment", anchor: "assessment", heading: "Assessment" },
  { key: "teaching", anchor: "teaching", heading: "Teaching method" },
  { key: "priorKnowledge", anchor: "prior-knowledge", heading: "Prior knowledge" },
  { key: "literature", anchor: "literature", heading: "Literature" },
];

export const ASSESSMENT_LABELS = {
  written_exam: "Written exam",
  oral: "Oral exam",
  project: "Project",
  assignment: "Assignment",
  mixed: "Mixed",
};

export const LANGUAGE_LABELS = { en: "English", nl: "Dutch", de: "German" };

// Plain text of a block list, for the short At-a-glance rows.
function blocksText(section) {
  const blocks = section?.blocks;
  if (!Array.isArray(blocks)) return "";
  const inline = (c) => (c || []).map((r) => (r.t === "br" ? " " : r.v || "")).join("");
  return blocks
    .map((b) => {
      if (b.type === "p" || b.type === "h") return inline(b.c);
      if (b.type === "ul" || b.type === "ol") return b.items.map(inline).join("; ");
      if (b.type === "table") return b.rows.map((r) => r.map(inline).join(" | ")).join("; ");
      return "";
    })
    .filter(Boolean)
    .join(" ")
    .trim();
}

function lecturersRow(lecturers, tr) {
  if (!Array.isArray(lecturers) || lecturers.length === 0) return null;
  const ordered = [
    ...lecturers.filter((l) => l.role === "responsible"),
    ...lecturers.filter((l) => l.role !== "responsible"),
  ];
  const names = ordered.map((l) => (l.role === "responsible" ? tr("{name} (responsible)", { name: l.name }) : l.name));
  return { key: "lecturers", label: tr(lecturers.length === 1 ? "Lecturer" : "Lecturers"), value: names.join(", ") };
}

/**
 * @param {object} course  the `course` object of GET /api/studyguide/course
 * @param {object} opts
 *   tr(str, params)   translator
 *   locale            "en" | "de" | …
 *   tenantName        breadcrumb root
 *   universityName    for the source line and the no-text notice
 *   academicYear      "2026-27"
 *   categoryLabel(c)  optional: label of a course's category (static pill)
 *   formatDate(iso)   optional: date for the source line
 *   asOf, years       S3: the response's year view (studyguideYears on), else absent
 */
export function buildCourseView(course, opts) {
  const { tr, locale = "en", tenantName = "", universityName = "", academicYear = "" } = opts;
  const loc = locale !== "en" ? course.i18n?.[locale] : null;
  const title = loc?.name || course.name;

  // S2 (studyguide-next §8.2): Tenant › Programme › Course when the course
  // counts toward exactly one current programme; otherwise today's crumbs.
  const firstTrack = Array.isArray(course.tracks) ? course.tracks[0] : null;
  const programmes = distinctProgrammes(course.partOf);
  const breadcrumb = [{ label: tenantName, to: "" }];
  if (programmes.length === 1) {
    const p = programmes[0];
    const name = (locale !== "en" && p.i18n?.[locale]?.name) || p.name || p.slug;
    breadcrumb.push({ label: name, to: `programme/${p.slug}` });
  } else if (firstTrack) {
    breadcrumb.push({ label: firstTrack.name || firstTrack.code, to: `track/${firstTrack.code}` });
  }
  breadcrumb.push({ label: course.code });

  const sectionsLoc = loc ? course.sectionsI18n?.[locale] || {} : {};
  const sections = SECTION_ORDER.map((s) => {
    const src = sectionsLoc[s.key]?.blocks?.length ? sectionsLoc[s.key] : course.sections?.[s.key];
    if (!src?.blocks?.length) return null;
    return { key: s.key, anchor: s.anchor, heading: tr(s.heading), blocks: src.blocks, lang: src.lang || null };
  }).filter(Boolean);

  const atAGlance = [];
  const lect = lecturersRow(course.lecturers, tr);
  if (lect) atAGlance.push(lect);
  if (Array.isArray(course.assessmentTypes) && course.assessmentTypes.length) {
    atAGlance.push({
      key: "assessmentType",
      label: tr("Assessment type"),
      value: course.assessmentTypes.map((k) => tr(ASSESSMENT_LABELS[k] || k)).join(", "),
    });
  }
  if (course.contactHours) {
    atAGlance.push({ key: "contactHours", label: tr("Contact hours per week"), value: course.contactHours });
  }
  if (course.regRequired === true) {
    atAGlance.push({ key: "registration", label: tr("Registration required"), value: "" });
  }
  if (Array.isArray(course.prereqs) && course.prereqs.length) {
    atAGlance.push({ key: "prereqs", label: tr("Prerequisites"), value: "", codes: course.prereqs });
  }
  const exclusions = blocksText(course.sections?.exclusions);
  if (exclusions) atAGlance.push({ key: "exclusions", label: tr("Exclusions"), value: exclusions });

  const source = course.source?.retrievedAt
    ? {
        text: tr("From the {university} study guide · retrieved {date}", {
          university: universityName,
          date: opts.formatDate ? opts.formatDate(course.source.retrievedAt) : course.source.retrievedAt.slice(0, 10),
        }),
      }
    : null;

  return {
    code: course.code,
    title,
    academicYear,
    breadcrumb,
    source,
    official: course.officialUrl || null,
    meta: { ec: course.ec, runsIn: course.runsIn || [], languages: course.languages || [] },
    countsToward: course.category ? [{ category: course.category, type: course.type }] : [],
    atAGlance,
    // Fewer than two rows read better inline than as a box of their own.
    atAGlanceFolded: atAGlance.length < 2,
    sections,
    noText: sections.length === 0,
    alsoIn: Array.isArray(course.tracks) ? course.tracks : [],
    discontinued: course.discontinued === true,
    replacedBy: Array.isArray(course.replacedBy) ? course.replacedBy : [],
    // S2: present only when the server sent them (studyguideProgrammes on).
    partOf: Array.isArray(course.partOf) ? course.partOf : null,
    offerings: Array.isArray(course.offerings) ? course.offerings : null,
    // S3: present only when the server sent them (studyguideYears on).
    asOf: opts.asOf ?? null,
    years: Array.isArray(opts.years) ? opts.years : null,
  };
}
