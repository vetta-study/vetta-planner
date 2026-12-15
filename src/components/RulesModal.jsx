import { t } from "../lib/i18n.js";
import { _hidePlanB, _hideSubmit, _hydratedDisplayConfig, _isTUDelft, _isTUM } from "../lib/tenantFlags.js";
import { bd, hd, P, T } from "../lib/theme.js";
import { dvh } from "../lib/viewportUnits.js";
import { Pill } from "./ui/Pill.jsx";

// Only tenants without the sectioned StudentGuide reach this modal (App.jsx
// _hasGuide is false for them); tum, tum-sandbox and tudelft never do.
export var RulesModal = (props) => {
  if (!props.open) return null;
  // IDE spec S8.2: the tenant's own rule bullets, appended as given.
  var notes = Array.isArray(_hydratedDisplayConfig.rulesNotes) ? _hydratedDisplayConfig.rulesNotes : [];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: modal backdrop — close on outside click/Escape
    <div
      role="presentation"
      onClick={props.onClose}
      onKeyDown={(e) => {
        if (e.key === "Escape") props.onClose();
      }}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(12,35,64,0.55)",
        zIndex: 1000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("Study Planning Rules")}
        onClick={(e) => {
          e.stopPropagation();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
        }}
        style={{
          background: P.card,
          borderRadius: T.rModal,
          width: "75vw",
          maxHeight: dvh(80),
          overflowY: "auto",
          padding: "40px 48px",
          position: "relative",
          boxShadow: T.shadowModal,
        }}
      >
        <button
          type="button"
          onClick={props.onClose}
          style={{
            position: "absolute",
            top: 20,
            right: 24,
            background: "none",
            border: "none",
            fontSize: 22,
            cursor: "pointer",
            color: P.text3,
            fontWeight: 700,
            lineHeight: 1,
          }}
        >
          x
        </button>
        <div style={{ width: 40, height: 3, background: P.cyan, borderRadius: T.rSm, marginBottom: 20 }} />
        <h2 style={{ fontSize: 26, fontWeight: 700, color: P.navy, fontFamily: hd, marginBottom: 20 }}>
          {t("Study Planning Rules")}
        </h2>
        <p style={{ fontSize: 14, color: P.text, fontFamily: bd, lineHeight: 1.9, marginBottom: 16 }}>
          {t("Here is an overview of how to create an appropriate study plan:")}
        </p>
        <ol style={{ paddingLeft: 20, margin: 0 }}>
          {[
            ...(_isTUDelft
              ? [
                  <span key="r2">
                    {t("The student has to choose a minimum of 4 EC and a maximum of 12 EC of ")}
                    <Pill bg={P.ppd}>PPD</Pill> {t("courses.")}
                  </span>,
                ]
              : []),
            _isTUM
              ? t(
                  "Each semester should contain approximately between 25 and 35 EC (typically 5–6 modules of 5 EC each). Aim for balance across semesters."
                )
              : t("It is recommended to have a minimum of 12 EC and a maximum of 19 EC for each quarter."),
            t("The total amount of EC to collect in the first year is 60 EC, hence 120 EC in two years."),
            _isTUM
              ? t(
                  "The thesis (Masterarbeit) is a fixed 30 EC completed in Year 2. Research practice (Forschungspraxis) is a separate fixed 11 EC requirement, fulfilled by choosing one of: a semester project, a research internship, or a team project."
                )
              : t(
                  "The student can slightly exceed the first year 60 EC amount, but it is recommended to discuss it with the track coordinator."
                ),
            _isTUM
              ? t(
                  "Some courses can be taken in more than one semester. When the student chooses such a course, he can change the semester by clicking the buttons in the course slot."
                )
              : t(
                  "Some courses can be taken in more than one quarter. When the student chooses such a course, he can change the quarter by clicking the buttons in the course slot."
                ),
            <span key="r9">
              {t(
                "In Step 2, the student can write preferences, ambitions and skills, or pick a target profession from the list. For each profession, the skills shown are pulled from the most-requested skills in LinkedIn job postings for that role. These reach the AI only when the student presses "
              )}
              <strong style={{ color: P.cyan }}>{t("Suggest courses for me")}</strong>
              {t(" in the planner's AI panel. No suggestions are generated automatically.")}
            </span>,
            <span key="r10">
              {t(
                "The suggested courses include a short explanation. Electives not suggested by AI can be browsed using the"
              )}{" "}
              <strong style={{ color: P.cyan }}>{t("Browse Electives")}</strong>{" "}
              {t("button. AI suggestions can be refined at any time by typing a follow-up prompt and clicking")}{" "}
              <strong style={{ color: P.cyan }}>{t("Ask")}</strong>.
            </span>,
            <span key="r11">
              {t("If a course is missing prerequisites, it will be shown as")}{" "}
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  padding: "3px 10px",
                  background: P.redLt,
                  border: `1px solid ${P.redBd}`,
                  borderRadius: T.rSm,
                  fontSize: 11,
                  fontFamily: bd,
                  fontWeight: 600,
                  color: P.red,
                }}
              >
                {t("AE4XXX (missing)")}
              </span>
              {t(
                ". A missing requirement does not always prevent taking the course. Discuss with the track coordinator."
              )}
            </span>,
            <span key="r12">
              {t("Students can add courses from other Master programmes. Click")}{" "}
              <strong style={{ color: P.custom }}>{t("+ Custom course")}</strong>{" "}
              {t("in Browse Electives, fill in the details, and the course will appear with a")}{" "}
              <Pill bg={P.custom}>CUSTOM</Pill> {t("badge.")}{" "}
              {t(
                "It is saved with the plan and is still there after a reload. Its EC count towards the plan total, but a custom course can never fill a category minimum. Those have to be met with courses from this programme's own catalogue."
              )}{" "}
              {t(
                "A custom course can be worth at most 60 EC. The link is optional and only accepts a web address starting with http:// or https://."
              )}
            </span>,
            _isTUM ? (
              <span key="r13">
                {t("If a course shows a")}{" "}
                <span
                  style={{
                    fontSize: 9,
                    fontWeight: 700,
                    padding: "2px 7px",
                    borderRadius: T.rMd,
                    background: P.amberLt,
                    color: P.amberDk,
                    border: "1px solid #FFDA6A",
                    fontFamily: bd,
                  }}
                >
                  {t("Reg. required")}
                </span>{" "}
                {t("tag, check registration requirements in TUMonline.")}
              </span>
            ) : (
              <span key="r13b">
                {t("If a course shows a")}{" "}
                <span
                  style={{
                    fontSize: 9,
                    fontWeight: 700,
                    padding: "2px 7px",
                    borderRadius: T.rMd,
                    background: P.amberLt,
                    color: P.amberDk,
                    border: "1px solid #FFDA6A",
                    fontFamily: bd,
                  }}
                >
                  {t("Reg. required")}
                </span>{" "}
                {t("tag, the student must register in the")} <strong>{t("Group")}</strong>{" "}
                {t("section on Brightspace.")}
              </span>
            ),
            <span key="r15">
              {t(
                "When the plan requirements checklist shows an unmet item (missing EC, workload out of range, a prerequisite conflict, etc.), the"
              )}{" "}
              <strong
                style={{
                  color: P.cyanDk,
                  background: P.card,
                  border: `1px solid ${P.cyanDk}`,
                  padding: "1px 8px",
                  borderRadius: T.rSm,
                }}
              >
                {t("Ask AI to fix this")}
              </strong>{" "}
              {t(
                "button unlocks. Clicking it sends the plan and the flagged issues to the AI, which adjusts the plan to resolve them. It stays disabled while the plan already meets all requirements."
              )}
            </span>,
            <span key="r16">
              {t("Click")} <strong>{t("Details")}</strong>{" "}
              {t(
                "on any course card to see the full description, assessment method, expected prior knowledge, and registration requirements."
              )}
            </span>,
            // TU Delft's MSc ME electives: that tenant's fact, not every
            // non-TUM tenant's (IDE spec S8.3).
            ...(_isTUDelft
              ? [
                  <span key="r17">
                    <Pill bg={P.me}>ME</Pill>{" "}
                    {t(
                      "courses from MSc Mechanical Engineering can be browsed and added as electives via the Browse Electives panel."
                    )}
                  </span>,
                ]
              : []),
            // IDE spec S8.3: no bullet for a feature the tenant turned off.
            ...(_hidePlanB
              ? []
              : [
                  <span key="r19">
                    {t("Click")} <strong style={{ color: P.navy }}>{t("Compare Plans")}</strong>{" "}
                    {t(
                      "to open the comparison overlay. Here the student can set up a second plan (Plan B) with a different track or profile and have it generated by AI. Both plans can be browsed and edited side by side. At any time the student can click"
                    )}{" "}
                    <strong style={{ color: P.navy }}>{t("Choose Plan A")}</strong> {t("or")}{" "}
                    <strong style={{ color: P.navy }}>{t("Choose Plan B")}</strong>{" "}
                    {t("to promote one plan as the main plan.")}
                  </span>,
                ]),
            <span key="r20">
              {t("To start fresh, return to the home screen and click")}{" "}
              <strong style={{ color: P.red }}>{t("Start over")}</strong>.{" "}
              {t("A confirmation modal will appear before the saved plan is permanently cleared.")}
            </span>,
            ...(_hideSubmit
              ? []
              : [
                  <span key="r21">
                    {t("The")} <strong style={{ color: P.green }}>{t("Submit for Review")}</strong>{" "}
                    {t(
                      "button unlocks once the student is signed in and the plan has been saved. Clicking it re-checks the plan: if mandatory requirements are not met, submission is blocked and the missing items are listed; if only advisory remarks remain, the student must acknowledge them before submitting; once submitted, the plan is locked from re-submission until the programme's admin team reviews it."
                    )}
                  </span>,
                ]),
            ...notes.map((note) => <span key={`note-${note}`}>{note}</span>),
          ].map((rule, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static list that never reorders
            <li key={i} style={{ fontSize: 14, color: P.text, fontFamily: bd, lineHeight: 2, marginBottom: 10 }}>
              {rule}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
};
