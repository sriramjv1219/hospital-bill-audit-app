-- 0002_types_and_reading.sql: the family's type choices, the reading results of a page and the
-- bill model's results (entities.md; functional-spec W6, W7, W9, W11; BR6.4, BR6.5, BR7.1,
-- BR7.6, BR10.3, BR11.1; code-generation Step 31). Runs as di_owner through SET LOCAL ROLE.
--
-- The suggested type and its source (document_type, type_source) and the clean-up mark
-- (cleanup_pending) are already in 0001 and are not added again. The re-upload and page-order
-- columns follow in 0003 and the deletion columns in 0004.
--
-- No column holds a file name, a password, a title or any text of a file (BR1.2): the printed
-- title is matched once and dropped; only whether content was found is kept.

-- The family's choices on a file (BR6.4, BR6.5).
ALTER TABLE document_intake.uploaded_file
  ADD COLUMN type_corrected_by_user boolean NOT NULL DEFAULT false,
  ADD COLUMN not_a_hospital_document boolean NOT NULL DEFAULT false,
  ADD COLUMN kept_by_family boolean NOT NULL DEFAULT false,
  -- A family-set type is always marked so, and the mark is never set by the system (BR6.4).
  ADD CONSTRAINT uploaded_file_family_type CHECK ((type_source = 'family') = type_corrected_by_user);

-- The reading results of a page (BR7.1), recorded by case-processing after each read.
ALTER TABLE document_intake.page
  ADD COLUMN read_state text NOT NULL DEFAULT 'waiting'
    CHECK (read_state IN ('waiting', 'read', 'unreadable', 'failed')),
  ADD COLUMN legibility real CHECK (legibility >= 0 AND legibility <= 1),
  ADD COLUMN printed_page integer CHECK (printed_page BETWEEN 1 AND 1000),
  ADD COLUMN printed_total integer CHECK (printed_total BETWEEN 1 AND 1000),
  ADD COLUMN content_found boolean;

-- The bill model's results, replaced on every build (W11 step 2; BR7.6, BR10.3): page pairs as
-- [{ "copyPageId": ..., "keptPageId": ... }] and the files of summary-only bills.
ALTER TABLE document_intake.document_checklist
  ADD COLUMN duplicate_pages jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(duplicate_pages) = 'array' AND jsonb_array_length(duplicate_pages) <= 200),
  ADD COLUMN summary_bill_file_ids text[] NOT NULL DEFAULT '{}'
    CHECK (cardinality(summary_bill_file_ids) <= 200),
  ADD COLUMN last_bill_model_at timestamptz;

-- The new columns are covered by the table grants of 0001 (row rights on whole tables); no new
-- table is made, so no grant is needed.
