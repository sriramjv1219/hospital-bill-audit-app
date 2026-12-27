-- 0001_owner_schema.sql: the session_feedback_insights owner schema's logins, tables and remove_expired()
-- (session-privacy security-design section 3; change note CN-SP17; Infrastructure Design R-04).
--
-- Generated from contracts/server/store/ownerSchemaTemplate.ts; do not edit by hand: a test checks
-- this file matches the template. Applied by the shared runner under the session_feedback_insights_migrate login,
-- after migrations/session-privacy/ (which makes session_privacy_worker). The first part runs as
-- session_feedback_insights_migrate itself, which may create roles; the rest runs as session_feedback_insights_owner.
--
-- No password is set for any login: each credential comes from the platform's secret store, or from
-- the throwaway test set-up in its run, never from a file in the repository.

-- 1. The runtime logins, as session_feedback_insights_migrate. Roles are cluster-wide, so a second database's
--    migration finds them made and only repairs their settings.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_feedback_insights_app') THEN
    CREATE ROLE session_feedback_insights_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_feedback_insights_worker') THEN
    CREATE ROLE session_feedback_insights_worker LOGIN;
  END IF;
END
$$;

ALTER ROLE session_feedback_insights_app LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT 8;
ALTER ROLE session_feedback_insights_app SET statement_timeout = '5s';
ALTER ROLE session_feedback_insights_app SET lock_timeout = '2s';
ALTER ROLE session_feedback_insights_app SET idle_in_transaction_session_timeout = '10s';

ALTER ROLE session_feedback_insights_worker LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT 17;
ALTER ROLE session_feedback_insights_worker SET statement_timeout = '5s';
ALTER ROLE session_feedback_insights_worker SET lock_timeout = '2s';
ALTER ROLE session_feedback_insights_worker SET idle_in_transaction_session_timeout = '10s';

-- 2. Everything else as the owner.
SET LOCAL ROLE session_feedback_insights_owner;

-- The owner's closed-session markers (contracts BR5.9; CN-35).
CREATE TABLE session_feedback_insights.closed_session (
  session_id text PRIMARY KEY CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  closed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Every guarded value of the owner, in insertion order (seq).
CREATE TABLE session_feedback_insights.guarded_row (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity text NOT NULL CHECK (entity ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  value jsonb NOT NULL,
  expires_at timestamptz,
  UNIQUE (entity, session_id, key)
);
CREATE INDEX guarded_row_session ON session_feedback_insights.guarded_row (session_id, entity, seq);
CREATE INDEX guarded_row_expiry ON session_feedback_insights.guarded_row (expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX closed_session_expiry ON session_feedback_insights.closed_session (expires_at);

-- Removes expired markers and rows by the server's own clock, at most 1000 a call,
-- and answers only how many (R-03). No argument, so no caller can choose the time.
CREATE FUNCTION session_feedback_insights.remove_expired() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, session_feedback_insights, pg_temp
AS $$
  WITH m AS (
    DELETE FROM session_feedback_insights.closed_session WHERE ctid IN (
      SELECT ctid FROM session_feedback_insights.closed_session WHERE expires_at < now() LIMIT 500)
    RETURNING 1),
  r AS (
    DELETE FROM session_feedback_insights.guarded_row WHERE ctid IN (
      SELECT ctid FROM session_feedback_insights.guarded_row WHERE expires_at < now() LIMIT 500)
    RETURNING 1)
  SELECT ((SELECT count(*) FROM m) + (SELECT count(*) FROM r))::integer
$$;

-- 3. The grants.
REVOKE ALL ON session_feedback_insights.closed_session, session_feedback_insights.guarded_row FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION session_feedback_insights.remove_expired() FROM PUBLIC;
GRANT USAGE ON SCHEMA session_feedback_insights TO session_feedback_insights_app, session_feedback_insights_worker, session_privacy_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON session_feedback_insights.closed_session, session_feedback_insights.guarded_row
TO session_feedback_insights_app, session_feedback_insights_worker;
GRANT EXECUTE ON FUNCTION session_feedback_insights.remove_expired() TO session_privacy_worker;
