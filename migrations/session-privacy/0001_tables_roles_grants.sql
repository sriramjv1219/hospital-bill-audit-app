-- 0001_tables_roles_grants.sql: session-privacy's eight tables, the four sweep indexes, the two
-- runtime roles and their grants (entities.md; security-design sections 1 and 2; reliability-design
-- sections 3 and 6; infrastructure-specification corrections R-16; scalability-design section 6;
-- code-generation Step 10).
--
-- Applied by the shared runner (contracts/server/store/migrate.ts) under the
-- session_privacy_migrate login, which owns the schema (infra/session-privacy/bootstrap.sql) and so
-- owns every table here. Neither runtime role owns anything, so neither can CREATE, ALTER or DROP.
--
-- No password is set for any role: each login's credential is set by the infrastructure code from
-- the platform's secret store, or by the throwaway test set-up in its run, never by a file in the
-- repository. No column holds an IP address, a user agent, a device identifier, a name, a contact
-- detail or a proof (NFR8.1); patientDeceased has no column, it is computed on each read.

-- 1. The runtime roles. Roles are cluster-wide, so a second database's migration finds them made and
--    only repairs their settings. A role made by a non-superuser is never a superuser and never has
--    CREATEDB, REPLICATION or BYPASSRLS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_privacy_app') THEN
    CREATE ROLE session_privacy_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_privacy_worker') THEN
    CREATE ROLE session_privacy_worker LOGIN;
  END IF;
END
$$;

-- The app process: 5 connections each, for up to 4 app processes during an overlapping deploy.
ALTER ROLE session_privacy_app LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT 20;
ALTER ROLE session_privacy_app SET statement_timeout = '5s';
ALTER ROLE session_privacy_app SET lock_timeout = '2s';
ALTER ROLE session_privacy_app SET idle_in_transaction_session_timeout = '10s';

-- The worker and the operator commands: 12 connections a worker, up to three workers during an
-- overlapping deploy, and 2 for the operator shell.
ALTER ROLE session_privacy_worker LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT 38;
ALTER ROLE session_privacy_worker SET statement_timeout = '5s';
ALTER ROLE session_privacy_worker SET lock_timeout = '2s';
ALTER ROLE session_privacy_worker SET idle_in_transaction_session_timeout = '10s';

-- 2. The tables.

-- One anonymous check in one browser (entities.md Session), with its ending progress and its claim.
CREATE TABLE session_privacy.session (
  session_id text PRIMARY KEY CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE', 'ENDING')),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  idle_warning_shown_at timestamptz,
  answers_locked_at timestamptz,
  discard_requested_at timestamptz,
  is_probe boolean NOT NULL DEFAULT false,
  idle_skipped_at timestamptz,
  ending_reason text CHECK (ending_reason IN ('finished', 'idle', 'discarded')),
  job_cancelled boolean NOT NULL DEFAULT false,
  consented_record_step text NOT NULL DEFAULT 'pending' CHECK (
    consented_record_step IN ('pending', 'stored', 'dropped', 'not-needed')
  ),
  consented_record_attempts integer NOT NULL DEFAULT 0 CHECK (consented_record_attempts BETWEEN 0 AND 4),
  consented_record_attempt_at timestamptz,
  owners_confirmed text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(owners_confirmed) <= 16
    AND (cardinality(owners_confirmed) = 0
         OR array_to_string(owners_confirmed, ',') ~ '^[a-z-]{1,64}(,[a-z-]{1,64})*$')
  ),
  owners_alerted text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(owners_alerted) <= 16
    AND (cardinality(owners_alerted) = 0
         OR array_to_string(owners_alerted, ',') ~ '^[a-z-]{1,64}(,[a-z-]{1,64})*$')
  ),
  cancel_alerted boolean NOT NULL DEFAULT false,
  cancel_attempts integer NOT NULL DEFAULT 0 CHECK (cancel_attempts >= 0),
  ending_since timestamptz,
  last_attempt_at timestamptz,
  next_attempt_at timestamptz,
  ending_claim_token bigint NOT NULL DEFAULT 0 CHECK (ending_claim_token >= 0),
  ending_claim_until timestamptz,
  -- The ending progress is present exactly while the session is ENDING (entities.md).
  CHECK ((state = 'ENDING') = (ending_reason IS NOT NULL AND ending_since IS NOT NULL))
);

-- Deletion attempts per owner in this ending (entities.md OwnerAttempts).
CREATE TABLE session_privacy.owner_attempt (
  session_id text NOT NULL REFERENCES session_privacy.session (session_id) ON DELETE CASCADE,
  owner text NOT NULL CHECK (owner ~ '^[a-z-]{1,64}$'),
  attempts integer NOT NULL CHECK (attempts >= 1),
  PRIMARY KEY (session_id, owner)
);

