# Business Rules — document-intake (U3)

These rules govern the data in `entities.md`. They add to the contracts unit's rules (`construction/contracts/functional-design/rules.md`), which document-intake keeps in full: every operation returns a `Result` and never throws across the boundary, inputs are checked by strict schemas, IDs are typed, no bill content enters a log, an error or an alert (contracts BR1.4), deleting a session's data is idempotent (contracts BR5.4), writes are refused once deletion has started (contracts BR5.9, CN-6), and the closed-beta hand-over follows contracts BR7.1 to BR7.3. Error codes, fields and operations named here that are not yet in C1 or C8 are added by the change notes in `functional-spec.md` section 10.

## Sources

- Unit definition: `inception/units-generation/unit-of-work.md`, U3; ADR-002 and ADR-014 in `inception/domain-design/decisions.md`.
- Stories: `inception/user-stories/stories.md` (US2.1, US2.3 to US2.11, US7.5; AC3.8.3 for failed reading) and `inception/units-generation/unit-of-work-story-map.md`.
- C1 family routes, C3 reader contract, C6 `SessionDataOwner`, `ScheduledJob` and `BetaHandoverSink`, C8, C9, C10, D-CD3, D-CD9, D-CD10, D-CD16, CN-6, CN-41, the time-limit and retry table and the event registry: `inception/contract-design/contract-summary.md`.
- Requirements FR2.3, FR2.11, FR4.1 to FR4.11, FR7.3, NFR8, NFR11: `inception/requirements-analysis/requirements.md`.
- Bill-analysis's document grouping (BR3.3, `units/bill-analysis/builder/documents.ts`), duplicate pages (BR1.6, `units/bill-analysis/builder/pages.ts`), bill stage (BR3.4, BR3.5) and document checks DOC-01 and DOC-02: `construction/bill-analysis/functional-design/rules.md`.
- The stand-in being replaced: `contracts/standins/documentIntake.ts`; the isolated renderer: `renderer/src/main.ts`, `renderer/src/render.ts`.
- Answers Q1 to Q9 in `functional-design-questions.md` in this folder, and the review follow-ups RF1 and RF2 (`functional-spec.md` section 13).

## Rules (source of truth)

