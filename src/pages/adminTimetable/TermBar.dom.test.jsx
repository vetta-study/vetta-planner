// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TermBar from "./TermBar.jsx";

afterEach(cleanup);

const term = (status) => ({ id: 2, label: "WiSe 2026/27", status, courseCount: 4 });

function renderBar(status, onStatus) {
  const props = {
    selectedId: 2,
    onSelect: vi.fn(),
    onNew: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onStatus,
  };
  const utils = render(<TermBar {...props} terms={[term(status)]} />);
  return { ...utils, rerenderWith: (s) => utils.rerender(<TermBar {...props} terms={[term(s)]} />) };
}

describe("TermBar publish button", () => {
  it("shows Saving… and ignores clicks until the reloaded list shows the new status", async () => {
    let resolve;
    const onStatus = vi.fn(() => new Promise((r) => (resolve = r)));
    const { rerenderWith } = renderBar("draft", onStatus);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    const busy = screen.getByRole("button", { name: "Saving…" });
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith(2, "published");

    // Server accepted, list reload still in flight: still busy.
    await act(async () => resolve(true));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();

    rerenderWith("published");
    expect(screen.getByRole("button", { name: "Back to draft" }).disabled).toBe(false);
  });

  it("re-enables the button when the change fails", async () => {
    const onStatus = vi.fn(async () => false);
    renderBar("draft", onStatus);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Publish" })));
    expect(screen.getByRole("button", { name: "Publish" }).disabled).toBe(false);
  });
});
