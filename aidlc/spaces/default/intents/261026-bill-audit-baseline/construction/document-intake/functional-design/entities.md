# Entities — document-intake (U3)

document-intake receives the family's files and holds them only until they have been read: the file records, the documents several photos make up, the pages cut from each file, the page prompts, the family's answer to "When are you checking?" and the document checklist (`inception/units-generation/unit-of-work.md`, U3). It is the only unit that ever holds an original file (FR2.3). This file is the logical model of that data. It is technology-agnostic: the temporary file store and the record store are chosen with hosting (OQ2), encrypted at rest (`inception/domain-design/components.md`, External Dependencies).

Every record here is keyed by the session and deleted with it (C6 `SessionDataOwner`, ADR-002). The bytes of a file (the original, its chunks and its one-page parts; a protected PDF is decrypted only in the renderer's memory) live only in the temporary file store, and never in a record, a log, an error or an alert (FR2.3; contracts BR1.4).

## Sources

- Unit definition, owned entities and boundaries: `inception/units-generation/unit-of-work.md`, U3. Stories: `inception/units-generation/unit-of-work-story-map.md` (US2.1, US2.3 to US2.11, US7.5), with their acceptance criteria in `inception/user-stories/stories.md`.
- Behaviour and entities of DocumentIntake (UploadedFile, Page, DocumentChecklist): `inception/domain-design/components.md`; ADR-002 and ADR-014 in `inception/domain-design/decisions.md`.
- Interface C8, the family routes in C1 (`/uploads`, `/case/bill-stage`, `/checklist`), `SessionDataOwner`, `ScheduledJob` and `BetaHandoverSink` (C6), the reader contract C3, D-CD3 (chunked upload), D-CD10 (beta sink), D-CD16 (25,000,000 bytes, 4 MiB chunks), change notes CN-6 and CN-41: `inception/contract-design/contract-summary.md`.
- Requirements FR2.3, FR2.11, FR4.1 to FR4.11, NFR8, NFR11: `inception/requirements-analysis/requirements.md`.
- Rules inherited from the contracts unit (results, strict inputs, the late-write guard BR5.9, the beta hand-over BR7.1 to BR7.3): `construction/contracts/functional-design/rules.md`.
- The document types bill-analysis reads (BR3.3 and `units/bill-analysis/builder/documents.ts`), its document checks DOC-01 and DOC-02 and its duplicate-page detection (BR1.6): `construction/bill-analysis/functional-design/`.
- The shipped stand-in this unit replaces: `contracts/standins/documentIntake.ts`, and the temporary file store `contracts/server/store/tempFileStore.ts`.
- Answers Q1 to Q9 in `functional-design-questions.md` in this folder, confirmed through the consolidated summary.

## Entity model (source of truth)

Logical types used below: `text`, `whole-number`, `boolean`, `fraction` (0 to 1), `bytes-count` (whole bytes), `sha256` (64 hex characters), `instant` (UTC), `list<T>`, and the contracts unit's typed IDs (`SessionId`, `FileId`, `PageId`). New ID kinds added by this unit (change note CN-DI3, `functional-spec.md` section 10): `DocumentId` (`doc_`) and `ChecklistId` (`chk_`). Lists of allowed values are fixed in code; none is rule-library data.

```yaml
entities:
  # ======================================================================
  # Part 1: files and their bytes
  # ======================================================================
  - name: UploadedFile
    description: "One file the family chose or photographed: its size and fingerprint, its document type, where it is in its upload and its life, and when its original was deleted."
    identifier: "fileId (FileId)"
    attributes:
      - { name: fileId, type: FileId, required: true, unique: true }
      - { name: sessionId, type: SessionId, required: true, references: "Session (session-privacy)" }
      - { name: groupingKey, type: text, required: true, constraints: "opaque value sent at announce; one per camera run or picker choice (BR3.1, BR4.1)" }
      - { name: announceSeq, type: whole-number, required: true, min: 1, constraints: "order of announce within the session; gives a photo's position (BR4.1)" }
      - { name: documentId, type: DocumentId, required: false, references: UploadedDocument, constraints: "set on the first chunk, once the format is known: a PDF gets its own document, a photo joins its groupingKey's photo document; a replacement takes the replaced page's document (BR4.1, BR4.2, BR7.4)" }
      - { name: positionInDocument, type: whole-number, required: false, min: 1, constraints: "derived, not stored: rank by announceSeq among the document's photos, 1 for a PDF; a replacement shows the replaced file's position (BR4.1, BR7.4)" }
      - { name: sizeBytes, type: bytes-count, required: true, min: 1, max: 25000000, constraints: "announced size; over 25,000,000 is refused before a record exists (BR2.2)" }
      - { name: sha256, type: sha256, required: true, constraints: "announced fingerprint, checked at completion (BR3.4); a second file with the same fingerprint and size is refused while the first is locked, splitting, complete or released, and resumes the first while it is announced or receiving (BR3.3, BR3.6)" }
      - { name: format, type: text, required: false, allowed: [pdf, jpeg, png, webp, heic], constraints: "set at completion from the file's first bytes, never from the name or claimed media type (BR3.5)" }
      - { name: receivedBytes, type: bytes-count, required: true, default: 0, constraints: "the offset answered to receivedOffset (BR3.2)" }
      - { name: uploadState, type: text, required: true, allowed: [announced, receiving, locked, splitting, complete, refused, removed, released], constraints: "state machine in functional-spec.md section 6" }
      - { name: refusalCode, type: text, required: false, allowed: [UNSUPPORTED_FORMAT, LIMIT_PAGES, PASSWORD_ATTEMPTS_USED, FILE_DAMAGED, REPLACEMENT_NOT_ONE_PAGE, TIMED_OUT], constraints: "set only in state refused (BR2.3, BR2.4, BR3.5, BR3.7, BR5.3, BR9.3)" }
      - { name: splitStartedAt, type: instant, required: false, constraints: "set when the file enters splitting; used to restart a cut stopped by a crash (BR9.4)" }
      - { name: passwordProtected, type: boolean, required: true, default: false }
      - { name: wrongPasswordCount, type: whole-number, required: true, default: 0, min: 0, max: 5, constraints: "BR5.2" }
      - { name: pageCount, type: whole-number, required: false, min: 1, constraints: "set when the file is split; a photo or screenshot is 1 (BR3.8)" }
      - { name: documentType, type: text, required: true, default: unclassified-bill, allowed: "DocumentType list below", constraints: "BR6.1 to BR6.6" }
      - { name: typeSource, type: text, required: true, default: none, allowed: [none, pdf-words, file-name, printed-title, family], constraints: "how the current type was set (BR6.2 to BR6.4)" }
      - { name: typeCorrectedByUser, type: boolean, required: true, default: false, constraints: "true once typeSource is family; a family type is never overwritten by the system (BR6.4)" }
      - { name: notAHospitalDocument, type: boolean, required: true, default: false, constraints: "BR6.5" }
      - { name: keptByFamily, type: boolean, required: true, default: false, constraints: "the family chose Keep on a not-a-hospital-document flag (BR6.5)" }
      - { name: replacesPageId, type: PageId, required: false, constraints: "set when the file is a re-upload of an unreadable page (BR7.4)" }
      - { name: announcedAt, type: instant, required: true }
      - { name: lastWriteAt, type: instant, required: true, constraints: "updated on every chunk; used by the clean-up job (BR9.3)" }
      - { name: betaReferenceCode, type: text, required: false, constraints: "closed beta only: the code test-set-quality answered (CN-41); kept until family-ui confirms it showed it, then cleared (BR8.5)" }
      - { name: originalDeletedAt, type: instant, required: false, constraints: "set when the original and every derived copy are gone (BR8.1)" }
    relationships:
      - { to: UploadedDocument, cardinality: "many-to-1", direction: "outward" }
      - { to: Page, cardinality: "1-to-0..many", direction: "inward" }
      - { to: StoredBytes, cardinality: "1-to-0..many", direction: "inward" }
    constraints:
      - "A file counts against the 20-file limit from announce until it is removed or refused; a released file still counts; a re-upload of a requested page (replacesPageId set) never counts (BR2.1, BR2.4)."
      - "A file's pages count against the 60-page limit from the moment it is split until it is removed or refused; a replaced page stops counting and its replacement takes its place (BR2.3, BR2.4)."
      - "No record holds the file name, the claimed media type, the password or any text of the file (BR1.2)."

  - name: StoredBytes
    description: "One object in the temporary file store belonging to a file: the original being received, or a one-page part. Bytes only; never a record field."
    identifier: "fileId + kind + partNumber"
    attributes:
      - { name: fileId, type: FileId, required: true }
      - { name: kind, type: text, required: true, allowed: [original, page-part], constraints: "page-part one per page: a one-page PDF or a cleaned image (BR3.8); no decrypted whole copy is ever stored (BR5.1)" }
      - { name: partNumber, type: whole-number, required: false, min: 1, constraints: "page-part only" }
      - { name: storedName, type: text, required: true, constraints: "random opaque name, never the session ID, file name or file ID in clear (contracts temporary store)" }
    constraints:
      - "Every StoredBytes of a file is deleted when the file is released, refused, removed or its session ends (BR8.1 to BR8.4)."
      - "Owner-only access; encrypted at rest (components.md External Dependencies)."

  # ======================================================================
  # Part 2: documents and pages
  # ======================================================================
  - name: UploadedDocument
    description: "One document as the family gave it: a PDF, or the photos taken in one camera run or chosen together in one picker choice."
    identifier: "documentId (DocumentId, doc_)"
    attributes:
      - { name: documentId, type: DocumentId, required: true, unique: true }
      - { name: sessionId, type: SessionId, required: true }
      - { name: groupingKey, type: text, required: true, constraints: "opaque value the screen sends with announce; one per camera run or picker choice (BR4.1)" }
      - { name: kind, type: text, required: true, allowed: [pdf, photos], constraints: "a PDF is always alone in its document (BR4.2)" }
      - { name: pageOrder, type: "list<PageId>", required: false, constraints: "the order used, set from printed page markers after reading (BR4.3); absent until then, when position order is used" }
      - { name: orderChanged, type: boolean, required: true, default: false, constraints: "true when pageOrder differs from the order given; drives the out-of-order prompt (BR4.4)" }
    relationships:
      - { to: UploadedFile, cardinality: "1-to-1..many", direction: "inward" }

  - name: Page
    description: "One page of a file, as handed to case-processing for reading, with what reading said about it."
    identifier: "pageId (PageId)"
    attributes:
      - { name: pageId, type: PageId, required: true, unique: true }
      - { name: fileId, type: FileId, required: true, references: UploadedFile }
      - { name: pageNumber, type: whole-number, required: true, min: 1, constraints: "position within its file" }
      - { name: readState, type: text, required: true, default: waiting, allowed: [waiting, read, unreadable, failed], constraints: "from case-processing after the read step (BR7.1)" }
      - { name: legibility, type: fraction, required: false }
      - { name: printedPage, type: whole-number, required: false, min: 1, constraints: "the n of a printed 'Page n of m'" }
      - { name: printedTotal, type: whole-number, required: false, min: 1, constraints: "the m of a printed 'Page n of m'" }
      - { name: contentFound, type: boolean, required: false, constraints: "reading found a header, lines, totals or discharge-summary details (BR6.5)" }
      - { name: detectedOrder, type: whole-number, required: false, min: 1, constraints: "position in UploadedDocument.pageOrder" }
      - { name: reuploadRequested, type: boolean, required: true, default: false, constraints: "true while unreadable and not replaced or skipped (BR7.2)" }
      - { name: replacedByFileId, type: FileId, required: false, constraints: "set when a re-upload replaced this page (BR7.4)" }
      - { name: reuploadSkipped, type: boolean, required: true, default: false, constraints: "the family chose to go on without a better page (AC2.6.3)" }
    relationships:
      - { to: UploadedFile, cardinality: "many-to-1", direction: "outward" }
    constraints:
      - "A Page record outlives its bytes: after release only the record stays, so prompts and the checklist still work (BR8.1)."
      - "printedTotal, legibility and contentFound come only from case-processing (BR7.1); the printed title used for the type is not kept (BR6.3)."

  - name: PagePrompt
    description: "One prompt the upload screen shows about a page or a file. Derived from the files and pages each time the checklist is read; never stored on its own."
    identifier: "derived: documentId + fileId + pageId + prompt"
    attributes:
      - { name: documentId, type: DocumentId, required: true, constraints: "additive C1 field (CN-DI2)" }
      - { name: fileId, type: FileId, required: false, constraints: "absent for a document-level prompt (missing-page, out-of-order, confirm-type)" }
      - { name: pageId, type: PageId, required: false, constraints: "page-level prompts only (unreadable, read-failed, duplicate-page); additive C1 field (CN-DI2)" }
      - { name: pageNumber, type: whole-number, required: false, min: 1, constraints: "the page's position, for the wording 'Page 4 of the pharmacy bill'" }
      - { name: prompt, type: text, required: true, allowed: [missing-page, duplicate-page, out-of-order, unreadable, read-failed, not-a-hospital-document, summary-bill, confirm-type], constraints: "read-failed and confirm-type are additive values of C1 Checklist.pagePrompts (CN-DI2); BR7.5" }
      - { name: missingPageNumbers, type: "list<whole-number>", required: false, constraints: "missing-page only: the printed page numbers not received, at most 60 (BR7.2)" }
      - { name: orderUsed, type: "list<whole-number>", required: false, constraints: "out-of-order only: the printed page numbers in the order used (BR4.4)" }

  # ======================================================================
  # Part 3: the stage answer and the checklist
  # ======================================================================
  - name: DocumentChecklist
    description: "The family's answer to 'When are you checking?' and the summary-bill flag the bill model passed back; the present, missing and optional lists are derived from these and the files."
    identifier: "checklistId (ChecklistId, chk_)"
    attributes:
      - { name: checklistId, type: ChecklistId, required: true, unique: true }
      - { name: sessionId, type: SessionId, required: true, unique: true, constraints: "one per session" }
      - { name: billStage, type: text, required: false, allowed: [still-in-hospital, at-discharge, already-paid], constraints: "required before the first file is announced (BR1.3)" }
      - { name: billStageSetAt, type: instant, required: false }
      - { name: summaryBillFileIds, type: "list<FileId>", required: true, default: [], constraints: "from case-processing after the bill-model and check steps (BR7.6)" }
      - { name: duplicatePages, type: "list<{ copyPageId: PageId, keptPageId: PageId }>", required: true, default: [], constraints: "page pairs the bill model found to be copies; the copy is the page left out (bill-analysis BR1.6; BR7.6)" }
      - { name: lastBillModelAt, type: instant, required: false }
    constraints:
      - "present, missing and optional are derived each time from billStage, the current document types and summaryBillFileIds (BR10.1 to BR10.4); they are never stored."
      - "A change of billStage replaces the value; there is no history. bill-analysis receives the new value on the next rebuild (BR1.4)."
```

### DocumentType (fixed list)

The values match bill-analysis's document roles (bill-analysis BR3.3), so every type is read the way bill-analysis expects. `unclassified-bill` ends in `-bill`, so bill-analysis treats it as another bill until its type is known.

| Value | Shown to the family as | Role in bill-analysis (BR3.3) |
|---|---|---|
| `final-bill` | Final hospital bill | primary hospital bill |
| `interim-bill` | Interim (running) bill | interim hospital bill |
| `summary-bill` | Summary bill | other bill; DOC-01 asks for the itemised bill |
| `pharmacy-bill` | Pharmacy bill | pharmacy |
| `consumable-bill` | Consumables invoice | other bill |
| `unclassified-bill` | Hospital bill (type not yet known) | other bill |
| `implant-invoice` | Implant invoice | supporting record |
| `implant-sticker` | Implant sticker | supporting record |
| `estimate` | Cost estimate | supporting record |
| `package-letter` | Package letter | supporting record |
| `discharge-summary` | Discharge summary | supporting record |
| `payment-receipt` | Payment receipt | supporting record |
| `investigation-report` | Test or scan report | no bill content |
| `not-a-hospital-document` | Not a hospital document | no bill content |

## Summary

| Entity | What it holds | Lives until |
|---|---|---|
| UploadedFile | One file: size, fingerprint, format, type and how it was set, upload state, password attempts, deletion time | Session end |
| StoredBytes | The file's bytes in the temporary store: the original and its one-page parts | Release, refusal, removal or session end, whichever is first |
| UploadedDocument | A PDF, or the photos of one camera run or one picker choice, with the page order used | Session end |
| Page | One page: reading state, legibility, printed "Page n of m", order used, re-upload marks | Session end |
| PagePrompt | Derived prompts for the screen (7 kinds) | Not stored |
| DocumentChecklist | The "When are you checking?" answer and the summary-bill and duplicate results passed back by case-processing | Session end |

The three entities keyed directly by `sessionId` (UploadedFile, UploadedDocument, DocumentChecklist) are exactly what `listSessionKeyedEntities` names, so the deletion-list test covers them (contracts BR5.1). A Page is keyed through its file and deleted with it; StoredBytes is covered by the temporary store's own session-folder check (BR8.4).
