// Natural-language prompts built from a runValidation() result for the AI
// "fix this" / clash-fix / restructure flows. Split out of validation.js
// (behaviour-preserving move).

/**
 * Turn a runValidation() result into a single natural-language instruction for
 * the AI "fix this" flow. Single-sourced here so every finding type emitted by
 * runValidation (including per-category buckets like TUM's) is covered — this
 * mapping previously lived inline in App.jsx and silently dropped any finding
 * type it didn't special-case, e.g. category_low/category_high.
 * Returns null when there's nothing to fix.
 */
export function buildFixPrompt(v) {
  if (!v?.findings) return null;
  const parts = [];
  // Only the remediable ones: asking the coach to re-sequence a pair the
  // catalogue pins (and the verifier's prereq gate then refuses to touch) makes
  // the fix button churn with no possible result.
  const ord = (v.orderingViolations || []).filter((o) => o.remediable !== false);
  if (ord.length > 0) {
    parts.push(`Fix prerequisite ordering: ${ord.map((o) => `${o.code} (${o.issues.join("; ")})`).join("; ")}`);
  }
  v.findings.forEach((f) => {
    if (f.type === "total_ec_low") {
      parts.push(
        `Total EC is too low (${f.data.total.toFixed(1)}); add courses to reach at least ${f.data.required} EC.`
      );
    } else if (f.type === "total_ec_high") {
      parts.push(
        `Total EC is too high (${f.data.total.toFixed(1)}); the maximum is ${f.data.max} EC. Suggest which non-compulsory course(s) to remove to get back under the maximum — do not suggest adding more.`
      );
    } else if (f.type === "ppd_low") {
      parts.push(`PPD EC is too low (${f.data.ppd.toFixed(1)}); need at least ${f.data.min} EC of PPD courses.`);
    } else if (f.type === "ppd_high") {
      parts.push(
        `PPD EC is too high (${f.data.ppd.toFixed(1)}); maximum is ${f.data.max} EC. Suggest which PPD course(s) to remove to get back under the maximum — do not suggest adding more.`
      );
    } else if (f.type === "category_low") {
      parts.push(`${f.data.label} EC is too low (${f.data.ec.toFixed(1)}); need at least ${f.data.min} EC.`);
    } else if (f.type === "category_high") {
      parts.push(
        `${f.data.label} EC is too high (${f.data.ec.toFixed(1)}); maximum is ${f.data.max} EC. Suggest which ${f.data.label} course(s) to remove to get back under the maximum — do not suggest adding more of this category.`
      );
    } else if (f.type === "column_low") {
      parts.push(
        `Column ${f.data.n} (${f.data.label}) EC is too low (${f.data.ec.toFixed(1)}); need at least ${f.data.min} EC.`
      );
    } else if (f.type === "column_high") {
      parts.push(
        `Column ${f.data.n} (${f.data.label}) EC is too high (${f.data.ec.toFixed(1)}); maximum is ${f.data.max} EC. Suggest which course(s) in this column to remove to get back under the maximum — do not suggest adding more to this column.`
      );
    } else if (f.type === "column_total_low") {
      parts.push(
        `Master's-module EC across all columns is too low (${f.data.ec.toFixed(1)}); need at least ${f.data.min} EC.`
      );
    } else if (f.type === "column_deadline_missed") {
      parts.push(
        `No elective master's-module column (1-6) exam is scheduled by ${f.data.quarterLabel}${f.data.deadlineQuarter}; move or add a pillar-column course into an earlier semester.`
      );
    } else if (f.type === "missing_compulsory") {
      parts.push(`Missing compulsory courses: ${f.items.join(", ")}.`);
    } else if (f.type === "superseded_course") {
      // The coach must remove these, never re-add them: they no longer exist
      // and their content is already inside the successor the plan holds.
      parts.push(
        `These courses were merged into a course already in the plan, so ${f.data.doubleCountedEC} EC is counted twice: ` +
          `${f.items.map((i) => `${i.code} (now part of ${i.supersededBy})`).join(", ")}. Remove them; do not re-add them.`
      );
    } else if (f.type === "workload_overload") {
      // Only the remediable periods. A period whose compulsory courses alone
      // breach the ceiling has no non-compulsory course left to remove, so the
      // old unconditional "remove non-compulsory course(s)" sent the coach after
      // a course that does not exist — it then either churned or proposed
      // dropping a compulsory one, which the verifier rejects anyway.
      const over = f.items.filter((i) => i.remediable !== false);
      if (over.length > 0) {
        parts.push(
          `Overloaded ${over.map((i) => `Q${i.quarter} (${i.ec.toFixed(1)} EC)`).join(", ")}; suggest which non-compulsory course(s) to remove from these quarters instead of adding more.`
        );
      }
      const pinned = f.items.filter((i) => i.remediable === false);
      if (pinned.length > 0) {
        parts.push(
          `Do NOT try to lighten ${pinned.map((i) => `Q${i.quarter}`).join(", ")}. Compulsory courses alone put ${pinned.length > 1 ? "those quarters" : "that quarter"} over the ${f.data.threshold} EC guideline and they cannot be dropped or moved. Leave ${pinned.length > 1 ? "them" : "it"} as is and do not add anything there.`
        );
      }
    } else if (f.type === "workload_underload") {
      parts.push(
        `Light ${f.items.map((i) => `Q${i.quarter} (${i.ec.toFixed(1)} EC)`).join(", ")}; suggest courses to fill these.`
      );
    } else if (f.type === "placement_out_of_range") {
      parts.push(
        `Out-of-range placement: ${f.items
          .map(
            (it) =>
              `${it.code} (occupies ${f.data.quarterLabel}${it.lastQ}, past the ${f.data.quarterLabel}${f.data.maxQuarter} limit)`
          )
          .join("; ")}; move ${f.items.length > 1 ? "them" : "it"} into an earlier ${f.data.quarterLabel}.`
      );
    } else if (f.type === "prerequisite") {
      parts.push(
        `Prerequisite gaps: ${f.items.map((it) => `${it.code} (${it.issues.join("; ")})`).join("; ")}; add the missing prerequisite courses or reorder the plan.`
      );
    }
  });
  if (parts.length === 0) return null;
  return `Help me fix these specific problems in my current plan: ${parts.join(" ")}`;
}

