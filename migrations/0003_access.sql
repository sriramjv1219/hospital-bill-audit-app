-- 0003_access.sql: internal access (rules-access entities.md Part 2; BR9, BR11; security-design
-- sections 2, 5, 6 and 8). Staff accounts, staff sessions, the append-only access log and its outbox,
-- single-use login states and the rate-limit counters, plus the one retention function, owned by the
-- retention role (which cannot log in). Structure only: no account, session or log row is seeded.
--
-- The retention function must be owned by hbc_retention. The deployment credential that runs the
-- migrations made the roles in 0001, so it may lend the migration owner that role and the role a
-- create right for the length of this file; both are taken back at the end.

GRANT CREATE ON SCHEMA public TO hbc_retention;
GRANT hbc_retention TO hbc_migration_owner;

SET LOCAL ROLE hbc_migration_owner;

-- ---------------------------------------------------------------------------------------------
-- Staff accounts (BR9.3 to BR9.7): deactivated, never deleted; bound to issuer and subject together.

CREATE FUNCTION staff_roles_valid(roles text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT cardinality(roles) BETWEEN 1 AND 3
     AND roles <@ ARRAY['ops', 'domain-admin', 'support']::text[]
     AND cardinality(roles) = (SELECT count(DISTINCT r) FROM unnest(roles) AS r)
$$;

CREATE TABLE staff_accounts (
  staff_id       text PRIMARY KEY CHECK (staff_id ~ '^stf_[A-Za-z0-9_-]{22}$'),
  display_name   text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 100),
  roles          text[] NOT NULL CHECK (staff_roles_valid(roles)),
  issuer         text NOT NULL CHECK (char_length(issuer) BETWEEN 1 AND 256),
  subject        text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 256),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL,
  created_by     text CHECK (created_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  deactivated_at timestamptz,
  CONSTRAINT staff_accounts_identity UNIQUE (issuer, subject),
  CHECK (active = (deactivated_at IS NULL))
);

CREATE FUNCTION staff_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'a staff account is never deleted (BR9.6)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.staff_id IS DISTINCT FROM OLD.staff_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'who made an account, and when, never changes (BR9.6)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER staff_accounts_guard_row
  BEFORE UPDATE OR DELETE ON staff_accounts
  FOR EACH ROW EXECUTE FUNCTION staff_accounts_guard();
CREATE TRIGGER staff_accounts_no_truncate
  BEFORE TRUNCATE ON staff_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();

-- ---------------------------------------------------------------------------------------------
-- Staff sessions (BR9.2; NFR7.4, NFR7.5): only the SHA-256 of the cookie token is stored; an ended
-- session is never reopened and nothing about how it started ever changes.

