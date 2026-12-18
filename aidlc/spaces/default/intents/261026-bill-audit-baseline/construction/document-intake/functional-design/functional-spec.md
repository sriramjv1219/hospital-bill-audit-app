# Functional Specification — document-intake (U3)

This file is the source of truth for the unit's workflows and state machines. The data shapes are in `entities.md` and the decision logic in `rules.md`; the entity diagram and the rules summary below are derived from them. The unit runs on the server. family-ui (U8) calls it through the C1 upload routes, case-processing (U5) through C8 (`pagesToProcess`, `pageImage`, `billModelInputs`, the reading and bill-model results and `releaseOriginal`), and session-privacy (U2) through `SessionDataOwner` (C6). It calls test-set-quality (U10) only through `BetaHandoverSink`, session-privacy only through the contracts interfaces `SessionLiveness` and `BetaConsentLookup`, and the isolated renderer for every file it opens. It never reads a page's contents itself and never calls bill-analysis (ADR-002).

## Sources

- Unit definition and boundaries: `inception/units-generation/unit-of-work.md`, U3; story assignment: `inception/units-generation/unit-of-work-story-map.md`. Stories and acceptance criteria: `inception/user-stories/stories.md` (US2.1, US2.3 to US2.11, US7.5; AC3.8.3).
- Component behaviour: `inception/domain-design/components.md` (DocumentIntake, the isolated renderer); ADR-002, ADR-004, ADR-014 in `inception/domain-design/decisions.md`.
- Contracts: C1 upload routes, C3, C6, C8, C9, C10, D-CD3, D-CD8, D-CD9, D-CD10, D-CD16, the time-limit and retry table, the event registry and change notes CN-6, CN-8, CN-20, CN-41 in `inception/contract-design/contract-summary.md`; the built shapes in `contracts/server/schemas/shapes.ts` and `operations.ts`. Build order: `inception/delivery-planning/bolt-plan.md`, Bolts 27 to 30.
- Requirements FR2.3, FR2.11, FR4.1 to FR4.11, FR7.3, NFR8, NFR11 in `inception/requirements-analysis/requirements.md`.
- What bill-analysis does with pages and types: `construction/bill-analysis/functional-design/rules.md` (BR1.6, BR3.3 to BR3.5, BR14.2 DOC-01, BR14.3 DOC-02), `units/bill-analysis/builder/documents.ts` and `pages.ts`.
- The stand-in being replaced: `contracts/standins/documentIntake.ts`; the renderer built for test-set-quality: `renderer/src/main.ts`, `renderer/src/render.ts`.
- Answers Q1 to Q9: `functional-design-questions.md` in this folder. Review follow-ups RF1 and RF2: section 13.

## 1. Scope and boundaries

| In this unit | Not in this unit |
|---|---|
| Receiving files in chunks, resuming, checking size, checksum and format | The upload, camera and checklist screens (family-ui, U8) |
| The 20-file, 25,000,000-byte and 60-page limits | Session cookies, consent and declaration gates (session-privacy, U2; family-ui) |
| Cutting files into one-page parts in the isolated renderer, cleaning them, HEIC conversion, unlocking protected PDFs | Reading pages (bill-analysis, U4, through the reader adapter, C3) |
| Documents, page order, document types and the "When are you checking?" answer | Joining pages into a bill, duplicate detection, summary-bill detection, document checks (bill-analysis) |
| Page prompts and the document checklist | The job that reads and checks (case-processing, U5) |
| Deleting originals after reading, at refusal, on removal and at session end; the clean-up job | Storing beta bills (test-set-quality, U10) |
| The closed-beta hand-over call | The beta consent screen and its record (family-ui, session-privacy) |

The unit keeps no file name, no password and no page text (BR1.2). What it keeps per file is in `entities.md`: size, checksum, format, page count, type, states and timestamps.

## 2. Upload workflows

Every call that reads and then changes a session's files takes the session's intake lock first (BR3.11). The renderer call runs outside the lock, and its answer is applied under the lock.

### W1 Answer "When are you checking?" (`setBillStage`)

1. family-ui sends the answer. The input is strict (`still-in-hospital`, `at-discharge`, `already-paid`), else VALIDATION_FAILED.
2. The unit creates the session's DocumentChecklist if it has none, and sets `billStage` and `billStageSetAt` (BR1.4). `checklist` answers it back, so a reloaded screen shows it.
3. If pages were already read, family-ui asks case-processing to rebuild from the bill-model step (BR11.2). Nothing is read again.

### W2 Announce a file (`announceFile`)

Input: `sessionId`, `fileName`, `sizeBytes`, `sha256` and `mediaType` as in C1, plus `groupingKey` and optionally `replacesPageId` (CN-DI2). The file name and the claimed media type are used only in step 5 and never stored; the format is decided from the file's own bytes (BR3.5).

1. Refuse with BILL_STAGE_REQUIRED if the bill stage is not answered (BR1.3).
2. Refuse with LIMIT_FILE_SIZE if `sizeBytes` is over 25,000,000 (BR2.2).
3. If a file of the session has the same `sha256` and `sizeBytes`:
   - and is `announced` or `receiving`, answer its `fileId` and stop: this is a resume (BR3.3);
   - and is `locked`, `splitting`, `complete` or `released`, refuse with ALREADY_UPLOADED naming that file (BR3.6).
