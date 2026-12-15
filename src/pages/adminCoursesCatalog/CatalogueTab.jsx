// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useEffect, useMemo, useState } from "react";
import { AdminTable, ErrorBanner, LoadingRows, SortBtn, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { useTableSort } from "../../hooks/useTableSort.js";
import { apiFetch } from "../../lib/apiFetch.js";
import { pillLabel, placementOptions, placementValueOf, withPlacementTags } from "../../lib/courseHelpers.js";
import { bd, P, T } from "../../lib/theme.js";
import CourseEditModal from "./CourseEditModal.jsx";

export default function CatalogueTab({ slug, getToken }) {
  const [courses, setCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tenantConfig, setTenantConfig] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const { sortCol: sortBy, sortOrder, toggle: handleSort } = useTableSort("code", "asc");
  const [deletingId, setDeletingId] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [savingId, setSavingId] = useState(null);
  const [editError, setEditError] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const [data, tenant] = await Promise.all([
          apiFetch(`/api/admin/courses?tenant=${slug}`, { getToken }),
          apiFetch(`/api/tenants?slug=${slug}`),
        ]);
        setCourses(data.courses || []);
        setTenantConfig(tenant);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [slug, getToken]);

  const options = useMemo(
    () => placementOptions(tenantConfig?.rulesConfig, tenantConfig?.displayConfig),
    [tenantConfig]
  );
  const optionByValue = useMemo(() => new Map(options.map((opt) => [opt.value, opt])), [options]);

  const handleDelete = async (courseId) => {
    try {
      setDeletingId(courseId);
      setDeleteConfirm(null);
      setDeleteError(null);
      await apiFetch(`/api/admin/courses?tenant=${slug}`, { method: "DELETE", body: { courseId }, getToken });
      setCourses(courses.filter((c) => c.id !== courseId));
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setDeletingId(null);
    }
  };

  const handleExport = async () => {
    try {
      setExporting(true);
      setExportError(null);
      // Raw fetch on purpose: this endpoint returns a file blob, and
      // lib/apiFetch.js is JSON-only.
      const token = await getToken();
      const res = await fetch(`/api/admin/export?type=courses&tenant=${slug}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement("a"), { href, download: `courses-${slug}.json` });
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(href);
    } catch (err) {
      setExportError(err.message);
    } finally {
      setExporting(false);
    }
  };

  const startEdit = (c) => {
    setEditingId(c.id);
    setEditError(null);
    const placement = placementValueOf({ ...c, tracks: c.tracksCodes });
    setEditDraft({
      code: c.code || "",
      name: c.name || "",
      ec: c.ec ?? "",
      placement,
      originalPlacement: placement,
      // Escape hatch for a course whose placement the tenant's config does not
      // enumerate. tudelft ships `categoryLabels: {}` while 110 of its courses
      // carry `ppd`/`me`, and TUM's thesis is its only `type: "core"` row. With
      // no matching <option> the select silently falls back to displaying the
      // first one (a `ppd` course reading as "core"), and optionByValue.get()
      // returns undefined — which threw on `option.type` the moment you saved.
      currentOption: optionByValue.has(placement)
        ? null
        : {
            value: placement,
            label: `${c.category || c.type || "elective"} (current)`,
            type: c.type || "elective",
            category: c.category ?? null,
            tracks: Array.isArray(c.tracksCodes) ? c.tracksCodes : [],
          },
      quarters: Array.isArray(c.quarters) ? c.quarters.join(",") : "",
      span: c.span ?? 1,
      existingTags: Array.isArray(c.tags) ? c.tags : [],
      prereqs: Array.isArray(c.prereqs) ? c.prereqs.join(",") : "",
      desc: c.desc || "",
      assessment: c.assessment || "",
      expectedKnowledge: c.expectedKnowledge || "",
      regRequired: Boolean(c.regRequired),
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft(null);
    setEditError(null);
  };

  const handleSaveEdit = async () => {
    const courseId = editingId;
    const quarters = editDraft.quarters
      .split(",")
      .map((q) => Number(q.trim()))
      .filter((q) => Number.isInteger(q) && q >= 1 && q <= 4);
    if (!editDraft.code.trim() || !editDraft.name.trim() || quarters.length === 0) {
      setEditError("Code, name, and at least one valid quarter (1-4) are required.");
      return;
    }
    const option =
      optionByValue.get(editDraft.placement) ||
      (editDraft.currentOption?.value === editDraft.placement ? editDraft.currentOption : null);
    const prereqs = editDraft.prereqs
      .split(",")
      .map((pr) => pr.trim())
      .filter(Boolean);
    const payload = {
      courseId,
      code: editDraft.code.trim(),
      name: editDraft.name.trim(),
      ec: Number(editDraft.ec),
      span: Number(editDraft.span) || 1,
      quarters,
      prereqs,
      desc: editDraft.desc.trim() || null,
      assessment: editDraft.assessment.trim() || null,
      expectedKnowledge: editDraft.expectedKnowledge.trim() || null,
      regRequired: editDraft.regRequired,
    };
    // Only rewrite the placement-derived columns when the pill actually
    // changed. Saving an unrelated field must not silently rewrite
    // type/category/tracksCodes/tags: every TUM placement option carries
    // type "elective", so re-saving TUM's thesis (its only type "core" row)
    // would have demoted it to elective and made it an AI removal candidate —
    // isCompulsoryEntry() in src/lib/validation.js keys off exactly that.
    if (option && editDraft.placement !== editDraft.originalPlacement) {
      payload.type = option.type;
      payload.category = option.category;
      payload.tracksCodes = option.tracks;
      payload.tags = withPlacementTags(editDraft.existingTags, option);
    }
    try {
      setSavingId(courseId);
      setEditError(null);
      await apiFetch(`/api/admin/courses?tenant=${slug}`, { method: "PATCH", body: payload, getToken });
      setCourses(courses.map((c) => (c.id === courseId ? { ...c, ...payload } : c)));
      setEditingId(null);
      setEditDraft(null);
    } catch (err) {
      setEditError(err.message);
    } finally {
      setSavingId(null);
    }
  };

  const filtered = courses.filter((c) => `${c.code} ${c.name}`.toLowerCase().includes(searchQuery.toLowerCase()));
  const sorted = [...filtered].sort((a, b) => {
    let av, bv;
    if (sortBy === "code") {
      av = (a.code || "").toLowerCase();
      bv = (b.code || "").toLowerCase();
    } else if (sortBy === "name") {
      av = (a.name || "").toLowerCase();
      bv = (b.name || "").toLowerCase();
    } else if (sortBy === "ec") {
      av = Number(a.ec || 0);
      bv = Number(b.ec || 0);
    } else return 0;
    if (av < bv) return sortOrder === "asc" ? -1 : 1;
    if (av > bv) return sortOrder === "asc" ? 1 : -1;
    return 0;
  });

  return (
    <>
      {deleteError && <ErrorBanner message={deleteError} />}

      <div style={{ marginBottom: 14, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <input
          type="search"
          placeholder="Search by code or name…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{
            flex: "1 1 240px",
            maxWidth: 360,
            padding: "7px 12px",
            fontSize: 13,
            fontFamily: bd,
            color: P.ink,
            background: P.card,
            border: `1px solid ${P.border}`,
            borderRadius: T.rMd,
          }}
          onFocus={(e) => {
            e.target.style.borderColor = P.cyan;
          }}
          onBlur={(e) => {
            e.target.style.borderColor = P.border;
          }}
        />
        <button
          type="button"
          onClick={handleExport}
          disabled={exporting}
          style={{
            fontSize: 12,
            fontWeight: 600,
            fontFamily: bd,
            padding: "7px 14px",
            borderRadius: T.rBtn,
            border: `1px solid ${P.border}`,
            background: P.card,
            color: exporting ? P.slate3 : P.slate,
            cursor: exporting ? "not-allowed" : "pointer",
            opacity: exporting ? 0.6 : 1,
            whiteSpace: "nowrap",
          }}
          onMouseEnter={(e) => {
            if (!exporting) {
              e.currentTarget.style.borderColor = P.cyan;
              e.currentTarget.style.color = P.cyanDk;
            }
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = P.border;
            e.currentTarget.style.color = P.slate;
          }}
        >
          {exporting ? "Exporting…" : "Export JSON"}
        </button>
        {exportError && <span style={{ fontSize: 12, color: P.redDk }}>Export failed: {exportError}</span>}
      </div>

      {loading ? (
        <AdminTable>
          <thead>
            <tr>
              {["Code", "Name", "EC", "Pill", "Quarters", ""].map((h) => (
                <th key={h} style={TH_STYLE}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <LoadingRows cols={6} rows={10} />
        </AdminTable>
      ) : error ? (
        <ErrorBanner message={error} />
      ) : sorted.length === 0 ? (
        <div style={{ textAlign: "center", padding: "48px 0", color: P.slate3, fontSize: 13 }}>
          {searchQuery ? "No courses match your search." : "No courses in catalogue."}
        </div>
      ) : (
        <AdminTable>
          <thead>
            <tr>
              <SortBtn col="code" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Code
              </SortBtn>
              <SortBtn col="name" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                Name
              </SortBtn>
              <SortBtn col="ec" sortBy={sortBy} sortOrder={sortOrder} onClick={handleSort}>
                EC
              </SortBtn>
              <th style={TH_STYLE}>Pill</th>
              <th style={TH_STYLE}>Quarters</th>
              <th style={{ ...TH_STYLE, textAlign: "right" }}></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((c) => (
              <tr
                key={c.id}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = P.bg;
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "transparent";
                }}
              >
                <td style={{ ...TD_STYLE, fontFamily: "monospace", fontSize: 12, fontWeight: 600, color: P.ink }}>
                  {c.code}
                </td>
                <td style={TD_STYLE}>{c.name || "—"}</td>
                <td style={TD_STYLE}>{c.ec || "—"}</td>
                <td style={{ ...TD_STYLE, color: P.slate2 }}>{pillLabel({ ...c, tracks: c.tracksCodes })}</td>
                <td style={{ ...TD_STYLE, color: P.slate2 }}>
                  {Array.isArray(c.quarters) ? c.quarters.join(", ") : "—"}
                </td>
                <td style={{ ...TD_STYLE, textAlign: "right", whiteSpace: "nowrap" }}>
                  {deleteConfirm === c.id ? (
                    <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                      <span style={{ fontSize: 11, color: P.redDk, fontWeight: 600 }}>Remove?</span>
                      <button
                        type="button"
                        onClick={() => handleDelete(c.id)}
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          padding: "3px 9px",
                          borderRadius: T.rSm,
                          border: "none",
                          background: P.red,
                          color: "#fff",
                          cursor: "pointer",
                        }}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(null)}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "3px 9px",
                          borderRadius: T.rSm,
                          border: `1px solid ${P.border}`,
                          background: P.card,
                          color: P.slate,
                          cursor: "pointer",
                        }}
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                      <button
                        type="button"
                        onClick={() => startEdit(c)}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "3px 10px",
                          borderRadius: T.rSm,
                          border: `1px solid ${P.border}`,
                          background: P.card,
                          color: P.slate,
                          cursor: "pointer",
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.borderColor = P.cyan;
                          e.currentTarget.style.color = P.cyanDk;
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.borderColor = P.border;
                          e.currentTarget.style.color = P.slate;
                        }}
                      >
                        Modify
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteConfirm(c.id)}
                        disabled={deletingId === c.id}
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: "3px 10px",
                          borderRadius: T.rSm,
                          border: "1px solid transparent",
                          background: "transparent",
                          color: deletingId === c.id ? P.slate3 : P.redDk,
                          cursor: deletingId === c.id ? "not-allowed" : "pointer",
                          opacity: deletingId === c.id ? 0.5 : 1,
                        }}
                        onMouseEnter={(e) => {
                          if (deletingId !== c.id) {
                            e.currentTarget.style.borderColor = P.redBd;
                            e.currentTarget.style.color = P.redDk;
                          }
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.borderColor = "transparent";
                          e.currentTarget.style.color = P.redDk;
                        }}
                      >
                        {deletingId === c.id ? "Removing…" : "Delete"}
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </AdminTable>
      )}

      <div style={{ textAlign: "center", color: P.slate3, fontSize: 11, marginTop: 16 }}>
        {sorted.length} of {courses.length} course{courses.length !== 1 ? "s" : ""} · deletes are permanent
      </div>

      {editingId != null && (
        <CourseEditModal
          draft={editDraft}
          setDraft={setEditDraft}
          onSave={handleSaveEdit}
          onCancel={cancelEdit}
          saving={savingId === editingId}
          error={editError}
          placementOptions={editDraft?.currentOption ? [editDraft.currentOption, ...options] : options}
        />
      )}
    </>
  );
}
