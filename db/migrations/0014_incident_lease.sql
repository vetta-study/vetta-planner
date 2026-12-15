-- 0014: incidents.lease_until — mutual-exclusion lease for overlapping
-- monitor-watch ticks (healing pipeline advance). A tick claims the lease via
-- conditional UPDATE; an unreleased lease self-expires after 120s.
-- Idempotent. Requires 0013.

ALTER TABLE incidents ADD COLUMN IF NOT EXISTS lease_until timestamp;