4. If `replacesPageId` is given, the page must have `reuploadRequested`, else VALIDATION_FAILED; the new file is left out of both limits (BR2.4). Otherwise refuse with LIMIT_FILES if the session already holds 20 counted files (BR2.1).
5. Match the file name against the title-word table and keep only the result, in memory, until completion (BR6.2). Drop the name.
6. Create the UploadedFile in `announced` with its `groupingKey`, the next `announceSeq`, `documentType` `unclassified-bill` and `typeSource` `none`. It is not yet in a document: that waits for its first bytes (W3 step 4).
7. Answer `fileId` and `chunkSize` 4,194,304.

### W3 Send chunks and resume (`receivedOffset`, `appendChunk`)

1. Before sending, and after any break, family-ui asks `receivedOffset` and sends from there (BR3.2).
2. Each chunk arrives with its offset. The late-write guard is entered first; if the session's deletion has started the chunk is refused with SESSION_INVALID and nothing is written (contracts BR5.9).
3. Refuse with UPLOAD_OFFSET_MISMATCH if the offset is not `receivedBytes`, another chunk is in progress, or the file is not `announced` or `receiving`.
4. On the chunk at offset 0, check the first bytes against the five formats (BR3.5). If none matches, refuse with UNSUPPORTED_FORMAT, set the file `refused`, delete the bytes and stop (BR8.2). Otherwise record the format and place the file: a PDF in a new document of its own; a photo in its `groupingKey`'s photo document, or a new one; a replacement in the replaced page's document (BR4.1, BR4.2, BR7.4). A photo's position is its rank by `announceSeq`, so photos keep the order taken even when their first chunks arrive out of order.
5. Append the bytes durably, then raise `receivedBytes` and `lastWriteAt`, and set the file `receiving`. A crash before the raise loses at most that chunk, which is sent again.

After a page reload, family-ui calls `listFiles` (BR3.9), shows what is done, and asks the family to choose again only the unfinished files; re-announcing one resumes it (W2 step 3).

### W4 Complete a file (`completeFile`)

The answer depends on the file's state (BR3.10): a retried call never harms a good file.

1. In `complete` or `released`, answer success again. In `locked`, answer PASSWORD_REQUIRED. In `refused`, answer its refusal code. In `removed`, NOT_FOUND. In `splitting`, wait for the cut under way and answer its outcome. Otherwise (`announced`, `receiving`) continue.
2. Refuse with CHECKSUM_MISMATCH if `receivedBytes` is not `sizeBytes` or the SHA-256 of the stored bytes differs; the bytes are deleted, `receivedBytes` set to 0 and the file returned to `announced`, so family-ui sends again from 0 (BR3.4).
3. Check the format again on the whole file (BR3.5).
4. Set the file `splitting` with `splitStartedAt`, and send it to the renderer (section 2a). The renderer answers one of:
   - **encrypted PDF**: set `passwordProtected`, `locked`, answer PASSWORD_REQUIRED (W5);
   - **cannot open or clean, or over its limits twice**: refuse with FILE_DAMAGED and delete the bytes (BR3.7);
   - **cut**: the page count, one part per page and, for a PDF, the text at the top of page 1.
5. Under the lock, apply the limits. A replacement with more than one page is refused with REPLACEMENT_NOT_ONE_PAGE (BR2.4). A file that would take the session over 60 pages is refused with LIMIT_PAGES (BR2.3). Either way its parts and original are deleted.
6. Create one Page per part, in `waiting`, numbered from 1. Set `pageCount`. For a replacement, mark the replaced page `replacedByFileId` (BR7.4).
7. Suggest the type: from the PDF text, else the file-name match kept from W2, else stay `unclassified-bill`; a photo's suggestion applies to its whole photo document (BR6.2). Drop the text.
8. Delete the original, keeping only the parts, unless the session is a beta session with beta consent and the file is not protected, in which case the original stays until release (BR8.5).
9. Set the file `complete` and answer. family-ui shows the suggested type, which the family can change (W6).

### 2a. The isolated renderer (CN-DI5)

The renderer built for test-set-quality (`renderer/`) is a separate process with no network and no credentials that reads one request and one file on its standard input and answers on its standard output. Today it only draws a PDF page as a PNG picture or counts pages. This unit adds intake modes; test-set-quality's modes stay as they are.

| Mode | Input | Answer |
|---|---|---|
| `intake-inspect` | the file | format, page count, encrypted or not, text at the top of page 1 (at most 500 characters, PDF only) |
| `intake-cut` | the file; for a protected PDF, the password on standard input after the request line, never as an argument | one part per page; for a PDF also the page-1 text; or `wrong-password`, `damaged` |

