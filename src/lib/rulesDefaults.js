// Single source of truth for the "no tenant override yet" generic rulesConfig
// shape — shared by api/_lib/rulesConfig.js's GENERIC_DEFAULTS (server) and
// src/App.jsx's getRulesConfig() pre-hydration fallback (client). Both used
// to hardcode their own copy of this object; server code already imports
// from src/lib/ elsewhere (src/lib/validation.js's isCompulsory), so this is
// a legitimate shared module, not a new duplicate.
//
// aiHeuristics defaults mirror the non-TUM ("else") branch of the
// _isTUM-branched heuristics that used to live in src/hooks/usePlanAI.js —
// i.e. TU Delft's already-generic behavior: no preferred targeting period,
// 12 EC/quarter underload default, 8 EC EC-band buffer.
export const GENERIC_RULES_DEFAULTS = {
  minTotalEC: 60,
  maxTotalEC: 65,
  quarterLabel: "Q",
  aiHeuristics: {
    targetPeriod: null,
    targetPeriodFloorEc: null,
    defaultPeriodEc: 12,
    ecBandBufferEc: 8,
  },
};
