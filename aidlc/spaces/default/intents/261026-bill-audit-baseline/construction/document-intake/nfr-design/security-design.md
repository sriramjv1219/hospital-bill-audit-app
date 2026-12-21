# Security and Privacy Design — document-intake (U3)

This file says how document-intake meets its security and privacy requirements (`nfr-requirements/security-requirements.md`, NFR7.1 to NFR19.1). The unit holds a family's original bills, which are sensitive personal data. The design rests on four things:
- files are opened only inside an isolated renderer that has no network and no credentials;
- every part it hands on is rebuilt and checked by two different parsers;
- every byte lives under a bounded, predictable key space, so deletion can always reach all of it;
- no call can reach another session's data.

## Sources

- Requirements: `construction/document-intake/nfr-requirements/security-requirements.md` (with its role matrix, contract change notes CN-DI2 and CN-DI5, and threat summary), `reliability-requirements.md` (NFR3.4 to NFR3.8, NFR4.1 to NFR4.3) and `tech-stack-decisions.md` (TS-1 to TS-11, and the NFR Design gate).
- The open points R-03, R-14, R-16, R-18 and R-19: `nfr-requirements/reviews/review-02.md`.
- The design: `construction/document-intake/functional-design/functional-spec.md` (sections 2, 2a, 5 and 10) and `rules.md` (BR1.2, BR3, BR5, BR8, BR9).
- The renderer as built: `renderer/Dockerfile`, `renderer/launcher/hbc-renderer@.service`, `renderer/launcher/hbc-renderer.socket`, `units/test-set-quality/render/pool.ts`. Its security design: `construction/test-set-quality/nfr-design/security-design.md` section 5.
- Contracts: D-CD8 (Origin), CN-6 and contracts BR5.9 (late-write guard), CN-41 (`acceptBetaOriginal`), the time-limit and retry table: `inception/contract-design/contract-summary.md`.
- The npm registry entries of `@neslinesli93/qpdf-wasm` 0.3.1 and `libheif-js` 1.23.7, read on 2026-12-20. The route test on a synthetic PDF, run on 2026-12-20 (section 7).
- Answers Q1, Q2, Q2a, Q3 and Q4: `nfr-design-questions.md` in this folder.
- The first review of this stage, findings R-01 to R-10: `reviews/review-01.md` in this folder.

## 1. Stores, keys and the role matrix (NFR7.2, NFR8.4)

**Records.** The intake schema (`document_intake`) holds `uploaded_file`, `uploaded_document`, `page`, `document_checklist`, `beta_reference_code`, `intake_rate_count`, and the renderer's `renderer_permit` and `renderer_ticket` (scalability-design section 2).

**What is kept about a family (NFR8.1).**
- No profile field is kept: no name, phone, email, address or account. The only link between records is the session's random ID.
- A file's name and claimed media type are used only for the title-word match at announcement and then dropped (BR1.2, BR6.2). Neither is stored. The grouping key is an opaque value made by family-ui.
- The page-1 text (at most 500 characters) and a printed title are used once for the type and dropped (BR6.2, BR6.3). Only the resulting type and its source are kept.
- The SHA-256 and size of a file are kept so an interrupted upload can resume (the screen matches re-chosen files by them) and the joined original can be checked. They are deleted with the file's record, and so with the session (section 12).
- Every intake table except the permit table is a session-keyed entity in the contracts registry, so session deletion covers it. A permit row holds a session ID only while a cut runs.

The schema has three database roles:

| Role | Rights in `document_intake` | Used by |
|---|---|---|
| `di_web` | Select, insert, update and delete on every intake table; no schema rights | The web app's pool |
| `di_worker` | Select, insert, update and delete on every intake table; no schema rights | The worker's pool |
| `di_migrate` | Create and change the schema; no data rights at run time | Deployments only |

No other unit's role has any right in this schema. Other units reach the data only through this unit's operations.

**Bytes.** The private object-store area has one root prefix, `intake/`. Every key is built only from the session's random ID and the unit's own IDs, never from a file name:

```
intake/<sessionId>/<fileId>/c/<index>        chunk, index = offset / chunkSize, from 0 to chunkCount - 1
intake/<sessionId>/<fileId>/o                the joined original
intake/<sessionId>/<fileId>/a<attempt>/p<n>  part n of split attempt <attempt> (attempt 1 to 5, n at most 60)
```