- **PDF parts** are made with qpdf (free, Apache-2.0): each page is copied into a new one-page PDF built from that page alone, so document-level scripts, attachments, forms and open actions are not carried over; link and action annotations on the page are removed. The part keeps the page's text layer, so the reader reads a digital PDF as a digital PDF and the 95% digital-PDF target is not put at risk. A part that still carries active content after cleaning makes the whole file `damaged`.
- **Protected PDFs** are decrypted in the renderer's memory with the one password given, and cut straight away; no decrypted whole copy is written anywhere.
- **Photos** (JPEG, PNG, WebP) are checked to decode and re-saved without their metadata, including location. **HEIC/HEIF** photos are decoded with a free decoder (libheif) and saved as JPEG.
- **Limits:** one file per call, a time limit (30 seconds working value) and a memory cap, both set in NFR Design. A breach is retried once, then the file is `damaged` (BR3.7).
- **Logs** carry the mode, the outcome and counts only, never the password, text or bytes (BR1.2).

The reader contract (C3) receives each part as it is: a one-page PDF or an image. If the reader adapter does not yet accept one-page PDFs, that is part of CN-DI1.

### W5 Unlock a protected PDF (`unlockPdf`)

1. By state (BR3.10): `refused` with PASSWORD_ATTEMPTS_USED answers that code; `complete` or `released` answers success; anything but `locked` is VALIDATION_FAILED.
2. Set `splitting` and call the renderer's `intake-cut` with the password on its standard input, for this attempt only. The password is never stored, logged or put in an error (BR5.1).
3. **Wrong password:** return the file to `locked` and add 1 to `wrongPasswordCount`. If it is now 5, delete the bytes, set the file `refused` with PASSWORD_ATTEMPTS_USED and answer that code; family-ui offers "Skip this file". Otherwise answer PASSWORD_WRONG with `attemptsLeft` (BR5.2, BR5.3).
4. **Right password:** continue from W4 step 5. The original is deleted once the parts exist, also in a beta session, because a protected file is never handed over (BR5.5).

### W6 Set or correct a document type (`setDocumentType`)

1. The type must be on the fixed list (BR6.1); a removed or refused file is NOT_FOUND. `scope` is `document` (the default for a photo) or `file` (the only value for a PDF).
2. Set the type, `typeSource` `family` and `typeCorrectedByUser` on the file, or on every photo of its document. The system never changes them again (BR6.4).
3. If no page of those files has been read, the type is used when reading. Otherwise family-ui asks case-processing to rebuild from the bill-model step, and bill-analysis uses the new type through `billModelInputs` (BR11.1, BR11.2).

### W7 Remove or keep a file (`removeFile`, `keepFile`)

1. `removeFile` (C1 `DELETE /uploads/{fileId}`): in `splitting`, wait for the cut; then delete every stored byte of the file and set `removed` (BR8.3). A second call answers success. The file stops counting in the limits and raises no prompt.
2. If the file had pages read, it is listed as removed in `billModelInputs`, and family-ui asks case-processing to rebuild from the bill-model step. Skipping a refused or locked protected file is a removal.
3. `keepFile` answers the not-a-hospital-document prompt with Keep: it sets `keptByFamily` and clears the prompt (BR6.5).

## 3. Reading workflows (with case-processing)

### W8 Hand pages to reading (`pagesToProcess`, `pageImage`)

1. case-processing asks `pagesToProcess`. The unit answers only pages of `complete` files whose part is still in the store, in document order with `documentId` and the current `documentType`; a replacement's page stands where the replaced page stood (BR4.5).
2. For each page, case-processing asks `pageImage` and passes the part and type to bill-analysis's `readPage`. Any other page answers NOT_FOUND.
3. Files still `locked`, `announced`, `receiving` or `splitting` give no pages, so a job started while a file is being unlocked reads the others; family-ui starts a read of that file once it is complete (C9 `onlyFileId`).

### W9 Record reading results (`recordReadResults`)

Replaces `recordPageQuality` (CN-DI2). case-processing calls it once per page after `readPage` answers, read, unreadable or failed; the read step has already retried a failing page three times (contract time-limit table).

1. Set the page's `readState`, `legibility`, printed page number and total, and `contentFound` (BR7.1). A second result replaces the first only while the page's part is held.
2. When every page of a document has a result: refine types from printed titles, untitled photos taking the type of the titled photo before them, unless the family set them (BR6.3). Drop the titles. Then flag not-a-hospital-document per file (BR6.5), or ask once for the document's type (BR6.6), and work out the page order (BR4.3, BR4.4).
3. Unreadable pages and failed pages set `reuploadRequested` and raise their prompts (BR7.2, BR7.3). A missing-page prompt waits until no page of the document is waiting for a better copy (BR7.2).

### W10 Release the original (`releaseOriginal`)

case-processing calls it for every file after its pages' read step, whether reading succeeded or failed, and retries on STORE_UNAVAILABLE (FR2.3).

1. Enter the late-write guard and take the file's write slot.
2. **Beta session only** (BR8.5): if the beta is on, `BetaConsentLookup` answers a `betaConsentId` for the session and the file is not protected, send its original, type and `betaConsentId` to `acceptBetaOriginal` (30 s, up to 3 retries). On success keep the `referenceCode` on the file. On any error, or if session end abandons the call (W15), raise `alert.beta-handover-failed` and go on.
3. Delete every stored byte of the file: original and page parts (BR8.1).
4. Check that no byte of the file remains. If deletion fails, answer STORE_UNAVAILABLE without changing the state, so the call is retried.
5. Set `released` and `originalDeletedAt`, and answer `{ deleted: true }`. A second call answers the same.

