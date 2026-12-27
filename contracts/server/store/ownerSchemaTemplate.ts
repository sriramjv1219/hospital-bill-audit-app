import "server-only";
import type { MigrationPlan } from "@/contracts/server/store/migrate";

/*
 * The owner-schema migration template (session-privacy security-design section 3; change note
 * CN-SP17; Infrastructure Design R-04, R-17; code-generation Step 12). Each owner unit that keeps
 * guarded session rows on the session server has its own schema there, made from this template by
 * that owner's own migration login. The schema, its owner role and the migration login come from
 * `infra/session-privacy/bootstrap.sql`; this file makes:
 *
 * - the two runtime logins `<schema>_app` and `<schema>_worker` (no password, R-04: each credential
 *   comes from the secret store), with the 5 s, 2 s and 10 s limits and connection limits of 8 and 17;
 * - `closed_session` and `guarded_row`, owned by `<schema>_owner`;
 * - `remove_expired()`: no argument, `SECURITY DEFINER`, a fixed `search_path`, at most 1,000 rows a
 *   call (500 markers and 500 rows), answering only the count; `EXECUTE` revoked from PUBLIC and
 *   granted to `session_privacy_worker` only, with `USAGE` on the schema for it and nothing else.
 *
 * The SQL is committed (first `migrations/session-feedback-insights/0001_owner_schema.sql`); a test
 * checks the committed file matches this template exactly.
 */

/** A schema name the template accepts: `session_` plus lower-case letters and underscores. */
const SCHEMA = /^session_[a-z][a-z_]{1,40}$/;

/** The roles of one owner schema. */
export interface OwnerSchemaRoles {
  readonly owner: string;
  readonly migrate: string;
  readonly app: string;
  readonly worker: string;
}

/** The connection limits of an owner's runtime logins (scalability-design section 6). */
export const OWNER_CONNECTION_LIMITS = Object.freeze({ app: 8, worker: 17 } as const);

/** The most rows `remove_expired()` removes in one call, markers and rows together. */
export const REMOVE_EXPIRED_MAX = 1_000;

/** Refuses anything but a plain owner schema name, so the name can be written into SQL. */
export function checkOwnerSchema(schema: string): string {
  if (!SCHEMA.test(schema)) throw new Error("an owner schema is session_ plus lower-case letters");
  return schema;
}

/** The role names of `schema`. */
export function ownerSchemaRoles(schema: string): OwnerSchemaRoles {
  const s = checkOwnerSchema(schema);
  return { owner: `${s}_owner`, migrate: `${s}_migrate`, app: `${s}_app`, worker: `${s}_worker` };
}

/** How an owner's migrations are applied by the shared runner. */
export function ownerMigrationPlan(schema: string, label: string): MigrationPlan {
  const roles = ownerSchemaRoles(schema);
  return {
    label,
    table: `${schema}.owner_schema_migrations`,
    ownerRole: roles.owner,
    firstFile: "0001_owner_schema.sql",
    firstFileAsLogin: true,
    readAsOwner: true,
  };
}

/** The first migration of an owner schema. */
export function ownerSchemaMigrationSql(schema: string): string {
  const s = checkOwnerSchema(schema);
  const r = ownerSchemaRoles(s);
  const half = REMOVE_EXPIRED_MAX / 2;
  return `-- 0001_owner_schema.sql: the ${s} owner schema's logins, tables and remove_expired()
-- (session-privacy security-design section 3; change note CN-SP17; Infrastructure Design R-04).
--
-- Generated from contracts/server/store/ownerSchemaTemplate.ts; do not edit by hand: a test checks
-- this file matches the template. Applied by the shared runner under the ${r.migrate} login,
-- after migrations/session-privacy/ (which makes session_privacy_worker). The first part runs as
-- ${r.migrate} itself, which may create roles; the rest runs as ${r.owner}.
--
-- No password is set for any login: each credential comes from the platform's secret store, or from
-- the throwaway test set-up in its run, never from a file in the repository.

-- 1. The runtime logins, as ${r.migrate}. Roles are cluster-wide, so a second database's
--    migration finds them made and only repairs their settings.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r.app}') THEN
    CREATE ROLE ${r.app} LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r.worker}') THEN
    CREATE ROLE ${r.worker} LOGIN;
  END IF;
END
$$;

ALTER ROLE ${r.app} LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT ${OWNER_CONNECTION_LIMITS.app};
ALTER ROLE ${r.app} SET statement_timeout = '5s';
ALTER ROLE ${r.app} SET lock_timeout = '2s';
ALTER ROLE ${r.app} SET idle_in_transaction_session_timeout = '10s';

ALTER ROLE ${r.worker} LOGIN NOCREATEROLE NOINHERIT CONNECTION LIMIT ${OWNER_CONNECTION_LIMITS.worker};
ALTER ROLE ${r.worker} SET statement_timeout = '5s';
ALTER ROLE ${r.worker} SET lock_timeout = '2s';
ALTER ROLE ${r.worker} SET idle_in_transaction_session_timeout = '10s';

-- 2. Everything else as the owner.
SET LOCAL ROLE ${r.owner};

-- The owner's closed-session markers (contracts BR5.9; CN-35).
CREATE TABLE ${s}.closed_session (
  session_id text PRIMARY KEY CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  closed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Every guarded value of the owner, in insertion order (seq).
CREATE TABLE ${s}.guarded_row (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity text NOT NULL CHECK (entity ~ '^[A-Za-z][A-Za-z0-9]{0,63}$'),
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  value jsonb NOT NULL,
  expires_at timestamptz,
  UNIQUE (entity, session_id, key)
);
CREATE INDEX guarded_row_session ON ${s}.guarded_row (session_id, entity, seq);
CREATE INDEX guarded_row_expiry ON ${s}.guarded_row (expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX closed_session_expiry ON ${s}.closed_session (expires_at);

-- Removes expired markers and rows by the server's own clock, at most ${REMOVE_EXPIRED_MAX} a call,
-- and answers only how many (R-03). No argument, so no caller can choose the time.
CREATE FUNCTION ${s}.remove_expired() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, ${s}, pg_temp
AS $$
  WITH m AS (
    DELETE FROM ${s}.closed_session WHERE ctid IN (
      SELECT ctid FROM ${s}.closed_session WHERE expires_at < now() LIMIT ${half})
    RETURNING 1),
  r AS (
    DELETE FROM ${s}.guarded_row WHERE ctid IN (
      SELECT ctid FROM ${s}.guarded_row WHERE expires_at < now() LIMIT ${half})
    RETURNING 1)
  SELECT ((SELECT count(*) FROM m) + (SELECT count(*) FROM r))::integer
$$;

-- 3. The grants.
REVOKE ALL ON ${s}.closed_session, ${s}.guarded_row FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION ${s}.remove_expired() FROM PUBLIC;
GRANT USAGE ON SCHEMA ${s} TO ${r.app}, ${r.worker}, session_privacy_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ${s}.closed_session, ${s}.guarded_row
TO ${r.app}, ${r.worker};
GRANT EXECUTE ON FUNCTION ${s}.remove_expired() TO session_privacy_worker;
`;
}
