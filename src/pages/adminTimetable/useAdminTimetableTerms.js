// Term state for the admin timetable page: the term list, which term is
// selected, the new/edit term form, and the status/delete actions. Split out
// of AdminTimetable.jsx, which keeps only course selection and the
// unsaved-changes gate (it decides WHEN a term switch may happen; this hook
// only holds the result).

import { useEffect, useMemo, useRef, useState } from "react";
import { useAdminFetch } from "../../hooks/useAdminFetch.js";
import { apiFetch } from "../../lib/apiFetch.js";

// Stable reference so the term-list-changed effect below doesn't re-run on
// every render while `data` is still null (`data?.terms || []` made a fresh
// array each render, and the effect depended on that array).
const EMPTY_TERMS = [];

export function useAdminTimetableTerms({ slug, getToken, onTermDeleted }) {
  const path = `/api/admin/timetable-terms?tenant=${slug}`;
  const { data, loading, error, reload } = useAdminFetch(path, { getToken });
  // Offering markers from a quiet re-read (refreshOfferings below), by term
  // id, valid only for the load they were taken on: a later reload() replaces
  // `data` and drops them. Only `offerings` is ever taken from a re-read — the
  // list itself (and so the selection) changes only through reload().
  const [fresh, setFresh] = useState({ base: null, byTerm: null });
  const refreshSeq = useRef(0);
  const [selectedTermId, setSelectedTermId] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [formInitial, setFormInitial] = useState(null);
  const [formBusy, setFormBusy] = useState(false);
  const [actionError, setActionError] = useState(null);

  const terms = useMemo(() => {
    const list = data?.terms || EMPTY_TERMS;
    if (fresh.base !== data || !fresh.byTerm) return list;
    const { byTerm } = fresh;
    return list.map((t) => (byTerm.has(t.id) ? { ...t, offerings: byTerm.get(t.id) } : t));
  }, [data, fresh]);
  const slotsPerYear = data?.slotsPerYear || 4;

  // biome-ignore lint/correctness/useExhaustiveDependencies: only re-derive the default selection when the term LIST changes, not every time selectedTermId itself changes (that would fight manual selection)
  useEffect(() => {
    if (!terms.length) {
      setSelectedTermId(null);
      return;
    }
    if (!terms.some((t) => t.id === selectedTermId)) setSelectedTermId(terms[0].id);
  }, [terms]);

  const selectedTerm = terms.find((t) => t.id === selectedTermId) || null;

  const openNewTerm = () => {
    setFormInitial(null);
    setFormOpen(true);
  };
  const openEditTerm = (term) => {
    setFormInitial(term);
    setFormOpen(true);
  };
  const closeTermForm = () => setFormOpen(false);

  const submitTerm = async (values) => {
    setFormBusy(true);
    setActionError(null);
    try {
      await apiFetch("/api/admin/timetable-term-save", {
        method: "POST",
        body: { tenant: slug, id: formInitial?.id, ...values },
        getToken,
      });
      setFormOpen(false);
      setFormInitial(null);
      reload();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setFormBusy(false);
    }
  };

  // Resolves true once the server accepted the change (the list reload is
  // still in flight), false when it failed and actionError says why.
  const setTermStatus = async (id, status) => {
    setActionError(null);
    try {
      await apiFetch("/api/admin/timetable-term-status", {
        method: "POST",
        body: { tenant: slug, id, status },
        getToken,
      });
      reload();
      return true;
    } catch (err) {
      setActionError(err.message);
      return false;
    }
  };

  const deleteTerm = async (id) => {
    setActionError(null);
    try {
      await apiFetch("/api/admin/timetable-term-delete", { method: "POST", body: { tenant: slug, id }, getToken });
      onTermDeleted?.();
      reload();
    } catch (err) {
      setActionError(err.message);
    }
  };

  // archiveOfferings on (terms carry `offerings`): a course save can confirm,
  // demote or remove that course's offering (archive A3), so the `offered`
  // markers are re-read — without reload(), whose loading state would unmount
  // the editor. Flag off: no request. A failed re-read keeps the old markers.
  // Overlapping re-reads (two quick saves): only the latest one applies.
  const refreshOfferings = async () => {
    if (!terms.some((t) => t.offerings !== undefined)) return;
    const base = data;
    const seq = ++refreshSeq.current;
    try {
      const value = await apiFetch(path, { getToken });
      if (seq !== refreshSeq.current) return;
      const byTerm = new Map((value?.terms || []).map((t) => [t.id, t.offerings]));
      setFresh({ base, byTerm });
    } catch {
      // the markers stay as they were; the next full load re-reads them
    }
  };

  return {
    loading,
    error,
    terms,
    slotsPerYear,
    selectedTermId,
    setSelectedTermId,
    selectedTerm,
    formOpen,
    formInitial,
    formBusy,
    openNewTerm,
    openEditTerm,
    closeTermForm,
    submitTerm,
    setTermStatus,
    deleteTerm,
    refreshOfferings,
    actionError,
  };
}
