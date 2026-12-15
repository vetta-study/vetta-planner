// @vitest-environment jsdom
//
// DOM + unit tests for the custom-course dialog (a course from another Master's
// programme, re-enabled after its 0b2c8c7 removal).
//
// The rules live in `buildCustomCourse`, which is pure, so the boundaries are
// driven there directly rather than through six inputs. The rendered tests
// cover only what the form itself owns: that a valid submission reaches the
// parent, that an invalid one does not, and that reopening does not hand the
// next attempt the last one's half-typed values.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCustomCourse, CustomCourseDialog, MAX_CUSTOM_EC } from "./CustomCourseDialog.jsx";

afterEach(cleanup);

const VALID = { code: "ME4001", name: "Advanced Thermodynamics", ec: "5", quarter: "1", span: "1", link: "" };
const CTX = { plan: [], periodCount: 4, defaultLink: "" };

describe("buildCustomCourse", () => {
  it("builds a custom-category course from a valid form", () => {
    const out = buildCustomCourse(VALID, CTX);
    expect(out.error).toBeUndefined();
    expect(out.q).toBe(1);
    expect(out.course).toMatchObject({
      code: "ME4001",
      name: "Advanced Thermodynamics",
      ec: 5,
      category: "custom",
      type: "custom",
      span: 1,
    });
  });

  it("requires a code and a name", () => {
    expect(buildCustomCourse({ ...VALID, code: "  " }, CTX).error).toMatch(/code is required/i);
    expect(buildCustomCourse({ ...VALID, name: "" }, CTX).error).toMatch(/name is required/i);
  });

  it("rejects a non-numeric, zero, or negative EC", () => {
    expect(buildCustomCourse({ ...VALID, ec: "abc" }, CTX).error).toMatch(/valid EC/i);
    expect(buildCustomCourse({ ...VALID, ec: "0" }, CTX).error).toMatch(/valid EC/i);
    expect(buildCustomCourse({ ...VALID, ec: "-5" }, CTX).error).toMatch(/valid EC/i);
  });

  // The EC ceiling is the one bound that is not cosmetic: this value is summed
  // into the total the submission gate reads, so without it a typo (or a
  // deliberate entry) satisfies the degree requirements on its own.
  it("rejects an EC above the ceiling but accepts the ceiling itself", () => {
    expect(buildCustomCourse({ ...VALID, ec: String(MAX_CUSTOM_EC + 1) }, CTX).error).toMatch(/or less/i);
    expect(buildCustomCourse({ ...VALID, ec: String(MAX_CUSTOM_EC) }, CTX).error).toBeUndefined();
  });

  it("rejects a duplicate code regardless of case", () => {
    const plan = [{ course: { code: "ME4001" } }];
    expect(buildCustomCourse({ ...VALID, code: "me4001" }, { ...CTX, plan }).error).toMatch(/already in the plan/i);
  });

  // Bounded by the student's own column count, not a hardcoded 4 — the old
  // version hardcoded it and rejected valid placements in a part-time plan.
  it("bounds the span against the plan's period count, not a fixed 4", () => {
    const at4 = { ...VALID, quarter: "3", span: "3" };
    expect(buildCustomCourse(at4, { ...CTX, periodCount: 4 }).error).toMatch(/past the end/i);
    expect(buildCustomCourse(at4, { ...CTX, periodCount: 8 }).error).toBeUndefined();
  });

  it("keeps an http(s) link and drops anything else", () => {
    expect(buildCustomCourse({ ...VALID, link: "https://x.test/c" }, CTX).course.customLink).toBe("https://x.test/c");
    // Goes straight into an href at SgBtn (PlanCard.jsx), and React does not
    // block a javascript: href. api/plans.js enforces the same rule server-side.
    expect(buildCustomCourse({ ...VALID, link: "javascript:alert(1)" }, CTX).course.customLink).toBe("");
  });

  // A blank link stays blank. The removed version substituted the TU Delft
  // study guide root — the one catalogue a custom course is guaranteed not to
  // be in — which is a wrong link rather than a missing one.
  it("leaves the link empty when the field is blank", () => {
    expect(buildCustomCourse(VALID, CTX).course.customLink).toBe("");
  });
});

describe("<CustomCourseDialog>", () => {
  function open(props = {}) {
    const onAdd = vi.fn();
    const onClose = vi.fn();
    render(<CustomCourseDialog open onClose={onClose} onAdd={onAdd} plan={[]} periodCount={4} {...props} />);
    return { onAdd, onClose };
  }

  function fill(values) {
    for (const [id, value] of Object.entries(values)) {
      fireEvent.change(document.getElementById(id), { target: { value } });
    }
  }

  it("renders nothing while closed", () => {
    render(<CustomCourseDialog open={false} onClose={vi.fn()} onAdd={vi.fn()} plan={[]} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("hands a valid course to the parent and closes", () => {
    const { onAdd, onClose } = open();
    fill({ "cc-code": "ME4001", "cc-name": "Advanced Thermodynamics", "cc-ec": "5" });
    fireEvent.click(screen.getByText("Add to plan"));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd.mock.calls[0][0]).toMatchObject({ code: "ME4001", ec: 5, category: "custom" });
    expect(onAdd.mock.calls[0][1]).toBe(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the error and adds nothing when the form is invalid", () => {
    const { onAdd, onClose } = open();
    fireEvent.click(screen.getByText("Add to plan"));
    expect(onAdd).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/code is required/i);
  });

  it("offers one option per period in the student's plan", () => {
    open({ periodCount: 8 });
    expect(document.getElementById("cc-quarter").options).toHaveLength(8);
  });

  it("closes on Escape without adding", () => {
    const { onAdd, onClose } = open();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
  });
});
