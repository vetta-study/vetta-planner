// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PhoneProgressBar } from "./PhoneProgressBar.jsx";

afterEach(() => {
  cleanup();
});

describe("PhoneProgressBar", () => {
  it("shows the Total EC figure it is given, formatted like the rail tile", () => {
    render(<PhoneProgressBar ec={42} target={120} onOpen={() => {}} />);
    expect(screen.getByText("42.0 / 120")).toBeTruthy();
    expect(screen.getByText("Total EC")).toBeTruthy();
  });

  it("opens the requirements sheet from a 44px button whose name starts with its visible label", () => {
    const onOpen = vi.fn();
    render(<PhoneProgressBar ec={7.5} target={120} onOpen={onOpen} />);
    const btn = screen.getByRole("button", { name: /^Requirements/ });
    expect(btn.getAttribute("aria-haspopup")).toBe("dialog");
    expect(btn.getAttribute("aria-label")).toBe("Requirements, Total EC 7.5 / 120");
    expect(btn.style.minHeight).toBe("44px");
    fireEvent.click(btn);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("is phone-only by CSS class, never a JS breakpoint", () => {
    const { container } = render(<PhoneProgressBar ec={0} target={120} onOpen={() => {}} />);
    const bar = container.firstChild;
    expect(bar.classList.contains("show-mobile")).toBe(true);
    expect(bar.classList.contains("phone-progress")).toBe(true);
  });

  it("clamps the progress fill to 0-100%", () => {
    const { container, rerender } = render(<PhoneProgressBar ec={180} target={120} onOpen={() => {}} />);
    const fill = () => container.querySelector('[aria-hidden="true"] > div');
    expect(fill().style.width).toBe("100%");
    rerender(<PhoneProgressBar ec={30} target={120} onOpen={() => {}} />);
    expect(fill().style.width).toBe("25%");
  });
});
