// Definitions of every figure on the admin Overview and Students pages, in one place. The "?"
// buttons and the tile captions read from here, so the wording a coordinator
// sees and the formula the API computes (docs/design/admin-overview-contract.md,
// api/_lib/admin/overview.js) can be checked against each other line by line.
// Data only — no imports, no React.
//
// `window` says which time span a figure covers:
//   "range"    — follows the 30 days / 90 days / All time control
//   "current"  — each student's current plan right now; the control has no effect
//   "12 weeks" — always the last 12 ISO weeks
//   "all time" — everything recorded, no cut-off
// `caption` is the short line under a tile or chart title, where one exists.
// Cohort figures are hidden until at least 5 students have a plan (k = 5).

// Blocked-plans wording for one tenant: only a programme with a PPD band (TU Delft)
// should mention it. `hasPpdBand` is cohort.hasPpdBand from the overview API.
export function blockedStudentsCopy(hasPpdBand) {
  const base = ADMIN_METRICS.blockedStudents;
  if (!hasPpdBand) return { caption: base.caption, formula: base.formula };
  return {
    caption: base.caption,
    formula: base.formula.replace("above the hard maximum, or", "above the hard maximum, outside the PPD band, or"),
  };
}

export const ADMIN_METRICS = {
  completePlans: {
    label: "Complete plans",
    question: "What counts as a complete plan?",
    formula:
      "Students whose current plan totals between the programme's credit minimum and its hard maximum (catalogue and custom modules both count), divided by all students with an account, rounded to a whole percent.",
    unit: "%",
    window: "current",
  },
  activeStudents: {
    label: "Students active",
    question: "Who counts as active?",
    formula: "Distinct student accounts with at least one recorded planner event in the selected time window.",
    unit: "students",
    window: "range",
  },
  blockedStudents: {
    label: "Plans blocked",
    question: "Which plans count as blocked?",
    // Wording for a tenant with no PPD band; blockedStudentsCopy() adds the PPD clause.
    // Counted by the student app's own export check (api/_lib/admin/exportGate.js).
    caption: "fail the check that blocks export",
    formula:
      "Students whose current plan fails the same check that blocks their own plan export: below the credit minimum, above the hard maximum, or outside a category's minimum or maximum for their track; outside a module column's range or below the combined column minimum; no column exam by the early deadline; or, where prerequisites are enforced, a module placed before its prerequisite. Rules the programme does not set are skipped.",
    unit: "students",
    window: "current",
  },
  topModule: {
    label: "Most-demanded module",
    question: "Which module is on the most students' plans?",
    formula:
      "The module on the most students' current plans, shown only when at least 5 students plan it. 'Modules in demand' counts every module planned by 5 or more students.",
    unit: "students",
    window: "current",
  },
  aiStudents: {
    label: "AI help used",
    question: "Who counts as using AI help?",
    caption: "asked the AI at least once",
    formula: "Distinct student accounts with at least one AI request (an 'ai_call' event) in the selected time window.",
    unit: "students",
    window: "range",
  },
  weeklyActive: {
    label: "Weekly active students",
    question: "Who counts as active in a week?",
    caption: "students who opened the planner, per week",
    formula:
      'For each of the last 12 ISO weeks (Monday to Sunday), the number of distinct student accounts with at least one planner event that week. A week with 1 to 4 students is shown as "<5" without its number.',
    unit: "students",
    window: "12 weeks",
  },
  // Students → Cohort summary strip, counted from the roster (GET
  // /api/admin/students). Shown only where the tenant has a submit step.
  submittedStudents: {
    label: "Submitted",
    question: "Who counts as submitted?",
    formula: "Students who have submitted a plan for review at least once.",
    unit: "students",
    window: "all time",
  },
  notSubmitted: {
    label: "Not submitted",
    question: "Who counts as not submitted?",
    formula: "Students who have a plan but have never submitted one for review.",
    unit: "students",
    window: "all time",
  },
};

// Filters on the Students → Cohort table, read from ?filter=<id>. The table is
// every student account on the programme (GET /api/admin/students), judged on
// the same rules as the Overview, so each filter counts exactly the students the
// Overview's figure or "Needs attention" row counts. The ids are the "Needs
// attention" row ids (api/_lib/admin/attention.js). `countKey` is the field in
// the roster's `counts`; `needsVerdicts` marks a filter that depends on the plan
// check; `parent` marks a narrower filter reached only by link, shown under its
// parent's chip.
const planRules = (hasPpdBand) =>
  `judged on the student's current plan, counting catalogue and custom modules, by the same export check as the Overview (${hasPpdBand ? "credit range, PPD band, category ranges" : "credit range, category ranges"}, module columns and deadlines)`;

// The line under the chips for one filter; only "Blocked" depends on the tenant having a PPD band.
export function cohortFilterFormula(filter, hasPpdBand) {
  if (filter.id !== "blocked") return filter.formula;
  return `Students whose plan breaks at least one rule, ${planRules(hasPpdBand)}.`;
}

export const ADMIN_COHORT_FILTERS = [
  { id: "all", label: "All", countKey: "all", formula: "Every student with an account on this programme." },
  {
    id: "blocked",
    label: "Blocked",
    countKey: "blocked",
    needsVerdicts: true,
    formula: `Students whose plan breaks at least one rule, ${planRules(false)}.`,
  },
  {
    id: "no-plan",
    label: "Not started",
    countKey: "noPlan",
    formula: "Students with an account but no plan yet.",
  },
  {
    id: "inactive",
    label: "Inactive",
    countKey: "inactive",
    formula:
      "Students whose last visit to the planner was 14 or more days ago (students who never visited are not counted).",
  },
  {
    id: "complete",
    label: "Complete",
    countKey: "complete",
    needsVerdicts: true,
    formula:
      "Students whose current plan's credits (catalogue and custom modules) are within the programme's minimum and hard maximum — the Overview's complete plans.",
  },
  {
    id: "below-minimum",
    label: "Below the credit minimum",
    parent: "blocked",
    countKey: "belowMinimum",
    needsVerdicts: true,
    formula: "Students whose current plan has fewer credits than the programme minimum.",
  },
  {
    id: "over-maximum",
    label: "Over the credit maximum",
    parent: "blocked",
    countKey: "overMaximum",
    needsVerdicts: true,
    formula: "Students whose current plan has more credits than the programme's hard maximum.",
  },
];
