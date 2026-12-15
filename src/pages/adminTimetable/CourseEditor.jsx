// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// One course's weekly sessions + exams for the selected term. Sessions/exams
// tables and the mini preview are split into their own files (Task 11 brief:
// keep each file focused); this file owns load/save and the inline
// validation hints above Save.
//
// Fix round 1: the unsaved-changes gate used to live HERE, keyed off a local
// `active` snapshot decoupled from props — which meant cancelling a discard
// left CourseList's highlight pointing at a course this component never
// switched to. The page (AdminTimetable.jsx) now owns `selectedCode`/the
// selected term and gates changing them itself; this component just reports
// its dirty state upward via `onDirtyChange` and otherwise reacts directly
// to `term`/`courseCode` props like any other controlled child.

import { useEffect, useRef, useState } from "react";
import { ErrorBanner } from "../../components/AdminShell.jsx";
import { apiFetch } from "../../lib/apiFetch.js";
import { bd, P, T } from "../../lib/theme.js";
import { groupsByKind, KINDS } from "../../lib/timetable/attended.js";
import { checkGroups, normalizeExam, normalizeSession } from "../../lib/timetable/rows.js";
import { weekCount } from "../../lib/timetable/weeks.js";
import CourseExamsTable from "./CourseExamsTable.jsx";
import CoursePreview from "./CoursePreview.jsx";
import CourseSessionsTable from "./CourseSessionsTable.jsx";
import { canonExams, canonSessions, newKey, toExamRow, toSessionRow } from "./courseRowHelpers.js";
import { parseHm } from "./timeInput.js";

const noop = () => {};

