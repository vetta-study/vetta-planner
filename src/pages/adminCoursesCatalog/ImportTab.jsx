// Copyright (c) 2025 Alessandro Miccolo. All rights reserved.
// Unauthorised copying, distribution, or use of this software is prohibited.

import { useState } from "react";
import { AdminTable, ErrorBanner, TD_STYLE, TH_STYLE } from "../../components/AdminShell.jsx";
import { apiFetch } from "../../lib/apiFetch.js";
import { bd, P, T } from "../../lib/theme.js";

// ── Osiris CSV parser (mirrors scripts/sync-osiris.js) ────────────────────
const CSV_COLUMN_MAP = {
  code: ["Code", "CourseCode", "Course Code", "Vakcode"],
  name: ["Name", "CourseName", "Course Name", "Vaknaam", "Title"],
  ec: ["Credits", "EC", "ECTS", "Studiepunten"],
  quarter: ["Period", "Quarter", "Q", "Periode", "Block"],
  type: ["Type", "CourseType", "Vaktype"],
  track: ["Track", "Programme", "Opleiding"],
  profile: ["Profile", "Specialisation", "Specialization"],
  studyGuide: ["StudyGuide", "Study Guide", "URL", "Link", "StudyGuideURL"],
  desc: ["Description", "Omschrijving", "Desc"],
};