From now on the file's records stay (type, pages, read states) and its bytes are gone; only a re-upload can bring a page back.

### W11 Bill-model inputs and results (`billModelInputs`, `recordBillModelResults`)

1. Before every `buildBillModel`, case-processing asks `billModelInputs`: the bill stage, and every file with read pages or removed after reading, with `fileId`, `documentId`, `documentType` and `removed` (BR11.1). It passes them to `buildBillModel` (CN-DI1), which joins the pages of one document and uses the listed types.
2. After the bill-model step, case-processing passes back what `buildBillModel` now also answers (CN-DI1): the duplicate page pairs (copy left out, page kept) and the file IDs of bills marked summary-only. The lists replace the earlier ones and drive the duplicate-page and summary-bill prompts and the itemised-bill checklist item (BR7.6, BR10.3).

## 4. Prompt and checklist workflows

### W12 Re-upload a page

1. The checklist shows the unreadable or read-failed prompt naming the page ("Page 4 of the pharmacy bill", BR7.2, BR7.3).
2. The family takes a new photo or chooses a one-page file; family-ui announces it with `replacesPageId` (W2). It is counted neither as a file nor as a page, and must be exactly one page (BR2.4).
3. Once complete, it takes the old page's place in the same document and position; the old page gets `replacedByFileId` and its prompt goes (BR7.4). family-ui asks case-processing to read the new file (C9 `onlyFileId`); the rebuild that follows uses it.
4. Or the family continues without it (`skipReupload`, BR7.7): the prompt goes, and the checks that needed the page are listed as not run.

### W13 Read the checklist (`checklist`)

1. Look up the bill stage; with none, answer an empty checklist with the stage question pending.
2. Build present, missing and optional as item codes from the fixed table (BR10.1), with present worked out from the session's files (BR10.2), and add `itemised-bill` as missing after a summary-only bill (BR10.3).
3. Work out the page prompts (BR7.5) from the files, pages, documents and bill-model results.
4. Answer `{ billStage, present, missing, optional, pagePrompts }`. Prompts carry the document, the file and page where they apply, the prompt kind, missing page numbers and the order used; no text from the file.

### Checklist table (BR10.1)

| Stage | Missing until uploaded | Optional |
|---|---|---|
| still-in-hospital | interim bill | pharmacy bill; estimate or package letter; deposit receipts |
| at-discharge | final bill; discharge summary | earlier interim bills; pharmacy bill; implant invoice or sticker; estimate or package letter; payment receipts ("if you received any") |
| already-paid | final bill; discharge summary; payment receipts | earlier interim bills; pharmacy bill; implant invoice or sticker; estimate or package letter |
| any stage, after a summary-only bill | itemised bill | — |

### W14 Show beta reference codes (`betaReferenceCodes`, `confirmBetaReferenceCodesShown`)

family-ui asks for the codes not yet shown and shows them once on the beta confirmation; it then confirms, and only then are they cleared (BR8.5). A lost answer only means they are asked for again.

## 5. Deletion workflows

### W15 Session end (`deleteSessionData`)

session-privacy calls every owner when the session ends (Discard, expiry, completion), and retries until each answers deleted (contracts BR5.4).

1. Close the late-write guard so new writes get SESSION_INVALID (contracts BR5.9). Cancel any beta hand-over under way and raise `alert.beta-handover-failed`, so session end never waits up to the hand-over's retries; wait for the other writes under way (BR8.4).
2. Delete the session's UploadedFiles, UploadedDocuments, Pages and DocumentChecklist, and its temporary folder with every original, part and partial upload.
3. Check that no record and no folder remains. If something remains, answer STORE_UNAVAILABLE; session-privacy retries.
4. Answer deleted. An empty or already-deleted session answers deleted.

Reference codes not yet shown are deleted with the session; the beta bill itself is already stored by test-set-quality.

### W16 The clean-up job (`document-intake-sweep`, every 5 minutes)

1. List the sessions that have records or a temporary folder.
2. For each, ask `SessionLiveness.isLive` (CN-DI4). On `ended`, run W15 for it (BR9.2). On `unavailable`, including when no liveness is wired, leave the session for the next run.
3. Whatever the answer, delete the bytes of any file with `lastWriteAt` more than 24 hours ago, set it `refused` with TIMED_OUT, and raise `alert.document-intake.stale-original` with a count (BR9.3).
4. Set back to `receiving` any file stuck in `splitting` for more than 2 minutes with no renderer call under way, deleting its partial parts (BR9.4).
5. Log the counts only. A failed run is reported by the job driver's `alert.scheduled-job-failed` (BR9.1).

This covers a crash between receiving a file and reading it, a worker that died before release or during a cut, and a session-privacy deletion that never reached this unit.

## 6. State machine: an uploaded file

