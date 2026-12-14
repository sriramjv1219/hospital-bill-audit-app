# NFR Requirements Questions — test-set-quality (U10)

test-set-quality keeps the Labelled Test Set: redacted real bills (consented or beta), their two independent labels and reconciliation, withdrawals, imported accuracy runs, the promotion gate that lets a check go live, the quality dashboard and the coverage report. Its design is in `construction/test-set-quality/functional-design/` (rules BR1 to BR11). This stage turns the inception non-functional requirements (NFR1 to NFR21) into measurable targets for this unit and picks its technology. The unit is tagged a service unit, so all five requirement areas apply. Most of what it needs is already settled upstream, so only the gaps below are asked.

## Already settled (not asked again)

- Every store is encrypted at rest and every connection uses TLS (NFR7). The test-set store is separate, outside git and out of the AI assistant's reach (BR11.5, team.md).
- No real bill reaches any environment until the founder decides residency; the unit refuses real intake until a decision record exists (NFR9, BR1.3). Tests use synthetic stand-in pages only (NFR20).
- Hosting is not decided. Vercel is a working assumption only. The store product, the file area, the scheduler and the alerting service are chosen with hosting (OQ2, OQ-T1).
- Staff sign-in, roles and step-up come from rules-access: sign-in with a required second factor, sessions of 30 minutes idle and 8 hours in total, step-up within 10 minutes for promotion, export and the residency decision, access log kept 180 days (CN-13, CN-16).
- Internal routes check the Origin header, answer `Cache-Control: no-store` and are limited to 120 calls a minute per session (CN-15, D-CD8).
- Withdrawal keeps only the fixed attribute list, clears caches, and backups that may still hold the bill expire within 30 days; a withdrawn bill is never restored (BR6.1 to BR6.3).
- Time limits from Contract Design: the beta hand-over takes at most 30 s, with up to 3 retries, and the original is deleted anyway with an alert (C6, C14). Store calls take at most 5 s with up to 3 short retries. The promotion waits 30 s for `setCheckLive`; a pending record is settled after 2 minutes or by the hourly job (BR8.7, BR8.12). The ratings view from feedback-insights has a 15 s limit (CN-34).
- Logs carry no bill content, staff ID, reference code or file name; jobs log counts only (BR11.4, BR11.6).
- Coverage is at least 80% with Jest and Playwright on synthetic data only (NFR20). Next.js usage reporting is off (NFR21). Every component reports a health metric and an error-rate metric (NFR18).
- Free tools are preferred in every choice, and where only a paid option exists, this file says so.

Applied directly as requirements (one sensible resolution each, listed in the artifacts):

