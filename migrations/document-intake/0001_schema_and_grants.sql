-- 0001_schema_and_grants.sql: document-intake's schema, its Group 1 tables and their grants
-- (entities.md; security-design section 1; performance-design section 1; scalability-design
-- section 2; reliability-design sections 3, 6 and 7; code-generation Step 7). Runs as di_owner
-- through SET LOCAL ROLE. Roles, logins and passwords are made by infra/document-intake/roles.sql,
-- never here (R-05).
--
-- No column holds a file name, a claimed media type, a password, a title or any text of a file
-- (BR1.2). The suggested type and its source (BR6.2, the file-name match of Group 1) and the
-- clean-up mark of a reverted cut (R-04) are here; the family's type choices, reading, order and
-- deletion columns follow in 0002 to 0004.

CREATE SCHEMA document_intake AUTHORIZATION di_owner;
REVOKE ALL ON SCHEMA document_intake FROM PUBLIC;

-- One per session: the bill stage and the session's deletion mark (BR1.3, BR1.4; R-18).
CREATE TABLE document_intake.document_checklist (
  checklist_id text PRIMARY KEY CHECK (checklist_id ~ '^dcl_[A-Za-z0-9_-]{22}$'),
  session_id text NOT NULL UNIQUE CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  bill_stage text CHECK (bill_stage IN ('still-in-hospital', 'at-discharge', 'already-paid')),
  bill_stage_set_at timestamptz,
  next_announce_seq integer NOT NULL DEFAULT 1 CHECK (next_announce_seq >= 1),
  deletion_started_at timestamptz
);

-- A PDF alone, or the photos of one grouping key (BR4.1, BR4.2).
CREATE TABLE document_intake.uploaded_document (
  document_id text PRIMARY KEY CHECK (document_id ~ '^doc_[A-Za-z0-9_-]{22}$'),
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  grouping_key text NOT NULL CHECK (grouping_key ~ '^[A-Za-z0-9_-]{1,64}$'),
  kind text NOT NULL CHECK (kind IN ('pdf', 'photos')),
  order_changed boolean NOT NULL DEFAULT false
);
CREATE INDEX uploaded_document_session ON document_intake.uploaded_document (session_id);
CREATE INDEX uploaded_document_session_document
  ON document_intake.uploaded_document (session_id, document_id);

-- One file and where it is in its upload (entities.md UploadedFile; functional-spec section 6).
CREATE TABLE document_intake.uploaded_file (
  file_id text PRIMARY KEY CHECK (file_id ~ '^fil_[A-Za-z0-9_-]{22}$'),
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  grouping_key text NOT NULL CHECK (grouping_key ~ '^[A-Za-z0-9_-]{1,64}$'),
  announce_seq integer NOT NULL CHECK (announce_seq >= 1),
  document_id text REFERENCES document_intake.uploaded_document (document_id) ON DELETE CASCADE,
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 25000000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  format text CHECK (format IN ('pdf', 'jpeg', 'png', 'webp', 'heic')),
  received_bytes integer NOT NULL DEFAULT 0 CHECK (received_bytes >= 0 AND received_bytes <= size_bytes),
  state text NOT NULL DEFAULT 'announced' CHECK (
    state IN ('announced', 'receiving', 'locked', 'splitting', 'complete', 'refused', 'removed', 'released')
  ),
  refusal_code text CHECK (
    refusal_code IN ('UNSUPPORTED_FORMAT', 'LIMIT_PAGES', 'PASSWORD_ATTEMPTS_USED', 'FILE_DAMAGED',
                     'REPLACEMENT_NOT_ONE_PAGE', 'TIMED_OUT')
  ),
  split_started_at timestamptz,
  split_attempt integer NOT NULL DEFAULT 0 CHECK (split_attempt BETWEEN 0 AND 5),
  password_protected boolean NOT NULL DEFAULT false,
  wrong_password_count integer NOT NULL DEFAULT 0 CHECK (wrong_password_count BETWEEN 0 AND 5),
  page_count integer CHECK (page_count >= 1),
  document_type text NOT NULL DEFAULT 'unclassified-bill' CHECK (
    document_type IN ('final-bill', 'interim-bill', 'summary-bill', 'pharmacy-bill', 'consumable-bill',
                      'unclassified-bill', 'implant-invoice', 'implant-sticker', 'estimate',
                      'package-letter', 'discharge-summary', 'payment-receipt', 'investigation-report',
                      'not-a-hospital-document')
  ),
  type_source text NOT NULL DEFAULT 'none' CHECK (
    type_source IN ('none', 'pdf-words', 'file-name', 'printed-title', 'family')
  ),
  -- A reverted cut whose attempt keys could not be deleted (R-04): the sweep deletes them and
  -- lowers split_attempt, so a platform failure never uses up one of the 5 attempts.
  cleanup_pending boolean NOT NULL DEFAULT false,
  replaces_page_id text CHECK (replaces_page_id ~ '^pag_[A-Za-z0-9_-]{22}$'),
  replacement_applied boolean NOT NULL DEFAULT false,
  chunk_size integer NOT NULL CHECK (chunk_size = 4194304),
  chunk_count integer NOT NULL CHECK (chunk_count BETWEEN 1 AND 6),
  chunk_write_started_at timestamptz,
  announced_at timestamptz NOT NULL,
  last_write_at timestamptz NOT NULL,
  original_deleted_at timestamptz,
  CHECK (state <> 'refused' OR refusal_code IS NOT NULL),
  CHECK (refusal_code IS NULL OR state IN ('refused', 'removed')),
  CHECK (state NOT IN ('splitting') OR split_started_at IS NOT NULL)
);
CREATE INDEX uploaded_file_session ON document_intake.uploaded_file (session_id);
CREATE INDEX uploaded_file_session_file ON document_intake.uploaded_file (session_id, file_id);
CREATE INDEX uploaded_file_session_document ON document_intake.uploaded_file (session_id, document_id);
CREATE INDEX uploaded_file_last_write ON document_intake.uploaded_file (last_write_at)
  WHERE state NOT IN ('refused', 'removed', 'released');