- `chunkSize` and `chunkCount` are stored on the file at announcement (R-08). At the default of 4 MiB a 25 MB file has 6 chunks, but the keys follow the stored values, not the setting.
- The split-attempt number in a part's key (R-03) means a cut's parts can be deleted without touching another attempt's parts (reliability-design section 3).

**Object-store credentials.** These are separate from the database's:

| Credential | Rights under `intake/` | Used by |
|---|---|---|
| Web | Put, get and delete objects; **no listing** | The web app |
| Worker | Get and delete objects; listing, for the clean-up job only | The worker |

**The area itself.**
- Public access is blocked.
- No signed or pre-authorised link is ever created. The code has no call that makes one, and a lint rule refuses the signing helper's import.
- Object versioning is off. The area is excluded from replication, backups and snapshots.
- A lifecycle rule deletes objects older than 2 days (reliability NFR3.10).

The configuration checks are part of Infrastructure Design.

**The renderer** holds no role and no credential (section 6).

## 2. The route boundary (NFR7.3)

Every C1 route of this unit is a REST route handler under `app/api/**`. It uses the family boundary in `contracts/server/routes/boundary.ts` and `origin.ts`, in this order:
1. Resolve the session through session-privacy, else `401 SESSION_INVALID`.
2. Refuse `403 GATE_NOT_PASSED` until consent and the declarations are recorded.
3. On every state-changing method, refuse an `Origin` that is not our own site with `403 ORIGIN_REJECTED` (D-CD8). This covers the list, keep, skip and beta-code routes too.
4. Apply the rate limit (section 3).
5. Check the input (section 4).

Every answer carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Each route declares dynamic, per-request rendering, as the installed Next.js 16.4.3 guide in `node_modules/next/dist/docs/` describes. That guide is read before the code is written.
- A build check fails if any of these routes is prerendered or cached.
- No answer is placed in a shared cache, a prebuilt page or prefetched output (FR2.10).

## 3. The rate limit (NFR7.4, R-18)

- After the session resolves, one statement counts the call:

  ```sql
  INSERT INTO document_intake.intake_rate_count (session_id, window_start, count)
  VALUES ($1, date_trunc('minute', now()), 1)
  ON CONFLICT (session_id, window_start) DO UPDATE SET count = intake_rate_count.count + 1
  RETURNING count;
  ```

- A count over 300 answers `429 RATE_LIMITED`. The count holds across processes, because it lives in the store.
- **Late counts (R-18).** The boundary refuses a session whose deletion has started before it counts. A count that races the deletion can still land, so rows expire on their own: the clean-up job deletes every row whose window ended more than 1 minute ago. A late row therefore never outlives the next run. Session deletion also deletes the session's rows (section 12).

## 4. Input checks (NFR7.5)

Every input is parsed with a zod strict schema. Unknown fields give `VALIDATION_FAILED`.
- IDs match `^(fil|doc|pag|chk)_[A-Za-z0-9_-]{16,64}$` for their own prefix.
- `sha256` matches `^[0-9a-f]{64}$`.
- `sizeBytes` is an integer from 1 to 25,000,000.
- `groupingKey` matches `^[A-Za-z0-9_-]{1,64}$`.
- `fileName` is at most 255 characters and goes only to the title-word match.
- `scope` is `document` or `file`. A document type is on the fixed list.
- The `unlockPdf` password is 1 to 1,024 UTF-8 bytes. It is taken out of the raw request bytes into a `Buffer` before the rest of the body is parsed, and the body zod parses holds it only as a length (section 10).
- A chunk's offset must equal `receivedBytes`, and its length must be the chunk size or the exact remainder.
- `mediaType` is parsed but never used to decide anything.

The fuzz tests (fast-check) cover the announce, chunk, unlock, type and skip inputs.

## 5. Content checks before the renderer (NFR7.6)

The format is decided from the first bytes, at the chunk at offset 0 and again on the joined original:

| Format | First bytes |
|---|---|
| PDF | `%PDF-` within the first 1,024 bytes |
| JPEG | `FF D8 FF` |
| PNG | `89 50 4E 47 0D 0A 1A 0A` |
| WebP | `RIFF` then, at offset 8, `WEBP` |
| HEIC or HEIF | an `ftyp` box at offset 4 with a major or compatible brand of `heic`, `heix`, `hevc`, `heim`, `heis`, `mif1` or `msf1` |

The size and SHA-256 of the joined original must match the announcement, or the file is not completed (BR3.4). The web process reads only these first bytes. It parses nothing else of a file (NFR7.7).

