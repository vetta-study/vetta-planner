-- Migration 0008: enforce one-pending-submission per student at the DB level.
--
-- The application already checks for an existing pending row before inserting,
-- but two near-simultaneous submits can both pass the check (TOCTOU race).
-- A partial unique index on (user_id, tenant_id) WHERE status = 'pending'
-- makes the DB the authoritative gate and turns the race into a unique-
-- constraint violation that the API layer catches as a 409.

CREATE UNIQUE INDEX IF NOT EXISTS submissions_user_tenant_pending_uniq
    ON submissions (user_id, tenant_id)
    WHERE status = 'pending';
