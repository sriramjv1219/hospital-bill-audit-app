-- 0003_withdrawal_sink_exports.sql: withdrawal records, queued file deletions, the beta hand-over
-- key, export archives with their stored selection, and the render columns of bill files
-- (test-set-quality entities.md; security-design sections 1, 5, 6, 7 and 14; code-generation
-- Steps 27 and 28). Runs as hbc_ts_owner. Structure only: no row is seeded.
--
-- Grants follow the Bolt 25 rows of the security-design role matrix; every right not granted is
-- refused. Value-level limits a column grant cannot express are triggers: which archive states each
-- role may set, the bills and consents the job role may delete, and deletion events that no role,
-- the owner included, may change or delete.

-- ---------- Bill files: the render job's columns (security-design sections 5 and 14) ----------

ALTER TABLE test_set.ts_bill_file
  ADD COLUMN pages_rendered integer NOT NULL DEFAULT 0 CHECK (pages_rendered BETWEEN 0 AND 60),
  ADD COLUMN render_claimed_at timestamptz,
  ADD COLUMN render_attempts integer NOT NULL DEFAULT 0 CHECK (render_attempts BETWEEN 0 AND 1000);
-- A redacted page's picture is made at upload completion, so it counts as rendered.
UPDATE test_set.ts_bill_file SET pages_rendered = page_count WHERE kind = 'redacted';
ALTER TABLE test_set.ts_bill_file
  ADD CONSTRAINT ts_bill_file_rendered_within CHECK (pages_rendered <= page_count);
-- The render claim: PDF originals not fully rendered, oldest first.
CREATE INDEX ts_bill_file_render_claim ON test_set.ts_bill_file (stored_at)
  WHERE kind = 'quarantined-original' AND file_format = 'pdf' AND pages_rendered < page_count;
-- The quarantine sweep: originals by delete-by time.
CREATE INDEX ts_bill_file_delete_by ON test_set.ts_bill_file (delete_by)
  WHERE kind = 'quarantined-original';

-- ---------- Beta consents: no staff member collects them (BR3.3) ----------

-- A beta consent arrives through the sink with no staff caller, so it has no collector; a written
-- consent always has one.
ALTER TABLE test_set.ts_consent ALTER COLUMN collected_by DROP NOT NULL;
ALTER TABLE test_set.ts_consent
  ADD CONSTRAINT ts_consent_collector CHECK ((consent_kind = 'beta') = (collected_by IS NULL));

-- ---------- Withdrawal records (entities.md WithdrawalRecord; BR6.1 to BR6.4) ----------

CREATE TABLE test_set.ts_withdrawal (
  withdrawal_id text PRIMARY KEY CHECK (withdrawal_id ~ '^wdr_[A-Za-z0-9_-]{22}$'),
  -- No foreign key: a withdrawal record outlives everything but the bill's kept attributes.
  test_bill_id text NOT NULL UNIQUE CHECK (test_bill_id ~ '^tbl_[A-Za-z0-9_-]{22}$'),
  requested_by text NOT NULL CHECK (requested_by IN ('contributor', 'staff')),
  processed_by text NOT NULL CHECK (processed_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  withdrawn_at timestamptz NOT NULL,
  content_deleted_at timestamptz NOT NULL,
  caches_cleared_at timestamptz,
  backup_expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  -- The last backup that may hold the bill expires 30 days (720 hours, whatever the time zone)
  -- after the request (BR6.3).
  CHECK (backup_expires_at = withdrawn_at + interval '720 hours'),
  CHECK (completed_at IS NULL OR caches_cleared_at IS NOT NULL)
);
CREATE INDEX ts_withdrawal_open ON test_set.ts_withdrawal (withdrawn_at) WHERE completed_at IS NULL;

-- ---------- Queued file deletions (security-design section 7; NFR3.6) ----------

CREATE TABLE test_set.ts_file_deletion_pending (
  key text PRIMARY KEY CHECK (char_length(key) BETWEEN 1 AND 200 AND key ~ '^(bills|quarantine|uploads|exports)/'),
  withdrawal_id text REFERENCES test_set.ts_withdrawal (withdrawal_id),
  test_bill_id text CHECK (test_bill_id ~ '^tbl_[A-Za-z0-9_-]{22}$'),
  queued_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 100000)
);
CREATE INDEX ts_file_deletion_pending_withdrawal ON test_set.ts_file_deletion_pending (withdrawal_id);

-- ---------- The beta sink's retry key (reliability-design section 6; NFR3.10) ----------