```mermaid
stateDiagram-v2
    [*] --> announced: announceFile
    announced --> receiving: first chunk accepted
    announced --> refused: first chunk not a known format
    receiving --> receiving: chunk accepted
    receiving --> announced: checksum mismatch (bytes cleared)
    receiving --> splitting: completeFile, checksum matches
    splitting --> locked: encrypted PDF
    splitting --> complete: cut within the limits
    splitting --> refused: damaged, over 60 pages, or replacement not one page
    splitting --> receiving: stuck after a crash (sweep)
    locked --> splitting: unlockPdf
    splitting --> locked: wrong password, attempts left
    splitting --> refused: fifth wrong password
    complete --> released: releaseOriginal
    complete --> refused: bytes older than 24 hours (sweep)
    announced --> removed: removeFile
    receiving --> removed: removeFile
    locked --> removed: removeFile or Skip
    complete --> removed: removeFile
    released --> removed: removeFile
    refused --> removed: Skip or clear
    removed --> [*]
    released --> [*]: session end
```

Text fallback: a file is announced, then receives chunks. A first chunk in an unknown format refuses it. A checksum mismatch at completion clears the bytes and returns it to announced, to be sent again. A complete upload goes to splitting while the renderer cuts it: an encrypted PDF becomes locked; a damaged file, one past 60 pages or a replacement of more than one page is refused; otherwise it is complete. A cut stopped by a crash is sent back to receiving by the sweep. A locked file goes to splitting with each password: a wrong password returns it to locked, the fifth refuses it, the right one completes it. A complete file is released after reading, or refused if its bytes reach 24 hours old. The family can remove a file in any state but refused, where Skip or clear removes it; removal from splitting waits for the cut. A retried completeFile, unlockPdf or removeFile in a later state answers without changing anything (BR3.10). At session end every file, in any state, is deleted with the session (W15); that transition is drawn only from released. In refused, removed and released the file has no stored bytes.

| State | Bytes held | Counts in limits | Pages handed to reading |
|---|---|---|---|
| announced, receiving | partial upload | files: yes; pages: no | no |
| splitting | original (parts being written) | files: yes; pages: no | no |
| locked | original | files: yes; pages: no | no |
| complete | parts (and the original in a beta session with consent) | yes | yes |
| released | none | yes | no |
| refused | none | no | no |
| removed | none | no | no |

A replacement (with `replacesPageId`) goes through the same states but never counts in the limits.

## 7. State machine: a page

```mermaid
stateDiagram-v2
    [*] --> waiting: file cut
    waiting --> read: result read
    waiting --> unreadable: result unreadable
    waiting --> failed: result failed
    unreadable --> replaced: re-upload complete
    unreadable --> skipped: skipReupload
    failed --> replaced: re-upload complete
    failed --> skipped: skipReupload
    read --> [*]
    replaced --> [*]
    skipped --> [*]
```

Text fallback: a page is waiting until its reading result arrives, then read, unreadable or failed. The read step's own retries happen before the result, so a failed page is final for its original, which is deleted at release. An unreadable or failed page is either replaced by a re-upload, which gives it `replacedByFileId`, or skipped. "Replaced" and "skipped" are shown by `replacedByFileId` and `reuploadSkipped`, not as new `readState` values. A job re-run before release may replace a result (BR7.1); after release a page's result is fixed.

## 8. Business scenarios (synthetic data)