```yaml
rules:
  # ---------- BR1 Session, gates and what is kept ----------
  - id: BR1.1
    statement: "Every operation works on a session ID that family-ui has already resolved, with the consent and declaration gates passed."
    category: authorization
    appliesTo: "every C8 operation"
    trigger: "any call"
    logic: "IF the session's deletion has started THEN refuse every write with SESSION_INVALID (contracts BR5.9). This unit never reads the session cookie and never checks gates itself (ADR-004)."
    violation: "A write after deletion started is refused and leaves nothing behind."
    source: "C1, C8; CN-6; ADR-004"
  - id: BR1.2
    statement: "No record, log line, error or alert holds a file's bytes, its name, the media type the browser claimed, a password, a printed title or any other text of a file."
    category: constraint
    appliesTo: "UploadedFile, Page, every log event of this unit, the renderer's requests and logs"
    trigger: "every write and every log line"
    logic: "The file name and claimed media type are used only at announce for the type suggestion (BR6.2) and then dropped. The password goes only to the isolated renderer, on its standard input, for one attempt (BR5.1). The page-1 text and the printed title are used once for the type (BR6.2, BR6.3) and dropped. Logs carry only event names, codes, IDs of non-session kinds, counts and durations (contracts NFR8.1)."
    violation: "The marker test (BR8.7) finds a synthetic marker, file name or password in no store, log or error."
    source: "FR2.3, FR4.9; AC2.8.2, AC7.5.4"
  - id: BR1.3
    statement: "The first file cannot be added until 'When are you checking?' is answered."
    category: validation
    appliesTo: "announceFile; DocumentChecklist.billStage"
    trigger: "a file is announced"
    logic: "IF the session's DocumentChecklist has no billStage THEN refuse with BILL_STAGE_REQUIRED."
    violation: "Nothing is stored."
    source: "AC2.11.1; FR4.10"
  - id: BR1.4
    statement: "The answer to 'When are you checking?' can be changed and read back at any time until the session ends; the new value is used by the checklist at once and by bill-analysis on the next bill-model build."
    category: policy
    appliesTo: "setBillStage, checklist, billModelInputs; DocumentChecklist.billStage"
    trigger: "setBillStage; a reload of the upload or case screen"
    logic: "The value is one of still-in-hospital, at-discharge, already-paid, else VALIDATION_FAILED. A change replaces the old value. checklist answers it, so a reloaded screen shows it. billModelInputs answers it to case-processing for buildBillModel (BR11.1); family-ui asks case-processing to rebuild from the bill-model step after a change."
    violation: "A test changes the stage, reloads, and sees the new value in the checklist and in the next build."
    source: "AC2.11.1, AC2.11.2, AC2.9.2; FR4.10"
  - id: BR1.5
    statement: "Files can be added at any point until the session ends, including after the report."
    category: policy
    appliesTo: "announceFile"
    trigger: "a file is announced"
    logic: "Announcing is allowed while the session is live, whatever the job's state. After the report, family-ui asks case-processing to read from the new file (C9 startJob from read, onlyFileId)."
    violation: "A test adds a discharge summary after the report and sees it read."
    source: "FR4.11"

  # ---------- BR2 Limits ----------
  - id: BR2.1
    statement: "A session holds at most 20 files; the 20th is accepted and the 21st refused, and files already accepted stay."
    category: constraint
    appliesTo: "announceFile; UploadedFile"
    trigger: "a file is announced"
    logic: "Count the session's files that are not removed or refused and have no replacesPageId (a released file still counts). IF the count is already 20 THEN refuse with LIMIT_FILES and limit 20. Removing a file frees its place."
    violation: "Refused; nothing changes for the other files."
    source: "FR4.4; AC2.3.1, AC2.3.4"
  - id: BR2.2
    statement: "A file is at most 25,000,000 bytes; exactly 25,000,000 is accepted."
    category: validation
    appliesTo: "announceFile, appendChunk"
    trigger: "a file is announced or a chunk arrives"
    logic: "IF sizeBytes > 25,000,000 THEN refuse at announce with LIMIT_FILE_SIZE and limit 25000000, before any record exists. IF a chunk would take receivedBytes past sizeBytes THEN refuse the chunk with VALIDATION_FAILED."
    violation: "Refused; no bytes are kept."
    source: "FR4.4, D-CD16; AC2.3.2, AC2.3.4"
  - id: BR2.3
    statement: "A session holds at most 60 pages, counted on the server after a file is cut into pages; a file that would take the session past 60 is refused whole and deleted at once."
    category: constraint
    appliesTo: "completeFile, unlockPdf; UploadedFile.pageCount"
    trigger: "a file is cut into parts (BR3.8)"
    logic: "Sum pageCount over the session's files that are not removed or refused and have no replacesPageId. IF that sum plus this file's pages > 60 THEN refuse this file with LIMIT_PAGES and limit 60, set uploadState refused, and delete its bytes at once (BR8.2). Exactly 60 is accepted. A protected PDF is counted only once unlocked. A replacement is never counted (BR2.4)."
    violation: "The 55 pages already accepted stay; the 10-page PDF leaves no copy."
    source: "FR4.4; AC2.3.3, AC2.3.5"
  - id: BR2.4
    statement: "A re-upload of a page this unit asked for counts neither as a new file nor as a new page, and must be exactly one page."
    category: calculation
    appliesTo: "announceFile and completeFile with replacesPageId; BR2.1, BR2.3"
    trigger: "a re-upload is announced and completed"
    logic: "Only a page with reuploadRequested true can be replaced, else VALIDATION_FAILED at announce. The replacement file is left out of both counts, and the replaced page stays in its own file's pageCount, so the session's page count does not change. IF the replacement is cut into more than one page THEN refuse it with REPLACEMENT_NOT_ONE_PAGE and delete its bytes (BR8.2)."
    violation: "A test at 20 files and 60 pages re-uploads an unreadable page and is accepted; a 3-page PDF sent as a replacement is refused."
    source: "AC2.6.2; FR4.4"
  - id: BR2.5
    statement: "Every limit refusal names the limit in plain words and leaves every accepted file as it was."
    category: policy
    appliesTo: "LIMIT_FILES, LIMIT_FILE_SIZE, LIMIT_PAGES"
    trigger: "a limit is hit"
    logic: "The answer carries the code, the limit value and a fixed message, for example 'You can add up to 20 files. Remove a file to add another.' No other file's state changes."
    violation: "A test hits each limit and checks the message, the limit field and the other files."
    source: "FR4.4; AC2.3.1 to AC2.3.3"

  # ---------- BR3 Upload, format and cutting into pages ----------
  - id: BR3.1
    statement: "A file is announced with its size, its SHA-256 and a grouping key, and is sent in 4 MiB chunks."
    category: validation
    appliesTo: "announceFile"
    trigger: "a file is announced"
    logic: "sizeBytes is at least 1; sha256 is 64 hex characters; groupingKey is an opaque value of at most 64 characters (CN-DI2). The answer is the fileId and chunkSize 4,194,304. The file name and claimed media type are read only for BR6.2."
    violation: "An invalid input is VALIDATION_FAILED and nothing is stored."
    source: "D-CD3, D-CD16; C1 /uploads"
  - id: BR3.2
    statement: "A chunk is accepted only at the exact offset already received, one at a time per file, so a resumed upload never repeats or skips bytes."
    category: validation
    appliesTo: "receivedOffset, appendChunk"
    trigger: "a chunk arrives or the offset is asked for"
    logic: "receivedOffset answers receivedBytes, the bytes durably stored. IF offset is not receivedBytes, OR another chunk of the file is being written, OR the file is not announced or receiving THEN refuse with UPLOAD_OFFSET_MISMATCH. A chunk is at most 4,194,304 bytes."
    violation: "A dropped connection resumes from the server's offset; finished files are not sent again."
    source: "D-CD3, NFR11; AC2.10.1"
  - id: BR3.3
    statement: "Announcing again a file whose upload did not finish picks it up where it stopped."
    category: policy
    appliesTo: "announceFile"
    trigger: "a file is announced with the size and SHA-256 of an announced or receiving file of the session"
    logic: "Answer the existing fileId; the screen then asks receivedOffset and sends the rest. No new record, no new place in the 20-file count."
    violation: "After a reload, re-choosing the unfinished file resumes it."
    source: "AC2.10.4; D-US16"
  - id: BR3.4
    statement: "A file is complete only when every announced byte arrived and its SHA-256 matches."
    category: validation
    appliesTo: "completeFile"
    trigger: "completeFile on a file in announced or receiving"
    logic: "IF receivedBytes is not sizeBytes OR the SHA-256 of the received bytes differs THEN delete the received bytes, set receivedBytes 0 and uploadState announced, and answer CHECKSUM_MISMATCH, so the screen sends the file again from 0. This step runs only in announced or receiving (BR3.10)."
    violation: "A corrupted upload never becomes a page."
    source: "D-CD3"
  - id: BR3.5
    statement: "Only PDF, JPEG, PNG, WebP and HEIC/HEIF files are accepted, recognised from the file's own first bytes."
    category: validation
    appliesTo: "appendChunk at offset 0, completeFile; UploadedFile.format"
    trigger: "the first chunk arrives, and again at completion"
    logic: "PDF starts %PDF-; JPEG FF D8 FF; PNG 89 50 4E 47 0D 0A 1A 0A; WebP RIFF....WEBP; HEIC/HEIF an ISO box 'ftyp' with brand heic, heix, hevc, heim, heis, mif1 or msf1. The file name and claimed media type are never used. The format is recorded on the first chunk. IF none matches THEN refuse with UNSUPPORTED_FORMAT, set uploadState refused and delete the bytes at once (BR8.2). The message names the accepted formats and says 'Save it as a PDF or a photo and try again.'"
    violation: "A .docx or a renamed ZIP is refused on its first chunk; other files stay."
    source: "Q9 A; FR4.2; AC2.1.2, AC2.1.4"
  - id: BR3.6
    statement: "A file identical to one already uploaded in the session is not stored again and not counted."
    category: validation
    appliesTo: "announceFile"
    trigger: "a file is announced with the size and SHA-256 of a locked, splitting, complete or released file of the session"
    logic: "Refuse with ALREADY_UPLOADED, naming the existing fileId in the error (CN-DI2) so the screen can point to it. Nothing is stored."
    violation: "Choosing the same file twice leaves one file."
    source: "Q5 A; AC2.5.3"
  - id: BR3.7
    statement: "A file the isolated renderer cannot open, or cannot clean, within its limits is refused."
    category: validation
    appliesTo: "completeFile, unlockPdf"
    trigger: "the renderer answers that the file is damaged, is not what its first bytes say, still carries active content after cleaning, or runs past its time or memory limit twice"
    logic: "A renderer time-out or memory breach is retried once; a second breach, or any other failure, refuses the file with FILE_DAMAGED, sets uploadState refused and deletes the bytes at once (BR8.2). The message is 'This file could not be opened. Save it again as a PDF or a photo and try again.'"
    violation: "A truncated PDF, and a synthetic PDF that hangs the renderer, are refused and leave no copy."
    source: "Q3 A, RF1 A; FR4.2"
  - id: BR3.8
    statement: "Every file is cut into one-page parts inside the isolated renderer: a PDF into one-page PDFs that keep their text and carry no active content, a photo or screenshot into one cleaned image, a HEIC/HEIF photo converted to JPEG."
    category: calculation
    appliesTo: "completeFile, unlockPdf; StoredBytes, Page, UploadedFile.pageCount"
    trigger: "a complete file that is not protected, or a protected PDF once unlocked"
    logic: "The renderer (CN-DI5) runs as a separate process with no network, no credentials and no access to other files, one file per call, under a time and a memory limit. For a PDF it answers the page count, whether it is encrypted, the text at the top of page 1 (at most 500 characters, for BR6.2 only), and one one-page PDF per page built from that page's content alone, without scripts, attachments, forms, open actions or link actions. For a photo it checks that the image decodes, removes its metadata (including location) and answers one part. A HEIC/HEIF photo is decoded and re-encoded as JPEG. One Page record is made per part, numbered in order. Then the original's bytes are deleted, so only the parts remain, except in a closed-beta session with beta consent, where the original waits for the hand-over (BR8.5). Limits are applied next (BR2.3, BR2.4)."
    violation: "A test cuts synthetic PDFs (one with a script and an attachment), photos with location metadata and a HEIC photo, and checks the parts, their text, the stripped content and the page count; a renderer with network access fails its start-up check."
    source: "Q3 A, RF1 A; Q9 A; AC2.3.5, AC7.5.6"
  - id: BR3.9
    statement: "The files of a session can be listed without names, so a reloaded screen shows what was already received."
    category: policy
    appliesTo: "listFiles (CN-DI2)"
    trigger: "the upload screen opens"
    logic: "Answer each file that is not removed: fileId, documentId, position, uploadState, refusalCode, receivedBytes, sizeBytes, sha256, documentType, typeSource, pageCount, passwordProtected and attempts left. The screen matches re-chosen files by SHA-256 and size and asks only for the files that did not finish."
    violation: "After a reload, finished files are shown as uploaded and only unfinished ones are asked for."
    source: "AC2.10.4"
  - id: BR3.10
    statement: "Completing, unlocking and removing a file answer by its current state, so a retried call after a lost answer never harms a good file."
    category: validation
    appliesTo: "completeFile, unlockPdf, removeFile"
    trigger: "any of these calls"
    logic: "completeFile: in announced or receiving, run the completion (BR3.4); in splitting, wait for the cut under way and answer its outcome; in complete or released, answer success again; in locked, answer PASSWORD_REQUIRED; in refused, answer its refusalCode; in removed, NOT_FOUND. unlockPdf: only in locked; in refused with PASSWORD_ATTEMPTS_USED answer that code; in complete or released answer success; otherwise VALIDATION_FAILED. removeFile: in splitting, wait for the cut, then remove; in removed, answer success again."
    violation: "A test calls completeFile twice on a complete file and on a released file; parts and records are unchanged."
    source: "NFR11; contracts BR5.4"
  - id: BR3.11
    statement: "The checks that read and then change a session's files run one at a time per session."
    category: constraint
    appliesTo: "announceFile, completeFile, unlockPdf, removeFile, setDocumentType"
    trigger: "any of these calls"
    logic: "Each call takes the session's intake lock before it reads counts, fingerprints or states and releases it after its write, so two parallel announces cannot both pass the 20-file check and two completions cannot both pass the 60-page check. The renderer call itself runs outside the lock; the page limit is checked again under the lock when its answer arrives."
    violation: "A test announces 21 files in parallel and gets exactly one LIMIT_FILES; two parallel completions that would pass 60 pages together leave one refused."
    source: "FR4.4"

  # ---------- BR4 Documents and page order ----------
  - id: BR4.1
    statement: "Photos taken in one camera run, or chosen together in one picker choice, form one document in the order taken or chosen."
    category: calculation
    appliesTo: "announceFile, appendChunk at offset 0; UploadedDocument, UploadedFile.announceSeq"
    trigger: "a file's first chunk shows it is a photo"
    logic: "At announce the file records its groupingKey and an announce sequence number. On the first chunk, once the format is known, a photo joins the session's photo document for its groupingKey, or a new one. Its position is its rank by announce sequence among the document's photos, so photos whose first chunks arrive out of order keep the order taken."
    violation: "Eight photos of one run become one document with positions 1 to 8 in the order taken."
    source: "Q4 A; AC2.1.2, AC2.2.2"
  - id: BR4.2
    statement: "A PDF is always a document of its own."
    category: constraint
    appliesTo: "UploadedDocument.kind"
    trigger: "a file's first chunk shows it is a PDF"
    logic: "A PDF gets its own document of kind pdf, whatever its groupingKey; the photos of that groupingKey are unaffected because a file is placed in a document only once its format is known (BR4.1). A replacement never starts a document (BR7.4)."
    violation: "A PDF chosen together with photos becomes its own document; the photos keep positions 1 to n."
    source: "Q4 A"
  - id: BR4.3
    statement: "Once read, the pages of a document are put in the order of their printed page numbers when every read page carries one."
    category: calculation
    appliesTo: "UploadedDocument.pageOrder, Page.detectedOrder"
    trigger: "reading results arrive for every page of a document (BR7.1)"
    logic: "IF every read page of the document has a printed page number THEN pageOrder sorts the pages by that number, a page whose number repeats an earlier one going straight after it (bill-analysis decides whether it is a copy, BR7.6). OTHERWISE pageOrder keeps the order given. Unreadable and failed pages keep their given position."
    violation: "Shuffled synthetic pages marked 1 to 4 come out in order; a set with page 2 photographed twice is still ordered."
    source: "Q4 A; FR4.6; AC2.5.4"
  - id: BR4.4
    statement: "When the order used differs from the order given, the family is shown the order used."
    category: policy
    appliesTo: "PagePrompt out-of-order"
    trigger: "pageOrder differs from position order"
    logic: "Set orderChanged and raise one out-of-order prompt for the document, with the printed page numbers in the order used."
    violation: "The prompt shows the order used; an already-ordered document raises none."
    source: "AC2.5.4"
  - id: BR4.5
    statement: "Pages are handed to case-processing in document order, each with its document and its current type, and only while their bytes are held."
    category: calculation
    appliesTo: "pagesToProcess, pageImage"
    trigger: "case-processing asks for pages"
    logic: "Answer only pages whose file is complete and whose part is still in the store, ordered by document, then pageOrder or position, with fileId, pageId, pageNumber, documentId and documentType (documentId is additive, CN-DI2). A replacement's page takes the replaced page's place in that order. pageImage answers NOT_FOUND for any other page. Bill-analysis joins the pages of one document (CN-DI1)."
    violation: "Released, refused and swept files' pages are never answered; pages of one document arrive together and in order."
    source: "C8 pagesToProcess; bill-analysis BR3.3"

  # ---------- BR5 Protected PDFs ----------
  - id: BR5.1
    statement: "A protected PDF is held locked until the family types its password; the password is used for one attempt only and is never stored, logged or put in an error."
    category: constraint
    appliesTo: "completeFile, unlockPdf; UploadedFile.passwordProtected"
    trigger: "the renderer finds the PDF is encrypted; unlockPdf"
    logic: "completeFile sets passwordProtected, uploadState locked and answers PASSWORD_REQUIRED; no pages are made or counted yet. unlockPdf passes the password to the renderer on its standard input, never as a command argument or in a file, for this attempt only. On success the renderer decrypts in memory and cuts the parts (BR3.8); no decrypted whole copy is written to the store. The original is deleted once the parts exist."
    violation: "The log and process-list scan finds the synthetic password nowhere; the locked file has no pages until unlocked."
    source: "FR4.9; AC2.8.1, AC2.8.2"
  - id: BR5.2
    statement: "Each wrong password counts; the family is told how many attempts are left."
    category: validation
    appliesTo: "unlockPdf; UploadedFile.wrongPasswordCount"
    trigger: "unlockPdf with a wrong password"
    logic: "Add 1 to wrongPasswordCount and answer PASSWORD_WRONG with attemptsLeft = 5 minus the count (an error field, CN-DI2)."
    violation: "The fourth wrong attempt answers attemptsLeft 1."
    source: "Q6 A; AC2.8.3"
  - id: BR5.3
    statement: "After 5 wrong passwords the file is refused, its bytes are deleted, and the family is offered to skip it; other files stay."
    category: policy
    appliesTo: "unlockPdf"
    trigger: "the fifth wrong password, and any attempt after it"
    logic: "On the fifth wrong attempt set uploadState refused with PASSWORD_ATTEMPTS_USED and delete the bytes at once (BR8.2). Any later unlockPdf answers PASSWORD_ATTEMPTS_USED. The screen replaces the password box with 'Skip this file', which removes the record (BR8.3)."
    violation: "A test types 5 wrong passwords and finds no copy of the file; the other files are unchanged."
    source: "Q6 A; AC2.8.3, AC7.5.8"
  - id: BR5.4
    statement: "A skipped protected file, or one still locked when the session ends, leaves no copy."
    category: constraint
    appliesTo: "removeFile, deleteSessionData"
    trigger: "the family skips the file, or the session ends"
    logic: "Delete the original and any part (BR8.3, BR8.4)."
    violation: "Tests skip a locked file and end a session with one; no copy remains."
    source: "AC2.8.4"
  - id: BR5.5
    statement: "A protected PDF is never handed over in the closed beta."
    category: policy
    appliesTo: "BR8.5"
    trigger: "a protected PDF in a beta session"
    logic: "IF passwordProtected THEN its original is deleted once the parts exist, as in any session, and no hand-over is made, because the password is never kept and test-set-quality could not open the file."
    violation: "A beta test with a protected PDF calls no sink."
    source: "FR4.9; FR2.11; contracts BR7.1"

  # ---------- BR6 Document types ----------
  - id: BR6.1
    statement: "Every file has exactly one document type from the fixed list; a new file starts as unclassified-bill, and all photos of one photo document share one type unless the family sets a photo apart."
    category: validation
    appliesTo: "UploadedFile.documentType; setDocumentType"
    trigger: "a file is announced, or its type is set"
    logic: "Allowed values: final-bill, interim-bill, summary-bill, pharmacy-bill, consumable-bill, unclassified-bill, implant-invoice, implant-sticker, estimate, package-letter, discharge-summary, payment-receipt, investigation-report, not-a-hospital-document (entities.md). Any other value is VALIDATION_FAILED."
    violation: "Refused."
    source: "FR4.1, FR4.5, RF2 A; bill-analysis BR3.3"
  - id: BR6.2
    statement: "At completion a type is suggested from the PDF's printed words, else from the file name, else the file stays unclassified-bill; a suggestion for a photo applies to its whole photo document."
    category: calculation
    appliesTo: "completeFile; UploadedFile.documentType, typeSource"
    trigger: "a file is cut into parts"
    logic: "Match the title-word table (BR6.7) against the text at the top of page 1 of a PDF; IF a match THEN set that type with typeSource pdf-words. ELSE match the table against the file name given at announce; IF a match THEN set it with typeSource file-name. ELSE keep unclassified-bill. For a photo, a match is applied to every photo of its document whose typeSource is none or file-name. The text and the name are dropped after matching (BR1.2)."
    violation: "Synthetic PDFs titled 'Final Bill', 'Discharge Summary' and 'Receipt' get those types; a photo named IMG_0042 stays unclassified-bill."
    source: "Q1 A, RF2 A; AC2.4.1"
  - id: BR6.3
    statement: "After reading, a type the family has not set is refined from printed titles; in a photo document, untitled photos take the type of the titled photo before them."
    category: calculation
    appliesTo: "recordReadResults; UploadedFile.documentType, typeSource"
    trigger: "reading results arrive for every page of a document"
    logic: "For each file whose page 1 has a printed title matching the title-word table (BR6.7) and whose typeSource is not family, set that type with typeSource printed-title. Then, in a photo document, each photo with no matching title and typeSource not family takes the type of the nearest titled photo before it in position, or, if none is before it, of the first titled photo after it, with typeSource printed-title. Titles are dropped after matching (BR1.2). Pages were read with the types they had then; bill-analysis uses the refined types from the next build (BR11.1)."
    violation: "Eight photos where only the first shows 'Interim Bill' all become interim-bill; a run of a bill then a titled receipt keeps the receipt's photos apart."
    source: "Q1 A, RF2 A; AC2.4.1"
  - id: BR6.4
    statement: "The family can change a type at any time, for a whole photo document or for one photo; their choice is never overwritten by the system and is used by every later check."
    category: policy
    appliesTo: "setDocumentType; UploadedFile.typeCorrectedByUser"
    trigger: "setDocumentType"
    logic: "Input: fileId, documentType and scope, which is document (the default for a photo) or file (the only value for a PDF). Set the type, typeSource family and typeCorrectedByUser on the file, or on every photo of its document for scope document. IF no page of those files has been read THEN the new type is used for reading. ELSE it reaches bill-analysis on the next build (BR11.1), and family-ui asks case-processing to rebuild from the bill-model step (BR11.2). Setting a type on a removed or refused file is NOT_FOUND."
    violation: "A test corrects a read photo document's type and sees the next bill model use it for every photo."
    source: "Q2 A, RF2 A; FR4.5; AC2.4.2"
  - id: BR6.5
    statement: "A file whose legible pages show nothing of a hospital document is flagged 'This doesn't look like a hospital document', with Remove or Keep."
    category: calculation
    appliesTo: "UploadedFile.notAHospitalDocument, keptByFamily; PagePrompt not-a-hospital-document; keepFile"
    trigger: "reading results for every page of a file have arrived"
    logic: "IF every page of the file was read (not unreadable or failed) AND no page has contentFound true AND typeSource is not family THEN set notAHospitalDocument and type not-a-hospital-document (this file only, never its document's other photos). Remove removes the file (BR8.3). Keep (keepFile) sets keptByFamily and clears the prompt; the file gives no bill content unless the family later sets another type."
    violation: "A synthetic street photo is flagged; a synthetic bill photo is not."
    source: "Q1 A; FR4.5; AC2.4.3"
  - id: BR6.6
    statement: "A document still unclassified-bill after reading asks the family to choose its type, once per document."
    category: policy
    appliesTo: "PagePrompt confirm-type"
    trigger: "reading results for every page of the document have arrived"
    logic: "IF any file of the document is unclassified-bill AND not notAHospitalDocument THEN raise one confirm-type prompt for the document until the family sets a type."
    violation: "A photographed bill with no recognisable title raises one prompt, not one per photo."
    source: "Q1 A, RF2 A; FR4.5"
  - id: BR6.7
    statement: "Titles are matched to types by a fixed table of English title words, checked in a fixed order."
    category: calculation
    appliesTo: "BR6.2, BR6.3"
    trigger: "a title, PDF top text or file name is matched"
    logic: "Case is ignored and the words must appear whole. First match wins, in this order: 'discharge summary' gives discharge-summary; 'interim bill', 'running bill', 'provisional bill', 'interim invoice' give interim-bill; 'final bill', 'discharge bill', 'final invoice', 'final settlement' give final-bill; 'summary bill', 'bill summary' give summary-bill; 'pharmacy', 'chemist', 'medical store', 'drug bill' give pharmacy-bill; 'implant invoice', 'implant bill', 'stent invoice' give implant-invoice; 'sticker' gives implant-sticker; 'consumable' gives consumable-bill; 'cost estimate', 'estimate', 'quotation' give estimate; 'package' gives package-letter; 'receipt', 'advance', 'deposit' give payment-receipt; 'laboratory', 'pathology', 'radiology', 'investigation', 'test report' give investigation-report. Nothing else matches; a title in another script matches nothing."
    violation: "Unit tests cover each row and the order (for example 'Discharge Summary' never becomes a final bill)."
    source: "Q1 A; FR4.1"

  # ---------- BR7 Reading results and page prompts ----------
  - id: BR7.1
    statement: "Only case-processing records reading results, once per page after the read step."
    category: authorization
    appliesTo: "recordReadResults (replaces recordPageQuality, CN-DI2); Page"
    trigger: "the read step finishes for a page, read, unreadable or failed"
    logic: "Input per page: pageId, readState, and when read or unreadable the legibility, the printed 'Page n of m' if any, contentFound and, for page 1, the printed title. A page not in the session is NOT_FOUND. A later result for the same page replaces the earlier one only while the page's part is still held (a job re-run before release); after release it is VALIDATION_FAILED."
    violation: "Results for a page of another session are NOT_FOUND; a result after release changes nothing."
    source: "Q1 A, Q5 A; C8 recordPageQuality"
  - id: BR7.2
    statement: "An unreadable page asks for a re-upload naming the page; a printed page that never arrived is named as missing once no page of the document is still waiting for a better copy."
    category: calculation
    appliesTo: "PagePrompt unreadable, missing-page; Page.reuploadRequested"
    trigger: "reading results arrive"
    logic: "IF readState is unreadable THEN set reuploadRequested and raise an unreadable prompt naming the document type and the page position (for example 'Page 4 of the pharmacy bill'). IF the pages of a document carry a printed total m AND some numbers from 1 to m are not among the document's printed page numbers AND no page of the document has reuploadRequested THEN raise one missing-page prompt for the document with those numbers (for example 'Page 3 of 7 is missing'). While a re-upload is pending, the missing number may be that page, so the missing-page prompt waits."
    violation: "A blurred page and a 7-page bill missing page 3 each raise their prompt; a bill with page 3 blurred raises only the unreadable prompt."
    source: "FR4.6, FR4.7; AC2.5.1, AC2.6.1"
  - id: BR7.3
    statement: "A page the reader gave up on asks for the page again, because its original is deleted after the read step."
    category: policy
    appliesTo: "Page.readState failed; PagePrompt read-failed"
    trigger: "reading results arrive with readState failed"
    logic: "The read step has already retried the page (3 attempts, contract time-limit table). Set reuploadRequested and raise a read-failed prompt naming the page ('We could not read page 4 of the pharmacy bill. Add it again to try once more.'). A re-upload replaces it as in BR7.4; skipping it is as in BR7.7. This is the retry AC3.8.3 offers, and the original is still deleted (BR8.1)."
    violation: "A forced reader failure shows the read-failed prompt; re-uploading the page reads it; no original remains."
    source: "FR7.3, FR2.3; AC3.8.3"
  - id: BR7.4
    statement: "A re-uploaded page takes the place of the page it replaces."
    category: calculation
    appliesTo: "announceFile with replacesPageId; Page.replacedByFileId"
    trigger: "the replacement file is complete"
    logic: "The replacement gets the replaced page's documentId and the replaced file's position, joins no other document and is not given a position of its own. The old page gets replacedByFileId and reuploadRequested false, and its prompt disappears. In pagesToProcess the new page stands where the old page stood (BR4.5). The new page is read like any other; if it is also unreadable or fails, it is asked for again."
    violation: "After a readable re-upload of page 4 of a PDF, the request disappears and the bill model reads the new page as page 4."
    source: "AC2.6.2"
  - id: BR7.5
    statement: "Page prompts are worked out each time the checklist is read, from the files, pages and bill-model results."
    category: calculation
    appliesTo: "checklist; PagePrompt"
    trigger: "checklist"
    logic: "Prompts: unreadable and missing-page (BR7.2), read-failed (BR7.3), out-of-order (BR4.4), not-a-hospital-document (BR6.5), confirm-type (BR6.6), duplicate-page and summary-bill (BR7.6). Removed and refused files raise none; a page whose re-upload was skipped raises none (BR7.7)."
    violation: "Each prompt kind is raised by its synthetic case and by nothing else."
    source: "Q5 A; C1 Checklist.pagePrompts"
  - id: BR7.6
    statement: "The bill model's duplicate pages and summary-only bills are passed back by case-processing and shown as prompts."
    category: calculation
    appliesTo: "recordBillModelResults (CN-DI2); DocumentChecklist.duplicatePages, summaryBillFileIds"
    trigger: "the bill-model step finishes"
    logic: "buildBillModel answers, additively (CN-DI1), the pairs of pages it found to be copies (the copy left out and the page kept, bill-analysis BR1.6, which keeps the page read first) and the file IDs of the bill documents it marked isSummaryBill. case-processing passes both here; each call replaces the earlier lists. Each copy page raises a duplicate-page prompt naming that page ('this repeats a page already uploaded; it is counted once'); a summary-only bill raises summary-bill. A fully itemised bill raises none."
    violation: "A synthetic summary-only bill raises the prompt; an itemised one does not; a page photographed twice inside one photo document marks only the copy."
    source: "Q5 A; AC2.5.3, AC2.7.1, AC2.7.3"
  - id: BR7.7
    statement: "The family can go on without a better copy of an unreadable or failed page."
    category: policy
    appliesTo: "skipReupload (CN-DI2); Page.reuploadSkipped"
    trigger: "the family chooses to continue without it"
    logic: "Set reuploadSkipped and clear reuploadRequested; the prompt disappears. Bill-analysis records the checks that needed the page as 'could not run' (page-unreadable)."
    violation: "After a skip the prompt is gone and the report lists the checks that could not use the page."
    source: "AC2.6.3"

  # ---------- BR8 Deleting originals ----------
  - id: BR8.1
    statement: "After the read step, success or failure, the file's original and every derived copy are deleted; only the records stay."
    category: constraint
    appliesTo: "releaseOriginal; StoredBytes; UploadedFile.originalDeletedAt"
    trigger: "case-processing calls releaseOriginal"
    logic: "Take the file's write slot (waiting for a chunk or cut under way), hand over in the beta when BR8.5 applies, then delete every StoredBytes of the file (original, page parts), check that none remains, set uploadState released and originalDeletedAt, and answer deleted. A second call answers deleted again (idempotent). IF deleting keeps failing THEN answer STORE_UNAVAILABLE so case-processing retries."
    violation: "Tests on synthetic bills, one forced to fail reading, find no bytes of the file after release."
    source: "FR2.3; AC7.5.1, AC7.5.2, AC7.5.6"
  - id: BR8.2
    statement: "A refused file leaves no copy; its bytes are deleted at the moment of refusal."
    category: constraint
    appliesTo: "UNSUPPORTED_FORMAT, LIMIT_PAGES, FILE_DAMAGED, PASSWORD_ATTEMPTS_USED, REPLACEMENT_NOT_ONE_PAGE, TIMED_OUT"
    trigger: "a file is refused"
    logic: "Delete every StoredBytes of the file before answering the refusal. The record stays as refused, without bytes, until the family clears it or the session ends."
    violation: "After each refusal no copy is in the store, a temporary folder, a log or an error report."
    source: "AC2.3.5, AC7.5.8"
  - id: BR8.3
    statement: "Removing a file deletes its bytes at once and keeps a record only so the bill model can drop it."
    category: policy
    appliesTo: "removeFile (C1 DELETE /uploads/{fileId}); UploadedFile.uploadState removed"
    trigger: "the family removes a file, or skips a protected one"
    logic: "Delete every StoredBytes of the file and set uploadState removed. IF the file had been read THEN it is listed as removed for bill-analysis (BR11.1) and family-ui asks case-processing to rebuild from the bill-model step. A removed file frees its places in the limits."
    violation: "A removed read file no longer contributes lines after the rebuild."
    source: "Q2 A; FR4.5; AC2.3.1"
  - id: BR8.4
    statement: "At session end every record and every byte of the session is deleted, including partial uploads, and deletion is confirmed only when nothing remains."
    category: constraint
    appliesTo: "deleteSessionData"
    trigger: "session-privacy's endSession asks every owner"
    logic: "Close the late-write guard (contracts BR5.9). A beta hand-over under way is abandoned (its call is cancelled and alert.beta-handover-failed raised), so session end never waits for it; other writes under way are waited for. Delete the session's records and its temporary folder, then check that no record and no folder remains; IF something remains THEN answer STORE_UNAVAILABLE so session-privacy retries. Deleting an empty session answers deleted."
    violation: "Tests end sessions with complete, locked, partial, splitting, mid-hand-over and released files; nothing remains."
    source: "FR2.3; contracts BR5.4, BR5.9; AC2.8.4, AC7.5.3, AC7.5.5"
  - id: BR8.5
    statement: "In the closed beta only, a read original from a session with beta consent is handed to test-set-quality before it is deleted, and is deleted whatever happens."
    category: policy
    appliesTo: "releaseOriginal; BetaHandoverSink; BetaConsentLookup (CN-DI4); UploadedFile.betaReferenceCode"
    trigger: "release of a file in a beta session"
    logic: "IF the beta is on AND BetaConsentLookup answers a betaConsentId for the session AND the file is not protected (BR5.5) THEN send its original bytes, document type and betaConsentId through acceptBetaOriginal (30 s, up to 3 retries) and keep the answered referenceCode on the file (CN-41); IF the hand-over fails or is abandoned THEN raise alert.beta-handover-failed. Then delete as in BR8.1 (contracts BR7.1, BR7.2). betaReferenceCodes (CN-DI2) answers the codes not yet shown; confirmBetaReferenceCodesShown clears them once family-ui has shown them, so a lost answer loses nothing."
    violation: "Fault-injection test: the sink fails, the alert is raised and the original is gone; a repeated read answers the code until it is confirmed."
    source: "FR2.11; ADR-014; D-CD10; R-03"
  - id: BR8.6
    statement: "In the launch configuration the beta is off, no sink is wired, and no upload path keeps an original."
    category: constraint
    appliesTo: "configuration"
    trigger: "launch configuration"
    logic: "contracts BR7.3: a launch-configuration test finds beta off, no sink, no consent lookup, and every release path deleting."
    violation: "The launch test fails the build."
    source: "FR2.11; AC9.5.3 (test-set-quality)"
  - id: BR8.7
    statement: "A marker test proves no file content outlives its file."
    category: constraint
    appliesTo: "every path of this unit, including the renderer"
    trigger: "every merge"
    logic: "Synthetic files carrying a unique marker string run through success, failed reading, refusal, removal, skip, wrong passwords, session end and the clean-up job; afterwards the marker, the file names and the password appear in no store, temporary folder, log, error report, renderer output or cache directory."
    violation: "The merge is blocked."
    source: "AC7.5.4, AC7.5.8; FR2.3"

  # ---------- BR9 The clean-up job ----------
  - id: BR9.1
    statement: "A clean-up job runs every 5 minutes on the worker."
    category: policy
    appliesTo: "ScheduledJob document-intake-sweep (C6)"
    trigger: "worker start-up registers it; every 5 minutes"
    logic: "document-intake provides the job; case-processing's worker registers and runs it (D-CD9). A failed run is reported through the contracts job driver's alert.scheduled-job-failed; the next run picks up anything missed. Logs carry counts only."
    violation: "A test runs the job with a fake worker and checks its name, its 5-minute schedule and its effects; case-processing's tests check the registration."
    source: "Q8 A; D-CD9"
  - id: BR9.2
    statement: "The job deletes the data of every session that has ended."
    category: constraint
    appliesTo: "document-intake-sweep; SessionLiveness (CN-DI4)"
    trigger: "each run"
    logic: "For every session with records or a temporary folder, ask SessionLiveness.isLive (declared in contracts, implemented by session-privacy, a contracts stand-in until then). It answers ended only when the session store was read and holds no live session with that ID; it answers unavailable on any error, time-out or missing wiring. IF ended THEN run deleteSessionData for it (BR8.4). IF unavailable THEN leave the session, apart from BR9.3."
    violation: "After a simulated crash, the left-behind folder of an ended session is gone within one run; with no liveness wired, a live upload is untouched."
    source: "Q8 A; AC7.5.3, AC7.5.5"
  - id: BR9.3
    statement: "Any file bytes older than 24 hours are deleted whatever the session's state, with an alert."
    category: constraint
    appliesTo: "document-intake-sweep; StoredBytes; UploadedFile.lastWriteAt"
    trigger: "each run"
    logic: "IF a file's lastWriteAt is more than 24 hours ago AND it still has StoredBytes THEN delete them, set the file refused with TIMED_OUT, and raise alert.document-intake.stale-original with a count only (CN-DI2)."
    violation: "A test with a clock 25 hours ahead finds the bytes deleted, the file refused and the alert raised; pagesToProcess no longer answers its pages."
    source: "Q8 A; AC7.5.5"
  - id: BR9.4
    statement: "A file left in splitting by a crash goes back to be completed again."
    category: policy
    appliesTo: "document-intake-sweep; UploadedFile.uploadState splitting"
    trigger: "each run"
    logic: "IF a file has been in splitting for more than 2 minutes with no renderer call under way THEN delete any parts already written and set it back to receiving with receivedBytes equal to sizeBytes, so the next completeFile from the screen cuts it again. The original is still held, because it is deleted only after the cut."
    violation: "A test kills the renderer mid-cut; after one run the file is receiving and a completeFile cuts it."
    source: "NFR11"

  # ---------- BR10 The document checklist ----------
  - id: BR10.1
    statement: "The checklist follows a fixed table per bill stage."
    category: calculation
    appliesTo: "checklist; DocumentChecklist"
    trigger: "checklist"
    logic: "Items are codes (CN-DI2): the DocumentType values plus itemised-bill, estimate-or-package-letter and implant-invoice-or-sticker. still-in-hospital: missing until uploaded, interim-bill; optional, pharmacy-bill, estimate-or-package-letter, payment-receipt (deposits). at-discharge: missing until uploaded, final-bill and discharge-summary; optional ('if you received any'), interim-bill (earlier interim bills), pharmacy-bill, implant-invoice-or-sticker, estimate-or-package-letter, payment-receipt. already-paid: as at-discharge, with payment-receipt missing until uploaded. The answer also carries billStage (BR1.4)."
    violation: "Each stage's synthetic case shows its table."
    source: "Q7 A; FR4.10; AC2.9.1, AC2.9.3"
  - id: BR10.2
    statement: "An item is present when a file of its type is in the session, and the lists update as files arrive."
    category: calculation
    appliesTo: "checklist"
    trigger: "checklist"
    logic: "A type is present when at least one file that is not removed or refused has it, including released files. A present item moves out of missing or optional. Pairs (estimate-or-package-letter; implant-invoice-or-sticker) are present when either type is."
    violation: "Uploading a discharge summary moves it from missing to present."
    source: "AC2.9.1"
  - id: BR10.3
    statement: "Once a summary-only bill is found, the itemised bill is added as missing."
    category: calculation
    appliesTo: "checklist; DocumentChecklist.summaryBillFileIds"
    trigger: "summaryBillFileIds is not empty"
    logic: "Add itemised-bill to missing until a final-bill or interim-bill file that is not in summaryBillFileIds is present."
    violation: "A synthetic summary-only bill adds the itemised bill as missing."
    source: "Q7 A; FR4.8; AC2.7.1"
  - id: BR10.4
    statement: "Bill-specific proof is not added to the checklist; the document checks ask for it by name in the report."
    category: policy
    appliesTo: "checklist"
    trigger: "checklist"
    logic: "The checklist never turns an optional item into missing from the bill's contents; DOC-05 (implant documentation), DOC-06 (pharmacy detail) and DOC-08 (payment evidence) name what is needed in the report."
    violation: "An implant line in the bill does not change the checklist."
    source: "Q7 A"

  # ---------- BR11 Current inputs for the bill model ----------
  - id: BR11.1
    statement: "Every bill-model build uses this unit's current bill stage, types, documents and removal list in place of what was recorded at reading."
    category: calculation
    appliesTo: "billModelInputs (CN-DI2); bill-analysis buildBillModel input documents (CN-DI1)"
    trigger: "case-processing is about to build the bill model"
    logic: "Answer billStage and, for every file that has pages read or that was removed after reading: fileId, documentId, current documentType and removed. case-processing passes billStage and the list to buildBillModel. Bill-analysis uses each file's listed type instead of the one stored with its readings, joins the pages of one documentId into one bill document when they share a type, and leaves out removed files; an investigation report and a not-a-hospital-document give no bill content (bill-analysis BR3.3)."
    violation: "A test reads a file as interim-bill, corrects it to final-bill, rebuilds, and the final bill becomes primary; eight photos of one bill with no bill number build one bill."
    source: "Q2 A, RF2 A; AC2.4.2, AC2.9.2"
  - id: BR11.2
    statement: "A change that the bill model must see after reading leads to a rebuild from the bill-model step, never to a second reading."
    category: policy
    appliesTo: "setDocumentType, removeFile, keepFile, setBillStage after reading"
    trigger: "the change is recorded"
    logic: "family-ui asks case-processing to re-run from the bill-model step (C9 startJob gains from bill-model, CN-DI1). No page is read again; the original was already deleted (BR8.1)."
    violation: "A type correction after reading makes no reader call."
    source: "Q2 A; FR2.3"
```

