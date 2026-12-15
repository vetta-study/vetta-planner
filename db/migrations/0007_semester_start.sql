-- Add nullable semester start date to tenants (Coordinator Cohort Dashboard).
-- null = "semester start not configured" — suppresses the no-submission at-risk flag.
--   psql "$DATABASE_URL" -f db/migrations/0007_semester_start.sql

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS semester_start_at TIMESTAMP;
