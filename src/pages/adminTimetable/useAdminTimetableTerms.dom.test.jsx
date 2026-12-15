// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiFetch } from "../../lib/apiFetch.js";
import { useAdminTimetableTerms } from "./useAdminTimetableTerms.js";

vi.mock("../../lib/apiFetch.js", () => ({ apiFetch: vi.fn() }));
const reload = vi.fn();
let fetchState;
vi.mock("../../hooks/useAdminFetch.js", () => ({ useAdminFetch: () => fetchState }));

const TERM_A = { id: 1, label: "WiSe 2026/27", status: "draft" };
const TERM_B = { id: 2, label: "SoSe 2027", status: "published" };
const getToken = async () => "token";

beforeEach(() => {
  fetchState = { data: { slotsPerYear: 2, terms: [TERM_A, TERM_B] }, loading: false, error: null, reload };
  apiFetch.mockResolvedValue({});
});
afterEach(() => vi.clearAllMocks());

const setup = (extra = {}) => renderHook(() => useAdminTimetableTerms({ slug: "tum", getToken, ...extra }));

describe("useAdminTimetableTerms", () => {
  it("selects the first term by default and exposes the tenant's slotsPerYear", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.selectedTermId).toBe(1));
    expect(result.current.selectedTerm).toBe(TERM_A);
    expect(result.current.slotsPerYear).toBe(2);
  });

  it("keeps a manual selection while the term list is unchanged", async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.selectedTermId).toBe(1));
    act(() => result.current.setSelectedTermId(2));
    expect(result.current.selectedTerm).toBe(TERM_B);
  });

  it("has no selection and a default of 4 slots before any data", () => {
    fetchState = { data: null, loading: true, error: null, reload };
    const { result } = setup();
    expect(result.current.terms).toEqual([]);
    expect(result.current.selectedTerm).toBeNull();
    expect(result.current.slotsPerYear).toBe(4);
  });

  it("an edit submit posts the edited term's id, closes the form and reloads", async () => {
    const { result } = setup();
    act(() => result.current.openEditTerm(TERM_B));
    expect(result.current.formOpen).toBe(true);
    expect(result.current.formInitial).toBe(TERM_B);
    await act(() => result.current.submitTerm({ label: "SoSe 2027b" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/admin/timetable-term-save", {
      method: "POST",
      body: { tenant: "tum", id: 2, label: "SoSe 2027b" },
      getToken,
    });
    expect(result.current.formOpen).toBe(false);
    expect(result.current.formInitial).toBeNull();
    expect(result.current.formBusy).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a failed submit keeps the form open and shows the error", async () => {
    apiFetch.mockRejectedValueOnce(new Error("A term for this year and slot already exists"));
    const { result } = setup();
    act(() => result.current.openNewTerm());
    await act(() => result.current.submitTerm({ label: "X" }));
    expect(apiFetch.mock.calls[0][1].body.id).toBeUndefined();
    expect(result.current.formOpen).toBe(true);
    expect(result.current.formBusy).toBe(false);
    expect(result.current.actionError).toBe("A term for this year and slot already exists");
    expect(reload).not.toHaveBeenCalled();
  });

  it("setTermStatus posts the status and reloads", async () => {
    const { result } = setup();
    await act(() => result.current.setTermStatus(1, "published"));
    expect(apiFetch).toHaveBeenCalledWith("/api/admin/timetable-term-status", {
      method: "POST",
      body: { tenant: "tum", id: 1, status: "published" },
      getToken,
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("deleteTerm posts, tells the page, and reloads", async () => {
    const onTermDeleted = vi.fn();
    const { result } = setup({ onTermDeleted });
    await act(() => result.current.deleteTerm(1));
    expect(apiFetch).toHaveBeenCalledWith("/api/admin/timetable-term-delete", {
      method: "POST",
      body: { tenant: "tum", id: 1 },
      getToken,
    });
    expect(onTermDeleted).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a refused delete surfaces the error and leaves the page's selection alone", async () => {
    apiFetch.mockRejectedValueOnce(new Error("Move the term back to draft before deleting it"));
    const onTermDeleted = vi.fn();
    const { result } = setup({ onTermDeleted });
    await act(() => result.current.deleteTerm(2));
    expect(result.current.actionError).toBe("Move the term back to draft before deleting it");
    expect(onTermDeleted).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  // archive A3: after a course save the `offered` markers are re-read quietly
  // (no reload(): its loading state would unmount the editor).
  describe("refreshOfferings", () => {
    const LINKED = { ...TERM_A, offerings: { IN1: "confirmed" } };

    it("flag off (no term carries `offerings`): no request", async () => {
      const { result } = setup();
      await act(() => result.current.refreshOfferings());
      expect(apiFetch).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
    });

    it("flag on: re-reads the list and shows the new markers, selection kept, no reload", async () => {
      fetchState = { ...fetchState, data: { slotsPerYear: 2, terms: [LINKED, TERM_B] } };
      apiFetch.mockResolvedValueOnce({
        slotsPerYear: 2,
        terms: [{ ...TERM_A, offerings: { IN1: "planned" } }, TERM_B],
      });
      const { result } = setup();
      await waitFor(() => expect(result.current.selectedTermId).toBe(1));
      await act(() => result.current.refreshOfferings());
      expect(apiFetch).toHaveBeenCalledWith("/api/admin/timetable-terms?tenant=tum", { getToken });
      expect(result.current.selectedTerm.offerings).toEqual({ IN1: "planned" });
      expect(result.current.selectedTermId).toBe(1);
      expect(reload).not.toHaveBeenCalled();
    });

    it("a failed re-read keeps the old markers and shows no error", async () => {
      fetchState = { ...fetchState, data: { slotsPerYear: 2, terms: [LINKED, TERM_B] } };
      apiFetch.mockRejectedValueOnce(new Error("offline"));
      const { result } = setup();
      await act(() => result.current.refreshOfferings());
      expect(result.current.selectedTerm.offerings).toEqual({ IN1: "confirmed" });
      expect(result.current.actionError).toBeNull();
    });

    // Review #217: two overlapping saves — the older response must not land last.
    it("overlapping re-reads: the latest request wins even when an older one resolves after it", async () => {
      fetchState = { ...fetchState, data: { slotsPerYear: 2, terms: [LINKED, TERM_B] } };
      let resolveOld;
      apiFetch.mockImplementationOnce(() => new Promise((r) => (resolveOld = r)));
      apiFetch.mockResolvedValueOnce({
        slotsPerYear: 2,
        terms: [{ ...TERM_A, offerings: { IN1: "planned" } }, TERM_B],
      });
      const { result } = setup();
      let first;
      act(() => {
        first = result.current.refreshOfferings();
      });
      await act(() => result.current.refreshOfferings());
      expect(result.current.selectedTerm.offerings).toEqual({ IN1: "planned" });
      await act(async () => {
        resolveOld({ slotsPerYear: 2, terms: [{ ...TERM_A, offerings: { IN1: "confirmed" } }, TERM_B] });
        await first;
      });
      expect(result.current.selectedTerm.offerings).toEqual({ IN1: "planned" });
    });

    // Review #217: only the markers are refreshed — the term list (and with it
    // the selection) changes only through reload(), behind the page's gates.
    it("a re-read never changes the term list or the selection, only `offerings`", async () => {
      fetchState = { ...fetchState, data: { slotsPerYear: 2, terms: [LINKED, TERM_B] } };
      apiFetch.mockResolvedValueOnce({ slotsPerYear: 2, terms: [{ ...TERM_B, offerings: {} }] });
      const { result } = setup();
      await waitFor(() => expect(result.current.selectedTermId).toBe(1));
      act(() => result.current.setSelectedTermId(1));
      await act(() => result.current.refreshOfferings());
      expect(result.current.terms.map((t) => t.id)).toEqual([1, 2]);
      expect(result.current.selectedTermId).toBe(1);
      expect(result.current.selectedTerm.offerings).toEqual({ IN1: "confirmed" }); // term 1 absent from the re-read
      expect(result.current.terms[1].offerings).toEqual({});
    });

    it("a later full load wins over an earlier quiet re-read", async () => {
      fetchState = { ...fetchState, data: { slotsPerYear: 2, terms: [LINKED, TERM_B] } };
      apiFetch.mockResolvedValueOnce({ slotsPerYear: 2, terms: [{ ...TERM_A, offerings: {} }, TERM_B] });
      const { result, rerender } = setup();
      await act(() => result.current.refreshOfferings());
      expect(result.current.selectedTerm.offerings).toEqual({});
      fetchState = {
        ...fetchState,
        data: { slotsPerYear: 2, terms: [{ ...TERM_A, offerings: { IN9: "cancelled" } }] },
      };
      rerender();
      expect(result.current.terms[0].offerings).toEqual({ IN9: "cancelled" });
    });
  });
});