## Rules summary

| Group | Rules | What they settle |
|---|---|---|
| BR1 Session and what is kept | BR1.1 to BR1.5 | Resolved sessions only; no names, passwords or text kept; stage answered first, changeable and read back; files added until the end |
| BR2 Limits | BR2.1 to BR2.5 | 20 files, 25,000,000 bytes, 60 pages counted after cutting; re-uploads free and one page only; refusals name the limit |
| BR3 Upload and cutting | BR3.1 to BR3.11 | 4 MiB chunks at exact offsets; resume; checksum; five formats from the first bytes; identical files refused; damaged or uncleanable files refused; one-page parts cut in the renderer; nameless file list; answers by state; one change at a time per session |
| BR4 Documents and order | BR4.1 to BR4.5 | One camera run or picker choice is one document, placed once the format is known; a PDF alone; printed page numbers set the order; pages handed over in order while held |
| BR5 Protected PDFs | BR5.1 to BR5.5 | Password once, on the renderer's input, never kept; 5 attempts; no copy after skip or session end; never handed over in the beta |
| BR6 Document types | BR6.1 to BR6.7 | Fixed list; one type per photo document; suggested from PDF words or name; refined from printed titles; family's choice wins; not-a-hospital-document; one confirm-type per document; the title-word table |
| BR7 Reading results and prompts | BR7.1 to BR7.7 | Results from case-processing only; unreadable and missing pages named; failed pages asked for again; re-upload takes the old page's place; prompts derived; duplicates and summary bills from the bill model; skip |
| BR8 Deleting originals | BR8.1 to BR8.7 | Delete after reading in every case; refused files leave nothing; removal; session end, never held up by the beta; beta hand-over then delete; launch configuration; marker test |
| BR9 Clean-up job | BR9.1 to BR9.4 | Every 5 minutes; ended sessions deleted, unavailable answers left alone; 24-hour cap with alert; stuck cuts restarted |
| BR10 Checklist | BR10.1 to BR10.4 | Fixed table per stage with item codes; present as files arrive; itemised bill after a summary bill; bill-specific proof left to the report |
| BR11 Inputs for the bill model | BR11.1 to BR11.2 | Current stage, types, documents and removals on every build; rebuild, never re-read |
