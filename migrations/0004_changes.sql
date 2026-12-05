-- 0004_changes.sql: changes, approval and promotion (rules-access Bolt 13; BR4.7, NFR4.1, NFR7.5) and
-- anonymising a deactivated staff account (NFR8.3; security-design section 10). Structure only: no
-- promotion, account or log row is seeded.
--
-- Changes and check states already live in rule_changes and library_revisions (0002): a check's state
-- is a field of its revision, and a change moves once from `proposed`. This file adds:
--   * check_promotions: the record of each promotion to live, one row per promotion record ID,
--     insert-only, written in the transaction that publishes the promotion's library version;
--   * staff_accounts.anonymised_at / anonymised_by: an anonymised account is inactive for good and
--     holds only the placeholder `former-<staff ID>` as its display name and identity subject;
--   * access_log.marker: the fixed marker `anonymised`, only on an `account-deactivated` entry.

SET LOCAL ROLE hbc_migration_owner;

-- ---------------------------------------------------------------------------------------------
-- Promotions (BR4.7; NFR4.1, NFR7.5). rules-access never verifies the record with test-set-quality
-- (ADR-006); this row keeps who promoted, from which session and how recent its second factor was.

CREATE TABLE check_promotions (
  promotion_id     text PRIMARY KEY CHECK (promotion_id ~ '^prm_[A-Za-z0-9_-]{22}$'),
  check_id         text NOT NULL
    CHECK (check_id ~ '^chk_[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(check_id) <= 64),
  change_id        text NOT NULL UNIQUE REFERENCES rule_changes (change_id),
  library_version  integer NOT NULL REFERENCES library_versions (number) DEFERRABLE INITIALLY DEFERRED,
  staff_id         text NOT NULL CHECK (staff_id ~ '^stf_[A-Za-z0-9_-]{22}$'),
  staff_session_id text NOT NULL CHECK (staff_session_id ~ '^sts_[A-Za-z0-9_-]{22}$'),
  stepped_up_at    timestamptz NOT NULL,
  promoted_at      timestamptz NOT NULL,
  CHECK (stepped_up_at <= promoted_at)
);
CREATE INDEX check_promotions_check ON check_promotions (check_id, promoted_at);

CREATE TRIGGER check_promotions_insert_only
  BEFORE UPDATE OR DELETE ON check_promotions
  FOR EACH ROW EXECUTE FUNCTION library_insert_only();
CREATE TRIGGER check_promotions_no_truncate
  BEFORE TRUNCATE ON check_promotions
  FOR EACH STATEMENT EXECUTE FUNCTION library_insert_only();

-- ---------------------------------------------------------------------------------------------
-- Anonymising a deactivated account (NFR8.3). The staff ID stays; the display name and the subject
-- become the placeholder; the account is never active again and never changes again.

ALTER TABLE staff_accounts
  ADD COLUMN anonymised_at timestamptz,
  ADD COLUMN anonymised_by text CHECK (anonymised_by ~ '^stf_[A-Za-z0-9_-]{22}$'),
  ADD CONSTRAINT staff_accounts_anonymised_pair CHECK ((anonymised_at IS NULL) = (anonymised_by IS NULL)),
  ADD CONSTRAINT staff_accounts_anonymised_shape CHECK (
    anonymised_at IS NULL
    OR (NOT active AND display_name = 'former-' || staff_id AND subject = 'former-' || staff_id)
  );

CREATE OR REPLACE FUNCTION staff_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'a staff account is never deleted (BR9.6)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.staff_id IS DISTINCT FROM OLD.staff_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'who made an account, and when, never changes (BR9.6)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.anonymised_at IS NOT NULL THEN
    RAISE EXCEPTION 'an anonymised account never changes again (NFR8.3)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.anonymised_at IS NULL AND NEW.display_name IS DISTINCT FROM OLD.display_name THEN
    RAISE EXCEPTION 'a display name changes only when the account is anonymised (NFR8.3)'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- The access-log marker (NFR8.3; CN-16): a fixed word, only on an account-deactivated entry.

ALTER TABLE access_log
  ADD COLUMN marker text CHECK (marker IN ('anonymised')),
  ADD CONSTRAINT access_log_marker_action CHECK (marker IS NULL OR action = 'account-deactivated');

-- ---------------------------------------------------------------------------------------------
-- Rights (security-design section 8). Promotions are insert and select for the app; read-only for the
-- worker and the set-up role. No role gets UPDATE or DELETE on promotions.

GRANT SELECT, INSERT ON check_promotions TO hbc_app;
GRANT SELECT ON check_promotions TO hbc_worker, hbc_setup;

-- ---------------------------------------------------------------------------------------------
-- The change list (performance design 4): newest proposal first, keyset by time and change ID.

CREATE INDEX rule_changes_newest ON rule_changes (proposed_at DESC, change_id COLLATE "C" DESC);
