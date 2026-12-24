-- 0001_tables_roles_grants.sql: case-processing's tables, indexes, data roles and grants
-- (entities.md; security-design section 1; performance-design sections 2 and 4; reliability-design
-- section 6; infrastructure-specification "Processing record store settings"; change note CN-CP7;
-- code-generation Step 11).
--
-- Applied by the shared runner (contracts/server/store/migrate.ts) under the cp_migrate login. The
-- first part runs as cp_migrate itself, which may create roles: it makes the two data roles. The
-- rest runs as cp_owner through SET LOCAL ROLE, so cp_owner owns every table and index. The schema
-- and cp_owner come from infra/case-processing/bootstrap.sql.
--
-- No password is set for any role: each login's credential is set by the infrastructure code from
-- the platform's secret store, or by the throwaway test set-up in its run, never by a file in the
-- repository. No column holds page content, a line, an amount, a file name or a called unit's
-- reason text (BR1.2).

-- 1. The data roles, as cp_migrate. Roles are cluster-wide, so a second database's migration finds
--    them made and only repairs their settings. A role made by a non-superuser is never a
--    superuser and never has CREATEDB, REPLICATION or BYPASSRLS: cp_migrate holds none of them, so
--    it can neither grant nor clear them, and the role tests confirm all four are off.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cp_operations') THEN
    CREATE ROLE cp_operations LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cp_job') THEN
    CREATE ROLE cp_job LOGIN;
  END IF;
END
$$;

-- cp_operations: the app process, the worker's lease check and calls through other units' jobs.
-- 24 connections: 4 a worker for up to three workers, plus 3 for each of up to 4 app processes.
ALTER ROLE cp_operations LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT 24;
ALTER ROLE cp_operations SET statement_timeout = '5s';
ALTER ROLE cp_operations SET lock_timeout = '5s';
ALTER ROLE cp_operations SET idle_in_transaction_session_timeout = '30s';

-- cp_job: the worker's executor, lease keeper, claimer, scheduler and heartbeat.
-- 18 connections: 6 a worker, up to three workers during an overlapping deploy.
ALTER ROLE cp_job LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT 18;
ALTER ROLE cp_job SET statement_timeout = '5s';
ALTER ROLE cp_job SET lock_timeout = '5s';
ALTER ROLE cp_job SET idle_in_transaction_session_timeout = '30s';

-- 2. Everything else as the owner.
SET LOCAL ROLE cp_owner;