| # | Scenario | Expected |
|---|---|---|
| S1 | Stage at-discharge; a 12-page synthetic PDF headed "FINAL BILL" | Complete with 12 one-page PDF parts that keep their text, type final-bill from PDF words; checklist shows final bill present and discharge summary missing |
| S2 | Eight phone photos in one camera run; only the first shows the title "Interim Bill" | One document with positions 1 to 8; after reading, all eight become interim-bill and bill-analysis builds one interim bill from them (BR6.3, BR11.1) |
| S3 | A camera run of a bill (photos 1 to 3, first titled "Final Bill") then a receipt (photo 4, titled "Receipt") | Photos 1 to 3 final-bill, photo 4 payment-receipt |
| S4 | 20 files accepted, a 21st announced; 21 announced in parallel | LIMIT_FILES, limit 20; the 20 stay; in parallel, exactly one is refused |
| S5 | 55 pages accepted, a 10-page PDF completed | LIMIT_PAGES, limit 60; the PDF's bytes are deleted; the 55 stay |
| S6 | A file of exactly 25,000,000 bytes, then one of 25,000,001 | First accepted; second refused at announce with LIMIT_FILE_SIZE |
| S7 | A .docx renamed to bill.pdf | UNSUPPORTED_FORMAT on the first chunk; no bytes kept |
| S8 | Connection drops at 12 MB of a 20 MB file; the page reloads | `listFiles` shows it receiving at 12,582,912; re-choosing it resumes from there |
| S9 | The same PDF chosen twice; completeFile retried on a complete file | ALREADY_UPLOADED on the second announce; the retried completion answers success and changes nothing |
| S10 | A protected PDF, four wrong passwords then the right one | attemptsLeft 4, 3, 2, 1; then cut; the password appears in no log, error or process list |
| S11 | A protected PDF, five wrong passwords | PASSWORD_ATTEMPTS_USED; bytes gone; Skip removes it; other files unchanged |
| S12 | A PDF with a script and an attachment; a photo with location data; a HEIC photo | Parts carry no script, attachment or location; the HEIC photo becomes a JPEG part |
| S13 | A 7-page bill with pages marked 1, 2, 4 to 7 | Missing-page prompt "Page 3 of 7"; bill-analysis's DOC-02 also notes it in the report |
| S14 | A 7-page bill where page 3 is blurred | Only the unreadable prompt for page 3; no missing-page prompt until it is replaced or skipped |
| S15 | Four photos marked "Page 3 of 4", "1 of 4", "4 of 4", "2 of 4" | Read in order given; pageOrder by printed number; out-of-order prompt shows 1 to 4 |
| S16 | A blurred pharmacy page re-uploaded at 20 files and 60 pages | Unreadable prompt "Page 4 of the pharmacy bill"; the clear re-upload is accepted, takes page 4's place and counts nothing; a 3-page PDF as replacement is refused |
| S17 | The reader fails on one page after its retries | Read-failed prompt naming the page; the original is deleted; re-uploading the page reads it (AC3.8.3) |
| S18 | A photo of a street | not-a-hospital-document with Remove or Keep |
| S19 | A summary-only bill | Summary-bill prompt; itemised bill added to missing |
| S20 | A page photographed twice in one camera run | Only the copy page raises duplicate-page; it is counted once |
| S21 | A photo document read as interim-bill corrected to final-bill | All its photos change; rebuild from the bill-model step; final bill becomes primary; no reader call |
| S22 | Reading fails on a whole file | Released anyway; no bytes remain |
| S23 | Beta session; sink answers a reference code; the first read of the codes is lost | Code kept until confirmed shown; original deleted after hand-over |
| S24 | Beta session; sink fails three times, or the session ends mid-hand-over | `alert.beta-handover-failed`; original deleted; session end does not wait |
| S25 | Worker crashes during a cut, and later after a file is complete; session ends | The sweep sets the cut file back to receiving; after session end, within one run, the folder is gone |
| S26 | No session liveness wired; a live upload in progress | The sweep leaves it alone; only the 24-hour cap applies |
| S27 | Marker test across S1 to S26 | The marker, file names and passwords appear in no store, log, error, renderer output or cache folder |

## 9. Error handling and recovery

| Situation | Code | Recovery |
|---|---|---|
| Bill stage not answered | BILL_STAGE_REQUIRED (new) | family-ui shows the question first |
| Limits | LIMIT_FILES, LIMIT_FILE_SIZE, LIMIT_PAGES | Message names the limit (BR2.5) |
| Replacement of more than one page | REPLACEMENT_NOT_ONE_PAGE (new) | Send one page |
| Wrong offset or parallel chunk | UPLOAD_OFFSET_MISMATCH | Ask `receivedOffset` and continue |
| Checksum | CHECKSUM_MISMATCH | Send again from 0 |
| Unknown format | UNSUPPORTED_FORMAT (new) | "Save it as a PDF or a photo and try again" |
| Same file again | ALREADY_UPLOADED (new), with the existing `fileId` | Point to the existing file |
| Damaged file, active content that cannot be removed, or renderer over its limits twice | FILE_DAMAGED (new) | Save it again and retry |
| Protected PDF | PASSWORD_REQUIRED, PASSWORD_WRONG (with `attemptsLeft`), PASSWORD_ATTEMPTS_USED (new) | Type the password; Skip after 5 |
| Bytes older than 24 hours | TIMED_OUT (new, as a refusal code) | Add the file again |
| Unknown file, page or type value | NOT_FOUND, VALIDATION_FAILED | — |
| After deletion started | SESSION_INVALID (CN-6) | family-ui starts a new session |
| Store or renderer unavailable | STORE_UNAVAILABLE | Caller retries per the contract's retry table; release and session deletion are retried until they answer deleted |
| Beta sink error or abandoned hand-over | none to the caller | Alert, then delete (BR8.5) |
| Session liveness unavailable | none | Sweep skips the session; the 24-hour cap still applies |

No error carries a file name, a password, page text or a byte of the file (BR1.2). Every refusal that ends with a file refused has already deleted its bytes when it answers (BR8.2).

## 10. Changes to shared shapes and needs from other units

Recorded as change notes in Code Generation, in the same commit as every consumer (D-CD4). All are additive except where stated.