/**
 * Prompt seeded into the AI refine box after a confirmed structure change
 * (docs/archive/multi-semester-structure-plan.md §6, mitigation 4). Shrinking a
 * plan folds courses backwards and growing it frees whole semesters; either
 * way the student is left looking at placements they did not choose, which is
 * exactly the moment a question for the assistant is worth having ready.
 *
 * Returns null when nothing moved — there is nothing to ask about, and a
 * pre-filled box that says "nothing changed" is noise.
 *
 * `moves` is previewRestructureMoves' output; only `moved` entries matter.
 * `labelFor` (the period formatter, tenantFlags qLabel) and `translate`
 * (i18n's t) are passed in rather than imported: the rules engine must not
 * depend on the UI layer, and both the tenant vocabulary ("Sem 7" vs "Q3") and
 * the student's language live there. Unlike buildFixPrompt, this string is
 * DISPLAYED in the refine input, so on a German UI it has to be German.
 */
// Same plain {param} substitution i18n.js does, so the English default and an
// injected t() behave identically when no translation is supplied.
function defaultTranslate(str, params) {
  return String(str).replace(/\{(\w+)\}/g, (_, key) => String(params?.[key] ?? `{${key}}`));
}

export function buildRestructurePrompt(moves, from, to, labelFor = (q) => `Q${q}`, translate = defaultTranslate) {
  const moved = (moves || []).filter((m) => m.moved);
  if (moved.length === 0) return null;
  const list = moved.map((m) => `${m.name || m.code} (${labelFor(m.from)} → ${labelFor(m.to)})`).join(", ");
  const direction =
    to > from
      ? translate("I lengthened my plan from {from} to {to} semesters, so there is more room now.", { from, to })
      : translate(
          "I shortened my plan from {from} to {to} semesters, so courses had to fold back into earlier semesters.",
          { from, to }
        );
  return `${direction} ${translate(
    "These placements changed: {list}. Check whether the new order still makes sense — especially prerequisite sequencing and any semester that is now much heavier or emptier than the rest — and suggest what to move or add.",
    { list }
  )}`;
}

/**
 * Category codes (e.g. TUM's mastermodule/ergaenzungen/...) named by
 * category_low/category_high findings in a buildFixPrompt-driven request.
 * Lets the caller narrow the elective pool sent to the AI to just the
 * deficient categories instead of the whole catalogue — large catalogues
 * (TUM's 567 electives) otherwise bury the relevant courses in an oversized
 * prompt and the model returns no usable suggestions.
 */
export function getFixTargetCategories(v) {
  if (!v?.findings) return [];
  const categories = new Set();
  v.findings.forEach((f) => {
    if ((f.type === "category_low" || f.type === "category_high") && f.data?.category) {
      categories.add(f.data.category);
    }
  });
  return [...categories];
}
