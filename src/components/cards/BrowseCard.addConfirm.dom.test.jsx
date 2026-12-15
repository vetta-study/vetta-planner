// @vitest-environment jsdom
//
// W2 — add-destination confirmation + undo. Browse covers the whole
// viewport, so the plan grid is never on screen while it's open — the
// student has no way to see which period a course landed in except by
// closing Browse. Shneiderman's direct-manipulation criteria: the result of
// an action must be immediately visible, and the action must be reversible.
//
// `props.onAdd` is App.jsx's addToPlan/addToPlanB, wired all the way down
// through BrowseElectives -> ResultList's pass-through `(x) => onAdd(x, ...)`
// wrapper. That wrapper is a single-expression arrow, so its return value
// (whatever addToPlan returns) reaches `props.onAdd(c)` here unchanged — these
// tests mock that contract directly rather than re-testing App.jsx's plumbing.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateTenantConfig } from "../../lib/tenantFlags.js";
import { BrowseCard } from "./BrowseCard.jsx";

vi.mock("../../lib/track.js", () => ({ trackEvent: vi.fn() }));

const COURSE = {
  code: "AE4000",
  name: "Aerodynamics",
  ec: 5,
  quarters: [1],
  category: "ppd",
  tags: [],
  type: "elective",
};

function renderCard(extra = {}) {
  return render(
    <BrowseCard
      course={COURSE}
      inPlan={false}
      onAdd={() => {}}
      catalogue={[COURSE]}
      periodCount={4}
      offset={0}
      {...extra}
    />
  );
}

beforeEach(() => {
  hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  hydrateTenantConfig({ slug: "tudelft", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
});

describe("BrowseCard — add confirmation names the actual destination", () => {
  it("replaces + Add in place with a confirmation naming the period (non-TUM: Q{n})", () => {
    const onAdd = vi.fn(() => ({ period: 2, undo: vi.fn() }));
    renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    expect(onAdd).toHaveBeenCalledWith(COURSE);
    expect(screen.queryByText("+ Add")).toBeNull();
    expect(screen.getByText(/Added → Q2 ✓/)).toBeTruthy();
  });

  it("uses labelForPeriod's TUM wording (e.g. 'WS (Sem 5)'), not Q{n}", () => {
    hydrateTenantConfig({ slug: "tum", rulesConfig: {}, featureFlags: {}, displayConfig: {} });
    const onAdd = vi.fn(() => ({ period: 5, undo: vi.fn() }));
    renderCard({ onAdd, periodCount: 8, offset: 0 });
    fireEvent.click(screen.getByText("+ Add"));
    expect(screen.getByText(/Added → WS \(Sem 5\) ✓/)).toBeTruthy();
    expect(screen.queryByText(/Added → Q5/)).toBeNull();
  });

  it('announces the confirmation via aria-live="polite"', () => {
    const onAdd = vi.fn(() => ({ period: 3, undo: vi.fn() }));
    const { container } = renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    const live = container.querySelector('[aria-live="polite"]');
    expect(live).toBeTruthy();
    expect(live.textContent).toMatch(/Added → Q3/);
  });

  it("stays visible even if inPlan flips true on the next render (the parent's plan state updating)", () => {
    const onAdd = vi.fn(() => ({ period: 2, undo: vi.fn() }));
    const { rerender } = renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    rerender(
      <BrowseCard course={COURSE} inPlan={true} onAdd={onAdd} catalogue={[COURSE]} periodCount={4} offset={0} />
    );
    expect(screen.getByText(/Added → Q2 ✓/)).toBeTruthy();
  });
});

describe("BrowseCard — undo removes the exact entry that was just added", () => {
  it("calls the undo closure the add handler returned for THIS course+period, not a generic 'last add'", () => {
    const undo = vi.fn();
    const onAdd = vi.fn(() => ({ period: 1, undo }));
    renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    fireEvent.click(screen.getByText(/Undo/));
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it("returns to the + Add control once undone", () => {
    const onAdd = vi.fn(() => ({ period: 1, undo: vi.fn() }));
    renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    fireEvent.click(screen.getByText(/Undo/));
    expect(screen.getByText("+ Add")).toBeTruthy();
    expect(screen.queryByText(/Added →/)).toBeNull();
  });
});

describe("BrowseCard — confirmation reverts after its timeout", () => {
  it("goes back to normal ~4s after a successful add", () => {
    vi.useFakeTimers();
    const onAdd = vi.fn(() => ({ period: 2, undo: vi.fn() }));
    renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    expect(screen.getByText(/Added →/)).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.queryByText(/Added →/)).toBeNull();
  });

  it("clears its timer on unmount — no state update after unmount", () => {
    vi.useFakeTimers();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const onAdd = vi.fn(() => ({ period: 2, undo: vi.fn() }));
    const { unmount } = renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    unmount();
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

describe("BrowseCard — no confirmation when the add did not succeed", () => {
  it("stays on + Add when onAdd returns nothing (rejected by the apply-guard, or a duplicate)", () => {
    const onAdd = vi.fn(() => undefined);
    renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    expect(screen.getByText("+ Add")).toBeTruthy();
    expect(screen.queryByText(/Added →/)).toBeNull();
  });

  it("stays on + Add when onAdd returns an object without a period", () => {
    const onAdd = vi.fn(() => ({}));
    renderCard({ onAdd });
    fireEvent.click(screen.getByText("+ Add"));
    expect(screen.getByText("+ Add")).toBeTruthy();
    expect(screen.queryByText(/Added →/)).toBeNull();
  });
});
