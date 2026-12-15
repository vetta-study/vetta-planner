// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import WeeksPicker from "./WeeksPicker.jsx";

const TERM = { lectureStart: "2026-10-12", lectureEnd: "2026-11-06", holidays: [] };
afterEach(cleanup);

describe("WeeksPicker", () => {
  it("every other from week 2 selects even weeks", () => {
    const onChange = vi.fn();
    render(<WeeksPicker term={TERM} value={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Every other (from week 2)" }));
    expect(onChange).toHaveBeenCalledWith([2, 4]);
  });
  it("ticking the last missing week collapses to All (null)", () => {
    const onChange = vi.fn();
    render(<WeeksPicker term={TERM} value={[1, 2, 3]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Week 4/ }));
    expect(onChange).toHaveBeenCalledWith(null);
  });
  it("does not allow unticking the only selected week", () => {
    const onChange = vi.fn();
    render(<WeeksPicker term={TERM} value={[2]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Week 2/ }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