-- One processing run for one session (entities.md ProcessingJob; plus release_marker,
-- recorded_end and requeued_at by change note, security-design section 5, R-21).
CREATE TABLE case_processing.processing_job (
  job_id text PRIMARY KEY CHECK (job_id ~ '^job_[A-Za-z0-9_-]{22}$'),
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  kind text NOT NULL CHECK (kind IN ('first', 'follow-up', 'retry')),
  state text NOT NULL CHECK (
    state IN ('held', 'queued', 'running', 'completed', 'failed', 'timed-out', 'cancelled')
  ),
  from_step text NOT NULL CHECK (from_step IN ('read', 'bill-model', 'checks')),
  only_file_ids text[] CHECK (
    only_file_ids IS NULL OR (
      cardinality(only_file_ids) BETWEEN 1 AND 20
      AND array_to_string(only_file_ids, ',') ~ '^fil_[A-Za-z0-9_-]{22}(,fil_[A-Za-z0-9_-]{22})*$'
    )
  ),
  queued_at timestamptz,
  requeued_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  steps jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) = 5),
  current_step text CHECK (current_step IN ('read', 'bill-model', 'checks', 'findings', 'report')),
  run_file_ids text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(run_file_ids) <= 20
    AND (cardinality(run_file_ids) = 0
         OR array_to_string(run_file_ids, ',') ~ '^fil_[A-Za-z0-9_-]{22}(,fil_[A-Za-z0-9_-]{22})*$')
  ),
  originals_released boolean NOT NULL DEFAULT false,
  pages_answered text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(pages_answered) <= 60
    AND (cardinality(pages_answered) = 0
         OR array_to_string(pages_answered, ',') ~ '^pag_[A-Za-z0-9_-]{22}(,pag_[A-Za-z0-9_-]{22})*$')
  ),
  failed_pages integer NOT NULL DEFAULT 0 CHECK (failed_pages BETWEEN 0 AND 60),
  has_photo_pages boolean NOT NULL DEFAULT false,
  check_run_id text CHECK (check_run_id ~ '^crn_[A-Za-z0-9_-]{22}$'),
  run_purpose text CHECK (run_purpose IN ('first-look', 'full')),
  findings_revision integer CHECK (findings_revision >= 0),
  rule_library_version text CHECK (char_length(rule_library_version) BETWEEN 1 AND 64),
  resume_count integer NOT NULL DEFAULT 0 CHECK (resume_count BETWEEN 0 AND 1),
  lease_holder text CHECK (lease_holder ~ '^[A-Za-z0-9_-]{1,64}$'),
  lease_token bigint NOT NULL DEFAULT 0 CHECK (lease_token >= 0),
  lease_expires_at timestamptz,
  stop_requested boolean NOT NULL DEFAULT false,
  failure_code text CHECK (
    failure_code IN ('STEP_FAILED', 'STEP_TIMEOUT', 'JOB_TIMEOUT', 'INTERRUPTED',
                     'RULES_UNAVAILABLE', 'INTERNAL')
  ),
  release_marker boolean NOT NULL DEFAULT false,
  recorded_end text CHECK (
    recorded_end IN ('read-done', 'timed-out', 'interrupted', 'failed:STEP_FAILED',
                     'failed:STEP_TIMEOUT', 'failed:JOB_TIMEOUT', 'failed:INTERRUPTED',
                     'failed:RULES_UNAVAILABLE', 'failed:INTERNAL')
  ),
  -- Only `read` may name files (BR2.6).
  CHECK (only_file_ids IS NULL OR from_step = 'read'),
  -- A failed job carries its code (a timed-out job may carry JOB_TIMEOUT too).
  CHECK (state <> 'failed' OR failure_code IS NOT NULL),
  -- A queued job has its place in the queue (BR2.4).
  CHECK (state <> 'queued' OR queued_at IS NOT NULL),
  -- A running job has a holder and a lease (BR2.5).
  CHECK (state <> 'running' OR (lease_holder IS NOT NULL AND lease_expires_at IS NOT NULL
                                AND started_at IS NOT NULL)),
  -- The recorded end is set only with the release marker (security-design section 5).
  CHECK (recorded_end IS NULL OR release_marker),
  -- At most one queued or running job and at most one held job per session (BR2.3, BR2.4). Checked
  -- at commit, so a job end and the held follow-up's queueing can be written in one transaction
  -- in either order (W3 step 9).
  EXCLUDE USING btree (session_id WITH =) WHERE (state IN ('queued', 'running'))
    DEFERRABLE INITIALLY DEFERRED,
  EXCLUDE USING btree (session_id WITH =) WHERE (state = 'held')
    DEFERRABLE INITIALLY DEFERRED
);
-- The claim and the queue gauge (performance-design section 2).
CREATE INDEX processing_job_queue ON case_processing.processing_job (queued_at, job_id)
  WHERE state = 'queued';
-- Progress and every session change.
CREATE INDEX processing_job_session ON case_processing.processing_job (session_id);
-- The lease check.
CREATE INDEX processing_job_lease ON case_processing.processing_job (lease_expires_at)
  WHERE state = 'running';

-- One per session with processing (entities.md SessionProcessing; plus idle_since, idle_ms and
-- created_at by change note, observability-design section 2).
CREATE TABLE case_processing.session_processing (
  session_id text PRIMARY KEY CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  rule_library_version text CHECK (char_length(rule_library_version) BETWEEN 1 AND 64),
  rules_from_fallback boolean NOT NULL DEFAULT false,
  photo_pages_seen boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  first_look_ready_at timestamptz,
  report_ready_at timestamptz,
  created_at timestamptz NOT NULL,
  idle_since timestamptz,
  idle_ms bigint NOT NULL DEFAULT 0 CHECK (idle_ms >= 0)
);

