-- 0003_reupload_and_order.sql: re-uploads of unreadable or failed pages, skipping them, the page
-- order of a document and the title match of a page (entities.md Page, UploadedDocument;
-- functional-spec W9, W12; BR4.3, BR4.4, BR6.3, BR7.2 to BR7.4, BR7.7; code-generation Step 44).
-- Runs as di_owner through SET LOCAL ROLE.
--
-- Already in 0001 and not added again: `uploaded_file.replacement_applied` and the partial unique
-- index `one_pending_replacement` (reliability-design section 7). The deletion columns follow in
-- 0004.
--
-- No column holds a file name, a password, a title or any text of a file (BR1.2): `title_type` is
-- the title-word table's match for the printed title, a fixed type value, kept until the
-- document's refinement runs; the title itself is dropped as its result arrives.

-- A page's re-upload state, its place in the order used, and its title match (BR4.3, BR6.3,
-- BR7.2 to BR7.4, BR7.7).
ALTER TABLE document_intake.page
  ADD COLUMN reupload_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN reupload_skipped boolean NOT NULL DEFAULT false,
  ADD COLUMN replaced_by_file_id text
    CHECK (replaced_by_file_id ~ '^fil_[A-Za-z0-9_-]{22}$')
    REFERENCES document_intake.uploaded_file (file_id) ON DELETE SET NULL,
  ADD COLUMN detected_order integer CHECK (detected_order BETWEEN 1 AND 60),
  ADD COLUMN title_type text CHECK (
    title_type IN ('final-bill', 'interim-bill', 'summary-bill', 'pharmacy-bill', 'consumable-bill',
                   'unclassified-bill', 'implant-invoice', 'implant-sticker', 'estimate',
                   'package-letter', 'discharge-summary', 'payment-receipt', 'investigation-report',
                   'not-a-hospital-document')
  ),
  -- A skipped page is no longer asked for (BR7.7).
  ADD CONSTRAINT page_request_or_skip CHECK (NOT (reupload_requested AND reupload_skipped));

-- A replacement takes the place of exactly one page (BR7.4).
CREATE UNIQUE INDEX page_replaced_by_once
  ON document_intake.page (replaced_by_file_id)
  WHERE replaced_by_file_id IS NOT NULL;

-- The pages waiting for a better copy, read by every checklist (BR7.5).
CREATE INDEX page_session_reupload
  ON document_intake.page (session_id)
  WHERE reupload_requested;

-- A document's order used, as the page IDs that stood in each place then (BR4.3, BR4.4).
ALTER TABLE document_intake.uploaded_document
  ADD COLUMN page_order text[] CHECK (page_order IS NULL OR cardinality(page_order) <= 60);

-- The new columns are covered by the table grants of 0001 (row rights on whole tables); no new
-- table is made, so no grant is needed.
