# NFR Requirements Questions — document-intake (U3)

document-intake receives a family's files in chunks, checks them, cuts them into one-page parts in the isolated renderer, groups them into documents, keeps the document checklist and page prompts, and deletes every original after reading and at session end. Its design is in `construction/document-intake/functional-design/` (rules BR1 to BR11). This stage turns the inception non-functional requirements (NFR1 to NFR21) into measurable targets for this unit and picks its technology. The unit is tagged a service unit, so all five requirement areas apply. Most of what it needs is already settled upstream, so only the gaps below are asked.

## Already settled (not asked again)

- Limits: 20 files, 25,000,000 bytes per file (D-CD16) and 60 pages per session after cutting; a re-upload of a page counts nothing and is one page (FR4.4, BR2.1 to BR2.4). Chunks are 4 MiB (4,194,304 bytes), under the working-assumption host's 4.5 MB request-body limit (D-CD16).
- Accepted formats are PDF, JPEG, PNG, WebP and HEIC/HEIF, recognised from the file's own bytes (BR3.5). Every file is cut into one-page parts inside the isolated renderer, which has no network and no credentials; PDF parts are made with qpdf and HEIC photos are converted with libheif (RF1 A, BR3.8).
- No record, log, error or alert holds a file's bytes, its name, a password, a printed title or page text (BR1.2). A password is used for one attempt and never stored (FR4.9, BR5.1).
- Each original is deleted after its read step, also when reading fails, at refusal, on removal and at session end, with nothing left in temporary folders, logs or error reports (FR2.3, BR8.1 to BR8.4). The clean-up job runs every 5 minutes and caps any file's bytes at 24 hours (BR9.1 to BR9.3). The marker test proves it (BR8.7).
- In the closed beta only, a read original from a session with beta consent is handed to test-set-quality first (FR2.11, BR8.5). At launch the beta is off and no upload path keeps an original (BR8.6).
- Family routes resolve the session through session-privacy, check the Origin header and answer `Cache-Control: no-store` (D-CD8, FR2.10).
- Time limits from Contract Design: any store call takes at most 5 s, with up to 3 retries (100, 200, 400 ms); session deletion per owner takes at most 10 s, with up to 5 retries; the beta hand-over takes at most 30 s, with up to 3 retries. Pages are read up to 6 at a time within 4 minutes (typed or PDF) or 8 minutes (photos) (D-CD15).
- No real bill reaches any environment until the founder decides residency (NFR9). Hosting is not decided, and Vercel is a working assumption only (OQ2). The store product and the alerting service are chosen with hosting.
- Coverage is at least 80% with Jest and Playwright on synthetic files only (NFR20). Next.js usage reporting is off (NFR21). Every component reports a health metric and an error-rate metric (NFR18).
- Free tools are preferred in every choice. Where only a paid option exists, this file says so.

Applied directly as requirements (one sensible resolution each, listed in the artifacts):