CREATE TABLE test_set.ts_beta_handover_key (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  -- No foreign key: the bill may be deleted inside the window (identifier found, withdrawal).
  test_bill_id text NOT NULL CHECK (test_bill_id ~ '^tbl_[A-Za-z0-9_-]{22}$'),
  accepted_at timestamptz NOT NULL
);
CREATE INDEX ts_beta_handover_key_age ON test_set.ts_beta_handover_key (accepted_at);

-- ---------- Export archives and their stored selection (security-design sections 6 and 14) ----------

CREATE TABLE test_set.ts_export_archive (
  export_id text PRIMARY KEY CHECK (export_id ~ '^exp_[A-Za-z0-9_-]{22}$'),
  state text NOT NULL CHECK (state IN ('building', 'ready', 'withdrawn', 'downloaded', 'expired',
                                       'deleted', 'failed')),
  created_by text NOT NULL CHECK (created_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  created_at timestamptz NOT NULL,
  generation integer NOT NULL DEFAULT 0 CHECK (generation BETWEEN 0 AND 1000000),
  claimed_at timestamptz,
  last_progress_at timestamptz,
  ready_generation integer CHECK (ready_generation BETWEEN 1 AND 1000000),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 1000000),
  parts_served text NOT NULL DEFAULT '' CHECK (parts_served ~ '^([0-9a-f]{2}){0,64}$'),
  part_count integer CHECK (part_count BETWEEN 1 AND 512),
  size_bytes bigint CHECK (size_bytes BETWEEN 1 AND 2147483648),
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  built_at timestamptz,
  expires_at timestamptz,
  closed_at timestamptz,
  -- A ready archive names the generation that is downloadable and when it expires.
  CHECK (state <> 'ready' OR (ready_generation IS NOT NULL AND expires_at IS NOT NULL
                              AND part_count IS NOT NULL AND sha256 IS NOT NULL)),
  CHECK (ready_generation IS NULL OR ready_generation <= generation),
  -- Closed states carry their closing time; open ones do not.
  CHECK ((state IN ('withdrawn', 'downloaded', 'expired', 'deleted', 'failed')) = (closed_at IS NOT NULL))
);
CREATE INDEX ts_export_archive_building ON test_set.ts_export_archive (created_at)
  WHERE state = 'building';
CREATE INDEX ts_export_archive_ready ON test_set.ts_export_archive (expires_at) WHERE state = 'ready';
CREATE INDEX ts_export_archive_closed ON test_set.ts_export_archive (closed_at)
  WHERE closed_at IS NOT NULL;

CREATE TABLE test_set.ts_export_archive_bill (
  export_id text NOT NULL REFERENCES test_set.ts_export_archive (export_id) ON DELETE CASCADE,
  test_bill_id text NOT NULL REFERENCES test_set.ts_test_bill (test_bill_id) ON DELETE CASCADE,
  PRIMARY KEY (export_id, test_bill_id)
);
-- A withdrawal finds every archive that names its bill.
CREATE INDEX ts_export_archive_bill_bill ON test_set.ts_export_archive_bill (test_bill_id, export_id);

-- ---------- Value-level limits (security-design sections 1 and 6) ----------

-- Which archive states each role may set. The web app withdraws, completes a download and deletes;
-- the export builder finishes a build; the job role expires and deletes. Nobody else changes it.
CREATE FUNCTION test_set.ts_export_archive_state_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, test_set AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF current_user = 'hbc_ts_app' AND NEW.state NOT IN ('withdrawn', 'downloaded', 'deleted') THEN
      RAISE EXCEPTION 'the web app may not set this archive state' USING ERRCODE = '23514';
    END IF;
    IF current_user = 'hbc_ts_export' AND NOT (OLD.state = 'building'
        AND NEW.state IN ('ready', 'failed', 'withdrawn')) THEN
      RAISE EXCEPTION 'the export role may only finish a build' USING ERRCODE = '23514';
    END IF;
    IF current_user = 'hbc_ts_job' AND NEW.state NOT IN ('expired', 'deleted') THEN
      RAISE EXCEPTION 'the job role may only expire or delete an archive' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ts_export_archive_state
  BEFORE UPDATE ON test_set.ts_export_archive
  FOR EACH ROW EXECUTE FUNCTION test_set.ts_export_archive_state_guard();

-- The job role deletes only a beta bill still awaiting redaction (the quarantine sweep, BR2.6) and
-- only a beta consent (it goes with its one bill). One function per table, since a row field is
-- resolved even inside a condition that cannot hold.
CREATE FUNCTION test_set.ts_job_bill_delete_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, test_set AS $$
BEGIN
  IF current_user = 'hbc_ts_job' AND NOT (OLD.source = 'beta' AND OLD.state = 'awaiting-redaction') THEN
    RAISE EXCEPTION 'the job role deletes only expired quarantine bills' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER ts_test_bill_job_delete
  BEFORE DELETE ON test_set.ts_test_bill
  FOR EACH ROW EXECUTE FUNCTION test_set.ts_job_bill_delete_guard();

