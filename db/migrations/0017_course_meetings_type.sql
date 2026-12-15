-- 0017: course_meetings.type — distinguish lecture/exam/tutorial/lab slots.
-- Idempotent: guarded with a DO block so re-running is safe.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'course_meetings' AND column_name = 'type'
  ) THEN
    ALTER TABLE course_meetings
      ADD COLUMN type varchar(16) NOT NULL DEFAULT 'lecture'
        CHECK (type IN ('lecture', 'exam', 'tutorial', 'lab'));
  END IF;
END $$;