CREATE TABLE staff_sessions (
  staff_session_id      text PRIMARY KEY CHECK (staff_session_id ~ '^sts_[A-Za-z0-9_-]{22}$'),
  token_hash            text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  staff_id              text NOT NULL REFERENCES staff_accounts (staff_id),
  started_at            timestamptz NOT NULL,
  last_activity_at      timestamptz NOT NULL,
  expires_at            timestamptz NOT NULL,
  last_second_factor_at timestamptz,
  ended_at              timestamptz,
  end_reason            text CHECK (end_reason IN
    ('signed-out', 'idle', 'expired', 'deactivated', 'replaced', 'subject-replaced')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (expires_at > started_at AND expires_at <= started_at + interval '8 hours')
);
CREATE INDEX staff_sessions_open ON staff_sessions (staff_id) WHERE ended_at IS NULL;

CREATE FUNCTION staff_sessions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'a staff session record is never deleted (BR9.2)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'an ended session is never reopened or changed (BR9.2)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.staff_session_id IS DISTINCT FROM OLD.staff_session_id
     OR NEW.token_hash IS DISTINCT FROM OLD.token_hash OR NEW.staff_id IS DISTINCT FROM OLD.staff_id
     OR NEW.started_at IS DISTINCT FROM OLD.started_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'how a session started never changes (BR9.2)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER staff_sessions_guard_row
  BEFORE UPDATE OR DELETE ON staff_sessions
  FOR EACH ROW EXECUTE FUNCTION staff_sessions_guard();
CREATE TRIGGER staff_sessions_no_truncate
  BEFORE TRUNCATE ON staff_sessions
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();

-- ---------------------------------------------------------------------------------------------
-- The access log (BR11.1 to BR11.7; NFR7.8): IDs and fixed words only, append-only. The only delete
-- is the retention function's, of rows older than 180 days; the trigger holds that even for the owner.

CREATE TABLE access_log (
  access_log_id text PRIMARY KEY CHECK (access_log_id ~ '^alg_[A-Za-z0-9_-]{22}$'),
  staff_id      text CHECK (staff_id ~ '^stf_[A-Za-z0-9_-]{22}$'),
  at            timestamptz NOT NULL,
  action        text NOT NULL CHECK (action IN
    ('read', 'write', 'list', 'export', 'sign-in', 'sign-in-refused', 'sign-out', 'account-added',
     'roles-changed', 'account-deactivated', 'account-activated', 'subject-replaced', 'role-denied')),
  target_type   text NOT NULL CHECK (target_type IN
    ('test-bill', 'label', 'reconciliation', 'answer-key', 'accuracy-run', 'withdrawal',
     'staff-account', 'staff-session', 'rule-snapshot', 'access-log', 'other')),
  target_id     text CHECK (char_length(target_id) BETWEEN 1 AND 80 AND target_id ~ '^[A-Za-z0-9._-]+$'),
  outcome       text NOT NULL CHECK (outcome IN ('allowed', 'denied')),
  channel       text NOT NULL CHECK (channel IN ('web', 'command'))
);
CREATE INDEX access_log_newest ON access_log (at DESC, access_log_id DESC);

CREATE FUNCTION access_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'hbc_retention'
     AND OLD.at < now() - interval '180 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'the access log is append-only (BR11.4, NFR7.8)' USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER access_log_guard_row
  BEFORE UPDATE OR DELETE ON access_log
  FOR EACH ROW EXECUTE FUNCTION access_log_guard();
CREATE TRIGGER access_log_no_truncate
  BEFORE TRUNCATE ON access_log
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();

-- The outbox of the audit copy (security-design section 5): written in the entry's transaction, marked
-- sent once by the relay, removed only by the retention function once sent.
CREATE TABLE access_log_outbox (
  access_log_id text PRIMARY KEY REFERENCES access_log (access_log_id) ON DELETE RESTRICT,
  entry         jsonb NOT NULL CHECK (jsonb_typeof(entry) = 'object'),
  created_at    timestamptz NOT NULL,
  sent_at       timestamptz
);
CREATE INDEX access_log_outbox_unsent ON access_log_outbox (created_at, access_log_id)
  WHERE sent_at IS NULL;

CREATE FUNCTION access_log_outbox_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'hbc_retention' AND OLD.sent_at IS NOT NULL THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'an unsent audit copy is never removed (NFR7.8)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.sent_at IS NOT NULL OR NEW.sent_at IS NULL
     OR NEW.access_log_id IS DISTINCT FROM OLD.access_log_id OR NEW.entry IS DISTINCT FROM OLD.entry
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'an audit copy is only ever marked sent, once (NFR7.8)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER access_log_outbox_guard_row
  BEFORE UPDATE OR DELETE ON access_log_outbox
  FOR EACH ROW EXECUTE FUNCTION access_log_outbox_guard();
CREATE TRIGGER access_log_outbox_no_truncate
  BEFORE TRUNCATE ON access_log_outbox
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();

-- ---------------------------------------------------------------------------------------------
-- Single-use login states (NFR7.14): the SHA-256 of `state`, used once within 10 minutes.

CREATE TABLE login_states (
  state_hash       text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  purpose          text NOT NULL CHECK (purpose IN ('sign-in', 'step-up')),
  staff_session_id text CHECK (staff_session_id ~ '^sts_[A-Za-z0-9_-]{22}$'),
  created_at       timestamptz NOT NULL,
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  CHECK ((purpose = 'step-up') = (staff_session_id IS NOT NULL)),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '10 minutes')
);