-- One pending replacement per page (reliability-design section 7, NFR3.7).
CREATE UNIQUE INDEX one_pending_replacement
  ON document_intake.uploaded_file (session_id, replaces_page_id)
  WHERE replaces_page_id IS NOT NULL
    AND state IN ('announced', 'receiving', 'splitting', 'complete')
    AND replacement_applied = false;

-- One page of a file (entities.md Page). Reading columns follow in 0002.
CREATE TABLE document_intake.page (
  page_id text PRIMARY KEY CHECK (page_id ~ '^pag_[A-Za-z0-9_-]{22}$'),
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  file_id text NOT NULL REFERENCES document_intake.uploaded_file (file_id) ON DELETE CASCADE,
  page_number integer NOT NULL CHECK (page_number BETWEEN 1 AND 60),
  UNIQUE (file_id, page_number)
);
CREATE INDEX page_session ON document_intake.page (session_id);
CREATE INDEX page_session_page ON document_intake.page (session_id, page_id);

-- The service-wide renderer permits: 4 rows (scalability-design section 2; R-14 clears the holder).
CREATE TABLE document_intake.renderer_permit (
  slot integer PRIMARY KEY CHECK (slot BETWEEN 1 AND 16),
  session_id text CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  file_id text CHECK (file_id ~ '^fil_[A-Za-z0-9_-]{22}$'),
  process_id text CHECK (process_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  lease_until timestamptz NOT NULL DEFAULT '-infinity',
  CHECK ((session_id IS NULL) = (file_id IS NULL) AND (file_id IS NULL) = (process_id IS NULL))
);
INSERT INTO document_intake.renderer_permit (slot) VALUES (1), (2), (3), (4);

-- Waiting for a permit, in arrival order; at most 10 live tickets (scalability-design section 2).
CREATE TABLE document_intake.renderer_ticket (
  ticket_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  file_id text NOT NULL CHECK (file_id ~ '^fil_[A-Za-z0-9_-]{22}$'),
  process_id text NOT NULL CHECK (process_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  arrived_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX renderer_ticket_arrival ON document_intake.renderer_ticket (arrived_at, ticket_id);
CREATE INDEX renderer_ticket_session ON document_intake.renderer_ticket (session_id);

-- Completion arrival times only, for the burst label (R-12, R-09): no session or file.
CREATE TABLE document_intake.completion_arrival (
  arrival_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  arrived_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX completion_arrival_time ON document_intake.completion_arrival (arrived_at);

-- The per-session rate count, a fixed one-minute window (security-design section 3).
CREATE TABLE document_intake.intake_rate_count (
  session_id text NOT NULL CHECK (session_id ~ '^ses_[A-Za-z0-9_-]{22}$'),
  window_start timestamptz NOT NULL,
  count integer NOT NULL CHECK (count >= 1),
  PRIMARY KEY (session_id, window_start)
);
CREATE INDEX intake_rate_count_window ON document_intake.intake_rate_count (window_start);

-- Grants (R-05): USAGE on the schema and row rights on the tables for the two logins, nothing else.
GRANT USAGE ON SCHEMA document_intake TO di_web, di_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA document_intake TO di_web, di_worker;
