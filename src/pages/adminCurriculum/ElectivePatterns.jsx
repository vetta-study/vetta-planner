// The "Elective patterns" panels, shared by the Courses page (inside its
// collapsed disclosure) and the PDF report (docs/design/admin-redesign-plan-2026-09-29.md §6).
// Each panel renders only when its block exists for this tenant.

import { StructureDistribution } from "./CatalogueHealth.jsx";
import { ColumnTermLoad, DominantColumnElectives } from "./columnPanels.jsx";
import { ACTIVE_VARIANT_NOTE, GAP, K_ANON_NOTE, NO_DATE_CUTOFF_NOTE, PairTable } from "./shared.jsx";
import {
  ElectiveAbandonment,
  ElectiveUptakeByTrack,
  PpdAdherenceByTrackProfile,
  TermLoadByTrackProfile,
  TrackProfileElectiveMatrix,
} from "./trackProfilePanels.jsx";

// expanded: print every row (PDF report), not the on-screen first page.
export function ElectivePatterns({ data, termLabel, expanded = false }) {
  return (
    <>
      {data.dominantColumnElectives && <DominantColumnElectives data={data.dominantColumnElectives} />}
      {(data.columnCooccurrence?.pairs?.length > 0 || data.moduleAffinity?.pairs?.length > 0) && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: GAP, marginBottom: 0 }}>
          <PairTable
            title="Module-column combinations"
            subtitle="Which pairs of elective columns show up together in the same plan"
            help={`How many plans draw from both of these two elective columns at once. Each unordered pair is listed once, ranked by how many plans contain both.

A plan spanning three columns produces three pairs, so the numbers overlap and cannot be summed. Restricted to the catalogue category the columns partition. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE} This is co-occurrence, not a causal link: two columns can pair often simply because both are large.

${K_ANON_NOTE}`}
            colA="Column"
            colB="Column"
            valueLabel="Plans"
            rows={data.columnCooccurrence?.pairs?.map((p) => ({ a: p.column_a, b: p.column_b, value: p.plans }))}
          />
          <PairTable
            title="Module affinity"
            subtitle="Which specific modules are placed together most often — students who take X also take Y"
            help={`The same idea one level finer: how many plans contain both of these two specific modules. Each unordered pair is listed once, top 50 by plan count.

Restricted to the catalogue category the elective columns partition. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE} These are raw co-occurrence counts, not a correlation measure — two popular modules will top this table simply by being popular, so read it against how often each appears on its own in the demand forecast before concluding students pair them deliberately. Useful for spotting timetable clashes worth avoiding.

${K_ANON_NOTE}`}
            colA="Module"
            colB="Module"
            valueLabel="Plans"
            rows={data.moduleAffinity?.pairs?.map((p) => ({ a: p.module_a, b: p.module_b, value: p.plans }))}
          />
        </div>
      )}

      {data.columnTermLoad && <ColumnTermLoad data={data.columnTermLoad} termLabel={termLabel} />}
      {data.trackProfileElectiveMatrix && <TrackProfileElectiveMatrix data={data.trackProfileElectiveMatrix} />}
      {data.ppdAdherenceByTrackProfile && <PpdAdherenceByTrackProfile data={data.ppdAdherenceByTrackProfile} />}
      {data.electiveUptakeByTrack && (
        <ElectiveUptakeByTrack data={data.electiveUptakeByTrack} defaultExpanded={expanded} />
      )}
      {data.electivePairsByTrackProfile?.rows?.length > 0 && (
        <div style={{ marginBottom: GAP }}>
          <PairTable
            title="Elective pairs by track"
            subtitle="Informal 'packages' students self-assemble — no examination regulation prescribes these combinations"
            help={`How many plans contain both of these two electives, computed within each declared specialisation and ranked across all of them, top 50.

Only elective categories count, and only plans carrying a track. ${ACTIVE_VARIANT_NOTE} ${NO_DATE_CUTOFF_NOTE} No examination regulation prescribes these combinations — they are what students assemble on their own, which is exactly what makes them worth seeing. As with any co-occurrence count, popularity alone will lift a pair up this table.

${K_ANON_NOTE}`}
            colA="Elective A"
            colB="Elective B"
            valueLabel="Plans"
            rows={data.electivePairsByTrackProfile.rows.map((p) => ({
              a: p.courseA,
              b: p.courseB,
              value: p.plans,
            }))}
          />
        </div>
      )}

      {data.termLoadByTrackProfile && (
        <TermLoadByTrackProfile data={data.termLoadByTrackProfile} termLabel={termLabel} />
      )}
      {data.electiveAbandonment && <ElectiveAbandonment data={data.electiveAbandonment} />}
      {data.structureDistribution && <StructureDistribution data={data.structureDistribution} />}
    </>
  );
}
