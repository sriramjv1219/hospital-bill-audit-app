<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs. Add observations at the review step, not by editing here directly.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-08T08:23:43Z — contracts: treated the unit's 'entities' as the shared value types and interface shapes; U1 owns no stored data, so entities.md models Result, IDs, Paise, versioned shapes, the four interfaces and two registries rather than persisted records.
- 2026-11-08T08:23:43Z — contracts: applied the Q3 'random IDs in URL paths' answer to internal-tool record IDs too (testBillId, changeId), but kept CheckId and letterType as named, non-secret keys, since they are stable rule-library keys that grant nothing by themselves.
- 2026-11-30T05:53:37Z — bill-analysis: questions limited to 8 genuine gaps; Construction asks only what upstream stages left open, so stage-file topics already settled by Contract Design, ADR-005/006/011 and the stories were listed as settled or applied directly instead of asked.
- 2026-11-30T06:17:36Z — bill-analysis: page legibility minimum set at 0.40 as a snapshot setting with no upstream value; it is tuned with the reader trial like the low-confidence lines.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-08T08:23:43Z — contracts: added a seventh, empty feedback-insights SessionDataOwner stand-in to the walking skeleton (bolt-plan listed six); deriving the deletion list from the registry (Q5 A) makes an unwired registry owner a start-up error, so the skeleton needs it.
- 2026-11-30T06:17:36Z — bill-analysis: BillTotals moved from the case to each bill document and three Case children added (BillDocument, PaymentReceipt, ImplantEvidence); components.md had one set of totals per case, which cannot hold several bills (Q1 A). Registry and ID-kind changes are additive.
- 2026-11-30T06:17:36Z — bill-analysis: Case gains patient age band and gender, not in components.md, because CLN-01 and the consented record (FR2.6) both need them and they are not identifiers.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-08T08:23:43Z — contracts: chose a Rs 100 crore magnitude bound on Paise and one rounding rule (half away from zero, once at the end) so every unit computes money the same way (NFR6); the alternative of leaving rounding to each unit risks two units disagreeing on the same amount.
- 2026-11-08T08:23:43Z — contracts: derived the deletion list from the session-keyed registry instead of a hand-kept list checked by a test; it removes the drift R-05 worried about at the cost of a start-up failure when a registry owner is not wired.
- 2026-11-30T05:53:37Z — bill-analysis: recommended conservative limits (most generous day convention, Likely error only for fixed package prices and once-a-day repeats) to protect the 90% Likely error precision target, at the cost of some missed findings.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-08T08:23:43Z — contracts: how one-at-a-time scheduled-job runs are enforced across several worker processes depends on the scheduler chosen with hosting (OQ2); left to NFR Design.
- 2026-11-08T08:35:32Z — contracts: the second design check left one open point (R-09): two runs could work on the same ENDING session at once (the original endSession still retrying while the idle sweep resumes it) and store the consented record twice; a claim with a stale-after time, or an idempotent storeConsentedRecord, is the likely fix, to be decided at the stage gate or in session-privacy's design.
