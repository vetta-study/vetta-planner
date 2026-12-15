// @vitest-environment jsdom
// Tests for PublicPageShell — the gradient-header wrapper shared by Changelog
// and Security pages (identical markup, different icon/title/subtitle/width).
// Not wired into either page yet (see cleanup plan B2d); this is addition-only.
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { PublicPageShell } from "./PublicPageShell.jsx";

afterEach(cleanup);

function renderShell(props) {
  return render(
    <MemoryRouter>
      <PublicPageShell {...props}>
        <p>body content</p>
      </PublicPageShell>
    </MemoryRouter>
  );
}

describe("PublicPageShell", () => {
  it("renders the given icon, title and subtitle", () => {
    renderShell({ icon: "📋", title: "Changelog", subtitle: "AE Planner — release history" });
    expect(screen.getByText("📋")).toBeTruthy();
    expect(screen.getByText("Changelog")).toBeTruthy();
    expect(screen.getByText("AE Planner — release history")).toBeTruthy();
  });

  it("renders its children", () => {
    renderShell({ icon: "🔒", title: "Security Policy", subtitle: "Vulnerability Disclosure" });
    expect(screen.getByText("body content")).toBeTruthy();
  });

  it("links back to the planner", () => {
    renderShell({ icon: "🔒", title: "Security Policy", subtitle: "Vulnerability Disclosure" });
    const link = screen.getByRole("link", { name: /back to planner/i });
    expect(link.getAttribute("href")).toBe("/");
  });
});