- document-intake is on the family path, so it shares the family service's 99.5% monthly availability (NFR3). A renderer or store outage answers `STORE_UNAVAILABLE`, which family-ui retries. A failed beta hand-over never stops a family's check (BR8.5).
- Response targets, measured at the server at the 95th percentile and excluding upload transfer time: announce, chunk receipt, `receivedOffset`, `listFiles`, `checklist` and type changes within 500 ms; `pagesToProcess` within 500 ms and `pageImage` within 1 s; completing a typical file (up to 5 MB and 10 pages) within 5 s, and any file within 35 s (the renderer's 30 s working limit plus the store writes); `releaseOriginal` within 2 s when no beta hand-over runs; session deletion within the 10 s owner limit. One clean-up run finishes within 2 minutes.
- Each family session may make up to 300 calls a minute to this unit's routes. Extra calls get HTTP 429 with the typed answer `RATE_LIMITED` that feedback-insights added (CN-FI10). A full upload of 20 files of 6 chunks is about 140 calls, so this limit only stops scripted abuse.
- Sizing: 10 times pilot volume is 10,000 checks a month (NFR14), at about 15 pages each, with a busy hour of 4 times the average, as bill-analysis sized it. The unit is sized for 50 sessions uploading at once, which is the same 50 that feedback-insights used. The temporary store must hold up to 1 GB per session in the worst case: 20 files of 25 MB, plus their parts.
- Alerts follow the pattern feedback-insights chose. The builder owns every alert and is paged for each: a stale original (over 24 hours), a failed or missed clean-up run, a failed beta hand-over, and session deletion not confirmed. The founder gets a weekly summary.
- Metrics carry counts and times only, per operation and per job: files by state, refusals by code, renderer calls, time-outs and failures, bytes held, the oldest held byte's age, and deletions confirmed. None carries a session ID, a file ID or a file name.

## Q1. How to handle the points carried from the Functional Design review

The Functional Design passed its review (review-02.md), but ten points were left open. The design was frozen once it passed, so they could not be fixed there:

- **R-03 (Major):** a photo bill splits when only some photos print the bill number. bill-analysis keys a page with a printed number by that number, so in eight photos where only photo 1 prints it, photo 1 builds one bill and photos 2 to 8 build another. The change note should key by document whenever documents are given, and let a bill number only merge documents, never split one.
- **R-06 (Major):** a re-uploaded page starts with no type, instead of the replaced page's type. A replacement inside a PDF's document breaks the rule that a PDF is alone in its document. Two replacements for the same page can be announced at once.
- **R-09:** a shared shape still requires a page number on document-level prompts, and the session deletion list does not name the documents table.
- **R-14:** the renderer protocol is open. It does not say how a password and many parts are framed on its input and output, how qpdf is run, how annotations are removed, or which libraries are used.
- **R-15:** dropping photo metadata would also drop the orientation, so phone photos would reach the reader sideways. PDFs locked only against editing (an owner password) open without a password, but stay encrypted unless they are decrypted when cut.
- **R-16:** pages of an unnumbered document are ordered by whichever read finishes first, because the list given to bill-analysis carries no position.
- **R-17:** completing a file is not one atomic step. A crash midway can leave pages created and the original gone, and the stuck-cut reset leaves those pages behind.
- **R-18:** small wording clashes between the design files, and no field for a type matched from a printed title.
- **R-19:** a page of a multi-page PDF that fails to read cannot be replaced. Only one-page files are accepted, and a phone cannot split a PDF (asked in Q2).
- **R-20:** the one-at-a-time intake lock, and the wait for a cut under way, are described as working inside one process. Hosting and the number of server processes are not decided.

Some of these are quality targets this stage can set as requirements: the race, the deletion list, the renderer's safety, photo orientation for the accuracy target, order that does not depend on timing (NFR6), atomic completion, and the lock. The rest change the design's shape or wording.

A. (Recommended) Settle these here as requirements:
   - R-06's race: at most one pending replacement per page; a second one is refused.
   - R-09's deletion list: UploadedDocument is added to the session deletion list.
   - R-14: the renderer protocol framing and libraries, as part of Q4.
   - R-15: apply the orientation before metadata is removed; decrypt owner-password-only PDFs when they are cut; add a synthetic test file for it.
   - R-16: the same files in the same order always give the same documents, order and types, whatever order the reads finish in.
   - R-17: the records of a completion are written in one transaction, and the original is deleted only after that; the stuck-cut reset also removes the pages it made.
   - R-20: the lock, the wait and the "cut under way" marker live in the shared record store, so they hold across any number of processes.

   Correct the rest at the Functional Design approval and carry them to Code Generation as explicit items:
   - R-03: key by document whenever documents are given, and a bill number only merges documents; plus the eight-photo test.
   - R-06: a replacement copies the replaced page's type; a PDF document has a replacement list; the old prompt comes back if its replacement is removed.
   - R-09: page number optional on the prompt.
   - R-16: positions in the documents list.
   - R-18: the wording, and a field for the matched type code.
   - R-19: as answered in Q2.

   Reason: this sets testable rules now without reopening a design that has passed review, and it follows what was done for test-set-quality and feedback-insights.
B. Reopen document-intake's Functional Design now, fix all ten points there and run a fresh design review before NFR Requirements continues. Reason: the design files would be right before anything else uses them, but it costs a review round and a step back in the workflow.
C. Leave all ten for the Functional Design approval and set no requirement here. Reason: least work now, but Code Generation would start without rules for the race, the lock or atomic completion.
X. Other (please specify)

[Answer]: A

## Q2. A page of a multi-page PDF that failed to read (carried point R-19)

When the reader gives up on a page, the family is asked for that page again, because the original is deleted after reading (BR7.3, AC3.8.3). A replacement must be exactly one page (BR2.4), and a phone cannot split a PDF. A page of a digital PDF therefore cannot be replaced with the file the family has. A reader outage that fails every page would raise one prompt and one Skip per page.

A. (Recommended) For a page of a PDF, the prompt asks for a photo or a screenshot of that page, or Skip. When several pages of one file failed, one "Skip all" covers that file. The original is still deleted after the read step, as now. Reason: there are no dead ends, the one-page rule and FR2.3 stay as they are, and a screenshot is easy to take on a phone.
B. As A, and case-processing also holds a file with failed pages back from `releaseOriginal` for one more read, about 5 minutes later, before any prompt is shown. The original is still deleted after that second read, and the 24-hour cap still applies. Reason: a short reader outage recovers without asking the family anything, but the original is kept longer, so the founder must confirm this reading of FR2.3 ("once its content is extracted").
C. Accept the whole PDF again as the replacement. The unit keeps only the failed pages from it and deletes the rest at once. Reason: the family adds the same file again, but this changes the one-page rule and the identical-file refusal (BR2.4, BR3.6), and the design must be changed for it.
X. Other (please specify)

[Answer]: A

## Q3. Where the files and the records are kept while a session runs

The unit holds two kinds of data, for a session's life only. **Bytes:** partial uploads, originals and one-page parts, up to about 1 GB for one session in the worst case. **Records:** files, documents, pages and the checklist; these hold no names and no text. Several server processes may serve one session, so a chunk and the completion of its file can reach different processes. Hosting is not decided, so only the kind of store is chosen here; the product comes with Infrastructure Design. Free tiers are preferred.

A. (Recommended) Records go in a PostgreSQL-compatible relational store, in their own schema with their own credentials, separate from the other units' data, and with no backup: if the store is lost, a session in progress starts its upload again. Bytes go in a private object-store area of their own, reached only by the server: no public access, no listing and no signed links. Object versioning is off. A lifecycle rule deletes any object older than 2 days, as a backstop behind the 24-hour clean-up. The area is kept out of every backup and copy. Reason: it works with any number of processes, deleting an original really removes it, and it is the same store kind as the other units.
B. Records in the relational store as in A, and bytes on the server's local disk in a folder per session. Reason: simplest, with no object store, but it works only with one long-running server. On a functions host the disk is not kept between requests and a chunk can reach another machine, so it ties the unit to one hosting style.
C. Records and bytes both in the relational store, with the bytes as binary columns. Reason: a session's data is deleted in one transaction, but no backup or point-in-time copy could ever be kept of that store, because a copy would hold originals for days and break FR2.3. Up to 1 GB a session also goes past most free database tiers.
X. Other (please specify)

[Answer]: A

## Q4. Which libraries the renderer uses to cut, unlock and clean files (with carried point R-14)

The founder chose qpdf to cut PDFs into one-page PDFs that keep their text, and to unlock protected PDFs, and libheif to convert HEIC photos (RF1 A). The built renderer is a Node program with pdf.js and `@napi-rs/canvas`. It runs either as a child process of the server or in its own container with no network. Today it may not start other programs. Both qpdf and libheif are C/C++ programs, so the question is how they run.

A. (Recommended) Use WebAssembly builds of qpdf (Apache-2.0) and libheif (LGPL-3.0) inside the renderer's own Node process, and re-encode photos with the existing `@napi-rs/canvas`. The renderer keeps its "starts no other program" rule and runs the same way on any host. A request is framed as one header line, then a length-prefixed password, then the file. An answer is framed as one header line, then each part with its length. Both builds are pinned to exact versions and pass the signature check. Reason: it keeps the renderer's tested isolation and does not depend on the host. The cost is that these builds come from smaller projects than the native programs, so NFR Design confirms the exact packages, their licences and their upkeep [assumption].
B. Use the native qpdf and libheif programs from the Debian packages, inside the renderer container, and let the renderer start qpdf only. Reason: these are the best-maintained builds, but they work only in the container form, not on a functions host, and they relax the "starts no other program" rule, so the renderer's security design must be reviewed again.
C. Cut PDFs with pdf-lib (pure JavaScript, MIT), and convert HEIC with the libheif WebAssembly build. pdf-lib cannot decrypt, so protected PDFs are unlocked in pdf.js and turned into pictures. Reason: no qpdf at all, but protected PDFs lose their text layer, which puts the 95% digital-PDF target at risk for them. It also departs from the founder's RF1 choice.
X. Other (please specify)

[Answer]: A

## Q5. Whether uploaded files are scanned for viruses

Security checklists often ask for uploads to be scanned for malware. In this unit a file is:

- checked by its own bytes;
- opened only in the isolated renderer, which has no network, no credentials, and time and memory limits;
- rebuilt as clean one-page parts, which are all the reader ever gets.

Originals are never shown to anyone and are deleted after reading. In the closed beta only, an original goes to test-set-quality, which checks it by its bytes and lets ops open it only through its sandboxed quarantine view.

A. (Recommended) No virus scanner. The controls above are the defence, and the third-party security test before launch (NFR7) covers the upload path. Reason: a virus scanner finds known desktop malware, which cannot run anywhere a file goes here. It would add a service that holds every original, needs about 1 GB of memory and daily signature downloads from the internet.
B. Scan every file with ClamAV (free) inside the sandbox before it is cut, and refuse any file found infected. Reason: it meets the checklist item literally, at the cost of the extra service, memory and slower completion on every upload.
C. Scan only beta originals with ClamAV before the hand-over to test-set-quality. Reason: it covers the one path where an original reaches a person, but only during the closed beta, which ends at launch.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The figure of about 15 pages per check, and the busy hour at 4 times the average, are taken from bill-analysis's sizing; the real figures are measured once live.
- The WebAssembly builds named in Q4 A are candidates. Their exact packages, licences and maintenance are confirmed in NFR Design.
- The store product, the object store, the scheduler and the alerting service are chosen with hosting (OQ2) in Infrastructure Design.
- If the chosen host's request-size limit differs from 4.5 MB, the 4 MiB chunk size is revisited then (D-CD16).

## Summary of answers

These answers are used for the document-intake NFR requirements. They were given in guided mode.

- **Q1, the carried review points (A).** These are settled here as requirements:
  - At most one pending replacement per page; a second one is refused (R-06).
  - UploadedDocument is on the session deletion list (R-09).
  - The renderer's protocol framing and libraries follow Q4 (R-14).
  - Photo orientation is applied before metadata is removed, and owner-password-only PDFs are decrypted when cut, with a synthetic test file (R-15).
  - The same files in the same order always give the same documents, order and types, whatever order the reads finish in (R-16).
  - A completion's records are written in one transaction, and the original is deleted only after that. The stuck-cut reset also removes the pages it made (R-17).
  - The intake lock, the wait for a cut and the "cut under way" marker live in the shared record store (R-20).

  These are corrected at the Functional Design approval and carried to Code Generation as explicit items:
  - R-03: key by document whenever documents are given; a bill number only merges documents; the eight-photo test.
  - R-06: a replacement copies the replaced page's type; a PDF document has a replacement list; the old prompt comes back if its replacement is removed.
  - R-09: the page number is optional on the prompt.
  - R-16: positions in the documents list.
  - R-18: the wording, and a field for the matched type code.
  - R-19: as in Q2.
- **Q2, a failed page of a multi-page PDF (A).** The prompt asks for a photo or a screenshot of that page, or Skip. One "Skip all" covers a file when several of its pages failed. The original is still deleted after the read step.
- **Q3, where data is kept during a session (A).**
  - Records: a PostgreSQL-compatible relational store, in their own schema with their own credentials, and not backed up.
  - Bytes: a private object-store area of their own, reached only by the server, with no public access, no listing and no signed links. Versioning is off, a lifecycle rule deletes objects after 2 days, and the area is kept out of every backup and copy.
  - Products are chosen with hosting.
- **Q4, renderer libraries (A).**
  - WebAssembly builds of qpdf (Apache-2.0) and libheif (LGPL-3.0) run inside the renderer's own Node process, and photos are re-encoded with `@napi-rs/canvas`. The renderer still starts no other program.
  - A request is one header line, then a length-prefixed password, then the file. An answer is one header line, then each part with its length.
  - Builds are pinned and signature-checked. NFR Design confirms the exact packages, licences and upkeep.
- **Q5, virus scanning (A).** There is no virus scanner. The defence is the byte checks, the isolated renderer and the rebuilt parts, and the security test before launch covers the upload path.
- **Applied directly:** the points listed under "Applied directly as requirements" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
