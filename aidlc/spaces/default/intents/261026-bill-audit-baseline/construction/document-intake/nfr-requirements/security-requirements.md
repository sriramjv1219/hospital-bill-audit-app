# Security and Privacy Requirements — document-intake (U3)

document-intake handles the most sensitive data in the product: a family's original hospital bills, with the patient's name, identifiers and medical details, as they come off the phone. Medical records are sensitive personal data under the DPDP Act (CR-R2). The unit's whole security case rests on four things:

- it opens files only inside an isolated renderer;
- it keeps no name, no password and no text;
- it deletes every original as soon as it has been read, and at session end;
- it proves that nothing is left behind.

This file turns those into testable requirements. It also records how the points carried from the design review are handled (Q1 A).

## Sources

- Inception requirements NFR7, NFR8, NFR9, NFR19, FR2.2 to FR2.4, FR2.10, FR2.11, FR4.4 and FR4.9: `inception/requirements-analysis/requirements.md`. Constraints CR-R2, CR-D1 to CR-D3: section 4 there.
- Contracts: C1 (family routes), C6 (`SessionDataOwner`, `BetaHandoverSink`), C8, D-CD8 (Origin check), D-CD16, CN-6 (late-write guard), CN-FI10 (`RATE_LIMITED`), CN-41 (`acceptBetaOriginal`): `inception/contract-design/contract-summary.md`.
- The design: `construction/document-intake/functional-design/` (functional-spec sections 2, 2a, 5 and 10; rules BR1.2, BR3, BR5, BR8, BR9). The open review points: `reviews/review-02.md`, R-03, R-06, R-09 and R-14 to R-20.
- The renderer as built: `renderer/Dockerfile`, `renderer/src/main.ts`. Its security design: `construction/test-set-quality/nfr-design/security-design.md` section 5.
- How other units set the same controls: `construction/rules-access/nfr-requirements/security-requirements.md` (rate limits counted in the store), `construction/feedback-insights/nfr-requirements/security-requirements.md` (the family rate limit, NFR7.5), `construction/contracts/nfr-requirements/security-requirements.md` (the session-data registry, NFR8.2).
- Answers Q1 to Q5 and the points applied directly: `nfr-requirements-questions.md` in this folder.

## Data classification

