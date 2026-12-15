// The search-quality regression gate (docs/studyguide/07 §5 S2, §6).
//
// Runs every golden query in eval/golden-search/<tenant>/queries.json through
// the real Browse search pipeline and fails if any gated bucket moved against
// the committed eval/golden-search/baseline.json by more than the tolerance
// (0.02 on every ratio metric, so "no stage may lower nDCG by >0.02"), or if a
// code query answers with the wrong course more often than the baseline did.
//
// A change that IMPROVES search should re-record the baseline in the same
// commit (`node scripts/eval-search.mjs --write-baseline`), so the gate
// ratchets instead of silently allowing the improvement to erode later.
//
// Deterministic and offline: checked-in catalogues, no network. The full
// report with per-query ranks is `npm run eval:search`.
import { describe, expect, it } from "vitest";
import {
  evaluateTenant,
  loadBaseline,
  loadGolden,
  loadTenant,
  regressionsAgainst,
  TENANTS,
  validateGolden,
} from "../../../scripts/lib/search-eval.mjs";

const baseline = loadBaseline();

describe("golden search set", () => {
  for (const slug of Object.keys(TENANTS)) {
    it(`${slug}: every judged code is a live catalogue row`, () => {
      expect(validateGolden(loadTenant(slug), loadGolden(slug))).toEqual([]);
    });

    it(`${slug}: no bucket regresses beyond tolerance vs baseline.json`, async () => {
      const result = await evaluateTenant(slug);
      expect(baseline.tenants[slug], `no baseline recorded for ${slug}`).toBeDefined();
      expect(regressionsAgainst(baseline.tenants[slug], result)).toEqual([]);
    });
  }
});
