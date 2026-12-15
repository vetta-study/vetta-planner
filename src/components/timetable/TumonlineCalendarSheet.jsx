// "Connect your TUMonline calendar" (docs/integrations/03-spec.md §I3.5).
// Steps: explain → paste → result (matched courses with checkboxes, unmatched
// titles collapsed) → "Add {n} courses to my plan". Disconnect is a ghost
// button with a confirm. The pasted link lives in this component's state only
// until it is sent, and the input is excluded from analytics and replay.
//
// "Add" never writes the plan itself: it hands { code, period } pairs to
// onAddCourses, which App routes through the planner's own addManyToPlan (same
// placement rules and validation as a Browse add, as one plan change). A course matched only by
// name is never preselected.

import { useEffect, useState } from "react";
import { formatDateTime, t } from "../../lib/i18n.js";
import { bd, P, T } from "../../lib/theme.js";
import { plannedAdds } from "../../lib/timetable/personal.js";
import { Sheet } from "../Sheet.jsx";

const line = { margin: "8px 0 0", fontSize: 13, color: P.text, lineHeight: 1.5 };
const NOT_A_LINK = new Set(["host_refused", "invalid_url"]);
// The stored link itself is unreadable (re-keyed, corrupt): pasting it again is the only fix.
const RECONNECT = new Set(["auth_failed", "bad_format"]);
// TUMonline (or the network) failed for a moment: the link itself is fine and
// the events of the last success are still stored, so they stay on screen.
// http_4xx is how a 429 is stored; not_ical how a maintenance page (HTML, 200) is.
const TRANSIENT = new Set(["http_5xx", "timeout", "network", "http_4xx", "not_ical"]);

function wideBtn(primary) {
  return {
    marginTop: 12,
    width: "100%",
    minHeight: 44,
    padding: "8px 16px",
    borderRadius: T.rBtn,
    border: primary ? "none" : `1px solid ${P.border}`,
    background: primary ? P.brandFill : "transparent",
    color: primary ? P.card : P.text,
    fontFamily: bd,
    fontSize: 14,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "normal",
  };
}

// A failed connect → the code to show. Only a 400/422 carries a link-error
// code; a rate limit or a server failure says nothing about the link.
function connectErrorCode(err) {
  if (err?.status === 429) return "too_many";
  // 409: another paste (a second tab) replaced this one while it was fetching.
  // Not the link's fault, and a retry would replace the newer link again.
  if (err?.status === 409) return "superseded";
  if (!err?.status || err.status >= 500) return "server";
  return err.message || "server";
}

/** The message for a stored or returned error code. */
function linkErrorText(code) {
  if (code === "too_many") return t("Too many requests — please wait a moment before trying again.");
  if (code === "server") return t("Something went wrong. Please try again in a moment.");
  if (code === "superseded")
    return t("Another link was connected in the meantime. The most recently connected link is the one in use.");
  if (NOT_A_LINK.has(code)) return t("This is not a TUMonline calendar link.");
  if (RECONNECT.has(code)) return t("Your saved calendar link can no longer be read. Paste it again to reconnect.");
  return t("That link did not work ({reason}). Copy it again from TUMonline.", { reason: code });
}

// The link IS a credential: excluded from PostHog autocapture and replay,
// never autocompleted or spell-checked (which would send it to a dictionary).
function LinkInput({ value, onChange }) {
  return (
    <>
      <label htmlFor="tumonline-link" style={{ ...line, display: "block", fontWeight: 600, marginTop: 16 }}>
        {t("Paste the link here")}
      </label>
      <input
        id="tumonline-link"
        className="ph-no-capture"
        data-sentry-mask=""
        type="url"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          marginTop: 8,
          width: "100%",
          boxSizing: "border-box",
          minHeight: 44,
          padding: "0 12px",
          border: `1px solid ${P.border}`,
          borderRadius: T.rMd,
          background: P.card,
          color: P.text,
          fontFamily: bd,
          fontSize: 14,
        }}
      />
    </>
  );
}

function ConnectForm({ ctl, initialError }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError || null);
  async function submit(e) {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await ctl.connect(url.trim());
      setUrl("");
    } catch (err) {
      setError(connectErrorCode(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <p style={line}>{t("See your registered courses and real session times in Vetta.")}</p>
      <p style={line}>{t('In TUMonline open your calendar, choose "Publish" and copy the link.')}</p>
      <LinkInput value={url} onChange={setUrl} />
      <p style={{ ...line, color: P.text2 }}>
        {t(
          "This link is private. We store it encrypted, use it only to read your calendar, and delete it when you disconnect."
        )}
      </p>
      {error ? (
        <p role="alert" style={{ ...line, color: P.red, fontWeight: 600 }}>
          {linkErrorText(error)}
        </p>
      ) : null}
      <button type="submit" disabled={busy || !url.trim()} style={wideBtn(true)}>
        {t("Connect")}
      </button>
    </form>
  );
}

function CourseRow({ course, inPlan, checked, onToggle }) {
  return (
    <li
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "10px 0",
        borderTop: `1px solid ${P.border}`,
      }}
    >
      <input
        type="checkbox"
        id={`tumonline-${course.code}`}
        checked={checked}
        disabled={inPlan}
        onChange={onToggle}
        style={{ width: 20, height: 20, margin: "2px 0 0", flexShrink: 0 }}
      />
      <label htmlFor={`tumonline-${course.code}`} style={{ minWidth: 0, fontSize: 13, color: P.text, lineHeight: 1.4 }}>
        <span style={{ fontWeight: 700, color: P.ink }}>{course.code}</span> {course.name}
        {inPlan ? <span style={{ display: "block", color: P.text2 }}>{t("In your plan")}</span> : null}
        {!inPlan && course.matchKind === "title" ? (
          <span style={{ display: "block", color: P.warn, fontWeight: 600 }}>
            {t("Matched by name — please check")}
          </span>
        ) : null}
      </label>
    </li>
  );
}