| Data | Where | Class | Kept for |
|---|---|---|---|
| Partial uploads, originals and one-page parts | The intake object-store area, one prefix per session | Restricted: a real bill with every identifier | Until the read step, refusal, removal or session end; at most 24 hours (BR9.3); 2 days by the lifecycle rule as a last backstop |
| A protected PDF's password | The renderer's memory, for one attempt | Restricted | The one renderer call; never written anywhere |
| File name, claimed media type, printed title, page-1 text | The web process's or renderer's memory | Restricted (may hold names) | Used once, then dropped (BR1.2, BR6.2, BR6.3) |
| Intake records: files (size, SHA-256, format, page count, type, states, timestamps), documents, pages (read state, legibility, printed numbers), checklist | The intake schema of the record store | Confidential: linked to a live session; no name and no text | Until session end (BR8.4) |
| Beta reference codes | The intake schema, until shown | Confidential | Until confirmed shown, or session end (BR8.5) |
| Rate counts (`IntakeRateCount`) | The intake schema | Internal: a session ID, a minute and a count | Until session end (NFR7.4, NFR8.3) |
| Logs and metrics | The log and alert service chosen with hosting | Internal: counts, codes and times only | As set in the contracts unit's table |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR7.1 | **Encryption.** The record store and the object-store area are encrypted at rest with keys held by the provider's key service. Every connection to them uses TLS 1.2 or later. The renderer is reached only through its standard input and output, never over a network. | Configuration review in Infrastructure Design; a connection test refuses a non-TLS connection. | NFR7 |
| NFR7.2 | **Separate stores and least privilege.** The intake records are in their own schema with their own database roles. The bytes are in their own private object-store area with their own credentials. No other unit holds a credential for either: bill-analysis gets a page only through `pageImage`, and test-set-quality gets a beta original only through `acceptBetaOriginal`. The area has no public access, no listing to anyone outside the server, and no signed or pre-authorised links. The roles are in the matrix below. | Role test: each role is refused anything outside its row; an unauthenticated and a signed-link request to the area are refused. | NFR7; Q3 A |
| NFR7.3 | **The route boundary.** Every C1 route of this unit is a REST route handler under `/api/`, rendered per request. It resolves the session through session-privacy before anything else and refuses `401 SESSION_INVALID` otherwise. It refuses `403 GATE_NOT_PASSED` until consent and declarations are recorded. It answers `Cache-Control: no-store`. Every state-changing route, including the new list, keep, skip and beta-code routes, refuses a request whose `Origin` is not our own site with `403 ORIGIN_REJECTED` (D-CD8). No answer is ever placed in a shared cache, a prebuilt page or prefetched output (FR2.10). | Route tests for each route: no session, gates missing, a foreign Origin, and the `no-store` header; a build check that none of these routes is prerendered. | NFR7; FR2.10; D-CD8 |
| NFR7.4 | **Rate limit.** <br>• Each family session may make up to 300 calls a minute across this unit's routes. Extra calls get HTTP 429 with the typed answer `RATE_LIMITED` (CN-FI10). <br>• The count is kept in the record store, in a table `IntakeRateCount` (session ID, window start, count), with a fixed one-minute window per session, so it holds across server processes, as rules-access does (its TS-6). <br>• The table is session-keyed and deleted with the session (NFR8.3). <br>• A fixed window lets up to 600 calls through in the two minutes around a window edge. This is accepted, because the limit only stops scripted abuse. | Route test: the 301st call within a minute gets 429; a call in the next minute passes; the same holds across two processes. | NFR7; applied directly; review-01 R-06 |
| NFR7.5 | **Input checks.** Every input is checked with a zod strict schema, and unknown fields are refused (`VALIDATION_FAILED`). The checks cover these fields: <br>• IDs, including `fileId`, `documentId`, `pageId` and `replacesPageId`, have their prefixed formats (`fil_`, `doc_`, `pag_`, `chk_`). <br>• `scope` is `document` or `file`; a document type is one of the fixed list. <br>• The `unlockPdf` password is a string of 1 to 1,024 UTF-8 bytes. <br>• `sizeBytes` is an integer of at least 1. <br>• `sha256` is 64 lowercase hexadecimal characters. <br>• `groupingKey` is a random token from family-ui of at most 64 URL-safe characters, never a device identifier. <br>• `fileName` is at most 255 characters and is used only for the title-word match. <br>• `mediaType` is never used to decide the format. <br>• A chunk's offset and length must match `receivedBytes` and the remaining size. | Schema tests with each malformed field; a fuzz test (fast-check) of the announce, chunk, unlock, type and skip inputs. | NFR7; BR3.1 to BR3.5; review-01 R-08 |
| NFR7.6 | **Content checks.** A file's format is decided from its own first bytes, at the first chunk and again on the whole file. A file whose received size or SHA-256 differs from its announcement is not completed (BR3.4, BR3.5). A file the renderer cannot open, or cannot clean within its limits, is refused `FILE_DAMAGED` and its bytes are deleted (BR3.7). | Unit tests with a renamed `.docx`, a truncated PDF, a PDF with a wrong checksum and a corrupt HEIC (scenarios S7, S9). | NFR7; BR3.4 to BR3.7 |
| NFR7.7 | **The isolated renderer.** Every file is opened only inside the renderer. The renderer: <br>• runs with no network, no credentials, an empty environment and no access to any file; <br>• starts no other program (Q4 A); <br>• runs under a time limit (30 s working value) and an operating-system memory limit set in NFR Design; <br>• uses WebAssembly builds of qpdf and libheif inside its own Node process, with `@napi-rs/canvas` for photos; <br>• answers only with one-page parts, a page count, an encryption flag and at most 500 characters of page-1 text. <br>**Which form may run it.** Node's permission model does not block the network, and a flaw in a native add-on can get round it (test-set-quality security-design section 5). So the network block and the memory limit must come from outside the Node process: <br>• The container form, started with `--network none`, a memory limit with swap off, a read-only file system and no capabilities, meets this on any host. <br>• The child-process form is allowed only on a host that blocks outbound network access for that process and limits its memory at operating-system level. <br>• If the chosen host gives neither, the founder accepts the risk in writing before any real bill is uploaded. That acceptance covers every family's original, not only test-set pages, and the requirement is carried to Infrastructure Design. <br>The server process never parses a file's contents itself. | Isolation test of every form that is deployed: an outbound connection, a file read and starting a program each fail inside the renderer, and a memory hog is stopped at the limit. A test that the server never imports a PDF or image parser on the upload path. The founder's written risk acceptance, when one is needed, is on file before the first real upload. | NFR7; BR3.8; Q4 A; review-01 R-01 |
| NFR7.8 | **The renderer protocol (R-14).** <br>**Request.** <br>• One header line of at most 4 KiB: the mode, the limits, the most pages allowed and a request ID. <br>• For both intake modes, a 4-byte password length always follows; it is 0 when there is no password. <br>• Then the password's UTF-8 bytes, at most 1,024. <br>• Then the file's bytes, to the end of input. <br>• The renderer refuses any input longer than 4 KiB + 4 + 1,024 + 25,000,000 bytes. <br>**Answer.** <br>• One header line of at most 16 KiB: the outcome, the page count, and the length of the page-1 text and of each part. <br>• Then the page-1 text, then each part in page order. Each part is written out as soon as it is made, and is exactly its stated length. <br>• At most 60 parts. `intake-cut` refuses a file with more pages than the header allows (outcome `too-many-pages`, with the page count) before cutting it, so the server can refuse it `LIMIT_PAGES`. <br>• An answer whose lengths do not add up, or that breaks a limit of NFR7.16, is treated as `damaged`. <br>**Password.** It is never a program argument or an environment variable, and the renderer overwrites its buffer once used. <br>**Existing modes.** test-set-quality's modes keep their framing. | Protocol tests: <br>• a request with a password and one with length 0; <br>• an answer of 60 parts; <br>• a 61-page file refused before cutting; <br>• an over-long header, password or input refused; <br>• a truncated answer refused; <br>• the password does not appear in the process list, the environment or any output (scenario S10). | NFR7; FR4.9; Q1 A (R-14); Q4 A; review-01 R-08 |
| NFR7.9 | **Active content is removed and checked (R-14).** <br>• Each PDF part is rebuilt from its page alone, so no document-level script, attachment, form, open action or outline is carried over (BR3.8). <br>• On the page itself, link, launch, JavaScript, sound, movie, rich-media and form-field annotations are removed, and the page's additional actions are dropped. <br>• After the cut, the part is checked with its object streams decompressed, never by a raw byte scan of compressed data. It must hold none of `/JS`, `/JavaScript`, `/OpenAction`, `/AA`, `/Launch`, `/URI` actions, `/EmbeddedFile`, `/RichMedia` or `/XFA`. <br>• A part that still holds any of them makes the whole file `FILE_DAMAGED`. | Unit tests with synthetic PDFs carrying each kind of active content, compressed and uncompressed (scenario S12): every part is clean, or the file is refused. | NFR7; BR3.7; BR3.8; Q1 A (R-14) |
| NFR7.10 | **Photos.** <br>• A JPEG, PNG or WebP photo must decode fully. It is re-encoded from its pixels, so no metadata, embedded thumbnail or trailing data survives. Its orientation is applied first (reliability NFR4.2). <br>• A HEIC or HEIF photo is decoded and saved as JPEG. <br>• Before decoding, the renderer reads each image's width, height and orientation from its header. This uses a small header reader written in the renderer: the JPEG SOF and EXIF segments, the PNG IHDR and eXIf chunks, the WebP VP8, VP8L and VP8X headers with its EXIF chunk, and the HEIC `ispe`, `irot` and `imir` properties through libheif. <br>• An image whose pixel count would pass the limit is refused as `FILE_DAMAGED` without being decoded. The pixel limit is set in NFR Design with the memory limit, at no less than 50 megapixels, so ordinary phone photos are never refused. | Unit tests: <br>• a photo with location and a thumbnail; <br>• a PNG with data after its end; <br>• a HEIC photo; <br>• an image of each format declaring a huge size (a pixel bomb) is refused before decoding, without exhausting memory. | NFR7; BR3.8; review-01 R-09 |
| NFR7.11 | **Passwords.** A protected PDF's password is used for one renderer call and then dropped. It is never stored, logged, put in an error, sent to another unit or kept in the browser's answer (BR5.1). After 5 wrong passwords the file's bytes are deleted and it is refused (BR5.3). An owner-password-only PDF needs no password (reliability NFR4.3). | Marker test with a marker password over scenarios S10 and S11: it appears in no store, log, error, alert, metric or renderer output. | NFR7; FR4.9; BR5 |
| NFR7.12 | **No virus scanner (Q5 A).** Uploads are not scanned with an antivirus engine. The controls are the content checks (NFR7.6), the isolated renderer (NFR7.7), the rebuilt and checked parts (NFR7.9, NFR7.10), originals never shown to anyone and deleted after reading (NFR8.2), and, in the closed beta only, test-set-quality's own checks and sandboxed quarantine view. This decision is reviewed again if any path ever shows an original to a person outside the quarantine view. | Recorded in the threat summary below; the third-party security test (NFR7.13) tries crafted files against the upload path. | NFR7; Q5 A |
| NFR7.13 | **Security testing.** The third-party security test before launch (NFR7) covers: <br>• the chunk protocol (offsets, resume, parallel chunks, checksums); <br>• the Origin check and the rate limit; <br>• the renderer with crafted PDFs, images and HEIC files (parser exploits, decompression and pixel bombs, active content); <br>• password handling; <br>• that a session's files cannot be reached from another session; <br>• deletion. | The security test report lists each item. | NFR7 |
| NFR7.14 | **Nothing sensitive in logs or errors.** No record, log line, error, alert, metric or renderer output holds: <br>• a file's bytes or name; <br>• the media type the browser claimed; <br>• a password; <br>• a printed title or any page text (BR1.2). <br>Error answers carry the code, the limit where one applies, `attemptsLeft` or `fileId` only (CN-DI2). | The marker test of NFR8.6. | NFR7; NFR8; BR1.2 |
| NFR7.15 | **Every ID is checked against the session.** Every call that takes a `fileId`, `documentId`, `pageId` or `replacesPageId` checks, in the same store query that reads it, that the ID belongs to the resolved session. Otherwise it answers `NOT_FOUND`. The answer to another session's ID is the same as the answer to an ID that does not exist: same status, same body, and no extra store or object-store work. This covers every route and in-process call of the unit: <br>• `completeFile`, `unlockPdf`, `removeFile`, `keepFile`, `setDocumentType`, `skipReupload`, `receivedOffset` and chunk receipt; <br>• `announceFile` with `replacesPageId`; <br>• `pageImage`, `recordReadResults` and `releaseOriginal`. | An automated route test in the code test suite, over every ID-taking route and call, with two synthetic sessions: each call with the other session's IDs answers exactly as with an unknown ID and changes nothing. | NFR7; review-01 R-05 |
| NFR7.16 | **Part sizes are bounded.** Cutting a PDF copies each page's shared fonts and images into every part, so parts can be much larger than the file. The renderer enforces these bounds, and the web process checks them again: <br>• each part is at most 25,000,000 bytes; <br>• all parts of one file together are at most 100,000,000 bytes [assumption]. <br>A breach makes the file `FILE_DAMAGED`, and its bytes and any parts written are deleted. The web process streams each part to the object store as it arrives and never holds the whole answer in memory. | Unit test with a synthetic 60-page PDF whose pages share one large image and one large font: it is either cut within the bounds or refused. A memory test of the answer path: a 60-part answer raises the web process's memory by less than 64 MB. | NFR7; NFR14; review-01 R-02 |
| NFR7.17 | **The renderer's security design is updated.** test-set-quality's security design (section 5) is updated for the intake modes before Code Generation: <br>• the two WebAssembly modules; <br>• the 30 s limit and the memory limit; <br>• the `intake-cut` answer with many parts and a password; <br>• the wider exposure, since every family original now passes through the renderer. <br>The update is reviewed in document-intake's NFR Design, together with CN-DI5. | The updated section and its review exist before Code Generation starts. | NFR7; Q1 A (R-14 point 3); review-01 R-01 |
| NFR8.1 | **No profile data.** The intake records hold no name, mobile number, email, login or device identifier (FR2.2). The grouping key is a random token per camera run or picker choice. A file's SHA-256 is kept only to resume and to refuse an identical file within the same session, and is deleted with the session. | Data-inventory check of the intake schema. | NFR8; FR2.2 |
| NFR8.2 | **Originals are deleted.** <br>• Every original, partial upload and one-page part is deleted after its file's read step, whether reading succeeded or failed (FR2.3, BR8.1). <br>• Its bytes are also deleted when the file is refused (BR8.2), when it is removed (BR8.3) and at session end (BR8.4). <br>• Deletion is confirmed only when a check finds no byte of the file left; otherwise the call answers `STORE_UNAVAILABLE` and is retried (reliability NFR3.8). | Deletion tests for each case, listing the object-store prefix afterwards (scenarios S17, S22, S25). | NFR8; FR2.3 |
| NFR8.3 | **Session deletion covers every entity (R-09).** Deleting a session removes: <br>• its UploadedFiles, UploadedDocuments, Pages and DocumentChecklist; <br>• its beta reference codes; <br>• its rate counts (`IntakeRateCount`); <br>• the session's whole object-store prefix. <br>The list of session-keyed entities in the contracts registry (`listSessionKeyedEntities`) includes UploadedDocument and IntakeRateCount, so the deletion list is derived from it (contracts NFR8.2). A new session-keyed table that is not in the registry fails the deletion test. | Deletion test over every registered entity; a test that fails when an intake table holding `sessionId` is missing from the registry. | NFR8; FR2.4; Q1 A (R-09) |
| NFR8.4 | **No copies.** <br>• The intake object-store area is excluded from every backup, snapshot, version and copy, including cross-region replication. Object versioning is off. A lifecycle rule deletes any object older than 2 days (Q3 A; reliability NFR3.10). <br>• The intake records are excluded from backups and point-in-time copies (Q3 A). A live replica of the record store, which a managed database may keep for availability, is allowed, because the records hold no original and the replica follows every deletion at once. <br>• Object keys hold the session's random ID and the file's and part's IDs, never a file name. | Configuration check in Infrastructure Design; a key-format unit test. | NFR8; FR2.3; Q3 A; review-01 R-12 |
| NFR8.5 | **Time caps.** No file's bytes are held more than 24 hours plus one clean-up run, whatever its state. Any such file is deleted, refused `TIMED_OUT` and counted in `alert.document-intake.stale-original` (BR9.3). | Sweep test with synthetic files backdated in every state that holds bytes. | NFR8; BR9.3 |
| NFR8.6 | **The marker test (BR8.7).** Synthetic files carry a marker in their bytes, their name and their page text, and protected ones a marker password. After scenarios S1 to S26 the marker appears in none of: <br>• the record store; <br>• the object store, after release and session end; <br>• logs, errors, alerts or metrics; <br>• renderer output beyond the parts themselves; <br>• temporary folders; <br>• any answer to the browser other than the file's own parts. | Automated marker test in the code test suite (scenario S27). | NFR8; FR2.3; BR8.7 |
| NFR8.7 | **The closed-beta exception (FR2.11).** <br>• An original is kept until release only in a session that `BetaConsentLookup` reports as beta-consented, while the beta is on (BR8.5). <br>• A protected PDF is never handed over (BR5.5). <br>• The original goes only to `BetaHandoverSink.acceptBetaOriginal` (CN-41), and is deleted after the hand-over whatever its outcome. <br>• In the launch configuration the beta is off and no sink is wired (BR8.6). A start-up check refuses to run the production profile with the beta on. | Beta tests (scenarios S23, S24); a configuration test of the production profile. | NFR8; FR2.11; BR8.5; BR8.6 |
| NFR9.1 | **Residency.** No real bill reaches any environment until the founder has decided residency (NFR9). The record store, the object-store area and the renderer are then placed in the decided location. Until then every test uses synthetic files only. | The founder's decision record exists before any real upload; Infrastructure Design places the stores accordingly. | NFR9 |
| NFR19.1 | **Processors.** The provider of the record store and the object store is a processor of the originals. It is contracted on data-processing terms with a no-training clause before any real bill is stored (NFR19). The renderer runs on our own hosts, and no other third party receives a file from this unit. | The data-processing agreement is on file before the first real upload. | NFR19 |