- **CN-DI1 (bill-analysis C10, C3, and case-processing C9):**
  - `buildBillModel` gains an optional `documents: [{ fileId, documentId, documentType, removed }]`. When given, bill-analysis uses each listed type instead of the one stored with the readings, leaves removed files out, and joins the pages of one `documentId` with the same type into one bill document when they have no bill number (in `documents.ts` the key `type|file:<fileId>` becomes `type|doc:<documentId>`). Without it, behaviour is as built.
  - `buildBillModel`'s answer gains `duplicatePages: [{ copyPageId, keptPageId }]` (from the `duplicate-page` issues of `pages.ts`, where the page read first is kept) and `summaryBillFileIds` (the files of bill documents marked `isSummaryBill`).
  - `ExtractionResult`, and the reader adapter's output in C3 and its recorded-output adapter, gain optional `printedTitle` (at most 80 characters, page 1 only) and `contentFound` (boolean). This is a narrow exception to "values read from the page are never returned": the title is used once by this unit and dropped (BR1.2, BR6.3). The reader prompt asks for both; because the prompt changes, the check-logic digest changes (CN-20) and an accuracy run is required before it goes live (team.md Testing Posture).
  - The reader adapter accepts a one-page PDF part as well as an image (section 2a), if it does not already.
  - C9 `startJob.from` gains `bill-model`: rebuild the bill model and run checks without reading (BR11.2).
