-- Submit-for-review workflow: replaces the share-link flow with an in-app
-- submission + admin review + student inbox. See docs/submit-for-review-plan.md.
-- Safe to run multiple times — IF NOT EXISTS / DO $$ guards throughout.
--
-- Apply via Neon SQL editor or:
--   psql "$DATABASE_URL" -f db/migrations/0005_submissions_and_messages.sql

DO $$ BEGIN
  CREATE TYPE submission_status AS ENUM ('pending', 'approved', 'rejected');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE message_type AS ENUM ('decision');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  track_code varchar(32),
  status submission_status NOT NULL DEFAULT 'pending',
  reviewer_id uuid REFERENCES users(id),
  decision_note text,
  comments jsonb NOT NULL DEFAULT '[]',
  submitted_at timestamp NOT NULL DEFAULT now(),
  decided_at timestamp
);

CREATE INDEX IF NOT EXISTS submissions_tenant_status_idx ON submissions (tenant_id, status);
CREATE INDEX IF NOT EXISTS submissions_user_status_idx ON submissions (user_id, status);
CREATE INDEX IF NOT EXISTS submissions_plan_idx ON submissions (plan_id);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id integer NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  submission_id uuid REFERENCES submissions(id) ON DELETE CASCADE,
  type message_type NOT NULL DEFAULT 'decision',
  title text NOT NULL,
  body text NOT NULL,
  read_at timestamp,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS messages_user_tenant_read_idx ON messages (user_id, tenant_id, read_at);
CREATE INDEX IF NOT EXISTS messages_user_created_idx ON messages (user_id, created_at);