-- The rate count of the three routes: one row per session and route group (security-design
-- section 2; R-11).
CREATE TABLE case_processing.processing_rate_count (
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  route_group text NOT NULL CHECK (route_group IN ('start', 'progress')),
  window_start timestamptz NOT NULL,
  count integer NOT NULL CHECK (count >= 1),
  PRIMARY KEY (session_id, route_group)
);

-- The closed-session marker, kept 24 hours (security-design section 3; the CN-35 pattern).
CREATE TABLE case_processing.processing_closed_session (
  session_id text PRIMARY KEY CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  closed_at timestamptz NOT NULL
);

-- One row per scheduled job: the run lock (reliability-design section 6; NFR3.11).
CREATE TABLE case_processing.scheduled_job_run (
  name text PRIMARY KEY CHECK (name ~ '^[a-z][a-z0-9-]{0,63}$'),
  holder text CHECK (holder ~ '^[A-Za-z0-9_-]{1,64}$'),
  lock_token bigint NOT NULL DEFAULT 0 CHECK (lock_token >= 0),
  lock_expires_at timestamptz,
  last_started_at timestamptz,
  last_finished_at timestamptz
);

-- One row per running worker (observability-design section 3; NFR18.3).
CREATE TABLE case_processing.worker_heartbeat (
  worker_id text PRIMARY KEY CHECK (worker_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  beat_at timestamptz NOT NULL,
  release text NOT NULL CHECK (release ~ '^[A-Za-z0-9._-]{1,64}$'),
  started_at timestamptz NOT NULL,
  registered_at timestamptz
);

-- 3. Grants (security-design section 1). Nothing for PUBLIC; select on the tables each role reads;
--    updates only on the listed columns.
GRANT USAGE ON SCHEMA case_processing TO cp_operations, cp_job;

GRANT SELECT, INSERT, DELETE ON case_processing.processing_job TO cp_operations;
GRANT UPDATE (state, from_step, only_file_ids, queued_at, finished_at, stop_requested, lease_token,
              lease_holder, lease_expires_at, resume_count, steps, current_step, pages_answered,
              failed_pages, failure_code, originals_released, release_marker, recorded_end,
              requeued_at)
  ON case_processing.processing_job TO cp_operations;
GRANT SELECT, INSERT, DELETE ON case_processing.session_processing TO cp_operations;
GRANT UPDATE (revision, photo_pages_seen, idle_since, idle_ms)
  ON case_processing.session_processing TO cp_operations;
GRANT SELECT, INSERT, DELETE ON case_processing.processing_rate_count TO cp_operations;
GRANT UPDATE (window_start, count) ON case_processing.processing_rate_count TO cp_operations;
GRANT SELECT, INSERT, DELETE ON case_processing.processing_closed_session TO cp_operations;
-- The worker check and the post-deploy checks read these (R-18).
GRANT SELECT ON case_processing.worker_heartbeat, case_processing.scheduled_job_run TO cp_operations;

-- cp_job never inserts or deletes a job and never writes stop_requested (BR5.3). The held-job-only
-- columns (queued_at, requeued_at, from_step, only_file_ids) are limited to the held job by the
-- statement (WHERE state = 'held'), proved by the store tests.
GRANT SELECT ON case_processing.processing_job TO cp_job;
GRANT UPDATE (state, started_at, finished_at, steps, current_step, lease_holder, lease_token,
              lease_expires_at, run_file_ids, pages_answered, failed_pages, has_photo_pages,
              check_run_id, run_purpose, findings_revision, rule_library_version, failure_code,
              originals_released, release_marker, recorded_end, queued_at, requeued_at, from_step,
              only_file_ids)
  ON case_processing.processing_job TO cp_job;
GRANT SELECT ON case_processing.session_processing TO cp_job;
GRANT UPDATE (rule_library_version, rules_from_fallback, photo_pages_seen, revision,
              first_look_ready_at, report_ready_at, idle_since, idle_ms)
  ON case_processing.session_processing TO cp_job;
GRANT SELECT, INSERT, UPDATE ON case_processing.scheduled_job_run TO cp_job;
GRANT SELECT, INSERT, UPDATE, DELETE ON case_processing.worker_heartbeat TO cp_job;
