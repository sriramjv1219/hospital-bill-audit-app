-- bootstrap.sql: case-processing's schema and its two structural roles (security-design section 1;
-- infrastructure-specification "Processing record store settings" and "Roles"; change note
-- CN-CP7; code-generation Step 11).
--
-- Run once per environment by the platform administrator (or the test set-up), as an
-- administrative login, before the first migration. It makes only what a migration cannot make for
-- itself:
--
--   case_processing  the schema; owned by cp_owner; PUBLIC has no right on it
--   cp_owner         owns every table, index and function; cannot sign in; not a superuser
--   cp_migrate       LOGIN; the migration step: a member of cp_owner reached only through SET ROLE,
--                    never by inheriting its rights; may create roles, because migration 0001
--                    makes the two data roles cp_operations and cp_job (CN-CP7); no statement
--                    timeout, 30 s idle in transaction, connection limit 2
--
-- cp_migrate's connection limit is set here, not by migration 0001: a role that may create roles
-- still cannot change its own attributes, so only the administrative login can set it.
-- No password is set: cp_migrate's credential is given by the platform's secret store, or by the
-- throwaway test set-up, never by a file in the repository.
--
-- Every statement is safe to run again; a second run repairs a role or a schema that drifted.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cp_owner') THEN
    CREATE ROLE cp_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cp_migrate') THEN
    CREATE ROLE cp_migrate LOGIN;
  END IF;
END
$$;

ALTER ROLE cp_owner
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

ALTER ROLE cp_migrate
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB CREATEROLE NOREPLICATION CONNECTION LIMIT 2;
ALTER ROLE cp_migrate SET idle_in_transaction_session_timeout = '30s';

-- The migration step reaches the owner role through SET ROLE only.
GRANT cp_owner TO cp_migrate WITH INHERIT FALSE, SET TRUE;

CREATE SCHEMA IF NOT EXISTS case_processing AUTHORIZATION cp_owner;
ALTER SCHEMA case_processing OWNER TO cp_owner;
REVOKE ALL ON SCHEMA case_processing FROM PUBLIC;

-- Nobody may create anything in the public schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
