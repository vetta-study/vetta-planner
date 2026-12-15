// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportFeedbackPrompt } from "./ExportFeedbackPrompt.jsx";

afterEach(() => {
  cleanup();
});

describe("ExportFeedbackPrompt", () => {
  it("links out to the feedback form in a new tab", () => {
    render(<ExportFeedbackPrompt url="https://example.test/form" onAccept={() => {}} onDismiss={() => {}} />);

    const cta = screen.getByText("Give feedback (3 min)");
    expect(cta.getAttribute("href")).toBe("https://example.test/form");
    expect(cta.getAttribute("target")).toBe("_blank");
    // Opener isolation — the form is a third-party page.
    expect(cta.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("reports the accept so the response rate is measurable", () => {
    const onAccept = vi.fn();
    render(<ExportFeedbackPrompt url="https://example.test/form" onAccept={onAccept} onDismiss={() => {}} />);

    fireEvent.click(screen.getByText("Give feedback (3 min)"));
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  it("is dismissable without answering", () => {
    const onDismiss = vi.fn();
    render(<ExportFeedbackPrompt url="https://example.test/form" onAccept={() => {}} onDismiss={onDismiss} />);

    fireEvent.click(screen.getByText("Maybe later"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("ExportFeedbackPrompt — keyboard", () => {
  it("dismisses on Escape pressed inside the dialog", () => {
    const onDismiss = vi.fn();
    render(<ExportFeedbackPrompt url="https://example.test/form" onAccept={() => {}} onDismiss={onDismiss} />);
    const cta = screen.getByText("Give feedback (3 min)");
    cta.focus();
    fireEvent.keyDown(cta, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