## 6. The isolated renderer (NFR7.7, NFR7.17, R-16, Q4 B)

**One process per file.** document-intake's own renderer client (LC-6, performance-design section 3) starts a fresh renderer process for each cut and discards it afterwards, so no file shares a process with another. It keeps no warm renderer.
- A cut needs one of 4 service-wide renderer permits, held in the record store, with at most 10 waiting across the service and at most one permit per session (scalability-design section 2).
- A wait over 10 s answers `STORE_UNAVAILABLE`.
- The intake modes have a 30 s working limit. On a breach the renderer is killed, and the call is retried once in a fresh renderer **on the same permit**, then the file is `damaged` (BR3.7, R-03).

**What every form must give.** The renderer starts with no inherited environment. Its only variables are fixed, non-secret ones set by the image (`NODE_ENV=production`, `NEXT_TELEMETRY_DISABLED=1`). Its Node permission model allows reading only its own read-only program folder, which holds the bundle, `qpdf.wasm` and `libheif.wasm`. It has no write access, no child processes and no workers. The canvas add-on is the one native module allowed. Inside it there is no network, no credential and no file except its program folder. Node's permission model is not a network boundary, so the network block and the memory limit must come from outside the process:

| Form | Network block and memory limit come from | Host it needs |
|---|---|---|
| Container (`renderer/Dockerfile`) | `--network none`, `--memory 1g --memory-swap 1g`, `--read-only`, `--cap-drop ALL`, `--pids-limit 64`, `no-new-privileges` | One where the server may start containers. The right to start containers is a privilege of its own, and Infrastructure Design bounds it. |
| Launcher socket (`renderer/launcher/`) | systemd: `PrivateNetwork=yes`, `IPAddressDeny=any`, `MemoryMax=1G`, `MemorySwapMax=0`, `TasksMax=64`, `ProtectSystem=strict`, no capabilities, its own user | A Linux host where the launcher can be installed as a system service. The server only connects to the socket, so it needs no container right. |
| Child process | The host's own outbound-network block and operating-system memory limit for that process | A host that gives both |
| None of these | — | A serverless host such as Vercel. The renderer may run there only with the founder's written risk acceptance, which covers every family's original (NFR7.7). |

Infrastructure Design records which outcome the chosen host gives (R-16).
- **Memory.** The memory limit stays 1 GiB with swap off (Q4 B). Infrastructure Design also sets a host-wide cap on all renderers together, counting test-set-quality's warm renderers too (scalability-design section 2), so renderers at their limit cannot starve the web process.
- **Wording.** The requirement's wording becomes "no network, no credentials, no inherited environment (only fixed non-secret variables set by the image) and no file access except its own read-only program folder" (R-16). This change is listed for the founder at the approval step.

## 7. Cutting and cleaning a PDF (NFR7.8, NFR7.9, NFR4.1, NFR4.3, Q3 A)

**qpdf.** The build is `@neslinesli93/qpdf-wasm` 0.3.1, which holds qpdf 12.2.0 (Q3 A).
- It is pinned to its exact version and integrity hash in `renderer/package.json` and the renderer's lockfile. The automatic checks verify its registry signature and its build provenance.
- An update is reviewed like code, including a diff of its build script.
- If the package stops being maintained, qpdf 12.2.0 is built from its release with the same build script and shipped as our own `qpdf.wasm`.

**The steps, all inside the renderer.** They run on qpdf's in-memory file system, which lives in the renderer's memory and never touches a disk.
1. **Open and unlock.**
   - A PDF that needs a password to open, called without one, answers `encrypted`.
   - With a password, the password is written to an in-memory file and passed as `--password-file`, so it is never in qpdf's argument list. `--decrypt` writes a decrypted working copy in memory. The in-memory file and the password buffer are then overwritten.
   - A PDF with only an owner password opens without one and is decrypted the same way (NFR4.3).
   - A wrong password answers `wrong-password`.
2. **Dump.** `--json-output=2 --json-stream-data=none` gives every object as JSON. Objects held inside compressed object streams are listed already decoded.
3. **Clean.**
   - **Document level.** The catalog's `/OpenAction`, `/AA`, `/Names` (scripts and attachments), `/AcroForm` (forms and XFA) and `/Outlines` are dropped.
   - **Page level.** Each page's `/AA` is dropped.
   - **Annotations.** Each page drops every annotation whose subtype is `/Link`, `/Widget`, `/Screen`, `/Movie`, `/Sound`, `/RichMedia`, `/FileAttachment` or `/3D`. Notes, highlights and stamps stay as they are.
   - The changes are applied with `--update-from-json`.
