<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs. Add observations at the review step, not by editing here directly.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-08T08:23:43Z — contracts: treated the unit's 'entities' as the shared value types and interface shapes; U1 owns no stored data, so entities.md models Result, IDs, Paise, versioned shapes, the four interfaces and two registries rather than persisted records.
- 2026-11-08T08:23:43Z — contracts: applied the Q3 'random IDs in URL paths' answer to internal-tool record IDs too (testBillId, changeId), but kept CheckId and letterType as named, non-secret keys, since they are stable rule-library keys that grant nothing by themselves.
- 2026-11-30T05:53:37Z — bill-analysis: questions limited to 8 genuine gaps; Construction asks only what upstream stages left open, so stage-file topics already settled by Contract Design, ADR-005/006/011 and the stories were listed as settled or applied directly instead of asked.
- 2026-11-30T06:17:36Z — bill-analysis: page legibility minimum set at 0.40 as a snapshot setting with no upstream value; it is tuned with the reader trial like the low-confidence lines.
- 2026-12-18T11:32:24Z — document-intake: kept 25 MB as 25,000,000 bytes (D-CD16) although AC2.3.2 writes 25 × 1,048,576; Contract Design settled the value later for every unit and the built stand-in and C1 use it, so the story wording is noted for alignment rather than reopened.
- 2026-12-18T11:32:24Z — document-intake: a photo's type is refined only from the title on its own page; in a camera run the untitled photos raise confirm-type instead of inheriting the first photo's type, because one run can mix a bill and a receipt.
- 2026-12-18T11:54:31Z — document-intake: a failed page is asked for again rather than retried later, because AC3.8.3 promises both a retry and deletion of the original after the read step; the only retry possible without the original is a re-upload.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-08T08:23:43Z — contracts: added a seventh, empty feedback-insights SessionDataOwner stand-in to the walking skeleton (bolt-plan listed six); deriving the deletion list from the registry (Q5 A) makes an unwired registry owner a start-up error, so the skeleton needs it.
- 2026-11-30T06:17:36Z — bill-analysis: BillTotals moved from the case to each bill document and three Case children added (BillDocument, PaymentReceipt, ImplantEvidence); components.md had one set of totals per case, which cannot hold several bills (Q1 A). Registry and ID-kind changes are additive.
- 2026-11-30T06:17:36Z — bill-analysis: Case gains patient age band and gender, not in components.md, because CLN-01 and the consented record (FR2.6) both need them and they are not identifiers.
- 2026-12-18T11:32:24Z — document-intake: ExtractionResult gains an optional printed title (CN-DI1), a narrow exception to "no page values returned"; the title is used once to set the type and dropped, because refining photo types after reading (Q1 A) needs it.
- 2026-12-18T11:32:24Z — document-intake: recordPageQuality is replaced by recordReadResults (breaking), acceptable because its only caller, case-processing, is still a stand-in.
- 2026-12-18T11:54:31Z — document-intake: review R-03 led the founder to make the type per photo document (RF2 A) instead of per photo, and bill-analysis's document key gains the document ID (CN-DI1); the built per-file key would split one photographed bill into two.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-08T08:23:43Z — contracts: chose a Rs 100 crore magnitude bound on Paise and one rounding rule (half away from zero, once at the end) so every unit computes money the same way (NFR6); the alternative of leaving rounding to each unit risks two units disagreeing on the same amount.
- 2026-11-08T08:23:43Z — contracts: derived the deletion list from the session-keyed registry instead of a hand-kept list checked by a test; it removes the drift R-05 worried about at the cost of a start-up failure when a registry owner is not wired.
- 2026-11-30T05:53:37Z — bill-analysis: recommended conservative limits (most generous day convention, Likely error only for fixed package prices and once-a-day repeats) to protect the 90% Likely error precision target, at the cost of some missed findings.
- 2026-12-18T11:32:24Z — document-intake: split every file into one-page parts in the isolated renderer and delete the original right after (Q3 A), rather than keeping originals until reading; less of the bill sits in storage, at the cost of a renderer pass for every file. Beta sessions keep the original until release for the hand-over.
- 2026-12-18T11:32:24Z — document-intake: duplicates come from bill-analysis's bill model, not from a page fingerprint here; an identical file is still refused at announce by its checksum, which avoids two duplicate detectors that could disagree.
- 2026-12-18T11:54:31Z — document-intake: after review R-01 the founder chose qpdf in the renderer for one-page PDF parts (RF1 A) over drawing pages as pictures; it adds a tool to the sandbox but keeps the text layer that the 95% digital-PDF target depends on.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-08T08:23:43Z — contracts: how one-at-a-time scheduled-job runs are enforced across several worker processes depends on the scheduler chosen with hosting (OQ2); left to NFR Design.
- 2026-11-08T08:35:32Z — contracts: the second design check left one open point (R-09): two runs could work on the same ENDING session at once (the original endSession still retrying while the idle sweep resumes it) and store the consented record twice; a claim with a stale-after time, or an idempotent storeConsentedRecord, is the likely fix, to be decided at the stage gate or in session-privacy's design.
- 2026-12-18T11:32:24Z — document-intake: the renderer's time and memory limits (30 seconds per file is the working value) and the temporary store's host are left to NFR Design and hosting (OQ2); behaviour on a breach is fixed here as FILE_DAMAGED after one retry.
