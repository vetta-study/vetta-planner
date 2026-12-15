// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TumRedirectStrip, UniversityChoice } from "./TumRedirect.jsx";

describe("TumRedirect", () => {
  var assign;
  beforeEach(() => {
    assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("TU Delft choice continues on this planner", () => {
    var onDelft = vi.fn();
    render(<UniversityChoice onDelft={onDelft} delftLabel="Begin Planning" />);
    fireEvent.click(screen.getByRole("button", { name: /TU Delft/ }));
    expect(onDelft).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });

  it("TUM choice sends the student to /tum", () => {
    var onDelft = vi.fn();
    render(<UniversityChoice onDelft={onDelft} delftLabel="Begin Planning" />);
    fireEvent.click(screen.getByRole("button", { name: /Aerospace Engineering — TUM/ }));
    expect(assign).toHaveBeenCalledWith("/tum");
    expect(onDelft).not.toHaveBeenCalled();
  });

  it("planner strip sends the student to /tum", () => {
    render(<TumRedirectStrip />);
    fireEvent.click(screen.getByRole("button", { name: /Go to the TUM planner/ }));
    expect(assign).toHaveBeenCalledWith("/tum");
  });
});