- **CN-DI2 (C8 and C1):**
  - `announceFile` input gains `groupingKey` (required) and `replacesPageId?`; `fileName` and `mediaType` stay as C1 has them, used once and never stored.
  - New operations: `listFiles`, `removeFile` (C1's DELETE route maps to it), `keepFile`, `recordReadResults` (replaces `recordPageQuality`; breaking for case-processing only, which is still a stand-in), `billModelInputs`, `recordBillModelResults`, `skipReupload`, `betaReferenceCodes`, `confirmBetaReferenceCodesShown`.
  - `setDocumentType` input gains `scope` (`document` or `file`).
  - `pagesToProcess` answer gains `documentId`.
  - `checklist` answer gains `billStage`; `present`, `missing` and `optional` are item codes: the DocumentType values plus `itemised-bill`, `estimate-or-package-letter`, `implant-invoice-or-sticker`.
  - C1 `Checklist.pagePrompts` items gain `documentId`, `pageId?`, `missingPageNumbers?` and `orderUsed?`, and the kinds `read-failed` and `confirm-type`; `fileId` becomes optional for document-level prompts.
  - `ErrorInfo` gains optional `attemptsLeft` (PASSWORD_WRONG) and `fileId` (ALREADY_UPLOADED).
  - New error codes: BILL_STAGE_REQUIRED (409), UNSUPPORTED_FORMAT (415), ALREADY_UPLOADED (409), FILE_DAMAGED (422), PASSWORD_ATTEMPTS_USED (422), REPLACEMENT_NOT_ONE_PAGE (422); refusal code TIMED_OUT.
  - New C1 routes: `GET /uploads` (list), `POST /uploads/{fileId}/keep`, `POST /pages/{pageId}/skip`, `GET /beta/reference-codes`, `POST /beta/reference-codes/shown`; all state-changing routes check Origin (D-CD8).
  - Event registry: `alert.document-intake.stale-original` (count only). A failed sweep uses the existing `alert.scheduled-job-failed`.
  - `DocumentType` in contracts gains the 14 values of `entities.md`; the stand-in's `itemised-bill` is replaced by `unclassified-bill`.
- **CN-DI3 (contracts IDs):** `DocumentId` (prefix `doc_`) and `ChecklistId` (prefix `chk_`).
- **CN-DI4 (contracts interfaces, implemented by session-privacy):**
  - `SessionLiveness.isLive(sessionId) → Result<'live' | 'ended' | 'unavailable'>`: `ended` only when the session store was read and holds no live session with that ID; any error, time-out or missing wiring is `unavailable`. Until session-privacy is built (Bolts 32 to 35, after this unit's Bolts 27 to 30), a contracts stand-in answers from the stand-in session store.
  - `BetaConsentLookup.betaConsentFor(sessionId) → Result<BetaConsentId | null>`, replacing the stand-in's injected function.
  - Both keep the unit dependency map unchanged (project rule on contracts-declared interfaces).
- **CN-DI5 (renderer, owned by test-set-quality):** the intake modes of section 2a, qpdf and libheif added to the renderer image, the password on standard input, and the limits. test-set-quality's modes and tests are unchanged.
- **case-processing (U5):** calls `billModelInputs` before each build, `recordReadResults` after each read, `recordBillModelResults` after the bill-model step, `releaseOriginal` for every file after its read step, and registers `document-intake-sweep` at worker start-up (Bolt 31).
- **family-ui (U8):** sends `groupingKey`, the file's SHA-256 (computed in the browser) and the file name; shows the type suggestion, prompts and checklist; offers "Apply to all photos of this document" (scope `document`) by default; asks for a rebuild after a stage change, type change, keep or removal; shows beta reference codes once and confirms.
- **test-set-quality (U10):** `acceptBetaOriginal` as built (CN-41); the renderer change CN-DI5.

## 11. Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    DocumentChecklist ||--o{ UploadedDocument : "session has"
    UploadedDocument ||--|{ UploadedFile : "groups"
    UploadedFile ||--o{ StoredBytes : "holds until deleted"
    UploadedFile ||--o{ Page : "cut into"
    Page |o--o| UploadedFile : "replaced by"
```

Text fallback: a session has one checklist and any number of documents; a document groups one or more files in order; a file holds stored bytes (original, one-page parts) until they are deleted, and is cut into pages; an unreadable or failed page can be replaced by one re-uploaded file. A file joins a document once its format is known. Page prompts are worked out, not stored.

## 12. Rules summary (derived from `rules.md`)

| Group | Main rules |
|---|---|
| Session and what is kept | Resolved sessions; no names, passwords or text; stage first, changeable and read back; add files until the end |
| Limits | 20 files, 25,000,000 bytes, 60 pages after cutting; re-uploads free and one page only; refusals name the limit |
| Upload and cutting | 4 MiB chunks at exact offsets; resume; checksum; five formats from first bytes; identical files refused; damaged refused; one-page parts cut and cleaned in the renderer; nameless list; answers by state; one change at a time per session |
| Documents and order | One camera run or picker choice is one document, placed once the format is known; PDFs alone; printed numbers order pages; handed over in order while held |
| Protected PDFs | Password once, on the renderer's input; 5 attempts; nothing left after skip or session end; never handed over |
| Types | Fixed list; one type per photo document; suggested from PDF words or name; refined from printed titles; family wins; not-a-hospital-document; one confirm-type per document; title-word table |
| Prompts | Results from case-processing; unreadable, failed and missing pages named; re-upload takes the old page's place; duplicates and summary bills from the bill model; skip |
| Deletion | After reading in every case; at refusal; removal; session end, never held up by the beta; beta hand-over first; launch configuration; marker test |
| Clean-up | Every 5 minutes; ended sessions only; 24-hour cap with alert; stuck cuts restarted |
| Checklist | Fixed table per stage with item codes; present as files arrive; itemised bill after a summary bill |
| Inputs to the bill model | Current stage, types, documents and removals on every build; rebuild, never re-read |

## 13. Review follow-up decisions

After the first design check, two points changed what the founder had chosen and were taken back to them on 2026-12-18.

| ID | Question | Answer |
|---|---|---|
| RF1 (review R-01, refines Q3) | The built renderer only draws PDF pages as pictures; it cannot cut a PDF into one-page PDFs, unlock it, read text or convert HEIC photos. How should pages be prepared for reading? | A: extend the renderer with qpdf for one-page PDFs that keep their text, unlocking and stripping active content; photos checked and cleaned; HEIC converted with a free decoder (section 2a, BR3.7, BR3.8) |
| RF2 (review R-03, refines Q1) | Photos of one bill got their type one by one, and the built bill-analysis joins pages by type and bill number, so seven untitled photos became a separate bill. How should photos of one bill get their type? | A: one type per photo document, a type on one photo applying to the rest unless changed, and bill-analysis also joins pages by document (BR6.1 to BR6.4, BR6.6, BR11.1, CN-DI1) |

Applied directly from the design check, with no real choice: a failed page is asked for again, because its original is deleted after the read step and AC3.8.3 promises both a retry and deletion (R-02, BR7.3); the bill stage is read back by `checklist` and `billModelInputs` (R-04); every operation answers by state, stuck cuts are restarted, and swept files are refused (R-05, BR3.10, BR9.3, BR9.4); a replacement is one page, counts nothing and takes the old page's place (R-06, BR2.4, BR7.4); a file joins a document once its format is known (R-07, BR4.1, BR4.2); session liveness answers `ended` only on a positive read, and beta consent comes from a declared lookup (R-08, CN-DI4); error fields, prompt fields, checklist item codes and the alert are declared (R-09, CN-DI2); the reader change carries its adapter and accuracy run (R-10, CN-DI1); duplicates are passed as page pairs and summary bills as file IDs from the bill model (R-11, BR7.6); ordering survives a repeated page, the missing-page prompt waits for re-uploads, and reference codes are kept until shown (R-12, BR4.3, BR7.2, BR8.5); limit checks run one at a time per session and session end never waits for the beta hand-over (R-13, BR3.11, BR8.4).

## Assumptions & Open Questions

- Assumption: the temporary file store is a private folder per session on the worker's disk or an object store chosen with hosting (OQ2); this design needs only append, read, delete and "list what remains". Nothing depends on a particular host.
- Assumption: SHA-256 is computed in the browser before announce (Web Crypto). A phone that cannot hash a 25 MB file in time is a family-ui concern and is tested there.
- Assumption: the renderer's time and memory limits (30 seconds working value, a fixed memory cap) are set in NFR Design; the behaviour on breach is fixed here (FILE_DAMAGED after one retry). qpdf and the HEIC decoder are pinned to fixed versions in the renderer image like its other dependencies.
- Assumption: hospital bills at launch carry English titles, so the title-word table is English only; a title in another script falls back to confirm-type (BR6.6, BR6.7).
- Settled, not reopened: AC2.3.2 writes 25 MB as 25 × 1,048,576 bytes, but Contract Design D-CD16 later fixed "25 MB" as 25,000,000 bytes for every unit, and the built stand-in and C1 use that value. This design follows D-CD16; the refusal message says "25 MB". The story's wording is to be aligned when the stories are next touched.
- Known limit: until session-privacy is built, the sweep's liveness answers come from the contracts stand-in; the 24-hour cap protects against anything the stand-in misses.