4. **Split.** `--split-pages --remove-page-labels` writes one part per page, each rebuilt from its page alone. Text, fonts and images are copied unchanged, so a digital PDF stays digital (NFR4.1).
5. **Check with qpdf.**
   - Each part is dumped again as JSON.
   - It must hold none of `/JS`, `/JavaScript`, `/OpenAction`, `/AA`, `/Launch`, `/URI`, `/EmbeddedFile`, `/RichMedia` or `/XFA` (NFR7.9).
   - It must hold no `/AcroForm`.
   - It must hold no action: no dictionary whose `/S` names an action type of the PDF 2.0 specification. These are `GoTo`, `GoToR`, `GoToE`, `GoToDp`, `Launch`, `Thread`, `URI`, `Sound`, `Movie`, `Hide`, `Named`, `SubmitForm`, `ResetForm`, `ImportData`, `SetOCGState`, `Rendition`, `Trans`, `GoTo3DView`, `JavaScript` and `RichMediaExecute`.
   - A `/A` key is refused only when its value is such an action. The `/A` attributes of tagged-PDF structure elements, and `/PieceInfo` application data, are allowed, because ordinary bills from Word, browser print and report writers carry them (R-05).
6. **Check with pdf.js (Q3 A).**
   - Each part is opened with the existing `pdfjs-dist`, with evaluation off.
   - It must show no document or page JavaScript action, no attachment, no form field, and no annotation of a removed subtype.
   - The page-1 text (at most 500 characters) is read in this same step.
7. **Bounds.** Each part is at most 25,000,000 bytes, and the file's parts together at most 100,000,000 bytes (NFR7.16).

A part that fails step 5, step 6 or step 7 makes the whole file `damaged`. Two different parsers must both pass a part, so a bug in one does not let active content through.

**The route test, 2026-12-20.** The test used a synthetic 2-page PDF built for it:
- **What ran:** the shipped build, `@neslinesli93/qpdf-wasm` 0.3.1 (qpdf 12.2.0 as WebAssembly), on its in-memory file system, in Node 24.19.0. It ran as a plain Node script, without the renderer's `--permission` flags, and the password went in through `--password=` (R-05).
- **Content:** a link annotation with a URI action, a launch annotation, a page open action holding JavaScript, a JavaScript name tree, an embedded file and a document open action.
- **Password handling:** the file was encrypted with a user and an owner password. The wrong password was refused (exit 2), and the right one decrypted it in memory.
- **Clean and split:** the JSON route then cleaned it and split it into 2 parts. Every step ended with exit 0, and no other program was started.
- **Check:** neither part held any of the forbidden keys. The same check on the uncleaned file found `/JS`, `/JavaScript`, `/OpenAction`, `/AA`, `/Launch`, `/URI` and `/EmbeddedFile`, which shows the check works.
- **Not yet shown:**
  - that each part keeps its page text, because qpdf compresses content streams when writing. That is shown in Code Generation by NFR4.1's unit test, using the pdf.js text of step 6;
  - that the same build runs inside the renderer under `--permission --allow-fs-read=<program folder>`, with the password through `--password-file`. That is the first renderer test in Code Generation. If it fails, Code Generation stops and the point comes back to this design.

The test script becomes the first renderer test in Code Generation.

**Ordinary bills must pass (R-05).** The renderer tests include synthetic PDFs made in the styles real bills come from. Each is made by a script in the repository, with made-up content:
- a tagged PDF in the style of a word processor's export, with structure elements carrying `/A` attributes;
- a browser "print to PDF" file;
- a report-writer PDF carrying `/PieceInfo`;
- a scanned PDF holding one image per page;
- a billing PDF with form fields, whose fields are dropped and whose page text stays.

Each must come out of steps 1 to 7 with its pages and page text, and with no refusal. If one of them, or a real bill in the Labelled Test Set's accuracy run, is refused only by the action rule, the rule narrows in a reviewed change: the refused action type is removed from the action list only if NFR7.9's list still holds. A refusal is never silenced in the code. Until such a change, the family sees the existing `FILE_DAMAGED` message, which asks for a photo or another copy of the bill.

