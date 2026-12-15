// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportGateModal } from "./ExportGateModal.jsx";

afterEach(() => {
  cleanup();
});

// Shapes mirror what getSubmissionGate() puts on a runValidation() result —
// see src/lib/validation.js. Only the fields the modal reads are set.
function blockedValidation() {
  return {
    summary: "1 mandatory requirement not met",
    hasBlockingErrors: true,
    gate: { status: "blocked" },
    findings: [{ type: "total_ec_low", severity: "error", blocking: true, data: { total: 90, required: 120 } }],
  };
}

function acknowledgeValidation() {
  return {
    summary: "1 advisory remark",
    hasBlockingErrors: false,
    gate: { status: "acknowledge" },
    findings: [{ type: "quarter_high", severity: "warning", blocking: false, data: { quarters: [] } }],
  };
}

describe("ExportGateModal — blocked", () => {
  it("offers no way to export a plan that breaks a mandatory rule", () => {
    const onConfirmExport = vi.fn();
    render(<ExportGateModal validation={blockedValidation()} onConfirmExport={onConfirmExport} onClose={() => {}} />);

    expect(screen.getByText("Plan Cannot Be Exported Yet")).toBeTruthy();
    // The export button is not merely disabled — it is not rendered at all, so
    // there is no control a student can reach to bypass the gate.
    expect(screen.queryByText("Export Plan (PDF)")).toBe(null);
    expect(onConfirmExport).not.toHaveBeenCalled();
  });

  it("leaves Return to Plan as the only action", () => {
    const onClose = vi.fn();
    render(<ExportGateModal validation={blockedValidation()} onConfirmExport={() => {}} onClose={onClose} />);

    fireEvent.click(screen.getByText("Return to Plan"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ExportGateModal — advisory remarks", () => {
  it("holds the export until the student acknowledges the remarks", () => {
    const onConfirmExport = vi.fn();
    render(
      <ExportGateModal validation={acknowledgeValidation()} onConfirmExport={onConfirmExport} onClose={() => {}} />
    );

    const exportBtn = screen.getByText("Export Plan (PDF)");
    expect(exportBtn.disabled).toBe(true);
    fireEvent.click(exportBtn);
    expect(onConfirmExport).not.toHaveBeenCalled();
  });

  it("exports once the acknowledgement is ticked", () => {
    const onConfirmExport = vi.fn();
    render(
      <ExportGateModal validation={acknowledgeValidation()} onConfirmExport={onConfirmExport} onClose={() => {}} />
    );

    fireEvent.click(screen.getByLabelText("I have read the remarks above and want to export this plan."));
    const exportBtn = screen.getByText("Export Plan (PDF)");
    expect(exportBtn.disabled).toBe(false);
    fireEvent.click(exportBtn);
    expect(onConfirmExport).toHaveBeenCalledTimes(1);
  });
});

describe("ExportGateModal — keyboard", () => {
  // Value: protects=Escape closes the gate with focus inside the dialog;
  // fails_when=the listener moves back to the backdrop (the dialog stops
  // propagation); why_new=no keyboard test existed; seam=none; no_claim=focus restore.
  it("closes on Escape pressed inside the dialog", () => {
    const onClose = vi.fn();
    render(<ExportGateModal validation={blockedValidation()} onConfirmExport={() => {}} onClose={onClose} />);
    const btn = screen.getByText("Return to Plan");
    btn.focus();
    fireEvent.keyDown(btn, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
