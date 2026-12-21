-- roles.sql: document-intake's database roles (infrastructure-specification "Roles", "Per-role
-- statement timeout", "Per-role lock timeout", "Idle-in-transaction timeout", "Per-role connection
-- limit"; security-design section 1; infra R-05; code-generation Step 7).
--
-- Run once per environment by the platform administrator (or the test set-up), as an
-- administrative login, before the first migration. Roles are made here and never by a migration
-- (R-05). No password is set: each login's credential is given by the platform's secret store, or
-- by the throwaway test set-up, never by a file in the repository.
--
--   di_owner    owns every table, index and function; cannot sign in; not a superuser
--   di_web      LOGIN; the web app       (5 s statement, 5 s lock, 30 s idle in transaction, 26)
--   di_worker   LOGIN; the worker        (5 s statement, 5 s lock, 30 s idle in transaction, 6)
--   di_migrate  LOGIN; the migration step: a member of di_owner reached only through SET ROLE,
--               never by inheriting its rights (no statement timeout, 30 s idle, 2)
--
-- Every statement is safe to run again; a second run repairs a role that drifted.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'di_owner') THEN
    CREATE ROLE di_owner NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'di_web') THEN
    CREATE ROLE di_web LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'di_worker') THEN
    CREATE ROLE di_worker LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'di_migrate') THEN
    CREATE ROLE di_migrate LOGIN;
  END IF;
END
$$;

ALTER ROLE di_owner
  NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

ALTER ROLE di_web
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 26;
ALTER ROLE di_web SET statement_timeout = '5s';
ALTER ROLE di_web SET lock_timeout = '5s';
ALTER ROLE di_web SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE di_worker
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 6;
ALTER ROLE di_worker SET statement_timeout = '5s';
ALTER ROLE di_worker SET lock_timeout = '5s';
ALTER ROLE di_worker SET idle_in_transaction_session_timeout = '30s';

ALTER ROLE di_migrate
  LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 2;
ALTER ROLE di_migrate SET idle_in_transaction_session_timeout = '30s';

-- The migration step reaches the owner role through SET ROLE only.
GRANT di_owner TO di_migrate WITH INHERIT FALSE, SET TRUE;

-- The owner may create the intake schema in this database (migration 0001); nobody may create
-- anything in the public schema.
DO $$
BEGIN
  EXECUTE format('GRANT CREATE ON DATABASE %I TO di_owner', current_database());
END
$$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
