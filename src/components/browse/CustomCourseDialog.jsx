import { useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n.js";
import { periodLabelFor } from "../../lib/tenantFlags.js";
import { bd, hd, P, T, Z } from "../../lib/theme.js";
import { dvh } from "../../lib/viewportUnits.js";

// Hard bound on a custom course's EC. The value the student types here feeds
// the same total the submission gate reads, so it cannot be unbounded — but it
// also cannot be tied to the tenant's per-course maximum, because the whole
// point of this dialog is a course the tenant catalogue has never heard of.
// 60 is one full year of study in the ECTS system: high enough that no real
// module is rejected, low enough that a typo ("500") is caught here rather
// than in a coordinator's review queue. api/plans.js re-applies this bound —
// this copy is the message, not the enforcement.
export const MAX_CUSTOM_EC = 60;
const MAX_NAME_LEN = 128;
const MAX_CODE_LEN = 64; // matches plan_courses.course_code varchar(64)

// Validates the form and returns { course, q } or { error }. Pure and exported
// so the dom test can drive the rules directly instead of through six inputs.
export function buildCustomCourse(form, { plan, periodCount }) {
  const code = form.code.trim();
  const name = form.name.trim();

  if (!code) return { error: t("Course code is required.") };
  if (code.length > MAX_CODE_LEN) return { error: t("Course code is too long.") };
  if (!name) return { error: t("Course name is required.") };
  if (name.length > MAX_NAME_LEN) return { error: t("Course name is too long.") };

  const ec = Number.parseFloat(form.ec);
  if (!Number.isFinite(ec) || ec <= 0) return { error: t("Please enter a valid EC value.") };
  if (ec > MAX_CUSTOM_EC) return { error: t("EC must be {max} or less.", { max: MAX_CUSTOM_EC }) };

  // Case-insensitive: a student who types "me4001" for a plan that already has
  // "ME4001" has made the duplicate this check exists to catch, and the old
  // exact-match version let it straight through.
  const lower = code.toLowerCase();
  if (plan.some((p) => String(p.course.code).toLowerCase() === lower)) {
    return { error: t("A course with this code is already in the plan.") };
  }

  const q = Number.parseInt(form.quarter, 10);
  const span = Number.parseInt(form.span, 10) || 1;
  // Bounded by the student's OWN column count, not a hardcoded 4 — a part-time
  // or custom-length plan has more columns than the old check allowed, and the
  // flag-off 4-period plan lands on exactly the same number it did before.
  if (q + span - 1 > periodCount) {
    return {
      error: t("The course runs past the end of the plan. Start it earlier or shorten it."),
    };
  }

  // Only http(s) survives. The value is rendered as an href on the plan card
  // (SgBtn in cards/PlanCard.jsx) and React does not block a `javascript:`
  // href, so this keeps the student from typing a self-inflicted XSS into
  // their own plan — which a coordinator then opens. The copy that actually
  // enforces it is sanitizeCustomFields() in api/plans.js; this one only
  // spares the round trip.
  //
  // No tenant default is substituted for a blank field. The removed version of
  // this feature filled it with the TU Delft study guide root, which is the one
  // catalogue a custom course is guaranteed NOT to be in — a wrong link rather
  // than a missing one, and a tenant conditional in App.jsx for the privilege.
  const link = form.link.trim();
  const safeLink = /^https?:\/\//i.test(link) ? link : "";

  return {
    q,
    course: {
      code,
      name,
      ec,
      quarters: [q],
      span,
      tracks: [],
      type: "custom",
      category: "custom",
      tags: ["custom"],
      id: null,
      customLink: safeLink,
      prereqs: [],
      desc: "",
    },
  };
}

const EMPTY_FORM = { code: "", name: "", ec: "", quarter: "1", span: "1", link: "" };

// "Add a course from another Master's programme" — a modal rather than the
// inline expander this replaced (removed in 0b2c8c7). The control that opens it
// lives in the filter row at the TOP of the Browse panel, so an inline form
// there pushed every result down the page the moment it opened.
export function CustomCourseDialog({ open, onClose, onAdd, plan, periodCount = 4, offset = 0 }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [err, setErr] = useState("");
  const firstFieldRef = useRef(null);

  // Fresh form every time it opens. Keeping the last attempt around meant a
  // student who cancelled halfway reopened to someone else's half-typed course.
  useEffect(() => {
    if (open) {
      setForm(EMPTY_FORM);
      setErr("");
      firstFieldRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  function submit(e) {
    e.preventDefault();
    const out = buildCustomCourse(form, { plan, periodCount });
    if (out.error) {
      setErr(out.error);
      return;
    }
    onAdd(out.course, out.q);
    onClose();
  }

  const periods = Array.from({ length: periodCount }, (_, i) => i + 1);
  const label = { fontSize: 11, fontWeight: 700, color: P.text2, fontFamily: bd, display: "block", marginBottom: 5 };
  const field = {
    width: "100%",
    padding: "10px 12px",
    height: 44,
    borderRadius: T.rMd,
    border: `1.5px solid ${P.border}`,
    background: P.card,
    fontSize: 13,
    fontFamily: bd,
    color: P.text,
    boxSizing: "border-box",
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside-to-close on the backdrop. Its keyboard equivalent is the Escape handler above, which is bound to the window and so reaches a keyboard user wherever focus sits — putting a key handler on the backdrop itself would only fire when the backdrop had focus, which it never does.
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(12,35,64,0.6)",
        zIndex: Z.modal,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="custom-course-title"
        style={{
          background: P.card,
          borderRadius: T.rModal,
          padding: "28px 30px",
          maxWidth: 520,
          width: "100%",
          maxHeight: dvh(90),
          overflowY: "auto",
          boxShadow: T.shadowModal,
        }}
      >
        <h3 id="custom-course-title" style={{ fontSize: 18, fontWeight: 700, color: P.ink, fontFamily: hd, margin: 0 }}>
          {t("Add a custom course")}
        </h3>
        <p style={{ fontSize: 12, color: P.text2, fontFamily: bd, lineHeight: 1.6, margin: "8px 0 20px" }}>
          {t(
            "For a course from another Master's programme that is not in the catalogue. It appears in your plan with a CUSTOM label, and counts towards your total EC."
          )}
        </p>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 12, marginBottom: 12 }}>
          <div>
            <label htmlFor="cc-code" style={label}>
              {t("Course code")}
            </label>
            <input
              id="cc-code"
              ref={firstFieldRef}
              value={form.code}
              onChange={set("code")}
              maxLength={MAX_CODE_LEN}
              placeholder={t("e.g. ME4001")}
              style={field}
            />
          </div>
          <div>
            <label htmlFor="cc-name" style={label}>
              {t("Course name")}
            </label>
            <input
              id="cc-name"
              value={form.name}
              onChange={set("name")}
              maxLength={MAX_NAME_LEN}
              placeholder={t("e.g. Advanced Thermodynamics")}
              style={field}
            />
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
          <div>
            <label htmlFor="cc-ec" style={label}>
              {t("EC")}
            </label>
            <input
              id="cc-ec"
              type="number"
              inputMode="decimal"
              min="0"
              max={MAX_CUSTOM_EC}
              step="0.5"
              value={form.ec}
              onChange={set("ec")}
              placeholder="5"
              style={field}
            />
          </div>
          <div>
            <label htmlFor="cc-quarter" style={label}>
              {t("Starts in")}
            </label>
            <select id="cc-quarter" value={form.quarter} onChange={set("quarter")} style={field}>
              {periods.map((s) => (
                <option key={s} value={String(s)}>
                  {periodLabelFor(s, periodCount, offset)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="cc-span" style={label}>
              {t("Runs for")}
            </label>
            <select id="cc-span" value={form.span} onChange={set("span")} style={field}>
              {periods.map((s) => (
                <option key={s} value={String(s)}>
                  {s === 1 ? t("1 period") : t("{n} periods", { n: s })}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div style={{ marginBottom: 16 }}>
          <label htmlFor="cc-link" style={label}>
            {t("Link (optional)")}
          </label>
          <input
            id="cc-link"
            type="url"
            value={form.link}
            onChange={set("link")}
            maxLength={500}
            placeholder="https://"
            style={field}
          />
        </div>

        {err && (
          <p
            role="alert"
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: P.red,
              background: P.redLt,
              border: `1px solid ${P.redBd}`,
              borderRadius: T.rSm,
              padding: "10px 12px",
              fontFamily: bd,
              margin: "0 0 16px",
            }}
          >
            {err}
          </p>
        )}

        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              flex: 1,
              padding: "12px",
              minHeight: 44,
              borderRadius: T.rMd,
              border: `1.5px solid ${P.border}`,
              background: P.card,
              color: P.text,
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
            }}
          >
            {t("Cancel")}
          </button>
          <button
            type="submit"
            style={{
              flex: 1,
              padding: "12px",
              minHeight: 44,
              borderRadius: T.rMd,
              border: "none",
              background: P.custom,
              color: "#fff",
              fontSize: 14,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: bd,
            }}
          >
            {t("Add to plan")}
          </button>
        </div>
      </form>
    </div>
  );
}