**The protocol (NFR7.8, R-14).** The request framing is as in NFR7.8:
- a header line of at most 4 KiB;
- a 4-byte password length, 0 when there is none;
- the password;
- the file to the end of input, at most 4 KiB + 4 + 1,024 + 25,000,000 bytes in all.

The answer is written only after every part is built and has passed steps 5 to 7:
- a header line of at most 16 KiB, a JSON object with `outcome`, `pageCount`, `textLength` and `partLengths`;
- then the page-1 text;
- then the parts in page order.

`intake-cut` reads the page count before cutting and answers `too-many-pages` when it is over the most allowed (60, or 1 for a replacement). The web process checks every length against the header and the bounds as the bytes stream, and treats any mismatch as `damaged`. The wording change from "written out as soon as it is made" to "written in page order after all are checked" is listed for the founder at the approval step.

## 8. Photos (NFR7.10, NFR4.1, NFR4.2, Q4 B)

**Before decoding, the header reader in the renderer reads each image's size and orientation:**
- JPEG: the SOF segment and the EXIF orientation;
- PNG: IHDR and the `eXIf` chunk;
- WebP: the VP8, VP8L or VP8X header and its EXIF chunk;
- HEIC: libheif's `ispe`, `irot` and `imir` properties.

**The pixel limit is 50,000,000 (Q4 B).** An image over it is refused as `damaged` without being decoded. A photo taken in a phone's 108 or 200-megapixel full-resolution mode is therefore refused. family-ui's existing `FILE_DAMAGED` message asks for the photo again, which in the normal camera mode is about 12 megapixels. This is listed for the founder at the approval step.

**Re-encoding.**
- JPEG, PNG and WebP photos are decoded with `@napi-rs/canvas`. They are drawn upright with the orientation applied, then encoded from the pixels:
  - JPEG and WebP become JPEG at quality 92;
  - PNG stays PNG.
- HEIC and HEIF are decoded with `libheif-js` 1.23.7 through its `wasm` entry, which applies `irot` and `imir`, and are then saved as JPEG at quality 92.

Nothing from the file except its pixels survives: no EXIF, no location, no thumbnail and no trailing data. Pixel size is never reduced.

**libheif.** Its `libheif.wasm` file ships as its own file in the program folder, not inlined. The licence notices for libheif and libde265 (LGPL-3.0) ship beside it, with their versions and a link to the source. Replacing the file replaces the library, which meets the LGPL terms (TS-4).

## 9. Every ID belongs to the session (NFR7.15)

- The repository takes the resolved `sessionId` as its first argument on every read and write. Every query has `WHERE session_id = $1 AND <id column> = $2`. An ID of another session therefore finds no row, the same as an unknown ID.
- The answer is the same `NOT_FOUND` body, built by one helper, and no other store or object-store call is made.
- `announceFile` with `replacesPageId` looks the page up the same way.
- In-process calls (`pageImage`, `recordReadResults`, `releaseOriginal`) also take the session ID and check it in the query.
- The two-session route test enumerates every route and call from the route table, so a new route is covered automatically.

## 10. Passwords (NFR7.11, NFR4.3)

- The password goes from the request to the renderer's standard input and nowhere else.
- The route reads the raw request bytes into a `Buffer` and takes the password's bytes out of it into a buffer of their own, before the rest of the body is decoded and parsed (R-09). So the password never becomes a JavaScript string, which could not be overwritten. The request buffer and the password buffer are overwritten with zeros right after the renderer write. The renderer overwrites its buffer after use (section 7).
- The request body framework may still copy the raw bytes internally before the route sees them. So clearing memory is best effort, and the rules below are the guarantee.
- It is never in an argument, an environment variable, a log, an error, a metric, the store or another unit's call.
- `wrongPasswordCount` lives in the store. On the fifth wrong password the bytes are deleted and the file is refused (BR5.3).
- The marker test (section 13) uses a marker password.

## 11. Nothing sensitive in logs or errors (NFR7.14, NFR18.4)

- Logs use the contracts logger's closed lists only (observability-design section 3).
- Error answers carry the code, the limit, `attemptsLeft` or `fileId`, nothing else (CN-DI2).
- The renderer writes nothing to standard error (it is discarded in every form). Its parent logs the mode, the outcome, the duration, the page count and the request ID.

## 12. Deletion (NFR8.2, NFR8.3, NFR8.5, R-18, R-19)

