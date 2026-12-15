// Study guide S2 view helpers (studyguide-next spec §8.2): the labels of a
// regulation's intake window, a course's role in a regulation, and an
// offering's status. Pure: the caller injects `tr(str, params)` (the client
// passes t()), as courseView.js does.

const ROLE_LABELS = { core: "Compulsory", profile: "Profile module", elective: "Elective" };

export const OFFERING_STATUS_LABELS = { planned: "Planned", confirmed: "Confirmed", cancelled: "Cancelled" };

/** "For students starting in WiSe 2026/27 or later" / "… 2024-25 – 2025-26"; null without a start. */
export function intakeText(intakes, tr) {
  const from = intakes?.from?.label;
  if (!from) return null;
  const to = intakes?.to?.label;
  return to
    ? tr("For students starting {from} – {to}", { from, to })
    : tr("For students starting in {term} or later", { term: from });
}

export function roleLabel(role, tr) {
  return ROLE_LABELS[role] ? tr(ROLE_LABELS[role]) : role || "";
}

/** The programmes a course counts toward now, once each (for the breadcrumb). */
export function distinctProgrammes(partOf) {
  const seen = new Map();
  for (const e of Array.isArray(partOf) ? partOf : []) {
    if (e?.programme?.slug && !seen.has(e.programme.slug)) seen.set(e.programme.slug, e.programme);
  }
  return [...seen.values()];
}