### Role and credential matrix

The least-privilege boundary is the unit: no other unit's credential reaches either store. Inside the unit, the two server roles differ only in where they run and in listing the area.

| Role | Runs | Operations | Record store (intake schema) | Object-store area (intake) |
|---|---|---|---|---|
| Web app role | Web app | <br>• Every C1 route: `setBillStage`, `announceFile`, chunk receipt, `receivedOffset`, `completeFile`, `unlockPdf`, `listFiles`, `checklist`, `setDocumentType`, `removeFile`, `keepFile`, `skipReupload`, the two beta-code calls. <br>• `deleteSessionData` when session-privacy runs it from the web app (Discard). | Select, insert, update and delete on every intake table, including `IntakeRateCount`; take the per-session lock; no schema rights | Write, read and delete under the session prefixes; no listing |
| Worker role | Worker | <br>• case-processing's calls: `pagesToProcess`, `pageImage`, `recordReadResults`, `billModelInputs`, `recordBillModelResults`, `releaseOriginal`. <br>• `deleteSessionData` when session-privacy runs it from the worker (idle expiry). <br>• The clean-up job: ended sessions, the 24-hour cap, and stuck-cut resets that delete Page records and parts. | Select, insert, update and delete on every intake table; take the per-session lock; no schema rights | Read and delete under the session prefixes; list the area, for the clean-up job only |
| Migration role | Deployments only | Schema changes | Create and change the intake schema | None |
| Renderer | Renderer process | None | None | None: bytes in on standard input, parts out on standard output |
| Every other unit | — | Calls this unit's operations only | None | None |

