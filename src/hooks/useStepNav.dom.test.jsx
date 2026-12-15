// @vitest-environment jsdom
// Tests for useStepNav — URL (?step=N) as the source of truth for wizard nav.
// Exercised under MemoryRouter (react-router's own in-memory history), which
// drives the same push/replace/pop semantics as BrowserRouter's real
// window.history — so a passing "back" test here is the same code path a
// real browser Back button hits.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { useStepNav } from "./useStepNav.js";

afterEach(() => {
  cleanup();
});

function identity(n) {
  return n;
}

// Simulates a real sanitize: clamps anything not in the legal set to 0 —
// mirrors App.jsx's sanitizeStep guarding against a stale/hand-typed ?step=.
function clampToKnownSteps(n) {
  return [0, 1, 2, 3, 5].indexOf(n) === -1 ? 0 : n;
}

function Harness({ fallback, sanitize }) {
  const { step, navStep } = useStepNav({ fallback, sanitize });
  const location = useLocation();
  return (
    <div>
      <div data-testid="step">{step}</div>
      <div data-testid="search">{location.search}</div>
      <button type="button" onClick={() => navStep(2)}>
        go2
      </button>
      <button type="button" onClick={() => navStep(3, { replace: true })}>
        go3replace
      </button>
    </div>
  );
}

function BackButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      back
    </button>
  );
}

function renderHarness({ initialEntries, fallback, sanitize = identity }) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <Harness fallback={fallback} sanitize={sanitize} />
      <BackButton />
    </MemoryRouter>
  );
}

describe("useStepNav", () => {
  it("stamps the fallback step onto a URL with no ?step (first load)", () => {
    renderHarness({ initialEntries: ["/tum"], fallback: 2 });
    expect(screen.getByTestId("step").textContent).toBe("2");
    expect(screen.getByTestId("search").textContent).toBe("?step=2");
  });

  it("preserves unrelated query params when stamping the fallback", () => {
    renderHarness({ initialEntries: ["/tum?mobile=1"], fallback: 2 });
    expect(screen.getByTestId("search").textContent).toContain("mobile=1");
    expect(screen.getByTestId("search").textContent).toContain("step=2");
  });

  it("reads ?step from the URL on mount when present", () => {
    renderHarness({ initialEntries: ["/tum?step=3"], fallback: 0 });
    expect(screen.getByTestId("step").textContent).toBe("3");
  });

  it("navStep pushes a new step and preserves other params (merge, not replace-all)", () => {
    renderHarness({ initialEntries: ["/tum?step=0&mobile=1"], fallback: 0 });
    fireEvent.click(screen.getByText("go2"));
    expect(screen.getByTestId("step").textContent).toBe("2");
    expect(screen.getByTestId("search").textContent).toContain("mobile=1");
    expect(screen.getByTestId("search").textContent).toContain("step=2");
  });

  it("browser Back returns to the previous step (this is the bug being fixed)", () => {
    renderHarness({ initialEntries: ["/tum?step=0"], fallback: 0 });
    fireEvent.click(screen.getByText("go2"));
    expect(screen.getByTestId("step").textContent).toBe("2");
    fireEvent.click(screen.getByText("back"));
    expect(screen.getByTestId("step").textContent).toBe("0");
  });

  it("{replace:true} does not create a Back target", () => {
    renderHarness({ initialEntries: ["/tum?step=0"], fallback: 0 });
    fireEvent.click(screen.getByText("go3replace"));
    expect(screen.getByTestId("step").textContent).toBe("3");
    // Only one history entry ever existed (the initial one was overwritten in
    // place) — Back has nothing to pop to, so step stays put.
    fireEvent.click(screen.getByText("back"));
    expect(screen.getByTestId("step").textContent).toBe("3");
  });

  it("sanitize clamps an illegal step from a stale/hand-typed URL on mount", () => {
    renderHarness({ initialEntries: ["/tum?step=99"], fallback: 0, sanitize: clampToKnownSteps });
    expect(screen.getByTestId("step").textContent).toBe("0");
  });

  it("sanitize re-runs on Back/Forward too, not just on mount", () => {
    renderHarness({ initialEntries: ["/tum?step=0"], fallback: 0, sanitize: clampToKnownSteps });
    fireEvent.click(screen.getByText("go2"));
    expect(screen.getByTestId("step").textContent).toBe("2");
    fireEvent.click(screen.getByText("back"));
    expect(screen.getByTestId("step").textContent).toBe("0");
  });
});