- The test-set tools are internal, so they target 99% availability each calendar month, the same as rules-access. A test-set outage never stops a family's check: the beta hand-over fails, the original is deleted anyway and an alert is raised (C6).
- Recovery: at most 24 hours of data lost (RPO) and back within 4 hours (RTO), with daily backups kept 30 days, matching rules-access and the 30-day backup expiry of BR6.3. Any restore first applies every withdrawal record (BR6.3).
- Response targets, measured at the server at the 95th percentile: list and detail reads 1 s; opening one page 2 s; the coverage report 2 s at 2,000 bills; the dashboard 5 s, with the 15 s hard limit of the ratings view; importing an accuracy run 10 s; a promotion 35 s (the 30 s wait on `setCheckLive` plus the gate). Hourly jobs finish within 10 minutes.
- Sizing: the target set is 300 to 500 bills (FR16). The unit is sized for 4 times that, 2,000 bills, with up to 10 staff, 50 accuracy runs a year and up to 2,000 bills in one run file.
- Uploaded pages are checked by their content (PDF or PNG signature), never by name or declared type. Pages are served to staff only through the server, with `Content-Type` fixed by the stored kind, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox` and `no-store`. They are never placed in a shared cache, a prebuilt page or a public link (team.md Code Style).
- Alerts follow the pattern feedback-insights chose: the builder owns and is paged for every alert (failed or missed hourly job, failed beta hand-over, failed withdrawal deletion, promotion left failed); the founder gets a weekly summary.
- Metrics: counts and times only, per operation and per job (calls, errors, bills by state, withdrawals pending, quarantine pages past due, pending promotions, run imports refused). None carries a test-bill ID, a staff ID or a reference code.

## Q1. How to handle the three points carried from the Functional Design review

The Functional Design passed its review (review-02.md) with three minor points that could not be fixed there, because the design was frozen once it passed:

- **R-12:** The body of "submit labels" is not defined. Lines have no `lineId` yet when the labeller sends them and are known only by position, so the strict LabelledBill check can only run after the server fills the IDs in.
- **R-13:** There is no DeletionEvent entity, although BR11.6 writes one; traceability for AC9.4.6 names LineLabel where it means PageLine; and the Q5 summary in the design questions is not marked as superseded by the RF1 answer.
- **R-14:** Two staff promoting the same check at the same moment could each read `promotionBasis`, both pass the gate and leave two pending records for one check. "Newer run" is also not defined exactly.

R-14 is a reliability and security matter, so this stage can settle it as a requirement. R-12 and R-13 change the design's shape and wording, not a quality target.

A. (Recommended) Settle R-14 here: the store allows at most one pending promotion per check (a unique constraint); after writing the pending record, the unit reads `promotionBasis` again and, if it has changed, marks the record failed with 'basis-changed' without calling `setCheckLive`. "Newer run" means a later `ranAt`, with ties broken by `runId`, and each later run is compared against its own `ruleLibraryVersion`. R-12 (lines sent by position, the server assigns `lineId`s, then the strict check runs) and R-13 (the DeletionEvent entity, the AC9.4.6 wording, the superseded Q5 note) are corrected at the Functional Design approval and carried to Code Generation as explicit items. Reason: it closes the race with a testable rule now, and it follows what was done for feedback-insights, without reopening a design that has passed review.
B. Accept the R-14 window and state it: two promotions of one check in the same few seconds are unlikely with up to 10 staff, and the settle job marks the one that rules-access did not apply as failed. R-12 and R-13 are handled as in A. Reason: less to build, but for a moment two pending records could both reach rules-access, and the audit trail would show two promotions for one go-live.
C. Leave all three for the Functional Design approval and set no requirement here. Reason: least work now, but Code Generation would start without a rule for the race.
X. Other (please specify)

[Answer]: A

## Q2. Which kind of store holds the test-set records and the page files

The unit stores two kinds of data: records (bills, consents, labels, reconciliations, withdrawals, runs, promotions, deletion events) and files (redacted pages up to 25 MB each, quarantined beta originals for up to 7 days, and built export archives). At 500 bills of about 5 pages of about 1 MB, the files come to about 2.5 GB [assumption]; at 2,000 bills about 10 GB. Withdrawal and the identifier check must delete a bill's files and records together (BR2.3, BR6.1). Hosting is not decided, so only the kind of store is chosen here; the product comes with Infrastructure Design. Free tiers are preferred.

A. (Recommended) Records in a PostgreSQL-compatible relational store, as its own logical database with its own credentials, separate from rules-access and the family-side stores. Files in a private object store area of its own, encrypted at rest, reached only by the server with its own credentials, with no public or signed links. A deletion removes the records in one transaction and records which files to delete; the files are deleted in the same request, and any left over are retried by the hourly `test-set-withdrawal-retry` job, which alerts on failure. Object versioning is off, or kept no longer than the 30-day backup period. Reason: the same store kind as rules-access and feedback-insights (one backup and monitoring set-up for the builder), large page files stay out of database rows, and several object stores offer a free tier of 10 GB or more.
B. Records and pages both in the relational store, with pages as binary columns. Reason: a deletion is a single transaction, but the database grows to several GB, which is above most free database tiers, and every daily backup carries all the pages.
C. A document store for the records plus the same private object store. Reason: one document per bill fits the labels, but counting the coverage report by label is weaker, and it adds a second store kind next to rules-access's relational store.
X. Other (please specify)

[Answer]: A

## Q3. Limits on the pages ops uploads for a bill

Ops uploads redacted pages as PDF or PNG from the offline machine (BR2.1, BR2.6). A beta original arrives from document-intake, which has already applied the family limits: 25 MB per file and 60 pages per session (FR4.4). The working-assumption host limits one request body to 4.5 MB, which is why family uploads are sent in 4 MiB chunks (D-CD16). The design sets no limit for the test-set upload.

A. (Recommended) The same limits as the family side: up to 25,000,000 bytes per page file and up to 60 pages per bill, each file sent in 4 MiB chunks as the family upload is (D-CD16), with the file type checked by content. Reason: any bill a family could upload can enter the set unchanged, and photographed pages keep their full quality, which matters because accuracy on photos is measured against these pages.
B. Up to 4 MiB per page file, one request per page, up to 60 pages. Reason: no chunking code, but ops must shrink large photographed pages, which can make photo accuracy look worse or better than what families send.
C. Up to 25 MB per file, chunked as in A, with no page limit per bill. Reason: never refuses a long bill, but leaves no bound on the size of one bill or of an export.
X. Other (please specify)

[Answer]: A

## Q4. How a real-bill export reaches ops

An export of the reconciled real bills (BR10) can hold hundreds of bills and several GB. It needs ops with a recent second factor, is logged per bill, and is answered with `no-store` (BR10.3). Hosts commonly limit how large or how long one response can be, and the working-assumption host does. The archive is carried to the offline machine afterwards.

A. (Recommended) The server builds the archive in the unit's private file area, encrypted like the pages, and ops downloads it in parts of up to 4 MiB through the internal route. Every part request is authorized again and must fall within the step-up window, and the access log gets one entry per bill when the export is built, not one per part. The built archive is deleted when its last part is downloaded or after 1 hour, whichever comes first, and the download is checked against the archive's recorded fingerprint. Reason: works within any host's response limits, keeps every byte behind staff sign-in, and leaves no archive lying around.
B. A short-lived signed link from the object store (valid 5 minutes, one use). Reason: fastest and simplest, but anyone holding the link in those minutes can fetch the archive without signing in, and the access is logged by the store, not by the unit.
C. Stream the whole archive in one response. Reason: simplest code, but a large export can break the host's size or time limit part-way, and a failed download must start again from the beginning.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The page size of about 1 MB and about 5 pages per bill are assumptions for sizing only; the real figures are measured as the set is built.
- The store product, the object store, the scheduler and the alerting service are chosen with hosting (OQ2, OQ-T1) in Infrastructure Design.
- The real-bill mode of accuracy-runner (was OQ-T2) is made with the residency decision and is recorded as a change note for accuracy-runner in Code Generation.
- Fixed lists for State, hospital type and procedure (OQ-T3) stay open.

## Summary of answers

Answers used for the test-set-quality NFR requirements (answered in guided mode):

- Q1, the carried review points: R-14 is settled here. The store allows at most one pending promotion per check; after writing the pending record the unit reads `promotionBasis` again and, if it changed, marks the record failed with 'basis-changed' without calling `setCheckLive`. "Newer run" means a later `ranAt`, ties broken by `runId`, and each later run is compared against its own `ruleLibraryVersion`. R-12 (lines sent by position, the server assigns `lineId`s, then the strict check) and R-13 (the DeletionEvent entity, the AC9.4.6 wording, the superseded Q5 note) are corrected at the Functional Design approval and carried to Code Generation as explicit items (A).
- Q2, the store: records in a PostgreSQL-compatible relational store, as its own logical database with its own credentials; files in a private, encrypted object store area of its own, reached only by the server, with no public or signed links. A deletion removes the records in one transaction and records the files to delete; files are deleted in the same request and leftovers are retried by the hourly `test-set-withdrawal-retry` job, which alerts on failure. Object versioning is off or kept no longer than 30 days. Products are chosen with hosting (A).
- Q3, page uploads: up to 25,000,000 bytes per page file and up to 60 pages per bill, sent in 4 MiB chunks as the family upload is (D-CD16), with the type checked by content (A).
- Q4, export delivery: the archive is built, encrypted, in the unit's private file area and downloaded in parts of up to 4 MiB, each part authorized again within the step-up window; one access-log entry per bill when the export is built; the archive is deleted after its last part or after 1 hour, whichever comes first, and the download is checked against the recorded fingerprint (A).
- Applied directly: the points listed under "Applied directly as requirements" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
