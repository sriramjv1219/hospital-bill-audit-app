-- bootstrap.sql: session-privacy's schema, its migration login, each owner schema with its owner
-- role and migration login, and the configuration-check login (security-design sections 1 to 4;
-- infrastructure-specification "Schema changes" and "Secrets"; change note CN-SP17; Infrastructure
-- Design R-04; code-generation Step 10).
--
-- Run once per environment by the platform administrator (or the test set-up), as an
-- administrative login, before the first migration. It makes only what a migration cannot make for
-- itself:
--
--   session_privacy                    the schema; owned by session_privacy_migrate; PUBLIC has
--                                      no right on it
--   session_privacy_migrate            LOGIN; the migration step; owns the schema and every table
--                                      in it; may create roles, because migration 0001 makes the
--                                      two runtime roles session_privacy_app and _worker
--   session_feedback_insights          the first owner schema (security-design section 3); owned by
--                                      session_feedback_insights_owner; PUBLIC has no right on it
--   session_feedback_insights_owner    owns the owner schema, its tables and remove_expired();
--                                      cannot sign in; not a superuser
--   session_feedback_insights_migrate  LOGIN; the owner's migration step; reaches the owner role
--                                      through SET ROLE only; may create roles, because the owner
--                                      migration makes session_feedback_insights_app and _worker
--                                      (R-04: it fails without CREATEROLE, and the migration test
--                                      shows it)
--   session_privacy_check              LOGIN; the configuration check (security-design section 4):
--                                      reads settings and replication views, no table rights
--
-- Connection limits are set here, not by a migration: a role that may create roles still cannot
-- change its own attributes. No password is set for any login: each credential is set by the
-- infrastructure code from the platform's secret store, or by the throwaway test set-up in its run,
-- never by a file in the repository.
--
-- Every statement is safe to run again; a second run repairs a role or a schema that drifted.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_privacy_migrate') THEN
    CREATE ROLE session_privacy_migrate LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_feedback_insights_owner') THEN
    CREATE ROLE session_feedback_insights_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_feedback_insights_migrate') THEN
    CREATE ROLE session_feedback_insights_migrate LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'session_privacy_check') THEN
    CREATE ROLE session_privacy_check LOGIN;
  END IF;
END
$$;

ALTER ROLE session_privacy_migrate
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB CREATEROLE NOREPLICATION CONNECTION LIMIT 2;
ALTER ROLE session_privacy_migrate SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE session_feedback_insights_owner
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE session_feedback_insights_migrate
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB CREATEROLE NOREPLICATION CONNECTION LIMIT 2;
ALTER ROLE session_feedback_insights_migrate SET idle_in_transaction_session_timeout = '30s';
-- The owner's migration step reaches the owner role through SET ROLE only.
GRANT session_feedback_insights_owner TO session_feedback_insights_migrate
  WITH INHERIT FALSE, SET TRUE;

ALTER ROLE session_privacy_check
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 2;
ALTER ROLE session_privacy_check SET statement_timeout = '5s';
GRANT pg_read_all_settings, pg_monitor TO session_privacy_check;

CREATE SCHEMA IF NOT EXISTS session_privacy AUTHORIZATION session_privacy_migrate;
ALTER SCHEMA session_privacy OWNER TO session_privacy_migrate;
REVOKE ALL ON SCHEMA session_privacy FROM PUBLIC;

CREATE SCHEMA IF NOT EXISTS session_feedback_insights AUTHORIZATION session_feedback_insights_owner;
ALTER SCHEMA session_feedback_insights OWNER TO session_feedback_insights_owner;
REVOKE ALL ON SCHEMA session_feedback_insights FROM PUBLIC;

-- Nobody may create anything in the public schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
