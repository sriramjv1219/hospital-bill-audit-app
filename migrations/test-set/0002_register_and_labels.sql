-- 0002_register_and_labels.sql: the register, consents, residency decision, bill files, uploads,
-- labels, reconciliations and deletion events (test-set-quality entities.md; security-design
-- sections 1 and 14; code-generation Step 7). Runs as hbc_ts_owner. Structure only: no row is seeded.
--
-- Every fixed list of the design is a CHECK, so a row the code could not have written is refused
-- here as well. Grants follow the Bolt 24 rows of the security-design role matrix; every right not
-- granted is refused. No role may delete a deletion event.

CREATE TABLE test_set.ts_residency_decision (
  decision_id text PRIMARY KEY CHECK (decision_id ~ '^rsd_[A-Za-z0-9_-]{22}$'),
  decided_on date NOT NULL,
  summary text NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 500),
  where_recorded text NOT NULL CHECK (char_length(where_recorded) BETWEEN 1 AND 500),
  recorded_by text NOT NULL CHECK (recorded_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  recorded_at timestamptz NOT NULL,
  origin text NOT NULL CHECK (origin IN ('staff', 'test-setup')),
  withdrawn_by text CHECK (withdrawn_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  withdrawn_at timestamptz,
  CHECK ((withdrawn_by IS NULL) = (withdrawn_at IS NULL))
);
-- At most one decision in force at a time (BR10.1).
CREATE UNIQUE INDEX ts_residency_one_in_force
  ON test_set.ts_residency_decision ((true)) WHERE withdrawn_at IS NULL;

CREATE TABLE test_set.ts_consent (
  consent_id text PRIMARY KEY CHECK (consent_id ~ '^ccn_[A-Za-z0-9_-]{22}$'),
  consent_kind text NOT NULL CHECK (consent_kind IN ('personal-network-written', 'beta')),
  reference_code text NOT NULL UNIQUE CHECK (reference_code ~ '^[A-Za-z0-9]{6,16}$'),
  given_on date NOT NULL,
  collected_by text NOT NULL CHECK (collected_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  withdrawn_at timestamptz
);

CREATE TABLE test_set.ts_test_bill (
  test_bill_id text PRIMARY KEY CHECK (test_bill_id ~ '^tbl_[A-Za-z0-9_-]{22}$'),
  source text NOT NULL CHECK (source IN ('consented', 'synthetic', 'beta')),
  state text NOT NULL CHECK (state IN ('awaiting-redaction', 'awaiting-check', 'in-set', 'withdrawn')),
  consent_id text REFERENCES test_set.ts_consent (consent_id),
  indian_state text NOT NULL CHECK (indian_state ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  hospital_type text NOT NULL CHECK (hospital_type ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  procedure_type text NOT NULL CHECK (procedure_type ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  bill_type text NOT NULL CHECK (bill_type IN ('itemised', 'summary', 'interim', 'final')),
  document_format text NOT NULL CHECK (document_format IN ('pdf', 'photo')),
  capture_quality text NOT NULL CHECK (capture_quality IN ('digital', 'good', 'poor')),
  has_discharge_summary boolean NOT NULL,
  registered_by text CHECK (registered_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  registered_at timestamptz NOT NULL,
  redacted_by text CHECK (redacted_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  identifier_checked_by text CHECK (identifier_checked_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  identifier_checked_at timestamptz,
  withdrawn_at timestamptz,
  -- Capture quality fits the format (the runner's qualityFitsFormat).
  CHECK ((document_format = 'pdf') = (capture_quality = 'digital')),
  -- A real bill has a consent; a synthetic bill has none (BR1.1).
  CHECK ((source = 'synthetic') = (consent_id IS NULL)),
  CHECK ((state = 'withdrawn') = (withdrawn_at IS NOT NULL))
);
CREATE INDEX ts_test_bill_state ON test_set.ts_test_bill (state);
CREATE INDEX ts_test_bill_consent ON test_set.ts_test_bill (consent_id);

CREATE TABLE test_set.ts_answer_key (
  test_bill_id text PRIMARY KEY REFERENCES test_set.ts_test_bill (test_bill_id) ON DELETE CASCADE,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  generator_version text NOT NULL CHECK (generator_version ~ '^[A-Za-z0-9._-]{1,64}$')
);

CREATE TABLE test_set.ts_bill_file (
  test_bill_id text NOT NULL REFERENCES test_set.ts_test_bill (test_bill_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('redacted', 'quarantined-original')),
  page_number integer NOT NULL CHECK (page_number BETWEEN 1 AND 1000),
  file_format text NOT NULL CHECK (file_format IN ('pdf', 'png', 'jpeg')),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 25000000),
  stored_at timestamptz NOT NULL,
  delete_by timestamptz,
  page_count integer NOT NULL CHECK (page_count BETWEEN 1 AND 60),
  PRIMARY KEY (test_bill_id, kind, page_number),
  -- Redacted pages are PDF or PNG only (BR2.1); only quarantined originals have a delete-by time.
  CHECK (kind = 'quarantined-original' OR file_format IN ('pdf', 'png')),
  CHECK ((kind = 'quarantined-original') = (delete_by IS NOT NULL))
);

CREATE TABLE test_set.ts_upload_session (
  upload_id text PRIMARY KEY CHECK (upload_id ~ '^upl_[A-Za-z0-9_-]{22}$'),
  test_bill_id text NOT NULL REFERENCES test_set.ts_test_bill (test_bill_id) ON DELETE CASCADE,
  page_number integer NOT NULL CHECK (page_number BETWEEN 1 AND 60),
  format text NOT NULL CHECK (format IN ('pdf', 'png')),
  total_bytes integer NOT NULL CHECK (total_bytes BETWEEN 1 AND 25000000),
  chunk_count integer NOT NULL CHECK (chunk_count BETWEEN 1 AND 6),
  chunks jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(chunks) = 'object'),
  state text NOT NULL CHECK (state IN ('open', 'completed', 'abandoned', 'withdrawn')),
  created_by text NOT NULL CHECK (created_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  CHECK ((state = 'open') = (closed_at IS NULL))
);
CREATE INDEX ts_upload_session_bill ON test_set.ts_upload_session (test_bill_id, state);
CREATE INDEX ts_upload_session_expiry ON test_set.ts_upload_session (expires_at) WHERE state = 'open';

CREATE TABLE test_set.ts_label (
  label_id text PRIMARY KEY CHECK (label_id ~ '^lbl_[A-Za-z0-9_-]{22}$'),
  test_bill_id text NOT NULL REFERENCES test_set.ts_test_bill (test_bill_id) ON DELETE CASCADE,
  labeller text NOT NULL CHECK (labeller ~ '^stf_[A-Za-z0-9_-]{22}$'),
  labelled_bill jsonb NOT NULL CHECK (jsonb_typeof(labelled_bill) = 'object'),
  page_lines jsonb NOT NULL CHECK (jsonb_typeof(page_lines) = 'array'),
  issue_labels jsonb NOT NULL CHECK (jsonb_typeof(issue_labels) = 'array'),
  submitted_at timestamptz NOT NULL,
  frozen boolean NOT NULL DEFAULT false,
  UNIQUE (test_bill_id, labeller)
);

CREATE TABLE test_set.ts_reconciliation (
  reconciliation_id text PRIMARY KEY CHECK (reconciliation_id ~ '^rec_[A-Za-z0-9_-]{22}$'),
  test_bill_id text NOT NULL UNIQUE REFERENCES test_set.ts_test_bill (test_bill_id) ON DELETE CASCADE,
  settlements jsonb NOT NULL CHECK (jsonb_typeof(settlements) = 'array'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 2000),
  reconciled_by text NOT NULL CHECK (reconciled_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  reconciled_at timestamptz NOT NULL
);

-- Once a bill is reconciled its labels cannot change (BR4.5, BR5.3). Deleting them on withdrawal
-- stays possible (BR6.1).
CREATE FUNCTION test_set.ts_label_refuse_after_reconciliation() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, test_set AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM test_set.ts_reconciliation r WHERE r.test_bill_id = NEW.test_bill_id) THEN
    RAISE EXCEPTION 'labels of a reconciled bill cannot change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ts_label_after_reconciliation
  BEFORE INSERT OR UPDATE ON test_set.ts_label
  FOR EACH ROW EXECUTE FUNCTION test_set.ts_label_refuse_after_reconciliation();

CREATE TABLE test_set.ts_deletion_event (
  event_id text PRIMARY KEY CHECK (event_id ~ '^del_[A-Za-z0-9_-]{22}$'),
  -- No foreign key: the bill it records may be gone.
  test_bill_id text CHECK (test_bill_id ~ '^tbl_[A-Za-z0-9_-]{22}$'),
  kind text NOT NULL CHECK (kind IN ('identifier-found', 'quarantine-expired', 'archive-withdrawn',
                                     'archive-expired', 'upload-abandoned', 'lost-in-restore')),
  at timestamptz NOT NULL
);

-- ---------- Grants: the Bolt 24 rows of the role matrix (security-design section 1) ----------

REVOKE ALL ON ALL TABLES IN SCHEMA test_set FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_label_refuse_after_reconciliation() FROM PUBLIC;

-- The app role (web app): read and write the test-set tables, with no schema rights. Insert-only on
-- deletion events; insert and update on upload sessions.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  test_set.ts_residency_decision,
  test_set.ts_consent,
  test_set.ts_test_bill,
  test_set.ts_answer_key,
  test_set.ts_bill_file,
  test_set.ts_label,
  test_set.ts_reconciliation
  TO hbc_ts_app;
GRANT SELECT, INSERT, UPDATE ON test_set.ts_upload_session TO hbc_ts_app;
GRANT SELECT, INSERT ON test_set.ts_deletion_event TO hbc_ts_app;

-- The job role (worker): reads of the register and files, never of labels, reconciliations or
-- page bytes; insert deletion events; abandon and later delete closed upload sessions.
GRANT SELECT ON
  test_set.ts_test_bill,
  test_set.ts_bill_file,
  test_set.ts_consent,
  test_set.ts_upload_session
  TO hbc_ts_job;
GRANT UPDATE (state, closed_at) ON test_set.ts_upload_session TO hbc_ts_job;
GRANT DELETE ON test_set.ts_upload_session TO hbc_ts_job;
GRANT INSERT ON test_set.ts_deletion_event TO hbc_ts_job;

-- The export role (worker): reads of in-set bills, their labels, reconciliations and file
-- references; insert deletion events. No delete.
GRANT SELECT ON
  test_set.ts_test_bill,
  test_set.ts_label,
  test_set.ts_reconciliation,
  test_set.ts_bill_file
  TO hbc_ts_export;
GRANT INSERT ON test_set.ts_deletion_event TO hbc_ts_export;

-- The render role (worker): the bill-file columns it needs and nothing else (its update rights on
-- the render columns come with those columns in 0003).
GRANT SELECT (test_bill_id, kind, page_number, file_format, page_count) ON test_set.ts_bill_file
  TO hbc_ts_render;