## Contract change notes raised by this stage

Recorded in Code Generation, in the same commit as every consumer (D-CD4):

| Note | Change | Kind |
|---|---|---|
| CN-DI2 (added to) | `RATE_LIMITED` (429) joins the error list of every document-intake C1 route. `ALREADY_UPLOADED` also answers a second pending replacement for one page, naming its `fileId` (reliability NFR3.7). UploadedDocument and IntakeRateCount are added to `listSessionKeyedEntities` (NFR7.4, NFR8.3). | Additive |
| CN-DI5 (added to) | The renderer's intake modes: <br>• the framing of NFR7.8, including the early `too-many-pages` refusal; <br>• the part-size bounds of NFR7.16; <br>• qpdf and libheif as WebAssembly builds inside the renderer (Q4 A); <br>• the image header reader of NFR7.10; <br>• the active-content removal and check of NFR7.9; <br>• photo orientation and re-encoding (NFR7.10, reliability NFR4.2); <br>• decryption of owner-password-only PDFs (reliability NFR4.3). <br>The renderer still starts no other program. test-set-quality's modes and tests are unchanged. | Additive, owned by test-set-quality |

## Carried to the Functional Design approval and Code Generation

From Q1 A, these points change the design's shape or wording. They are corrected at the Functional Design approval and are explicit items for Code Generation:

