// Building blocks of the printable admin report (AdminReport.jsx). Every
// figure is computed from the overview and institution payloads; nothing here
// is generated text. Greyscale-safe: bars are ink on grey, never colour-coded.

import { FLOOR_NOTE } from "../adminCurriculum/questions.jsx";

const EMPTY_NOTE = "No data yet for this period.";

export function ReportSection({ n, title, lead, children }) {
  return (
    <section className="rp-section">
      <h2 className="rp-h2">
        {n != null && <span className="rp-n">{n}</span>}
        {title}
      </h2>
      {lead && <p className="rp-lead">{lead}</p>}
      {children}
    </section>
  );
}

export function Empty({ children = EMPTY_NOTE }) {
  return <p className="rp-empty">{children}</p>;
}

// One horizontal bar per row, scaled to the largest value. A null value is a
// group under the 5-student floor and prints as "<5", never as zero.
function BarList({ rows, unit = "" }) {
  const max = Math.max(1, ...rows.map((r) => r.value ?? 0));
  return (
    <table className="rp-table rp-bars">
      <tbody>
        {rows.map((r) => (
          <tr key={r.key ?? r.label}>
            <th scope="row">{r.label}</th>
            <td className="rp-bar-cell">
              {r.value != null && (
                <span className="rp-bar" style={{ width: `${Math.max(1, (r.value / max) * 100)}%` }} />
              )}
            </td>
            <td className="rp-num">{r.value == null ? "<5" : `${r.value}${unit}`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function KeyFigures({ rows }) {
  return (
    <table className="rp-table rp-kv">
      <tbody>
        {rows.map(([label, value, note]) => (
          <tr key={label}>
            <th scope="row">{label}</th>
            <td className="rp-num">{value ?? "—"}</td>
            <td className="rp-note">{note}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// The report is meant to be forwarded, so it floors every group count the
// admin-only screens show exactly: 1–4 becomes null and prints as "<5".
// 0 stays 0 (an empty group identifies no one).
const MIN_GROUP = 5;
const floorGroup = (n) => (n == null || (n > 0 && n < MIN_GROUP) ? null : n);

const fmtWeek = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export function AtAGlance({ overview, electiveDemand, rangePhrase }) {
  const { cohort, tiles } = overview;
  const accounts = floorGroup(cohort.studentAccounts);
  const started = floorGroup(cohort.studentsWithPlan);
  const done = floorGroup(cohort.completeStudents);
  const show = (n) => (n == null ? "<5" : n);
  const complete =
    cohort.completeStudents == null
      ? "—"
      : `${show(done)} of ${show(accounts)} students${done == null || cohort.pctComplete == null ? "" : ` (${cohort.pctComplete}%)`}`;
  const range =
    cohort.ecMin == null
      ? ""
      : ` A plan is complete when it totals ${cohort.ecMin}${cohort.ecMax == null ? "+" : `–${cohort.ecMax}`} EC.`;
  const top5 = (electiveDemand?.topModules || []).slice(0, 5);

  return (
    <ReportSection n={1} title="At a glance">
      {cohort.suppressed ? (
        <p className="rp-headline">{FLOOR_NOTE}</p>
      ) : (
        <p className="rp-headline">
          Complete plans: <strong>{complete}</strong>
        </p>
      )}
      <p className="rp-lead">Each student counts once, on their current plan.{range}</p>

      <h3 className="rp-h3">From account to complete plan</h3>
      {cohort.suppressed ? (
        <Empty>{FLOOR_NOTE}</Empty>
      ) : (
        <BarList
          rows={[
            { label: "Student accounts", value: accounts },
            { label: "Started a plan", value: started },
            { label: "Complete plan", value: done },
          ]}
        />
      )}

      <h3 className="rp-h3">Key figures</h3>
      {cohort.suppressed ? (
        <Empty>{FLOOR_NOTE}</Empty>
      ) : (
        <KeyFigures
          rows={[
            ["Students active", tiles.activeStudents, rangePhrase],
            ["Plans blocked", tiles.blockedStudents, "fail the check that blocks export"],
            ["Electives in demand", electiveDemand?.modulesInDemand, "planned by 5 or more students"],
            [
              "Most planned elective",
              top5[0]?.code ?? null,
              top5[0] ? `${top5[0].name}, ${top5[0].students} students` : "",
            ],
            ["Students using the AI assistant", tiles.aiStudents, rangePhrase],
          ]}
        />
      )}

      <h3 className="rp-h3">Needs attention</h3>
      {cohort.suppressed ? (
        <Empty>{FLOOR_NOTE}</Empty>
      ) : overview.attention?.length ? (
        <ul className="rp-list">
          {overview.attention.map((a) => (
            <li key={a.id}>
              <strong>{show(floorGroup(a.count))}</strong> {a.label}
            </li>
          ))}
        </ul>
      ) : (
        <Empty>Nothing needs attention.</Empty>
      )}

      <h3 className="rp-h3">Most planned electives</h3>
      {top5.length ? (
        <BarList rows={top5.map((m) => ({ key: m.code, label: `${m.code} ${m.name}`, value: m.students }))} />
      ) : (
        <Empty>{cohort.suppressed ? FLOOR_NOTE : EMPTY_NOTE}</Empty>
      )}
    </ReportSection>
  );
}

export function WeeklyActive({ weeks, suppressed }) {
  if (suppressed || !weeks?.length) return <Empty>{suppressed ? FLOOR_NOTE : EMPTY_NOTE}</Empty>;
  return <BarList rows={weeks.map((w) => ({ key: w.week, label: `Week of ${fmtWeek(w.week)}`, value: w.students }))} />;
}

// Full per-term demand, every module at or above the floor (the forecast's
// head: the payload carries the top 30 per term and says how many it cut).
export function DemandTables({ demand, termLabel }) {
  const terms = demand?.terms || [];
  if (!terms.length) return <Empty />;
  return terms.map((t) => (
    <div key={t.term} className="rp-keep">
      <h3 className="rp-h3">
        {termLabel(t.term)}: {t.moduleCount} modules, {t.seatCount} seats
      </h3>
      <table className="rp-table">
        <thead>
          <tr>
            <th>Module</th>
            <th className="rp-num">EC</th>
            <th className="rp-num">Students</th>
            <th className="rp-num">Chose it</th>
            <th className="rp-num">Compulsory</th>
          </tr>
        </thead>
        <tbody>
          {t.courses.map((c) => (
            <tr key={c.code}>
              <td>
                <strong>{c.code}</strong> {c.name || "not in catalogue"}
              </td>
              <td className="rp-num">{c.ec ?? "—"}</td>
              <td className="rp-num">{c.students}</td>
              <td className="rp-num">{c.electiveStudents ?? "<5"}</td>
              <td className="rp-num">{c.requiredStudents ?? "<5"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="rp-note">
        {t.truncated > 0 && `${t.truncated} more modules not listed. `}
        {t.hiddenModules > 0 &&
          `${t.hiddenModules} modules planned by fewer than 5 students are counted but not named.`}
      </p>
    </div>
  ));
}
