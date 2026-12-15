// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StructurePicker } from "./StructurePicker.jsx";

afterEach(() => {
  cleanup();
});

var CONFIG = {
  modes: ["fullTime", "partTime", "custom"],
  baseCount: 4,
  partTimeCount: 8,
  customMin: 4,
  customMax: 12,
  splittableCourseCodes: ["THESIS"],
};

describe("StructurePicker — loading state", () => {
  it("renders a skeleton and never the mode cards while loading", () => {
    render(<StructurePicker config={CONFIG} rules={{}} loading onChoose={() => {}} />);
    expect(screen.queryByText("Full-time")).toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
  });
});

describe("StructurePicker — mode cards", () => {
  it("shows one card per configured mode with its semester count and EC target", () => {
    render(<StructurePicker config={CONFIG} rules={{ minTotalEC: 120 }} onChoose={() => {}} />);
    expect(screen.getByText("Full-time")).toBeTruthy();
    expect(screen.getByText("Part-time")).toBeTruthy();
    expect(screen.getByText("Custom")).toBeTruthy();
    // 120 / 4 = 30 EC/semester — shown on both Full-time and the (also
    // 4-semester-default) Custom card.
    expect(screen.getAllByText(/4 semesters · ≈30 EC\/Semester/).length).toBe(2);
    // 120 / 8 = 15 EC/semester for part-time.
    expect(screen.getByText(/8 semesters · ≈15 EC\/Semester/)).toBeTruthy();
  });

  it("omits a mode the tenant config doesn't list", () => {
    render(
      <StructurePicker config={{ ...CONFIG, modes: ["fullTime"] }} rules={{ minTotalEC: 120 }} onChoose={() => {}} />
    );
    expect(screen.getByText("Full-time")).toBeTruthy();
    expect(screen.queryByText("Part-time")).toBeNull();
    expect(screen.queryByText("Custom")).toBeNull();
  });

  it("selecting a card highlights it but does not commit until Continue is clicked", () => {
    var onChoose = vi.fn();
    render(<StructurePicker config={CONFIG} rules={{ minTotalEC: 120 }} onChoose={onChoose} />);
    fireEvent.click(screen.getByText("Part-time"));
    expect(onChoose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onChoose).toHaveBeenCalledWith("partTime", 8);
  });

  it("Enter/Space on a card also selects it (keyboard operable)", () => {
    var onChoose = vi.fn();
    render(<StructurePicker config={CONFIG} rules={{ minTotalEC: 120 }} onChoose={onChoose} />);
    fireEvent.keyDown(screen.getByText("Full-time").closest('[role="button"]'), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onChoose).toHaveBeenCalledWith("fullTime", 4);
  });
});

describe("StructurePicker — custom stepper", () => {
  it("clamps to [customMin, customMax] and stays keyboard operable via +/- and arrow keys", () => {
    var onChoose = vi.fn();
    render(<StructurePicker config={CONFIG} rules={{ minTotalEC: 120 }} onChoose={onChoose} />);
    fireEvent.click(screen.getByText("Custom"));
    var input = screen.getByLabelText("Number of semesters");
    expect(input.value).toBe("4");

    fireEvent.click(screen.getByLabelText("More semesters"));
    expect(input.value).toBe("5");

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("6");

    fireEvent.change(input, { target: { value: "99" } });
    expect(input.value).toBe("12"); // clamped to customMax

    fireEvent.change(input, { target: { value: "1" } });
    expect(input.value).toBe("4"); // clamped to customMin

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onChoose).toHaveBeenCalledWith("custom", 4);
  });

  it("the stepper stays adjustable after selecting Custom (component does not vanish on card click)", () => {
    render(<StructurePicker config={CONFIG} rules={{ minTotalEC: 120 }} onChoose={() => {}} />);
    fireEvent.click(screen.getByText("Custom"));
    // If the picker unmounted on selection, this lookup would throw.
    expect(screen.getByLabelText("Number of semesters")).toBeTruthy();
  });
});
