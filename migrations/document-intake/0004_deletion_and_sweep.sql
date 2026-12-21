-- 0004_deletion_and_sweep.sql: the closed-beta reference code of a file, the probe session mark
-- and the clean-up job's indexes (entities.md UploadedFile.betaReferenceCode; functional-spec W10,
-- W14, W16; BR8.5, BR9.1 to BR9.4; reliability-design section 9; infrastructure-design review
-- R-06; code-generation Step 53). Runs as di_owner through SET LOCAL ROLE.
--
-- Already there and not added again: `uploaded_file.original_deleted_at`, `cleanup_pending` and
-- the partial index `uploaded_file_last_write` that the 24-hour cap reads (0001);
-- `document_checklist.deletion_started_at` (0001); the expiry indexes of `intake_rate_count`,
-- `renderer_ticket` and `completion_arrival` (0001).
--
-- No column holds a file name, a password, a title or any text of a file (BR1.2). The reference
-- code is the 10-character code test-set-quality answered for a handed-over original (CN-41),
-- kept only until family-ui confirms it showed it, and never logged.

-- The closed-beta reference code of a released file (BR8.5, W14): cleared once shown.
ALTER TABLE document_intake.uploaded_file
  ADD COLUMN beta_reference_code text CHECK (beta_reference_code ~ '^[A-Za-z0-9]{10}$');

-- The codes still to be shown, read by `betaReferenceCodes` (W14).
CREATE INDEX uploaded_file_beta_code
  ON document_intake.uploaded_file (session_id)
  WHERE beta_reference_code IS NOT NULL;

-- A session the external probe started through the probe route (R-06): its calls are labelled
-- `probe` and left out of the good-call ratio. Set once, when the session is made.
ALTER TABLE document_intake.document_checklist
  ADD COLUMN probe_session boolean NOT NULL DEFAULT false;

-- The clean-up job (W16): stuck cuts by their start (BR9.4) ...
CREATE INDEX uploaded_file_splitting
  ON document_intake.uploaded_file (split_started_at)
  WHERE state = 'splitting';

-- ... the reverted cuts whose attempt keys are still to be deleted (R-04) ...
CREATE INDEX uploaded_file_cleanup_pending
  ON document_intake.uploaded_file (session_id)
  WHERE cleanup_pending;

-- ... and the sessions oldest first, by their first file's announcement and by their checklist
-- row's deletion mark (reliability-design section 9, step 1).
CREATE INDEX uploaded_file_announced
  ON document_intake.uploaded_file (announced_at, session_id);
CREATE INDEX document_checklist_deletion_started
  ON document_intake.document_checklist (deletion_started_at)
  WHERE deletion_started_at IS NOT NULL;

-- The new columns are covered by the table grants of 0001 (row rights on whole tables); no new
-- table is made, so no grant is needed.