function useCourses(ctl, planCodes) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(new Set());
  const version = ctl.status?.lastSuccessAt ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the trigger — a fresh fetch re-reads the matches
  useEffect(() => {
    let cancelled = false;
    ctl.loadCourses().then(
      (d) => {
        if (cancelled) return;
        setData(d);
        setPicked(
          new Set(d.courses.filter((c) => c.matchKind !== "title" && !planCodes.has(c.code)).map((c) => c.code))
        );
      },
      () => !cancelled && setFailed(true)
    );
    return () => {
      cancelled = true;
    };
  }, [ctl.loadCourses, version]);
  return { data, failed, picked, setPicked };
}

function CourseList({ ctl, planCodes, onAdd }) {
  const { data, failed, picked, setPicked } = useCourses(ctl, planCodes);
  if (failed) return <p style={{ ...line, color: P.red }}>{t("Could not load your TUMonline courses.")}</p>;
  if (!data) return <p style={line}>{t("Loading…")}</p>;
  const selected = data.courses.filter((c) => picked.has(c.code) && !planCodes.has(c.code));
  const toggle = (code) =>
    setPicked((s) => {
      const next = new Set(s);
      next.has(code) ? next.delete(code) : next.add(code);
      return next;
    });
  return (
    <div>
      <h3 style={{ margin: "16px 0 4px", fontFamily: bd, fontSize: 15, fontWeight: 700, color: P.text }}>
        {t("Courses you are registered for")}
      </h3>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {data.courses.map((c) => (
          <CourseRow
            key={c.code}
            course={c}
            inPlan={planCodes.has(c.code)}
            checked={planCodes.has(c.code) || picked.has(c.code)}
            onToggle={() => toggle(c.code)}
          />
        ))}
      </ul>
      {data.unmatched.length ? (
        <details style={{ ...line, marginTop: 12 }}>
          <summary style={{ cursor: "pointer", minHeight: 44, display: "flex", alignItems: "center" }}>
            {t("Not found in the catalogue ({n})", { n: data.unmatched.length })}
          </summary>
          <ul style={{ margin: "4px 0 0", paddingLeft: 18, color: P.text2 }}>
            {data.unmatched.map((u) => (
              <li key={u.title}>{u.title}</li>
            ))}
          </ul>
        </details>
      ) : null}
      <button type="button" disabled={!selected.length} onClick={() => onAdd(selected)} style={wideBtn(true)}>
        {t("Add {n} courses to my plan", { n: selected.length })}
      </button>
    </div>
  );
}

function Disconnect({ ctl }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function run() {
    setBusy(true);
    setFailed(false);
    try {
      await ctl.disconnect();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  if (!confirming)
    return (
      <button type="button" onClick={() => setConfirming(true)} style={wideBtn(false)}>
        {t("Disconnect")}
      </button>
    );
  return (
    <div>
      <p style={{ ...line, marginTop: 16, fontWeight: 600 }}>
        {t("Disconnect and delete the stored link and events?")}
      </p>
      {failed ? (
        <p role="alert" style={{ ...line, color: P.red, fontWeight: 600 }}>
          {t("Could not disconnect. Please try again.")}
        </p>
      ) : null}
      <button type="button" disabled={busy} onClick={run} style={{ ...wideBtn(false), color: P.red }}>
        {t("Confirm")}
      </button>
      <button type="button" onClick={() => setConfirming(false)} style={wideBtn(false)}>
        {t("Cancel")}
      </button>
    </div>
  );
}

/**
 * @param {{ ctl: ReturnType<import("../../hooks/usePersonalCalendar.js").usePersonalCalendar>,
 *   anchor: object|null, slotsPerYear: number|null, periodCount: number, planCodes: Set<string>,
 *   onAddCourses: (items: {code: string, period: number|null}[]) => void, onClose: () => void }} props
 */
export function TumonlineCalendarSheet({ ctl, anchor, slotsPerYear, periodCount, planCodes, onAddCourses, onClose }) {
  const s = ctl.status;
  const connected = s?.connected === true;
  const transient = connected && s.status === "error" && TRANSIENT.has(s.lastError) && !!s.lastSuccessAt;
  const ok = connected && (s.status === "ok" || transient);
  const add = (courses) => onAddCourses(plannedAdds(courses, { anchor, slotsPerYear, periodCount }));
  return (
    <Sheet title={t("Connect your TUMonline calendar")} onClose={onClose}>
      {ok ? (
        <div style={{ minWidth: 0 }}>
          {s.lastSuccessAt ? (
            <p style={line}>
              {t("Last updated {date}", {
                date: formatDateTime(s.lastSuccessAt, { dateStyle: "medium", timeStyle: "short" }),
              })}
            </p>
          ) : null}
          {transient ? (
            <p role="status" style={{ ...line, color: P.warn, fontWeight: 600 }}>
              {t("TUMonline could not be reached just now. Showing your calendar as last updated.")}
            </p>
          ) : null}
          <p style={{ ...line, color: P.text2 }}>{t("TUMonline updates this calendar with a delay of a few hours.")}</p>
          <CourseList ctl={ctl} planCodes={planCodes} onAdd={add} />
        </div>
      ) : (
        <ConnectForm ctl={ctl} initialError={connected ? s.lastError : null} />
      )}
      {connected ? <Disconnect ctl={ctl} /> : null}
    </Sheet>
  );
}