function csvParseRow(row, sep) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (inQuotes) {
      if (ch === '"') {
        if (row[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else {
      if (ch === '"' && cur === "") {
        inQuotes = true;
      } else if (ch === sep) {
        out.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
  }
  out.push(cur);
  return out;
}

function csvBuildIdx(headers) {
  const idx = {};
  for (const [field, candidates] of Object.entries(CSV_COLUMN_MAP)) {
    for (const c of candidates) {
      const i = headers.findIndex((h) => h.trim().toLowerCase() === c.toLowerCase());
      if (i !== -1) {
        idx[field] = i;
        break;
      }
    }
  }
  return idx;
}

function csvNormQ(raw) {
  const s = String(raw || "")
    .replace(/[Qq]?\s*/g, "")
    .trim();
  const nums = s.match(/\d+/g);
  if (!nums) return [1];
  return [...new Set(nums.map(Number).filter((n) => n >= 1 && n <= 4))].sort();
}

function csvNormType(raw) {
  const s = String(raw || "").toLowerCase();
  if (s.includes("core") || s.includes("verplicht") || s.includes("mandatory")) return "core";
  if (s.includes("profile") || s.includes("specialisatie")) return "profile";
  return "elective";
}

function csvNormEc(raw) {
  const n = parseFloat(String(raw || "0").replace(",", "."));
  return Number.isNaN(n) ? 0 : n;
}

function parseCsvText(text) {
  const firstLine = text.split("\n")[0];
  const sep = firstLine.includes("\t") ? "\t" : firstLine.includes(";") ? ";" : ",";
  const lines = text.split("\n").filter((l) => l.trim());
  if (lines.length < 2) throw new Error("CSV has no data rows");
  const headers = csvParseRow(lines[0], sep);
  const idx = csvBuildIdx(headers);
  if (idx.code === undefined || idx.name === undefined) {
    throw new Error(
      `Required columns not found.\nDetected headers: ${headers.join(", ")}\nNeed one of: ${CSV_COLUMN_MAP.code.join(", ")} (code) and ${CSV_COLUMN_MAP.name.join(", ")} (name).`
    );
  }
  const courses = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = csvParseRow(lines[i], sep);
    const get = (field) => (idx[field] !== undefined ? (cols[idx[field]] || "").trim() : "");
    const code = get("code");
    const name = get("name");
    if (!code || !name) continue;
    const quarters = csvNormQ(get("quarter"));
    courses.push({
      code,
      name,
      ec: csvNormEc(get("ec")),
      quarters,
      span: Math.max(1, quarters.length),
      type: csvNormType(get("type")),
      tracksCodes: get("track") ? [get("track").toUpperCase()] : [],
      profileCodes: get("profile") ? [get("profile").toUpperCase()] : [],
      tags: [],
      prereqs: "",
      desc: get("desc") || null,
      meta: get("studyGuide") ? { studyGuideUrl: get("studyGuide") } : {},
    });
  }
  if (courses.length === 0) throw new Error("No valid rows found (all rows were empty or missing code/name).");
  return courses;
}

// ── Shared button style ────────────────────────────────────────────────────
const BTN_BASE = {
  fontSize: 13,
  fontWeight: 600,
  fontFamily: bd,
  padding: "7px 18px",
  borderRadius: T.rBtn,
  cursor: "pointer",
  border: "none",
  display: "inline-flex",
  alignItems: "center",
};

const EXAMPLE_JSON = `[
  {
    "code": "AE4811",
    "name": "Thesis",
    "ec": 36,
    "span": 2,
    "quarters": [3, 4],
    "type": "core",
    "prereqs": "Completed year 2",
    "tags": ["capstone"],
    "desc": "Master thesis project"
  }
]`;

export default function ImportTab({ slug, getToken }) {
  const [mode, setMode] = useState("json");
  const [jsonInput, setJsonInput] = useState("");
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [previewCourses, setPreviewCourses] = useState([]);

  const parseAndPreview = async () => {
    setResult(null);
    try {
      let courseData;
      if (mode === "json") {
        if (!jsonInput.trim()) {
          setError("JSON input is empty");
          return;
        }
        courseData = JSON.parse(jsonInput);
        if (!Array.isArray(courseData)) {
          setError("Input must be an array of course objects");
          return;
        }
      } else if (mode === "csv") {
        if (!file) {
          setError("Please select a CSV file");
          return;
        }
        const text = await file.text();
        courseData = parseCsvText(text);
      } else if (mode === "file") {
        if (!file) {
          setError("Please select a JSON file");
          return;
        }
        const text = await file.text();
        courseData = JSON.parse(text);
        if (!Array.isArray(courseData)) {
          setError("Input must be an array of course objects");
          return;
        }
      } else {
        setError("Please select a file or enter JSON");
        return;
      }
      setPreviewCourses(courseData);
      setError(null);
    } catch (err) {
      setError(`Parse error: ${err.message}`);
    }
  };

  const handleImport = async () => {
    if (previewCourses.length === 0) {
      setError("No courses to import. Parse JSON first.");
      return;
    }
    try {
      setLoading(true);
      setError(null);
      setResult(null);
      const data = await apiFetch(`/api/admin/courses-import?tenant=${slug}`, {
        method: "POST",
        body: { courses: previewCourses, tenant: slug },
        getToken,
      });
      setResult(data);
      setJsonInput("");
      setFile(null);
      setPreviewCourses([]);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div style={{ display: "flex", gap: 4, marginBottom: 16 }}>
        {["json", "file", "csv"].map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => {
              setMode(m);
              setFile(null);
              setError(null);
            }}
            style={{
              ...BTN_BASE,
              borderRadius: T.rPill,
              padding: "5px 14px",
              fontSize: 12,
              background: mode === m ? P.cyanLt : P.card,
              color: mode === m ? P.cyanDk : P.slate,
              border: `1px solid ${mode === m ? P.cyan : P.border}`,
            }}
          >
            {m === "json" ? "Paste JSON" : m === "file" ? "Upload JSON" : "Upload CSV"}
          </button>
        ))}
      </div>

      <div
        style={{
          background: P.card,
          boxShadow: T.shadowCard,
          borderRadius: T.rCard,
          padding: 20,
          marginBottom: 16,
        }}
      >
        {mode === "json" ? (
          <div>
            <label
              htmlFor="courses-json-input"
              style={{
                display: "block",
                fontSize: 11,
                fontWeight: 600,
                color: P.slate2,
                textTransform: "uppercase",
                letterSpacing: 0.4,
                marginBottom: 8,
              }}
            >
              JSON array of course objects
            </label>
            <textarea
              id="courses-json-input"
              value={jsonInput}
              onChange={(e) => {
                setJsonInput(e.target.value);
                setError(null);
              }}
              placeholder={EXAMPLE_JSON}
              style={{
                width: "100%",
                height: 220,
                padding: "10px 12px",
                border: `1px solid ${P.border}`,
                borderRadius: T.rMd,
                fontFamily: "monospace",
                fontSize: 12,
                color: P.ink,
                background: P.bg,
                resize: "vertical",
                boxSizing: "border-box",
              }}
              onFocus={(e) => {
                e.target.style.borderColor = P.cyan;
              }}
              onBlur={(e) => {
                e.target.style.borderColor = P.border;
              }}
            />
            <details style={{ marginTop: 8 }}>
              <summary style={{ fontSize: 11, color: P.slate2, cursor: "pointer", fontWeight: 600 }}>
                Show example format
              </summary>
              <pre
                style={{
                  marginTop: 8,
                  padding: "10px 12px",
                  background: P.bg,
                  borderRadius: T.rMd,
                  fontSize: 11,
                  color: P.slate,
                  overflow: "auto",
                }}
              >
                {EXAMPLE_JSON}
              </pre>
            </details>
          </div>
        ) : (
          <div>
            <label
              htmlFor="courses-file-input"
              style={{
                display: "block",
                fontSize: 11,
                fontWeight: 600,
                color: P.slate2,
                textTransform: "uppercase",
                letterSpacing: 0.4,
                marginBottom: 8,
              }}
            >
              {mode === "csv" ? "Select Osiris CSV export" : "Select .json file"}
            </label>
            <input
              id="courses-file-input"
              type="file"
              accept={mode === "csv" ? ".csv,.tsv,.txt" : ".json"}
              onChange={(e) => {
                if (e.target.files[0]) {
                  setFile(e.target.files[0]);
                  setError(null);
                }
              }}
              style={{ fontSize: 13, color: P.slate, fontFamily: bd }}
            />
            {mode === "csv" && (
              <p style={{ margin: "10px 0 0", fontSize: 11, color: P.slate2, lineHeight: 1.5 }}>
                Tab, semicolon, or comma-separated. Required columns: <strong>Code</strong>, <strong>Name</strong>.
                Optional: Credits, Period, Type, Track, Profile, Description, StudyGuide.
              </p>
            )}
          </div>
        )}
      </div>

      {error && <ErrorBanner message={error} />}

      {result && (
        <div
          style={{
            display: "flex",
            gap: 12,
            padding: "12px 16px",
            background: P.greenLt,
            border: `1px solid ${P.greenBd}`,
            borderRadius: T.rMd,
            marginBottom: 16,
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            style={{ flexShrink: 0, marginTop: 1 }}
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="7" stroke={P.green} strokeWidth="1.5" />
            <path d="M5 8l2 2 4-4" stroke={P.green} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: P.green }}>{result.message}</div>
            {result.errors?.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: P.warn, marginBottom: 4 }}>Validation errors:</div>
                <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
                  {result.errors.slice(0, 10).map((err) => (
                    <li key={`${err.code}-${err.reason}`} style={{ fontSize: 12, color: P.warn, marginBottom: 2 }}>
                      · {err.code}: {err.reason}
                    </li>
                  ))}
                </ul>
                {result.errors.length > 10 && (
                  <div style={{ fontSize: 12, color: P.slate2, marginTop: 4 }}>
                    … and {result.errors.length - 10} more
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {previewCourses.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: P.ink, marginBottom: 10 }}>
            Preview: {previewCourses.length} course{previewCourses.length !== 1 ? "s" : ""}
            {previewCourses.length > 10 && (
              <span style={{ fontSize: 12, fontWeight: 400, color: P.slate2, marginLeft: 8 }}>(showing first 10)</span>
            )}
          </div>
          <AdminTable>
            <thead>
              <tr>
                {["Code", "Name", "EC", "Type", "Quarters"].map((h) => (
                  <th key={h} style={TH_STYLE}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {previewCourses.slice(0, 10).map((c) => (
                <tr key={c.code}>
                  <td style={{ ...TD_STYLE, fontFamily: "monospace", fontSize: 12, fontWeight: 600, color: P.ink }}>
                    {c.code}
                  </td>
                  <td style={TD_STYLE}>{c.name || "—"}</td>
                  <td style={TD_STYLE}>{c.ec || "—"}</td>
                  <td style={{ ...TD_STYLE, color: P.slate2 }}>{c.type || "elective"}</td>
                  <td style={{ ...TD_STYLE, color: P.slate2 }}>
                    {Array.isArray(c.quarters) ? c.quarters.join(", ") : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </AdminTable>
        </div>
      )}

      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          onClick={parseAndPreview}
          style={{ ...BTN_BASE, background: P.card, color: P.slate, border: `1px solid ${P.border}` }}
          onMouseEnter={(e) => {
            e.currentTarget.style.borderColor = P.cyan;
            e.currentTarget.style.color = P.cyanDk;
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = P.border;
            e.currentTarget.style.color = P.slate;
          }}
        >
          Parse &amp; Preview
        </button>
        <button
          type="button"
          onClick={handleImport}
          disabled={previewCourses.length === 0 || loading}
          style={{
            ...BTN_BASE,
            background: previewCourses.length === 0 || loading ? P.borderLt : P.cyan,
            color: previewCourses.length === 0 || loading ? P.slate3 : "#fff",
            cursor: previewCourses.length === 0 || loading ? "not-allowed" : "pointer",
          }}
        >
          {loading ? "Importing…" : "Import"}
        </button>
      </div>
    </>
  );
}