CREATE FUNCTION test_set.ts_job_consent_delete_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, test_set AS $$
BEGIN
  IF current_user = 'hbc_ts_job' AND OLD.consent_kind <> 'beta' THEN
    RAISE EXCEPTION 'the job role deletes only beta consents' USING ERRCODE = '42501';
  END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER ts_consent_job_delete
  BEFORE DELETE ON test_set.ts_consent
  FOR EACH ROW EXECUTE FUNCTION test_set.ts_job_consent_delete_guard();

-- Deletion events are never changed or deleted, by any role (BR2.3, BR11.6).
CREATE FUNCTION test_set.ts_deletion_event_insert_only() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, test_set AS $$
BEGIN
  RAISE EXCEPTION 'deletion events are never changed or deleted' USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER ts_deletion_event_insert_only
  BEFORE UPDATE OR DELETE ON test_set.ts_deletion_event
  FOR EACH ROW EXECUTE FUNCTION test_set.ts_deletion_event_insert_only();

REVOKE ALL ON FUNCTION test_set.ts_export_archive_state_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_job_bill_delete_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_job_consent_delete_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION test_set.ts_deletion_event_insert_only() FROM PUBLIC;

-- ---------- Grants: the Bolt 25 rows of the role matrix (security-design section 1) ----------

REVOKE ALL ON test_set.ts_withdrawal, test_set.ts_file_deletion_pending,
  test_set.ts_beta_handover_key, test_set.ts_export_archive, test_set.ts_export_archive_bill
  FROM PUBLIC;

-- The app role (web app): insert-only withdrawal records and queued deletions; the beta key;
-- archives inserted with their selection, and only the state, closing time and served parts
-- updated afterwards. (Its table-wide rights on ts_bill_file cover the new columns.)
GRANT SELECT, INSERT ON test_set.ts_withdrawal TO hbc_ts_app;
GRANT SELECT, INSERT ON test_set.ts_file_deletion_pending TO hbc_ts_app;
GRANT SELECT, INSERT, UPDATE ON test_set.ts_beta_handover_key TO hbc_ts_app;
GRANT SELECT, INSERT ON test_set.ts_export_archive TO hbc_ts_app;
GRANT UPDATE (state, closed_at, parts_served) ON test_set.ts_export_archive TO hbc_ts_app;
GRANT SELECT, INSERT ON test_set.ts_export_archive_bill TO hbc_ts_app;

-- The job role (worker): reads for the sweeps; completes withdrawals; works through and removes
-- queued deletions; expires, then deletes, closed archives; deletes old beta keys; deletes expired
-- quarantine bills and their beta consents (limited by the trigger above). No read of labels.
GRANT SELECT ON test_set.ts_withdrawal, test_set.ts_file_deletion_pending,
  test_set.ts_export_archive, test_set.ts_export_archive_bill, test_set.ts_beta_handover_key
  TO hbc_ts_job;
GRANT UPDATE (caches_cleared_at, completed_at) ON test_set.ts_withdrawal TO hbc_ts_job;
GRANT INSERT, DELETE ON test_set.ts_file_deletion_pending TO hbc_ts_job;
GRANT UPDATE (attempts) ON test_set.ts_file_deletion_pending TO hbc_ts_job;
GRANT UPDATE (state, closed_at) ON test_set.ts_export_archive TO hbc_ts_job;
GRANT DELETE ON test_set.ts_export_archive TO hbc_ts_job;
GRANT DELETE ON test_set.ts_beta_handover_key TO hbc_ts_job;
GRANT DELETE ON test_set.ts_test_bill, test_set.ts_consent TO hbc_ts_job;

-- The export role (worker): the stored selection and the archive's claim and build fields, by the
-- generation-checked updates of security-design section 6 (Group 3). No delete.
GRANT SELECT ON test_set.ts_export_archive, test_set.ts_export_archive_bill TO hbc_ts_export;
GRANT UPDATE (generation, claimed_at, last_progress_at, attempts, state, ready_generation,
  size_bytes, part_count, sha256, built_at, expires_at, closed_at)
  ON test_set.ts_export_archive TO hbc_ts_export;

-- The render role (worker): the bill-file columns its claim reads, and the render columns only.
GRANT SELECT (pages_rendered, render_claimed_at, render_attempts, stored_at)
  ON test_set.ts_bill_file TO hbc_ts_render;
GRANT UPDATE (pages_rendered, render_claimed_at, render_attempts)
  ON test_set.ts_bill_file TO hbc_ts_render;
