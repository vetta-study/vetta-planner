// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

// Admin editor for /admin/:slug/timetable (Task 11): manage teaching terms
// and each course's weekly sessions/exams. Drafts are invisible to students
// regardless of featureFlags.timetable (api/_lib/admin/timetableEditor.js).
//
// Fix round 1 (review): this page now owns `selectedTermId`/`selectedCourse`
// outright. CourseEditor only reports its dirty state up via `onDirtyChange`;
// switching the course or the term goes through `requestSelect*`, which asks
// via ConfirmDialog first when the currently-open course has unsaved edits,
// and only commits the change on confirm. That fixed a desync where
// cancelling a switch left CourseList's highlight on the new course while
// CourseEditor kept showing the old one.
//
// Term loading, the term form and the status/delete actions live in
// adminTimetable/useAdminTimetableTerms.js. The selected term id is held
// there (it defaults to the first term), but an admin's switch still goes
// through the gate here.
//
// With featureFlags.timetableCatalogue on, tabs "Editor" | "All courses"
// (timetable spec 2026-10-04 §8 T6) sit under the term bar and share its
// term. The editor stays mounted while hidden, so switching tabs never drops
// unsaved edits. Flag off: no tabs, the page is exactly the editor.

import { useAuth } from "@clerk/clerk-react";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { AdminShell, SegTabs } from "../components/AdminShell.jsx";
import { ConfirmDialog } from "../components/ConfirmDialog.jsx";
import { useAdminTenant } from "../hooks/useAdminTenant.js";
import { apiFetch } from "../lib/apiFetch.js";
import { bd, P, T } from "../lib/theme.js";
import { useIsMobile } from "../lib/useIsMobile.js";
import AllCourses from "./adminTimetable/AllCourses.jsx";
import CourseEditor from "./adminTimetable/CourseEditor.jsx";
import CourseList from "./adminTimetable/CourseList.jsx";
import TermBar from "./adminTimetable/TermBar.jsx";
import TermForm from "./adminTimetable/TermForm.jsx";
import { useAdminTimetableTerms } from "./adminTimetable/useAdminTimetableTerms.js";

function TermFormCard({ title, initial, slotsPerYear, busy, onSubmit, onCancel }) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape-to-cancel on a non-modal inline card; inputs inside remain fully keyboard-operable
    <div
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
      style={{
        background: P.card,
        boxShadow: T.shadowCard,
        borderRadius: T.rCard,
        padding: 20,
        marginBottom: 20,
      }}
    >
      <h2 style={{ fontSize: 14, fontWeight: 700, color: P.ink, marginBottom: 16, fontFamily: bd }}>{title}</h2>
      <TermForm initial={initial} slotsPerYear={slotsPerYear} busy={busy} onSubmit={onSubmit} onCancel={onCancel} />
    </div>
  );
}