CREATE FUNCTION login_states_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'hbc_retention' AND (OLD.used_at IS NOT NULL OR OLD.expires_at < now()) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'a live login state is never removed (NFR7.14)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.used_at IS NOT NULL OR NEW.used_at IS NULL
     OR NEW.state_hash IS DISTINCT FROM OLD.state_hash OR NEW.purpose IS DISTINCT FROM OLD.purpose
     OR NEW.staff_session_id IS DISTINCT FROM OLD.staff_session_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'a login state is only ever used, once (NFR7.14)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER login_states_guard_row
  BEFORE UPDATE OR DELETE ON login_states
  FOR EACH ROW EXECUTE FUNCTION login_states_guard();

-- ---------------------------------------------------------------------------------------------
-- Rate-limit counters (NFR7.11; TS-6): one row per key and fixed window. The key holds a SHA-256
-- prefix of the client address or session record ID, never the raw value.

CREATE TABLE rate_counters (
  counter_key  text NOT NULL CHECK (counter_key ~ '^[a-z-]{1,20}:[0-9a-f]{32}$'),
  window_start timestamptz NOT NULL,
  count        integer NOT NULL CHECK (count >= 1),
  PRIMARY KEY (counter_key, window_start)
);

-- ---------------------------------------------------------------------------------------------
-- The retention function (NFR7.8; security-design section 5): run once a day by the worker. Deletes
-- access-log rows older than 180 days whose audit copy has been sent, sent outbox rows, used or
-- expired login states, and counters older than two of their windows (a minute, or a day for the
-- refused-sign-in cap). It takes no argument, so no caller can move its clock.

CREATE FUNCTION access_log_retention()
  RETURNS TABLE (log_rows integer, outbox_rows integer, login_rows integer, counter_rows integer)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  removed_log integer;
  removed_outbox integer;
  removed_login integer;
  removed_counters integer;
BEGIN
  DELETE FROM access_log_outbox o
   WHERE o.sent_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM access_log l
                  WHERE l.access_log_id = o.access_log_id AND l.at < now() - interval '180 days');
  GET DIAGNOSTICS removed_outbox = ROW_COUNT;
  DELETE FROM access_log l
   WHERE l.at < now() - interval '180 days'
     AND NOT EXISTS (SELECT 1 FROM access_log_outbox o WHERE o.access_log_id = l.access_log_id);
  GET DIAGNOSTICS removed_log = ROW_COUNT;
  DELETE FROM login_states WHERE used_at IS NOT NULL OR expires_at < now();
  GET DIAGNOSTICS removed_login = ROW_COUNT;
  DELETE FROM rate_counters
   WHERE (counter_key LIKE 'refused:%' AND window_start < now() - interval '2 days')
      OR (counter_key NOT LIKE 'refused:%' AND window_start < now() - interval '2 minutes');
  GET DIAGNOSTICS removed_counters = ROW_COUNT;
  RETURN QUERY SELECT removed_log, removed_outbox, removed_login, removed_counters;
END
$$;
REVOKE ALL ON FUNCTION access_log_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION access_log_retention() TO hbc_worker;

-- ---------------------------------------------------------------------------------------------
-- Rights (security-design section 8). Nobody gets DELETE but the retention role; the log is insert
-- and select only; the outbox's one update (sent_at) belongs to the worker's relay.

GRANT SELECT, INSERT, UPDATE ON staff_accounts, staff_sessions, login_states, rate_counters TO hbc_app;
GRANT SELECT, INSERT ON access_log TO hbc_app;
GRANT INSERT ON access_log_outbox TO hbc_app;

GRANT SELECT ON staff_accounts, staff_sessions TO hbc_worker;
GRANT SELECT, INSERT ON access_log, access_log_outbox TO hbc_worker;
GRANT UPDATE (sent_at) ON access_log_outbox TO hbc_worker;

GRANT SELECT, INSERT, UPDATE ON staff_accounts TO hbc_setup;
GRANT SELECT, UPDATE ON staff_sessions TO hbc_setup;
GRANT SELECT, INSERT ON access_log TO hbc_setup;
GRANT INSERT ON access_log_outbox TO hbc_setup;

GRANT SELECT, DELETE ON access_log, access_log_outbox, login_states, rate_counters TO hbc_retention;

-- Hand the function to the retention role, then take back what was lent for it.
ALTER FUNCTION access_log_retention() OWNER TO hbc_retention;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM hbc_retention;
REVOKE hbc_retention FROM hbc_migration_owner;
