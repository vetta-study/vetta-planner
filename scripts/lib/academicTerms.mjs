// Academic terms — validation shared by scripts/academic-terms.mjs and the
// archive backfill (scripts/migrations/0061-archive-offerings-backfill.js, step 2,
// which reads docs/archive-data/academic-terms.json). Pure: no env, no DB.
// docs/plans/2026-10-04-course-archive-spec.md §5.3, §7 A3.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(s) {
  if (typeof s !== "string" || !ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Slots per academic year from a tenant's rules_config, or null when unset. */
export function slotsPerYearOf(rulesConfig) {
  const s = rulesConfig?.timetable?.slotsPerYear;
  return Number.isInteger(s) && s >= 1 && s <= 12 ? s : null;
}

/**
 * One academic term against its tenant's S. Dates are the lecture period and
 * optional (null = not known yet, spec D5), but come as a pair.
 * @returns {string|null} the first problem, or null when valid
 */
export function academicTermError({ academicYear, slot, label, startsOn = null, endsOn = null }, S) {
  if (!Number.isInteger(S)) return "the tenant has no rulesConfig.timetable.slotsPerYear";
  if (!Number.isInteger(academicYear) || academicYear < 2000 || academicYear > 2100)
    return "academic year must be a year like 2027";
  if (!Number.isInteger(slot) || slot < 1 || slot > S) return `slot must be between 1 and ${S}`;
  if (typeof label !== "string" || label.trim().length === 0 || label.length > 64)
    return "label must be 1-64 characters";
  if ((startsOn == null) !== (endsOn == null)) return "give both lecture dates or neither";
  if (startsOn != null) {
    if (!isIsoDate(startsOn) || !isIsoDate(endsOn)) return "lecture dates must be YYYY-MM-DD";
    if (startsOn > endsOn) return "lecture start must not be after lecture end";
  }
  return null;
}

/**
 * Validates the docs/archive-data/academic-terms.json document against each
 * tenant's S. Entries for a tenant not in `slotsByTenant` are reported, never
 * dropped silently.
 * @param {object} doc parsed JSON
 * @param {Map<string, number|null>} slotsByTenant slug -> S
 * @returns {{ terms: object[], errors: string[] }}
 */
export function validateAcademicTermsDoc(doc, slotsByTenant) {
  const errors = [];
  if (!doc || !Array.isArray(doc.terms))
    return { terms: [], errors: ["academic-terms.json: `terms` must be an array"] };
  const seen = new Set();
  const terms = [];
  doc.terms.forEach((t, i) => {
    const where = `terms[${i}] (${t?.tenant} ${t?.academicYear}/${t?.slot})`;
    if (!slotsByTenant.has(t?.tenant)) {
      errors.push(`${where}: unknown tenant`);
      return;
    }
    const err = academicTermError(t, slotsByTenant.get(t.tenant));
    if (err) {
      errors.push(`${where}: ${err}`);
      return;
    }
    const key = `${t.tenant}:${t.academicYear}:${t.slot}`;
    if (seen.has(key)) {
      errors.push(`${where}: duplicate`);
      return;
    }
    seen.add(key);
    terms.push({
      tenant: t.tenant,
      academicYear: t.academicYear,
      slot: t.slot,
      label: t.label.trim(),
      startsOn: t.startsOn ?? null,
      endsOn: t.endsOn ?? null,
    });
  });
  return { terms, errors };
}
