import { t } from "../lib/i18n.js";
import { _prereqsEnforced } from "../lib/tenantFlags.js";
import { bd, P } from "../lib/theme.js";

/**
 * Shared renderer for prerequisite-conflict findings (getConflicts() /
 * validation.js `prerequisite` finding items). Names the *responsible*
 * course explicitly and states each unmet requirement as a full sentence,
 * instead of letting the two course codes read as an ambiguous list — see
 * docs/... prereq-conflict-clarity fix.
 *
 * `variant="full"`   — banner / submit modal: code chip + course name, then
 *                       one indented line per unmet requirement. Chip is a
 *                       button (jumps to the card) when `onFocusCourse` is
 *                       passed, otherwise plain text.
 * `variant="compact"` — inside PlanCard, where the course identity is
 *                        already shown by the card itself: only the
 *                        indented requirement lines.
 *
 * Falls back to rendering `item.issues` (raw strings) verbatim when
 * `item.unmet` is absent, so any caller that hasn't been updated to the new
 * shape still renders something sane.
 */
export function PrereqIssues({ items, catalogue, onFocusCourse, variant = "full", color }) {
  if (!items || items.length === 0) return null;
  // compact (inline on PlanCard) matches the card's conflict accent — red only
  // where the tenant enforces prerequisites, amber where they are advisory
  // (same rule as App.jsx's conflictsBlocking and PlanChecklist); full
  // (banner/modal, detached from the card) defaults to a neutral tone unless
  // the caller passes its own severity color.
  const lineColor = color || (variant === "compact" ? (_prereqsEnforced ? P.red : P.warn) : P.text2);

  function reqLine(entry, code) {
    if (!entry.unmet) {
      return entry.issues.map((issue) => (
        <div key={issue} style={{ fontSize: 11, color: lineColor, fontFamily: bd }}>
          {issue}
        </div>
      ));
    }
    return entry.unmet.map((u) => {
      const course = catalogue?.find((c) => c.code === u.req) ?? null;
      const reqLabel = course ? `${u.req} ${course.name}` : u.req;
      // Advisory tenants (prereqsEnforced false) describe recommended prior
      // knowledge, not a rule the plan breaks.
      const sentence =
        u.reason === "ordering"
          ? _prereqsEnforced
            ? t("↳ needs {req}, must be scheduled before {code}", { req: reqLabel, code })
            : t("↳ recommended before {code}: {req}", { req: reqLabel, code })
          : _prereqsEnforced
            ? t("↳ needs {req}, not in your plan", { req: reqLabel })
            : t("↳ recommended prior knowledge: {req}", { req: reqLabel });
      return (
        <div
          key={u.req}
          style={{
            fontSize: 11,
            color: lineColor,
            fontFamily: bd,
            marginTop: 2,
            fontWeight: variant === "compact" ? 600 : 400,
          }}
        >
          {sentence}
        </div>
      );
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: variant === "full" ? 8 : 2 }}>
      {items.map((entry) => (
        <div key={entry.code}>
          {variant === "full" &&
            (onFocusCourse ? (
              <button
                type="button"
                onClick={() => onFocusCourse(entry.code)}
                style={{
                  all: "unset",
                  cursor: "pointer",
                  fontWeight: 700,
                  fontSize: 12,
                  color: P.warn,
                  textDecoration: "underline",
                }}
              >
                {entry.code}
              </button>
            ) : (
              <span style={{ fontWeight: 700, fontSize: 12, color: P.warn }}>{entry.code}</span>
            ))}
          {variant === "full" && entry.name && (
            <span style={{ fontSize: 12, color: P.text2, marginLeft: 6 }}>{entry.name}</span>
          )}
          {reqLine(entry, entry.code)}
        </div>
      ))}
    </div>
  );
}
