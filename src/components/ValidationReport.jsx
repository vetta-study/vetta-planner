// Findings list shared by the Submit modal, the export gate and (since the TU
// Delft smoothing pass, 2026-09-18) the printed "Remarks" block in App.jsx.
// Lives in its own module so App can import it statically without dragging
// the lazily loaded SubmitModal.jsx into the main chunk.
import {
  bucketOutOfRange,
  collapseDuplicateShortfalls,
  columnDeadlineText,
  columnName,
  columnOverMaxText,
  localizedSummary,
} from "../lib/findingText.js";
import { t } from "../lib/i18n.js";
import { ecBuckets, ecRangeLabel } from "../lib/planHelpers.js";
import { _prereqsEnforced, isYearLayout, periodDisplayLabel, qLabel } from "../lib/tenantFlags.js";
import { P, T } from "../lib/theme.js";
import { PrereqIssues } from "./PrereqIssues.jsx";

// A period with no year tab around it: "Y2 Q3" under the year layout.
const periodText = (p) => (isYearLayout() ? periodDisplayLabel(p) : qLabel(p));

// Why a total reads lower than what the student planned: EC above a column's
// maximum are left out of the total-EC and column-total checks.
const notCountedSuffix = (d) =>
  d?.notCounted > 0 ? t(" ({ec} EC above a column maximum do not count)", { ec: d.notCounted.toFixed(1) }) : "";

// Heading + amber body, the same look as the superseded_course block below.
function AdvisoryBlock({ heading, testId, children }) {
  return (
    <div data-testid={testId}>
      <div
        style={{
          fontSize: 11,
          fontWeight: 700,
          color: P.warn,
          marginBottom: 4,
          textTransform: "uppercase",
          letterSpacing: 0.4,
        }}
      >
        {heading}
      </div>
      <div
        style={{
          background: P.warnLt,
          border: `1px solid ${P.warnBd}`,
          borderRadius: T.rSm,
          padding: "7px 10px",
          fontSize: 12,
          color: P.text2,
        }}
      >
        {children}
      </div>
    </div>
  );
}

// One red row per mandatory rule the plan breaks: bold what is wrong, then the
// numbers and what to do about it.
function BlockingRow({ heading, detail, testId }) {
  return (
    <div
      data-testid={testId}
      style={{
        background: P.redLt,
        border: `1px solid ${P.redBd}`,
        borderRadius: T.rSm,
        padding: "8px 10px",
        fontSize: 12,
      }}
    >
      <span style={{ fontWeight: 700, color: P.red }}>{heading}</span>
      <span style={{ color: P.text2, marginLeft: 6 }}>{detail}</span>
    </div>
  );
}

function IconWarningBadge({ color }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M8 1.5L15 13.5H1L8 1.5Z" fill={color} opacity="0.15" />
      <path d="M8 1.5L15 13.5H1L8 1.5Z" stroke={color} strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 6v3" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="11" r="0.7" fill={color} />
    </svg>
  );
}

