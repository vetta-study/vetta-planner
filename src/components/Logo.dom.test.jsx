// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Logo } from "./Logo.jsx";

afterEach(() => cleanup());

describe("Logo", () => {
  it("shows the Vetta mountain mark and name when no university is known", () => {
    const { container } = render(<Logo name="" />);
    expect(container.textContent).toBe("Vetta");
    expect(container.querySelector('svg[aria-hidden="true"] path[d^="M40 300"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Study");
  });

  it("uses the white-and-yellow mark on a dark header", () => {
    const { container } = render(<Logo name="" dark={true} />);
    const strokes = [...container.querySelectorAll("svg path")].map((p) => p.getAttribute("stroke"));
    expect(strokes).toEqual(["#FFFFFF", "#FFD635"]);
  });

  it("draws a bigger mark on the landing page", () => {
    const { container } = render(<Logo name="" size="lg" />);
    expect(container.querySelector("svg").getAttribute("width")).toBe("40");
  });

  it("keeps the university logo for a known tenant", () => {
    const { container } = render(<Logo name="Technical University of Munich" />);
    expect(container.querySelector('img[alt="TU Munich logo"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Vetta");
  });
});
