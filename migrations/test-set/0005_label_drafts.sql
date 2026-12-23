-- 0005_label_drafts.sql: server-side label drafts (internal-ui change note CN-IU3; functional-spec
-- W9 and section 9; security-design section 9; NFR8.3; BR4.2, BR4.3; internal-ui code-generation
-- Step 10). Runs as hbc_ts_owner. Structure only: no row is seeded.
--
-- A draft is a labeller's work in progress on one in-set bill: at most one per bill and labeller
-- (the unique key turns a second create-only save into DRAFT_STALE), readable only by its author
-- through the unit. It has the protection of labels: the export, render and job roles never read
-- its content. It goes with its bill (ON DELETE CASCADE), with the bill's content on withdrawal,
-- on submission and on the freeze (the unit deletes it in the same transaction), and 30 days after
-- its last save (the job role's sweep, which sees only the saved time).

CREATE TABLE test_set.ts_label_draft (
  test_bill_id text NOT NULL REFERENCES test_set.ts_test_bill (test_bill_id) ON DELETE CASCADE,
  labeller text NOT NULL CHECK (labeller ~ '^stf_[A-Za-z0-9_-]{22}$'),
  -- 1 on the first save, one more on each later save (the revision check of BR4.2).
  revision integer NOT NULL CHECK (revision BETWEEN 1 AND 1000000000),
  -- The loose draft shape; at most 2 MiB of JSON, checked by the unit before the write.
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  -- The staff session whose save last wrote the access-log entry (NFR8.3 (4)): an identifier, never
  -- the cookie's secret token.
  logged_for_session text NOT NULL CHECK (logged_for_session ~ '^sts_[A-Za-z0-9_-]{22}$'),
  saved_at timestamptz NOT NULL,
  CONSTRAINT ts_label_draft_bill_labeller_key UNIQUE (test_bill_id, labeller)
);
-- The 30-day sweep (BR4.3).
CREATE INDEX ts_label_draft_saved ON test_set.ts_label_draft (saved_at);

-- ---------- Grants: label rights for the app role; the sweep's saved time for the job role ----------

REVOKE ALL ON test_set.ts_label_draft FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON test_set.ts_label_draft TO hbc_ts_app;
-- The sweep deletes by saved time only: it can read no draft content, bill or labeller.
GRANT SELECT (saved_at) ON test_set.ts_label_draft TO hbc_ts_job;
GRANT DELETE ON test_set.ts_label_draft TO hbc_ts_job;