- **R-03:**
  - CN-DI1 keys a bill document by `type|doc:<documentId>` whenever `documents` is given.
  - A printed bill number only merges documents of the same type, never splits one.
  - `nearKey` in bill-analysis uses the document ID in place of the file ID.
  - BR11.1 and CN-DI1 are made to say the same thing.
  - A test of eight photos where only the first prints the bill number.
- **R-06:**
  - A replacement copies the replaced file's `documentType` and `typeSource` at completion.
  - A PDF document has a replacement list, so a replacement does not break "a PDF is alone in its document" (BR4.2).
  - If a replacement is later removed, the old page's prompt comes back. The race is settled here (reliability NFR3.7).
- **R-09:** `pageNumber` becomes optional on the C1 page-prompt item. The registry change is settled here (NFR8.3).
- **R-16:** each file's position and the document's page order are added to the `documents` entries of CN-DI1, and bill-analysis orders by them before it falls back to read time. The rule is set here (reliability NFR6.1).
- **R-18:**
  - `format` is set at the first chunk.
  - `reuploadRequested` also covers failed pages.
  - The prompt-kind count is corrected.
  - BR6.1 and BR6.3 are aligned on titled photos.
  - A field holds the type matched from a printed title (a type code, never the text).
- **Split attempts (from the requirements of reliability NFR3.6 and NFR3.11):**
  - UploadedFile gains a split-attempt number, raised each time a cut starts.
  - W4 and W7 wait for a cut under way for at most 5 s, then answer `STORE_UNAVAILABLE`, so family-ui retries.