function IconBlockedBadge({ color }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle cx="8" cy="8" r="6.5" fill={color} opacity="0.12" />
      <circle cx="8" cy="8" r="6.5" stroke={color} strokeWidth="1.4" />
      <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke={color} strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

// ─── Validation report (inline, no heading) ──────────────────────────────────
// Exported so ExportGateModal.jsx can render the identical findings list. The
// two modals deliberately share this rather than the whole modal: submit has a
// server call, a resubmit branch and a submitted-confirmation screen that the
// export gate has no use for.
// `advisory`: the printed Remarks block on a tenant where export never refuses
// (exportAdvisoryOnly). The findings are the same; the status line must not
// call the plan "blocked" on a PDF the student is explicitly allowed to print.
export function ValidationReport({ validation, advisory }) {
  if (!validation?.findings || validation.findings.length === 0) return null;

  // Blocking findings first, so the reason the plan cannot go out is the first
  // thing under the status bar, not below the advisory remarks.
  // A gate can downgrade an error to a remark (export: over the TUM credit cap),
  // so its own verdict wins over the finding's flags.
  const acknowledged = new Set(validation.gate?.acknowledge || []);
  const isBlocking = (f) => f.blocking && f.severity === "error" && !acknowledged.has(f);
  const shown = collapseDuplicateShortfalls(validation.findings);
  const findings = [...shown.filter(isBlocking), ...shown.filter((f) => !isBlocking(f))];
  const hasBlockingErrors = validation.gate ? validation.gate.status === "blocked" : validation.hasBlockingErrors;
  const statusText = hasBlockingErrors
    ? advisory
      ? t("Draft: this plan does not yet meet every programme requirement")
      : t("Study plan does not meet mandatory submission requirements")
    : t("Study plan approved with advisory remarks");
  const prereqHeading = _prereqsEnforced ? t("Prerequisite Sequence Violations") : t("Recommended prior knowledge");

  return (
    <div
      style={{
        border: `1.5px solid ${hasBlockingErrors ? P.redBd : P.warnBd}`,
        borderRadius: T.rMd,
        overflow: "hidden",
        marginBottom: 16,
      }}
    >
      {/* Status bar */}
      <div
        style={{
          background: hasBlockingErrors ? P.redLt : P.warnLt,
          padding: "10px 14px",
          display: "flex",
          alignItems: "center",
          gap: 8,
        }}
      >
        {hasBlockingErrors ? <IconBlockedBadge color={P.red} /> : <IconWarningBadge color={P.warn} />}
        <div>
          <div style={{ fontWeight: 700, fontSize: 13, color: hasBlockingErrors ? P.red : P.warn }}>{statusText}</div>
          <div style={{ fontSize: 11, color: hasBlockingErrors ? P.red : P.warn, marginTop: 1, opacity: 0.85 }}>
            {localizedSummary(validation, hasBlockingErrors)}
          </div>
        </div>
      </div>

      {/* Findings */}
      <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
        {findings.map((finding) => {
          if (finding.type === "prerequisite") {
            return (
              <div key={finding.type}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: P.warn,
                    marginBottom: 4,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                  }}
                >
                  {prereqHeading}
                </div>
                {finding.items.map((item) => (
                  <div
                    key={item.code}
                    style={{
                      background: P.warnLt,
                      border: `1px solid ${P.warnBd}`,
                      borderRadius: T.rSm,
                      padding: "7px 10px",
                      marginBottom: 4,
                      fontSize: 12,
                    }}
                  >
                    <PrereqIssues items={[item]} variant="full" color={P.warn} />
                  </div>
                ))}
              </div>
            );
          }

          if (finding.type === "total_ec_low") {
            return (
              <BlockingRow
                key={finding.type}
                testId="finding-total-low"
                heading={t("Credit Requirement Not Met")}
                detail={
                  t("{total} EC accumulated, minimum required: {required} EC{yearSuffix}", {
                    total: finding.data.total.toFixed(1),
                    required: finding.data.required,
                    yearSuffix: finding.data.y1Only ? t(" (Year 1)") : "",
                  }) + notCountedSuffix(finding.data)
                }
              />
            );
          }

          if (finding.type === "total_ec_high") {
            const detail = t("{total} EC accumulated, permitted maximum: {max} EC{yearSuffix}", {
              total: finding.data.total.toFixed(1),
              max: finding.data.max,
              yearSuffix: finding.data.y1Only ? t(" (Year 1)") : "",
            });
            if (!isBlocking(finding)) {
              return (
                <AdvisoryBlock key={finding.type} testId="finding-total-high" heading={t("Credit Limit Exceeded")}>
                  {detail}
                </AdvisoryBlock>
              );
            }
            return (
              <BlockingRow
                key={finding.type}
                testId="finding-total-high"
                heading={t("Credit Limit Exceeded")}
                detail={detail}
              />
            );
          }

          if (finding.type === "ppd_low") {
            return (
              <BlockingRow
                key={finding.type}
                heading={t("PPD Credit Requirement Not Met")}
                detail={t("{ppd} EC in PPD courses, required range: {min}–{max} EC", {
                  ppd: finding.data.ppd.toFixed(1),
                  min: finding.data.min,
                  max: finding.data.max,
                })}
              />
            );
          }

          if (finding.type === "ppd_high") {
            return (
              <BlockingRow
                key={finding.type}
                heading={t("PPD Credit Allowance Exceeded")}
                detail={t("{ppd} EC in PPD courses, permitted range: {min}–{max} EC", {
                  ppd: finding.data.ppd.toFixed(1),
                  min: finding.data.min,
                  max: finding.data.max,
                })}
              />
            );
          }

          if (finding.type === "category_low") {
            return (
              <BlockingRow
                key={`category-${finding.data.category}`}
                testId="finding-category-low"
                heading={t("{label} Credit Requirement Not Met", { label: finding.data.label })}
                detail={t("{ec} EC accumulated, minimum required: {min} EC", {
                  ec: finding.data.ec.toFixed(1),
                  min: finding.data.min,
                })}
              />
            );
          }

          if (finding.type === "category_high") {
            return (
              <BlockingRow
                key={`category-${finding.data.category}`}
                testId="finding-category-high"
                heading={t("{label} Credit Limit Exceeded", { label: finding.data.label })}
                detail={t("{ec} EC accumulated, permitted maximum: {max} EC", {
                  ec: finding.data.ec.toFixed(1),
                  max: finding.data.max,
                })}
              />
            );
          }

          // SPO Appendix-1 columns (TUM). Under the minimum blocks export
          // exactly like the category rows above; over the maximum is only a
          // warning (the surplus does not count, founder decision 2026-10-09).
          if (finding.type === "column_low") {
            const d = finding.data;
            return (
              <BlockingRow
                key={`column-${d.key}`}
                testId="finding-column-low"
                heading={t("{column}: below the {min} EC minimum", { column: columnName(d), min: d.min })}
                detail={t("{ec} EC planned. Add at least {missing} EC to this column.", {
                  ec: d.ec.toFixed(1),
                  missing: (d.min - d.ec).toFixed(1),
                })}
              />
            );
          }

          if (finding.type === "column_high") {
            const d = finding.data;
            return (
              <AdvisoryBlock
                key={`column-${d.key}`}
                testId="finding-column-high"
                heading={t("Credits That Do Not Count")}
              >
                {columnOverMaxText(d)}
              </AdvisoryBlock>
            );
          }

          if (finding.type === "column_total_low") {
            const d = finding.data;
            return (
              <BlockingRow
                key={finding.type}
                testId="finding-column-total"
                heading={t("Master's-module columns: below the {min} EC total", { min: d.min })}
                detail={
                  t("{ec} EC across all columns. Add at least {missing} EC of master's modules.", {
                    ec: d.ec.toFixed(1),
                    missing: (d.min - d.ec).toFixed(1),
                  }) + notCountedSuffix(d)
                }
              />
            );
          }

          if (finding.type === "column_deadline_missed") {
            const d = finding.data || {};
            return (
              <BlockingRow
                key={finding.type}
                testId="finding-column-deadline"
                heading={columnDeadlineText(d)}
                detail={t("Plan at least one master's module from columns 1–6 in {period} or earlier.", {
                  period: periodText(d.deadlineQuarter),
                })}
              />
            );
          }

          if (finding.type === "missing_compulsory") {
            return (
              <div key={finding.type}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: P.warn,
                    marginBottom: 4,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                  }}
                >
                  {t("Compulsory Course Omissions")}
                </div>
                <div
                  style={{
                    background: P.warnLt,
                    border: `1px solid ${P.warnBd}`,
                    borderRadius: T.rSm,
                    padding: "7px 10px",
                    fontSize: 12,
                    color: P.text2,
                  }}
                >
                  {t("The following compulsory courses have been removed from the study plan:")}{" "}
                  <span style={{ fontWeight: 600, color: P.warn }}>{finding.items.join(", ")}</span>
                </div>
              </div>
            );
          }

          // Superseded course still in the plan next to the course that
          // absorbed it. The card badge already says "no longer offered";
          // this is the one place that names the cost, which is the part that
          // changes what the student does.
          if (finding.type === "superseded_course") {
            return (
              <div key={finding.type} data-testid="finding-superseded">
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: P.warn,
                    marginBottom: 4,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                  }}
                >
                  {t("Credits Counted Twice")}
                </div>
                <div
                  style={{
                    background: P.warnLt,
                    border: `1px solid ${P.warnBd}`,
                    borderRadius: T.rSm,
                    padding: "7px 10px",
                    fontSize: 12,
                    color: P.text2,
                  }}
                >
                  {t(
                    "These courses were merged into a course already in your plan, so {ec} EC of your total cannot actually be earned. Remove them.",
                    { ec: finding.data.doubleCountedEC }
                  )}{" "}
                  <span style={{ fontWeight: 600, color: P.warn }}>
                    {finding.items.map((i) => `${i.code} → ${i.supersededBy}`).join(", ")}
                  </span>
                </div>
              </div>
            );
          }

          // IDE spec S6: a graduation project placed before its earliest
          // period. Only items carrying earliestPeriod (tudelft-ide rows) get a
          // remark, so every other tenant's report is unchanged.
          if (finding.type === "placement_out_of_range") {
            const early = (finding.items || []).filter((i) => i.earliestPeriod);
            if (early.length === 0) return null;
            return (
              <AdvisoryBlock key={finding.type} testId="finding-placement" heading={t("Placed Too Early")}>
                {early
                  .map((i) =>
                    t("{code} cannot start in {period} (earliest: {earliest})", {
                      code: i.code,
                      period: periodText(i.assignedQ),
                      earliest: periodText(i.earliestPeriod),
                    })
                  )
                  .join("; ")}
              </AdvisoryBlock>
            );
          }

          // IDE spec S8.5: another programme's course (track-scoped tenants only).
          if (finding.type === "not_open_to_track") {
            return (
              <AdvisoryBlock key={finding.type} testId="finding-not-open" heading={t("Another Programme's Courses")}>
                {(finding.items || [])
                  .map((i) =>
                    t("{code} belongs to another programme and cannot count towards yours (TER Appendix 1 Art. 5.3)", {
                      code: i.code,
                    })
                  )
                  .join(" ")}
              </AdvisoryBlock>
            );
          }

          if (finding.type === "workload_overload") {
            const threshold = finding.data?.threshold ?? 19;
            const qLabel = finding.data?.quarterLabel ?? "Q";
            const periodWord = qLabel === "Sem" ? t("Semester") : t("Quarterly");
            return (
              <div key={finding.type}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: P.warn,
                    marginBottom: 4,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                  }}
                >
                  {t("{periodWord} Workload Exceedance (>{threshold} EC)", { periodWord, threshold })}
                </div>
                {finding.items.map((item) => (
                  <div
                    key={item.quarter}
                    style={{
                      background: P.warnLt,
                      border: `1px solid ${P.warnBd}`,
                      borderRadius: T.rSm,
                      padding: "6px 10px",
                      marginBottom: 4,
                      fontSize: 12,
                      color: P.text2,
                    }}
                  >
                    {qLabel} {item.quarter}:{" "}
                    <span style={{ fontWeight: 600, color: P.warn }}>{item.ec.toFixed(1)} EC</span>{" "}
                    {t(", recommended maximum is {threshold} EC", { threshold })}
                    {/* An acknowledgement the student cannot act on needs a
                        reason, not a repeated instruction: say the curriculum
                        pins it so they stop looking for a course to move. */}
                    {item.remediable === false
                      ? t(
                          ". Your specialisation pins {pinnedEC} EC of compulsory courses here, so this cannot be reduced.",
                          {
                            pinnedEC: (item.pinnedEC ?? item.ec).toFixed(1),
                          }
                        )
                      : null}
                  </div>
                ))}
              </div>
            );
          }

          if (finding.type === "workload_underload") {
            const threshold = finding.data?.threshold ?? 12;
            const qLabel = finding.data?.quarterLabel ?? "Q";
            const periodWord = qLabel === "Sem" ? t("Semester") : t("Quarterly");
            return (
              <div key={finding.type}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    color: P.warn,
                    marginBottom: 4,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                  }}
                >
                  {t("{periodWord} Workload Below Minimum (<{threshold} EC)", { periodWord, threshold })}
                </div>
                {finding.items.map((item) => (
                  <div
                    key={item.quarter}
                    style={{
                      background: P.warnLt,
                      border: `1px solid ${P.warnBd}`,
                      borderRadius: T.rSm,
                      padding: "6px 10px",
                      marginBottom: 4,
                      fontSize: 12,
                      color: P.text2,
                    }}
                  >
                    {qLabel} {item.quarter}:{" "}
                    <span style={{ fontWeight: 600, color: P.warn }}>{item.ec.toFixed(1)} EC</span>{" "}
                    {t(", recommended minimum is {threshold} EC", { threshold })}
                  </div>
                ))}
              </div>
            );
          }

          if (finding.type === "ec_summary") {
            return (
              <div key={finding.type} style={{ borderTop: `1px solid ${P.border}`, paddingTop: 8, marginTop: 2 }}>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: P.text2,
                    marginBottom: 6,
                    textTransform: "uppercase",
                    letterSpacing: 0.4,
                  }}
                >
                  {t("Credit Summary")}
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <div
                    style={{
                      background: P.bg,
                      borderRadius: T.rSm,
                      padding: "5px 10px",
                      textAlign: "center",
                      minWidth: 54,
                    }}
                  >
                    <div style={{ fontSize: 10, color: P.text3, fontWeight: 600 }}>{t("Total")}</div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: P.ink }}>{finding.data.total.toFixed(0)}</div>
                  </div>
                  {finding.data.ppd > 0 && (
                    <div
                      style={{
                        background: P.bg,
                        borderRadius: T.rSm,
                        padding: "5px 10px",
                        textAlign: "center",
                        minWidth: 54,
                      }}
                    >
                      <div style={{ fontSize: 10, color: P.text3, fontWeight: 600 }}>PPD</div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: P.ppd }}>{finding.data.ppd.toFixed(0)}</div>
                    </div>
                  )}
                  {finding.data.quarters.map((q) => (
                    <div
                      key={q.quarter}
                      style={{
                        background: P.bg,
                        borderRadius: T.rSm,
                        padding: "5px 10px",
                        textAlign: "center",
                        minWidth: 48,
                      }}
                    >
                      <div style={{ fontSize: 10, color: P.text3, fontWeight: 600 }}>
                        {finding.data.quarterLabel ?? "Q"}
                        {q.quarter}
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: P.cyan }}>{q.ec.toFixed(1)}</div>
                    </div>
                  ))}
                  {(finding.data.categories || []).map((c) => {
                    const ok = (c.min == null || c.ec >= c.min) && (c.max == null || c.ec <= c.max);
                    return (
                      <div
                        key={c.category}
                        style={{
                          background: P.bg,
                          borderRadius: T.rSm,
                          padding: "5px 10px",
                          textAlign: "center",
                          minWidth: 70,
                        }}
                      >
                        <div style={{ fontSize: 10, color: P.text3, fontWeight: 600 }}>{c.label || c.category}</div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: ok ? P.green : P.red }}>
                          {c.ec.toFixed(1)}
                        </div>
                      </div>
                    );
                  })}
                  {/* Only the failing SPO columns: all seven would bury the
                      category boxes, and a passing column needs no attention. */}
                  {ecBuckets(finding.data, { columns: true })
                    .filter(bucketOutOfRange)
                    .map((c) => {
                      // Over the max only warns (amber): the surplus just does
                      // not count. Under the min blocks (red).
                      const warnOnly = !(c.min != null && c.ec < c.min);
                      return (
                        <div
                          key={`column-${c.id}`}
                          data-testid="credit-box-column"
                          title={columnName(c)}
                          style={{
                            background: warnOnly ? P.warnLt : P.redLt,
                            border: `1px solid ${warnOnly ? P.warnBd : P.redBd}`,
                            borderRadius: T.rSm,
                            padding: "5px 10px",
                            textAlign: "center",
                            minWidth: 70,
                          }}
                        >
                          <div style={{ fontSize: 10, color: P.text3, fontWeight: 600 }}>
                            {t("Column {n}", { n: c.n })}
                          </div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: warnOnly ? P.warn : P.red }}>
                            {c.ec.toFixed(1)}
                          </div>
                          <div style={{ fontSize: 10, color: P.text3 }}>
                            {t("allowed: {range} EC", { range: ecRangeLabel(c.min, c.max) })}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            );
          }

          return null;
        })}
      </div>
    </div>
  );
}