export default function CourseEditor({ term, courseCode, courseName, getToken, slug, onSaved, onDirtyChange = noop }) {
  const [sessions, setSessions] = useState([]);
  const [exams, setExams] = useState([]);
  const [baseline, setBaseline] = useState({ sessions: [], exams: [] });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);
  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);
  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  }, [onDirtyChange]);

  const currentSessionsCanon = canonSessions(
    sessions.map((r) => ({ ...r, startMin: parseHm(r.startMin), endMin: parseHm(r.endMin) }))
  );
  const currentExamsCanon = canonExams(
    exams.map((r) => ({ ...r, startMin: parseHm(r.startMin), endMin: parseHm(r.endMin) }))
  );
  const isDirty =
    JSON.stringify(currentSessionsCanon) !== JSON.stringify(baseline.sessions) ||
    JSON.stringify(currentExamsCanon) !== JSON.stringify(baseline.exams);

  // Report dirty state to the page whenever it actually flips (not on every
  // keystroke re-render — the dependency is the boolean, not the arrays).
  useEffect(() => {
    onDirtyChangeRef.current(isDirty);
  }, [isDirty]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: getToken is a stable Clerk function; including it re-fetches on every parent re-render — and onSaved below triggers exactly that (it updates the page's sessionCounts), which made this loop forever behind an unstable getToken
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setSuccessMsg(null);
    setSaveError(null);
    apiFetch(`/api/admin/timetable-course?tenant=${slug}&termId=${term.id}&code=${encodeURIComponent(courseCode)}`, {
      getToken,
    })
      .then((data) => {
        if (cancelled) return;
        setSessions(data.sessions.map(toSessionRow));
        setExams(data.exams.map(toExamRow));
        setBaseline({ sessions: canonSessions(data.sessions), exams: canonExams(data.exams) });
        onSavedRef.current(data.sessions.length);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [term.id, courseCode, slug]);

  const sessionErrors = sessions
    .map((r, i) => {
      const res = normalizeSession(
        {
          id: r.id,
          kind: r.kind,
          groupLabel: r.groupLabel,
          weekday: r.weekday,
          startMin: parseHm(r.startMin),
          endMin: parseHm(r.endMin),
          weeks: r.weeks,
        },
        weekCount(term)
      );
      return res.error ? `Session row ${i + 1}: ${res.error}` : null;
    })
    .filter(Boolean);
  const examErrors = exams
    .map((r, i) => {
      const res = normalizeExam({
        id: r.id,
        date: r.date,
        startMin: parseHm(r.startMin),
        endMin: parseHm(r.endMin),
        room: r.room,
        label: r.label,
      });
      return res.error ? `Exam row ${i + 1}: ${res.error}` : null;
    })
    .filter(Boolean);
  const groupsInput = sessions.map((r) => ({ kind: r.kind, groupLabel: r.groupLabel || null }));
  const groupError = checkGroups(groupsInput);
  const blockingHints = [...sessionErrors, ...examErrors, ...(groupError ? [groupError] : [])];
  const singleGroupKinds = Object.entries(groupsByKind(groupsInput)).filter(([, labels]) => labels.length === 1);

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    setSuccessMsg(null);
    try {
      const body = {
        tenant: slug,
        termId: term.id,
        courseCode,
        sessions: sessions.map((r) => ({
          ...(Number.isInteger(r.id) ? { id: r.id } : {}),
          kind: r.kind,
          groupLabel: r.groupLabel || null,
          weekday: r.weekday,
          startMin: parseHm(r.startMin),
          endMin: parseHm(r.endMin),
          weeks: r.weeks ?? null,
          room: r.room || null,
          note: r.note || null,
        })),
        exams: exams.map((r) => ({
          ...(Number.isInteger(r.id) ? { id: r.id } : {}),
          date: r.date,
          startMin: parseHm(r.startMin),
          endMin: parseHm(r.endMin),
          room: r.room || null,
          label: r.label || null,
        })),
      };
      const data = await apiFetch("/api/admin/timetable-course-save", { method: "POST", body, getToken });
      setSessions(data.sessions.map(toSessionRow));
      setExams(data.exams.map(toExamRow));
      setBaseline({ sessions: canonSessions(data.sessions), exams: canonExams(data.exams) });
      setSuccessMsg(
        `Saved: ${data.changed.inserted} added, ${data.changed.updated} changed, ${data.changed.deleted} removed.`
      );
      // `saved` tells the page this was a write (the load above reports the
      // count too): it re-reads the term's offering markers (archive A3).
      onSavedRef.current(data.sessions.length, { saved: true });
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const addSession = () =>
    setSessions((rows) => [
      ...rows,
      {
        _key: newKey(),
        kind: KINDS[0],
        groupLabel: "",
        weekday: 1,
        startMin: "",
        endMin: "",
        weeks: null,
        room: "",
        note: "",
      },
    ]);
  const addExam = () =>
    setExams((rows) => [...rows, { _key: newKey(), date: "", startMin: "", endMin: "", room: "", label: "" }]);

  if (loading) return <div style={{ fontSize: 13, color: P.slate3, padding: 20 }}>Loading…</div>;

  return (
    <div>
      <h2 style={{ fontFamily: bd, fontSize: 15, fontWeight: 700, color: P.ink, marginBottom: 12 }}>
        <span style={{ fontFamily: "monospace" }}>{courseCode}</span>
        {courseName ? ` · ${courseName}` : ""}
      </h2>

      {loadError && <ErrorBanner message={loadError} />}
      {saveError && <ErrorBanner message={saveError} />}

      <h3 style={{ fontSize: 12, fontWeight: 700, color: P.slate2, textTransform: "uppercase", letterSpacing: 0.4 }}>
        Sessions
      </h3>
      <CourseSessionsTable term={term} rows={sessions} onChange={setSessions} onAdd={addSession} />

      <h3
        style={{
          fontSize: 12,
          fontWeight: 700,
          color: P.slate2,
          textTransform: "uppercase",
          letterSpacing: 0.4,
          marginTop: 20,
        }}
      >
        Exams
      </h3>
      <CourseExamsTable rows={exams} onChange={setExams} onAdd={addExam} />

      <h3
        style={{
          fontSize: 12,
          fontWeight: 700,
          color: P.slate2,
          textTransform: "uppercase",
          letterSpacing: 0.4,
          marginTop: 20,
          marginBottom: 8,
        }}
      >
        Preview
      </h3>
      <CoursePreview sessions={sessions} />

      <div style={{ marginTop: 16 }}>
        {blockingHints.map((h) => (
          <div key={h} style={{ fontSize: 12, color: P.redDk, marginBottom: 4 }}>
            {h}
          </div>
        ))}
        {singleGroupKinds.map(([kind]) => (
          <div key={kind} style={{ fontSize: 12, color: P.warn, marginBottom: 4 }}>
            {kind[0].toUpperCase() + kind.slice(1)}: Only one group: students will be put in it automatically.
          </div>
        ))}
        {successMsg && (
          <div
            style={{
              fontSize: 12,
              color: P.green,
              background: P.greenLt,
              border: `1px solid ${P.greenBd}`,
              borderRadius: T.rMd,
              padding: "8px 12px",
              marginBottom: 8,
            }}
          >
            {successMsg}
          </div>
        )}
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || blockingHints.length > 0}
          style={{
            fontSize: 13,
            fontWeight: 700,
            fontFamily: bd,
            padding: "9px 20px",
            borderRadius: T.rBtn,
            border: "none",
            background: P.cyan,
            color: "#fff",
            cursor: saving || blockingHints.length > 0 ? "not-allowed" : "pointer",
            opacity: saving || blockingHints.length > 0 ? 0.6 : 1,
          }}
        >
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