-- What the family was shown and agreed to (entities.md ConsentRecord and BetaConsent).
CREATE TABLE session_privacy.consent_record (
  session_id text PRIMARY KEY REFERENCES session_privacy.session (session_id) ON DELETE CASCADE,
  notice_version text NOT NULL CHECK (notice_version ~ '^[A-Za-z0-9._-]{1,64}$'),
  consent_wording_version text NOT NULL CHECK (consent_wording_version ~ '^[A-Za-z0-9._-]{1,64}$'),
  processing_consent text NOT NULL CHECK (processing_consent IN ('given', 'declined')),
  notice_shown_at timestamptz NOT NULL,
  processing_decided_at timestamptz NOT NULL,
  storage_consent text NOT NULL DEFAULT 'unanswered' CHECK (
    storage_consent IN ('unanswered', 'yes', 'no')
  ),
  storage_decided_at timestamptz,
  beta_answer text CHECK (beta_answer IN ('agree', 'decline')),
  beta_consent_id text CHECK (beta_consent_id ~ '^bcn_[A-Za-z0-9_-]{22}$'),
  beta_text_version text CHECK (beta_text_version ~ '^[A-Za-z0-9._-]{1,64}$'),
  beta_decided_at timestamptz,
  -- An ID exactly when the tester agreed; a version and a time with every beta answer.
  CHECK ((beta_consent_id IS NOT NULL) = (beta_answer IS NOT DISTINCT FROM 'agree')),
  CHECK ((beta_answer IS NULL) = (beta_text_version IS NULL AND beta_decided_at IS NULL))
);

-- Whose bill this is and what was declared (entities.md PatientDeclaration).
CREATE TABLE session_privacy.patient_declaration (
  session_id text PRIMARY KEY REFERENCES session_privacy.session (session_id) ON DELETE CASCADE,
  relationship text NOT NULL CHECK (
    relationship IN (
      'self', 'spouse', 'parent', 'child', 'other-family', 'authorised-representative', 'professional'
    )
  ),
  authorised_to_share boolean NOT NULL,
  patient_is_minor boolean,
  guardian_declared boolean,
  adult_declaration text CHECK (
    adult_declaration IN ('patient-agrees', 'patient-cannot-decide', 'patient-has-passed-away')
  ),
  complete boolean NOT NULL,
  declared_at timestamptz NOT NULL,
  -- No stored declaration carries fields of two paths (BR3.2).
  CHECK (NOT (guardian_declared IS NOT NULL AND adult_declaration IS NOT NULL)),
  CHECK (relationship <> 'self' OR (
    patient_is_minor IS NULL AND guardian_declared IS NULL AND adult_declaration IS NULL
  ))
);

-- A session's counted calls per minute (R-05): the cascade removes them with the session.
CREATE TABLE session_privacy.session_rate_count (
  session_id text NOT NULL REFERENCES session_privacy.session (session_id) ON DELETE CASCADE,
  minute_start timestamptz NOT NULL,
  count integer NOT NULL CHECK (count >= 1),
  PRIMARY KEY (session_id, minute_start)
);

-- Calls and failed calls per minute, with no session ID (R-16).
CREATE TABLE session_privacy.session_call_count (
  minute_start timestamptz PRIMARY KEY,
  calls integer NOT NULL CHECK (calls >= 0),
  failed integer NOT NULL CHECK (failed >= 0 AND failed <= calls)
);

-- Non-probe starts per minute, kept 15 minutes for the start-surge alert (R-16).
CREATE TABLE session_privacy.session_start_count (
  minute_start timestamptz PRIMARY KEY,
  count integer NOT NULL CHECK (count >= 1)
);

-- When each de-duplicated alert was last raised.
CREATE TABLE session_privacy.alert_state (
  alert_name text PRIMARY KEY CHECK (alert_name ~ '^alert\.[a-z0-9.-]{1,120}$'),
  last_raised_at timestamptz NOT NULL
);

-- 3. The sweep indexes (security-design section 1): partial, so each holds only the rows it serves.
CREATE INDEX session_active_idle ON session_privacy.session
  (idle_skipped_at NULLS FIRST, last_activity_at) WHERE state = 'ACTIVE';
CREATE INDEX session_ending_order ON session_privacy.session
  (last_attempt_at NULLS FIRST, ending_since) WHERE state = 'ENDING';
CREATE INDEX session_ending_claim ON session_privacy.session
  (ending_claim_until) WHERE state = 'ENDING';
CREATE INDEX session_ending_since ON session_privacy.session
  (ending_since) WHERE state = 'ENDING';

-- 4. The grants (security-design section 2).
GRANT USAGE ON SCHEMA session_privacy TO session_privacy_app, session_privacy_worker;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  session_privacy.session,
  session_privacy.owner_attempt,
  session_privacy.consent_record,
  session_privacy.patient_declaration,
  session_privacy.session_rate_count
TO session_privacy_app, session_privacy_worker;

-- The upserts read the existing row, so they need SELECT on it (R-06).
GRANT SELECT, INSERT, UPDATE ON
  session_privacy.session_call_count,
  session_privacy.session_start_count
TO session_privacy_app, session_privacy_worker;

-- The worker reads and deletes the counter rows for the gauges and keeps the alert state.
GRANT DELETE ON session_privacy.session_call_count, session_privacy.session_start_count
TO session_privacy_worker;
GRANT SELECT, INSERT, UPDATE ON session_privacy.alert_state TO session_privacy_worker;