- **R-19 (Q2 A):**
  - For a page of a PDF, the re-upload prompt asks for a photo or a screenshot of that page, or Skip.
  - One "Skip all" covers a file when several of its pages failed.
  - The original is still deleted after the read step.

## Additions beyond the confirmed answers

These follow from the answers but were not in the questions file. They are listed for the founder at the approval step:

- The recovery time of 2 hours for a lost intake store (reliability NFR3.2), derived from the 99.5% monthly budget.
- A second pending replacement is refused with the existing `ALREADY_UPLOADED`, rather than a new code (reliability NFR3.7).
- JPEG quality of at least 92 when photos are re-encoded, and no scaling down (reliability NFR4.1).
- The renderer refuses images past a pixel limit set in NFR Design, of at least 50 megapixels (NFR7.10).
- A start-up check that refuses the production profile with the beta on (NFR8.7).
- Three alerts beyond the questions file's list (observability NFR18.2):
  - renderer failures above a threshold;
  - the object-store area reaching 80% of its quota;
  - an error rate above the monthly error budget on any operation.
- The clean-up job handles at most 200 sessions a run, oldest first, while checking the 24-hour cap on every file (scalability NFR14.7).
- From the design review of this stage:
  - The child-process form of the renderer is allowed only on a host that blocks its network and limits its memory. Otherwise the container form is used, or the founder accepts the risk in writing (NFR7.7).
  - Parts are capped at 25,000,000 bytes each and 100,000,000 bytes per file (NFR7.16).
  - An automated check that no call reaches another session's IDs (NFR7.15).
  - The renderer's security design is updated for the intake modes (NFR7.17).
  - The rate-count table (NFR7.4).
  - The split-attempt number and the 5 s bounded wait (reliability NFR3.6, NFR3.11).
  - Load is set at 10 sessions uploading at once, with 50 as a stress figure only (scalability NFR14.1).
  - A live database replica is allowed for the records, but never for the bytes (NFR8.4).
  - An error-rate alert below the 0.5% monthly budget (observability NFR18.2).

