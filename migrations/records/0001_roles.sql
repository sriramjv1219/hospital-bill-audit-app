-- 0001_roles.sql: the record store's roles and its schema (feedback-insights security-design
-- section 2; infrastructure-specification "Roles"; NFR Design R-09, R-13; Infra R-04, R-06, R-16;
-- code-generation Q9). Structure only: no record is seeded.
--
-- Roles are cluster-wide, so every statement here is safe to run again, on this database or on a
-- second database of the same server (Infra R-04). No password is set: each login's credential is
-- given by the platform's secret store, never by a migration.
--
--   hbc_rec_owner     owns every table and function; cannot sign in, is not a superuser and does
--                     not bypass row security
--   hbc_rec_writer    LOGIN; store_record and increment_insurance_total only          (4 s, 30)
--   hbc_rec_reader    LOGIN; grouped_counts only                                       (15 s, 10)
--   hbc_rec_total     LOGIN; insurance_total only                                      (4 s, 1)
--   hbc_rec_deletion  LOGIN; the deletion job's and the gauges' functions only         (4 s, 4)
--   hbc_rec_migrator  LOGIN; the migration owner's login: a member of hbc_rec_owner that reaches
--                     it only through SET ROLE, never by inheriting its rights (Q9)
--
-- This file runs as the connecting administrative login (it creates roles); the migration runner
-- then switches to hbc_rec_owner for everything else.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_rec_owner') THEN
    CREATE ROLE hbc_rec_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_rec_writer') THEN
    CREATE ROLE hbc_rec_writer LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_rec_reader') THEN
    CREATE ROLE hbc_rec_reader LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_rec_total') THEN
    CREATE ROLE hbc_rec_total LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_rec_deletion') THEN
    CREATE ROLE hbc_rec_deletion LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hbc_rec_migrator') THEN
    CREATE ROLE hbc_rec_migrator LOGIN;
  END IF;
END
$$;

-- The attributes are set every time, so a second run repairs a role that drifted.
ALTER ROLE hbc_rec_owner
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

ALTER ROLE hbc_rec_writer
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 30;
ALTER ROLE hbc_rec_writer SET statement_timeout = '4s';
ALTER ROLE hbc_rec_writer SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_rec_reader
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 10;
ALTER ROLE hbc_rec_reader SET statement_timeout = '15s';
ALTER ROLE hbc_rec_reader SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_rec_total
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 1;
ALTER ROLE hbc_rec_total SET statement_timeout = '4s';
ALTER ROLE hbc_rec_total SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_rec_deletion
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 4;
ALTER ROLE hbc_rec_deletion SET statement_timeout = '4s';
ALTER ROLE hbc_rec_deletion SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE hbc_rec_migrator
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

-- The migration owner's login reaches the owner role through SET ROLE only (Q9).
GRANT hbc_rec_owner TO hbc_rec_migrator WITH INHERIT FALSE, SET TRUE;

-- The record schema, owned by the owner role. Nobody else may create anything in this database.
CREATE SCHEMA IF NOT EXISTS record_store AUTHORIZATION hbc_rec_owner;
REVOKE ALL ON SCHEMA record_store FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