**Every byte is in a bounded key space.** A file's keys are known from its record:
- chunks `c/0` to `c/<chunkCount - 1>`, from the `chunkCount` stored at announcement;
- `o`;
- parts `a1/p1` to `a<attempt>/p<limit>`, where `attempt` is the recorded split-attempt number and `limit` is the file's page limit (60, or 1 for a replacement).

The attempt number is raised in the store before any part of that attempt is written, so no part exists above it. A file has at most 5 attempts; a sixth needed cut refuses it as `FILE_DAMAGED` (reliability-design section 3). A session's key space is therefore at most about 6,200 keys (performance-design section 5).

**Deleting a file** (release, removal, refusal, the 24-hour cap) deletes the file's whole key space in batched deletes. The file's record is changed or deleted only after every key has been deleted.
- A store that answers success for a key that is already gone makes success for every key the check that no byte of the file remains. AWS S3's batch delete does this.
- Some S3-compatible stores answer "not found" instead. The adapter treats "not found" as deleted, and any other error as a failure. Infrastructure Design checks the chosen store's behaviour and lists it in the configuration checks (R-08).
- A failure answers `STORE_UNAVAILABLE`, and the call is retried (reliability NFR3.8).

**Deleting a session (W15).** The keys go first and the records that name them last, so a retry always knows what is left (R-02).
1. Under the session lock, set `deletionStartedAt` on the session's checklist row.
2. Cancel a beta hand-over under way and raise `alert.beta-handover-failed` (BR8.4).
3. Wait at most 5 s for live writes to end: chunks with `chunkWriteStartedAt` in the last 30 s, and files in `splitting` whose `splitStartedAt` is less than 2 minutes old. Then go on, whether or not they have ended (R-08). A late write finds the mark and deletes its own key (below), and its key is inside the bounded space that step 4 deletes.
4. Delete every file's whole key space in batched deletes of up to 1,000 keys. If any delete fails, answer `STORE_UNAVAILABLE` and keep every record.
5. Only after every key is deleted: delete every record of the session in one transaction, using the list of session-keyed entities in the contracts registry. That covers files, documents, pages, beta codes, rate counts and renderer tickets, with the checklist row last in the same transaction (NFR8.3).
6. Answer deleted.

**An empty session.** A session with no checklist row and no file row answers deleted at once, because it never had a key. A retry after step 5 is the same case: its records went only after its keys did. A session with file rows but no checklist row (not expected, since the checklist row is made first) is deleted by steps 4 and 5 all the same.

**Retries.** session-privacy calls `deleteSessionData` with 10 s an attempt and up to 5 retries, with backoff doubling from 1 s (contract table, C6). If every retry fails, it raises its "session deletion not confirmed" alert and the session stays `ENDING`.

**Writes after deletion has started (R-18).** Every write path checks `deletionStartedAt`.
- Chunk receipt reads the mark under the lock before writing its object (contracts BR5.9). After writing, the same transaction that raises `receivedBytes` reads it again. If it is now set, the write deletes its own object and answers `SESSION_INVALID`.
- Completion's commit, the stuck-cut reset, release and every record write check it in their transactions. A completion that finds it deletes its own attempt's parts.
- Rate counts expire on their own (section 3).
- A write whose process dies between its object write and its transaction leaves a key inside the file's bounded space. Step 4 deletes it. A late write that lands after step 4 and finds the records gone deletes its own key. If its process dies before that, the clean-up job's listing of the area finds the key with no record and deletes it (W16, reliability-design section 9).
- Tests:
  - a chunk in flight while `deleteSessionData` runs;
  - a completion that commits after the mark;
  - the object store failing during step 4: the call answers `STORE_UNAVAILABLE`, every record is still there, the retry deletes the keys and only then answers deleted (R-02);
  - a file left `splitting` by a dead process does not hold the deletion up past the 5 s wait (R-08).

**The worst case (R-19).** A session at its limits holds about 2.5 GB in about 200 objects at once. The threat summary's wording becomes "25 MB per file".

**Time caps.** The clean-up job deletes any file whose bytes are older than 24 hours, whatever its state. It refuses the file with `TIMED_OUT` and counts it in `alert.document-intake.stale-original` (BR9.3). The 2-day lifecycle rule is the last backstop.

## 13. The marker test (NFR8.6)

The synthetic files are generated by a script in the repository, with made-up content, so no real bill is needed (NFR20.2). They carry a marker in their bytes, their name and their page text, and protected files carry a marker password. After scenarios S1 to S26, the test searches for the marker in:
- the intake schema;
- the object-store area after release and session end;
- captured logs, errors, alerts and metrics;
- the renderer's answers beyond the parts themselves;
- the temporary folders of the web and worker processes;
- every browser answer.

