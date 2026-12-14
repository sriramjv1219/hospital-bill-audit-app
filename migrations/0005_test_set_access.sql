-- 0005_test_set_access.sql: the access-log lists widened to the values test-set-quality writes
-- (test-set-quality functional-spec section 10, CN-TQ5; change note CN-42). Structure only: no row is
-- seeded. The runner applies this file in one transaction with its schema_migrations record, so the
-- old and new constraints are never both missing.
--
-- Adds the action `download` (the start of an export archive download) and the target types
-- `export`, `promotion`, `consent` and `residency-decision`. Every value already allowed stays
-- allowed, so no existing row can fail the new constraints.

SET LOCAL ROLE hbc_migration_owner;

ALTER TABLE access_log DROP CONSTRAINT access_log_action_check;
ALTER TABLE access_log ADD CONSTRAINT access_log_action_check CHECK (action IN
  ('read', 'write', 'list', 'export', 'sign-in', 'sign-in-refused', 'sign-out', 'account-added',
   'roles-changed', 'account-deactivated', 'account-activated', 'subject-replaced', 'role-denied',
   'download'));

ALTER TABLE access_log DROP CONSTRAINT access_log_target_type_check;
ALTER TABLE access_log ADD CONSTRAINT access_log_target_type_check CHECK (target_type IN
  ('test-bill', 'label', 'reconciliation', 'answer-key', 'accuracy-run', 'withdrawal',
   'staff-account', 'staff-session', 'rule-snapshot', 'access-log', 'other',
   'export', 'promotion', 'consent', 'residency-decision'));
