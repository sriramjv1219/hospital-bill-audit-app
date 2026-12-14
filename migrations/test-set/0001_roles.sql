-- 0001_roles.sql: the test-set store's roles and its schema (test-set-quality security-design
-- section 1; infrastructure-specification "Test-set database settings"; code-generation Step 7, Q5 A;
-- Infra R-13). Structure only: no row is seeded.
--
-- Roles are cluster-wide, so every statement here is safe to run again, on this database or on a
-- second database of the same server. No password is set: each login's credential is given by the
-- platform's secret store, never by a migration.
--
--   hbc_ts_owner     owns every table, index, trigger and function; cannot sign in, is not a
--                    superuser and does not bypass row security
--   hbc_ts_app       LOGIN; the web app                           (5 s statement, 5 s lock, 25)
--   hbc_ts_job       LOGIN; the hourly jobs                       (5 s statement, 5 s lock, 4)
--   hbc_ts_export    LOGIN; the export builder                    (15 s statement, 10 s lock, 2)
--   hbc_ts_render    LOGIN; the render job                        (5 s statement, 5 s lock, 2)
--   hbc_ts_migrator  LOGIN; the migration owner's login: a member of hbc_ts_owner that reaches it
--                    only through SET ROLE, never by inheriting its rights                     (2)
--
-- Every role ends an idle transaction after 30 s. This file runs as the connecting administrative
-- login (it creates roles); the migration runner then switches to hbc_ts_owner for everything else.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_ts_owner') THEN
    CREATE ROLE hbc_ts_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_ts_app') THEN
    CREATE ROLE hbc_ts_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_ts_job') THEN
    CREATE ROLE hbc_ts_job LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_ts_export') THEN
    CREATE ROLE hbc_ts_export LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_ts_render') THEN
    CREATE ROLE hbc_ts_render LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_ts_migrator') THEN
    CREATE ROLE hbc_ts_migrator LOGIN;
  END IF;
END
$$;

-- The attributes are set every time, so a second run repairs a role that drifted.
ALTER ROLE hbc_ts_owner
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

ALTER ROLE hbc_ts_app
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 25;
ALTER ROLE hbc_ts_app SET statement_timeout = '5s';
ALTER ROLE hbc_ts_app SET lock_timeout = '5s';
ALTER ROLE hbc_ts_app SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_ts_job
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 4;
ALTER ROLE hbc_ts_job SET statement_timeout = '5s';
ALTER ROLE hbc_ts_job SET lock_timeout = '5s';
ALTER ROLE hbc_ts_job SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_ts_export
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE hbc_ts_export SET statement_timeout = '15s';
ALTER ROLE hbc_ts_export SET lock_timeout = '10s';
ALTER ROLE hbc_ts_export SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_ts_render
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 2;
ALTER ROLE hbc_ts_render SET statement_timeout = '5s';
ALTER ROLE hbc_ts_render SET lock_timeout = '5s';
ALTER ROLE hbc_ts_render SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_ts_migrator
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 2;
ALTER ROLE hbc_ts_migrator SET idle_in_transaction_session_timeout = '30s';

-- The migration owner's login reaches the owner role through SET ROLE only.
GRANT hbc_ts_owner TO hbc_ts_migrator WITH INHERIT FALSE, SET TRUE;

-- The test-set schema, owned by the owner role. Nobody else may create anything in this database.
CREATE SCHEMA IF NOT EXISTS test_set AUTHORIZATION hbc_ts_owner;
REVOKE ALL ON SCHEMA test_set FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA test_set TO hbc_ts_app, hbc_ts_job, hbc_ts_export, hbc_ts_render;