The renderer has no disk to search: its in-memory files end with its process.

## 14. The closed beta (NFR8.7)

- An original is kept until release only for a beta-consented session while the beta is on (BR8.5).
- A protected PDF is never handed over (BR5.5).
- The original goes only to `BetaHandoverSink.acceptBetaOriginal`, streamed from the `o` key, and is deleted after the hand-over whatever its outcome.
- At start-up, the production profile refuses to run if the beta flag is on or a sink is wired.

## 15. Encryption, secrets and transport (NFR7.1, NFR9.1, NFR19.1)

- Both stores are encrypted at rest with provider-held keys. Every connection uses TLS 1.2 or later, and the `pg` and S3 clients refuse plain connections.
- The database and object-store credentials come from the platform's secret store as environment variables of the web and worker processes, never of the renderer, and are never committed.
- The renderer is reached only through its standard input and output, or the launcher's local socket, which carries the same two streams.
- Usage reporting is off: `NEXT_TELEMETRY_DISABLED=1` on every build and host, as the renderer image already sets. Neither store client sends usage data, and the WebAssembly builds run inside the renderer, which has no network (NFR21.1).
- No real bill reaches any environment until the founder has decided residency (NFR9.1).
- **Who receives a file (NFR19.1).** Only the record store and the object store hold a family's data. The store provider's data-processing agreement, with a no-training clause, is on file before the first real upload. The renderer runs on a host we operate, in one of the forms of section 6, or on a serverless host only under the founder's written risk acceptance. In either case it runs our own code with no network, so no third-party service receives a file from it. This unit calls no outside service.

## 16. No virus scanner, and security testing (NFR7.12, NFR7.13)

- No antivirus engine is added (Q5 A). The defence is sections 5 to 8: content checks, isolation, parts rebuilt and checked by two parsers, originals never shown to anyone, and the closed beta's quarantine view.
- The third-party security test before launch covers the items of NFR7.13. Its brief names:
  - the JSON-route cleaner;
  - the 50-megapixel limit;
  - the bounded key space;
  - the deletion mark.

## 17. The renderer's security design for the intake modes (NFR7.17, CN-DI5)

test-set-quality's security design section 5 is frozen, because that unit's NFR Design passed review. So the update NFR7.17 asks for is written here and reviewed in this stage. Section 5 gains a pointer to it in Code Generation, in the same commit as CN-DI5.

| Topic | Section 5 as built | With the intake modes |
|---|---|---|
| Exposure | Test-set pages and beta originals, staff only | **Every family's original**: a successful exploit could read the file in front of it, but with no network and no credential it has no way out except its own answer, which is checked by two parsers and bounded |
| Modes | Render a page as PNG, count pages | Adds `intake-inspect` and `intake-cut`; the old modes keep their framing and tests |
| Code inside | pdf.js, `@napi-rs/canvas` | Adds qpdf 12.2.0 and libheif 1.23.7 as WebAssembly (no new native code), and the header reader |
| Limits | 20 s a page, 1 GiB | 30 s a file for the intake modes, one retry on the same permit; 1 GiB kept (Q4 B); 50 megapixels; 60 pages; parts bounded |
| Client | test-set-quality's pool, whole input and answer buffered, slots per process, 2 warm | Unchanged for its own modes. Intake uses its own streaming client with service-wide permits, a fresh renderer per cut and no warm renderer (performance-design section 3) |
| Input | Request line and file | Adds the password length and password, which are overwritten after use |
| Answer | One PNG | Header with lengths, page-1 text, up to 60 parts, written after all are checked |
| Forms | Container, launcher socket, child process | Unchanged, with the host outcomes of section 6 |
| Residual risk | A leak of one unredacted original if the host does not block the network | The same risk, now for every family's original: no form may run unless it blocks the network, else the founder's written acceptance is needed |

## 18. Threat coverage