## Threat summary (STRIDE)

| Threat | Where | Control | Requirement |
|---|---|---|---|
| Spoofing | Upload routes | Session resolved by session-privacy; same-site cookie plus Origin check | NFR7.3 |
| Spoofing | One session reaching another's files | Every ID is checked against the resolved session in the same query, with the same answer as an unknown ID; an automated two-session test; the security test tries it again | NFR7.15, NFR7.13 |
| Tampering | Chunks | Exact offsets, one chunk at a time, SHA-256 at completion | NFR7.5, NFR7.6 |
| Tampering | A crafted PDF or image attacking a parser | Opened only in the isolated renderer; parts rebuilt and checked; pixel and memory limits | NFR7.7, NFR7.9, NFR7.10 |
| Repudiation | — | No account and no profile, by design (FR2.2); counts-only logs record that each deletion happened | observability NFR18.1 |
| Information disclosure | Originals left behind | Deletion after reading and at session end, checked; 24-hour cap; lifecycle rule; no backups or versions; marker test | NFR8.2 to NFR8.6 |
| Information disclosure | Names, passwords and text in logs or errors | Never stored or logged; marker test | NFR7.11, NFR7.14, NFR8.6 |
| Information disclosure | A file sent out by an exploited renderer | No network and no credentials in the renderer | NFR7.7 |
| Information disclosure | Answers cached or prerendered | `no-store`, rendered per request | NFR7.3 |
| Denial of service | Upload routes | 300 calls a minute per session; 20 files, 25 MB and 60 pages per session; the 24-hour cap | NFR7.4, NFR8.5 |
| Denial of service | Renderer | 30 s and an operating-system memory limit per call; at most 2 calls per process; a queue wait of at most 10 s; bounded part sizes | NFR7.7, NFR7.16; performance NFR1.2; scalability NFR14.2 |
| Elevation of privilege | Another unit or a stolen credential reaching the stores | Own schema, roles and area; no signed links; the renderer has no credential | NFR7.2 |
| Elevation of privilege | Malware in an upload (no virus scanner) | Content checks, isolation, rebuilt parts, originals never shown, quarantine view in the beta | NFR7.12 |