export default function AdminTimetable() {
  const { slug } = useParams();
  const { getToken } = useAuth();
  const isMobile = useIsMobile(900);
  const { featureFlags, rulesConfig, displayConfig } = useAdminTenant(slug);
  const catalogueTab = featureFlags.timetableCatalogue === true;
  const [tab, setTab] = useState("editor");

  const [courses, setCourses] = useState([]);
  const [coursesError, setCoursesError] = useState(null);

  const [selectedCourse, setSelectedCourse] = useState(null); // { code, name }
  const [courseDirty, setCourseDirty] = useState(false);
  const [pendingAction, setPendingAction] = useState(null); // { type: "course", code, name } | { type: "term", id }
  const [sessionCounts, setSessionCounts] = useState(new Map()); // key: `${termId}|${code}`

  const {
    loading,
    error,
    terms,
    slotsPerYear,
    selectedTermId,
    setSelectedTermId,
    selectedTerm,
    formOpen,
    formInitial,
    formBusy,
    openNewTerm,
    openEditTerm,
    closeTermForm,
    submitTerm,
    setTermStatus,
    deleteTerm,
    refreshOfferings,
    actionError,
  } = useAdminTimetableTerms({
    slug,
    getToken,
    onTermDeleted: () => {
      setSelectedCourse(null);
      setCourseDirty(false);
    },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: getToken is a stable Clerk function; re-running on every render would refetch needlessly
  useEffect(() => {
    apiFetch(`/api/courses?tenant=${slug}`, { getToken })
      .then((d) => setCourses(d.courses || []))
      .catch((err) => setCoursesError(err.message));
  }, [slug]);

  // Gate a course or term change behind the dirty check. Nothing unsaved ->
  // commit immediately; otherwise it waits in `pendingAction` for the
  // ConfirmDialog below, and CourseEditor's selection never moves until the
  // admin confirms.
  const requestSelectCourse = (code, name) => {
    if (courseDirty && selectedCourse && selectedCourse.code !== code) {
      setPendingAction({ type: "course", code, name });
      return;
    }
    setSelectedCourse({ code, name });
  };
  const requestSelectTerm = (id) => {
    if (courseDirty && id !== selectedTermId) {
      setPendingAction({ type: "term", id });
      return;
    }
    setSelectedTermId(id);
  };
  const applyPendingAction = () => {
    const action = pendingAction;
    setPendingAction(null);
    setCourseDirty(false);
    if (!action) return;
    if (action.type === "course") setSelectedCourse({ code: action.code, name: action.name });
    else setSelectedTermId(action.id);
  };

  // CourseEditor reports the session count on load and after a save; only a
  // save can change the course's offering, so only a save re-reads markers.
  const handleSaved =
    (termId, code) =>
    (count, { saved = false } = {}) => {
      setSessionCounts((m) => new Map(m).set(`${termId}|${code}`, count));
      if (saved) refreshOfferings();
    };

  const showAll = catalogueTab && tab === "all";
  const listAndEditor = selectedTerm && (
    <div style={{ display: showAll ? "none" : "flex", flexDirection: isMobile ? "column" : "row", gap: 20 }}>
      <div style={isMobile ? {} : { flex: "0 0 320px" }}>
        <CourseList
          courses={courses}
          term={selectedTerm}
          slotsPerYear={slotsPerYear}
          sessionCounts={sessionCounts}
          selectedCode={selectedCourse?.code}
          onSelect={requestSelectCourse}
        />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        {selectedCourse ? (
          <CourseEditor
            term={selectedTerm}
            courseCode={selectedCourse.code}
            courseName={selectedCourse.name}
            getToken={getToken}
            slug={slug}
            onSaved={handleSaved(selectedTerm.id, selectedCourse.code)}
            onDirtyChange={setCourseDirty}
          />
        ) : (
          <div style={{ fontSize: 13, color: P.slate3, padding: "40px 0", textAlign: "center" }}>
            Select a course to edit its timetable.
          </div>
        )}
      </div>
    </div>
  );

  return (
    <AdminShell slug={slug} title="Timetable">
      {actionError && (
        <div
          style={{
            fontSize: 12,
            color: P.redDk,
            background: P.redLt,
            border: `1px solid ${P.redBd}`,
            borderRadius: T.rMd,
            padding: "8px 12px",
            marginBottom: 16,
          }}
        >
          {actionError}
        </div>
      )}
      {coursesError && (
        <div style={{ fontSize: 12, color: P.redDk, marginBottom: 16 }}>
          Could not load the catalogue: {coursesError}
        </div>
      )}

      {loading ? (
        <div style={{ fontSize: 13, color: P.slate3 }}>Loading…</div>
      ) : error ? (
        <div style={{ fontSize: 13, color: P.redDk }}>{error}</div>
      ) : terms.length === 0 ? (
        <div style={{ padding: "40px 0", textAlign: "center" }}>
          <p style={{ fontSize: 13, color: P.slate2, marginBottom: 16, fontFamily: bd }}>
            No terms yet. Create the first teaching period (for example WiSe 2026/27) to start entering times.
          </p>
          <button
            type="button"
            onClick={openNewTerm}
            style={{
              fontSize: 13,
              fontWeight: 700,
              fontFamily: bd,
              padding: "9px 20px",
              borderRadius: T.rBtn,
              border: "none",
              background: P.cyan,
              color: "#fff",
              cursor: "pointer",
            }}
          >
            + New term
          </button>
          {formOpen && (
            <div style={{ textAlign: "left", marginTop: 20 }}>
              <TermFormCard
                title="New term"
                initial={null}
                slotsPerYear={slotsPerYear}
                busy={formBusy}
                onSubmit={submitTerm}
                onCancel={closeTermForm}
              />
            </div>
          )}
        </div>
      ) : (
        <>
          <TermBar
            terms={terms}
            selectedId={selectedTermId}
            onSelect={requestSelectTerm}
            onNew={openNewTerm}
            onEdit={openEditTerm}
            onStatus={setTermStatus}
            onDelete={deleteTerm}
          />
          {formOpen && (
            <TermFormCard
              title={formInitial ? "Edit term" : "New term"}
              initial={formInitial}
              slotsPerYear={slotsPerYear}
              busy={formBusy}
              onSubmit={submitTerm}
              onCancel={closeTermForm}
            />
          )}
          {catalogueTab && selectedTerm && (
            <SegTabs
              label="Timetable view"
              tabs={[
                { id: "editor", label: "Editor" },
                { id: "all", label: "All courses" },
              ]}
              active={tab}
              onChange={setTab}
            />
          )}
          {listAndEditor}
          {showAll && selectedTerm && (
            <AllCourses
              slug={slug}
              term={selectedTerm}
              getToken={getToken}
              moduleColumns={rulesConfig.moduleColumns || []}
              categoryLabels={displayConfig.categoryLabels || {}}
            />
          )}
        </>
      )}

      {pendingAction && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          body="This course has edits that have not been saved. Switching now will lose them."
          confirmLabel="Discard"
          onCancel={() => setPendingAction(null)}
          onConfirm={applyPendingAction}
        />
      )}
    </AdminShell>
  );
}