| Threat (STRIDE) | Control | Section |
|---|---|---|
| Spoofing a session | Session-privacy, same-site cookie, Origin check | 2 |
| Reaching another session's files | The session ID in every query, the same `NOT_FOUND`, the two-session test | 9 |
| Tampering with chunks | Exact offsets, one chunk at a time, SHA-256 at completion | 4, 5 |
| A crafted file attacking a parser | Opened only in the renderer; rebuilt parts; two-parser check; pixel and memory limits | 6 to 8 |
| Repudiation | No accounts by design; counts-only logs record each deletion | 11 |
| Originals left behind | Bounded key space; deletion mark; 24-hour cap; lifecycle rule; no backups or versions; marker test | 1, 12, 13 |
| Names, passwords and text in logs | Never stored or logged; marker test | 10, 11, 13 |
| A file sent out by an exploited renderer | No network, no credential, by the form rules | 6 |
| Answers cached | `no-store`, per-request rendering, build check | 2 |
| Denial of service | 300 calls a minute; 25 MB per file, 20 files and 60 pages a session; 4 service-wide renderer permits, at most 10 waiting and **one permit per session**, so one session's hostile files hold at most 1 of 4 permits, for at most 60 s each (R-10); at most 5 cut attempts a file | 3, 6 |
| A stolen credential or another unit | Own schema, roles and area; no links; no credential in the renderer | 1 |
| Malware with no virus scanner | Isolation, rebuilt parts, originals never shown | 16 |

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- NFR1.1 (R-15): 500 ms when no cut is under way; a call waiting on a cut answers within 5.5 s.
- NFR1.2 and NFR14.2 (Q2 C, Q2a A): 7 s for a typical file inside a burst of up to 10 completions in 10 s, on 4 service-wide renderer permits; 5 s outside a burst.
- NFR14.1 (Q2a A): the load test follows the arrival model, and 30 completions at once move to the stress test of NFR14.3.
- NFR1.5 (R-19): the deletion test uses a session at its limits by object count.
- NFR3.6 (R-03): the renderer's retry keeps its permit and its attempt number, so the 80 s longest cut stands. A file left `splitting` by a dead process is reset 2 minutes after its cut started, at the next clean-up run, so within about 7 minutes, not exactly 2 (review 1, R-01).
- NFR7.1 and NFR7.7 (R-16): which form a host allows, and "no inherited environment (only fixed non-secret variables set by the image) and no file access except its own read-only program folder".
- NFR8.2 (review 1, R-02 and R-08): the check that no byte is left is a delete of every key in the file's bounded key space, derived from its record, with the records deleted only after it succeeds. It is not a listing, because the web credential cannot list.
- NFR7.8 (R-14): parts are written in page order after all are checked.
- NFR7.10 (Q4 B): the pixel limit is 50 megapixels.
- Threat summary (R-19): "25 MB per file".
- Observability alerts (R-17): unit-wide error-rate alerts and a low-volume rule (observability-design section 2).

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- The action rule in the qpdf check (no action of any PDF 2.0 type, and no `/AcroForm`), beyond NFR7.9's list, with its narrowing path (section 7).
- The password passed to qpdf through an in-memory file, not its argument list, and taken from the raw request bytes before parsing.
- The bounded key space as the deletion check, since the web credential cannot list; keys deleted before records.
- `chunkSize` and `chunkCount` stored on each file; at most 5 cut attempts a file.
- Rate-count rows expiring one minute after their window.
- A 5 s bound on session deletion's wait for live writes, after which it goes on.
- Service-wide renderer permits in the record store (4, with at most 10 waiting and one per session), and document-intake's own streaming renderer client with no warm renderer (review 1, R-03, R-06, R-10).
- A completion takes its renderer permit before it marks the file `splitting`, and puts the file back when a started cut fails (review 1, R-01).
- The launcher's connection limit raised above 8 to count test-set-quality's warm renderers and the intake permits, set in Infrastructure Design.
- PNG photos stay PNG; WebP photos become JPEG.
- A lint rule refusing the object store's link-signing helper.
- A host-wide cap on all renderers' memory, set in Infrastructure Design.

## Assumptions & Open Questions

- The action rule could refuse an ordinary bill that carries an unusual action, such as an internal `GoTo` link. The producer-style PDFs of section 7 test this. If one is refused, the rule narrows in a reviewed change as section 7 says, never silently. [assumption]
- The 100,000,000-byte bound on a file's parts is still a starting value. It is checked on synthetic digital bills with embedded fonts in the Code Generation tests. [assumption]
- Decoding HEVC (HEIC photos) may need a patent licence for a commercial service in some countries. libheif and libde265 are free software, but this is a legal point for the founder and counsel. It does not change the design. [assumption]
- Which renderer form the chosen host allows, and the host-wide memory cap, are decided in Infrastructure Design (OQ2).