## Assumptions & Open Questions

- NFR Design must settle three points before Code Generation starts (tech-stack TS-4):
  - The exact WebAssembly packages of qpdf and libheif, their licences (Apache-2.0 and LGPL-3.0) and their maintenance.
  - A demonstrated way to do NFR7.9's annotation removal and decompressed-object check with that qpdf build, for example through its JSON mode, or a pass written in the renderer.
  - How the LGPL module is shipped: as its own `.wasm` file beside the bundle, with its licence, not inlined.

  If no build meets the rules, NFR Design comes back to the founder before falling back to Q4 B. That fallback also means the container form is the only one allowed, and the renderer would start another program, which reopens NFR7.7. [assumption]
- The 100,000,000-byte bound on a file's parts is a starting value. It is checked against synthetic digital bills with embedded fonts in NFR Design, and is never set so low that an ordinary digital bill is refused. [assumption]
- The list of annotation and action types in NFR7.9 is the starting list. NFR Design checks it against the PDF 2.0 specification and qpdf's options.
- The store product and the object store are chosen with hosting (OQ2) in Infrastructure Design, which also checks that backups can exclude the intake schema. If the chosen product cannot exclude one schema from its backups, the intake records go in a database of their own with backups off. [assumption]
- The founder or counsel check of the privacy wording is open (OQ6). It does not change these controls.
