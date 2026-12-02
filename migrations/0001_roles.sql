-- 0001_roles.sql: the five store roles and the schema rights (rules-access security-design
-- section 8; cicd-pipeline section 3). Structure only: no library, check or account row is seeded.
-- The roles cannot log in: the deployment gives each login credential from the platform's secret
-- store and makes it a member of exactly one role (no secret appears in a migration).
--
--   hbc_migration_owner  owns every table, trigger and function; the only role that may create them
--   hbc_app              the app's internal routes: reads and writes the library and change tables
--   hbc_worker           the worker: reads the library (pins) and, from Bolt 12, appends to the log
--   hbc_retention        owns the one retention function (from Bolt 12); no login
--   hbc_setup            the builder's commands: the narrow set-up writes; no structural right

DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    'hbc_migration_owner', 'hbc_app', 'hbc_worker', 'hbc_retention', 'hbc_setup'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', role_name);
    END IF;
  END LOOP;
END
$$;

-- Nobody but the migration owner may create anything in the schema (the app role cannot create tables).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO hbc_app, hbc_worker, hbc_retention, hbc_setup;
GRANT USAGE, CREATE ON SCHEMA public TO hbc_migration_owner;
