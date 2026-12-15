-- 0012: course_meetings — per-course weekly lecture slots for timetable clash detection.
-- Idempotent: all guards use IF NOT EXISTS / DO $$ blocks.
-- Apply manually to Neon before deploying the Tier 3 timetable feature.

CREATE TABLE IF NOT EXISTS course_meetings (
  id          serial PRIMARY KEY,
  tenant_id   integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  course_code varchar(64) NOT NULL,
  weekday     integer NOT NULL CHECK (weekday BETWEEN 1 AND 5),
  start_min   integer NOT NULL,
  end_min     integer NOT NULL,
  weeks       jsonb NOT NULL DEFAULT '[]',
  room        text,
  meta        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS course_meetings_tenant_code_slot_idx
  ON course_meetings (tenant_id, course_code, weekday, start_min);

CREATE INDEX IF NOT EXISTS course_meetings_tenant_code_idx
  ON course_meetings (tenant_id, course_code);
