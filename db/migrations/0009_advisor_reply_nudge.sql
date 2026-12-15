-- Advisor reply/nudge flow: adds reply+nudge message types, track_code on
-- memberships (for advisor-side cohort filtering), and payload jsonb on
-- messages (for structured data attached to reply/nudge messages).
-- Safe to run multiple times — IF NOT EXISTS / ADD VALUE IF NOT EXISTS guards.
--
-- Apply via Neon SQL editor or:
--   psql "$DATABASE_URL" -f db/migrations/0009_advisor_reply_nudge.sql

ALTER TYPE message_type ADD VALUE IF NOT EXISTS 'reply';
ALTER TYPE message_type ADD VALUE IF NOT EXISTS 'nudge';

ALTER TABLE memberships ADD COLUMN IF NOT EXISTS track_code text;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS payload jsonb;
