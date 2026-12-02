## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T08:47:22Z
**Iteration:** 2

### Findings

Paths below are relative to `aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/rules-access/nfr-design/`.

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | performance-design.md > section 3; reliability-design.md > section 2; scalability-design.md > section 1 | The lock wait is 30 s then `LIBRARY_BUSY`, the transaction is limited to 90 s (above the 60 s p95 of NFR1.2), single statements to 5 s, there are no retries inside a transaction, and web approvals are capped at 2,000 edits with larger ones run by the builder's command. The 5 s store-call limit and the lock no longer clash. | None for this finding (see R-10 for two small gaps). | Resolved |
| R-02 | Major | security-design.md > sections 1 and 2 | The step-up callback must return the same issuer and subject as the session's account, makes no new session or token, sets only `lastSecondFactorAt`, and a mismatch is refused and logged; a normal sign-in sets `lastSecondFactorAt` to `auth_time`. | None. | Resolved |
| R-03 | Major | security-design.md > section 5; observability-design.md > sections 1 to 3; reliability-design.md > sections 3 and 4 | The copy is an `accesslog.entry` audit event carrying every entry field, each registered with the allow-list logger, written to an outbox in the entry's transaction and relayed with retry; the audit stream is kept 180 days apart from 30-day application logs, with a relay-behind alert. Residual wording is in R-11. | None for this finding. | Resolved |
| R-04 | Major | reliability-design.md > section 1; performance-design.md > section 1 | The fallback uses only the label `pinSnapshot` itself last returned, only while the last store read is under 1 hour old, and `pinSnapshot` returns `{ snapshot, usedFallback }` with the contract change flagged. A remaining edge case is in R-12. | None for this finding. | Resolved |
| R-05 | Minor | security-design.md > section 10; reliability-design.md > section 7; observability-design.md > sections 2 and 3; traceability.json | The anonymise flow, logging-service residency and terms, security-test scope, NFR16.1 mapping, test plan and threshold metrics and alerts now exist. | None. | Resolved |
| R-06 | Minor | security-design.md > section 2 (builder's commands) | The named account is stated to be a record, not a control, and the accepted risk is flagged as an assumption for the approver. | None. | Resolved |
| R-07 | Minor | security-design.md > sections 1 and 2 | The `state` row is consumed atomically on the server, and sign-out is a POST. | None. | Resolved |
| R-08 | Minor | security-design.md > sections 5, 6 and 8 | Counters, used login states and sent outbox rows are expired by the retention job, and a trigger enforces the closed-record rule. The retention role's description in section 8 is out of line (R-11). | None for this finding. | Resolved |
| R-09 | Minor | performance-design.md > section 3 | Approvals over 2,000 edits go through the builder's command. | None. | Resolved |
| R-10 | Minor | performance-design.md > section 3; nfr-requirements NFR1.2 | (a) A 100-edit approval is budgeted 3 s including the snapshot check on a copy (BR5.11), but building a whole snapshot costs up to 3 s at launch size (NFR1.1); the design does not say the check is limited to the changed lists and size limits. (b) What the web returns for an approval of a change over 2,000 edits is not stated (it needs a code, and the change must stay proposed). | Say how the snapshot check is kept within the 3 s budget, and name the answer for an over-limit web approval and where the person is told to use the command. | New |
| R-11 | Minor | security-design.md > sections 5 and 8; logical-components.md; observability-design.md > sections 1 and assumptions | Inconsistencies left behind by the outbox change. The role table says the retention role deletes only access-log rows older than 180 days, while section 5 has it also delete sent outbox rows, used login states and old counters; the worker role has no right to mark outbox rows sent, and the outbox and login-state tables are not in the role table or the `LibraryStore` row. The logical-components failure table still says the logging service failing affects "second copy only; missing copy counted" (it is now queued). `accesslog.entry` is missing from the closed event list. The observability assumption still says free plans need 30 days of logs while the audit stream needs 180. The anonymised-account entry and the `channel` field add to the fixed vocabulary of BR11.5; only `channel` is flagged. | Align the role table, logical components, event list and retention assumption with the outbox design, and flag the anonymised marker with the `channel` change. | New |
| R-12 | Minor | reliability-design.md > section 1; performance-design.md > section 1 pseudocode; security-design.md > section 2 | (a) `lastPinned` is set before the cache check and build, so if the store fails during the build of a new label the fallback test `cache.has(last.label)` fails and the pin errors even though an earlier label is cached; only a failed latest-version read falls back. (b) The step-up exemption of the builder's commands now includes the large approval and the pause command, while NFR7.5's exemption names only the deployment sync and set-up command; the design bullet is tagged an assumption, but the requirement is not amended. | Set `lastPinned` only after a pin succeeds and say whether a failed build falls back; update NFR7.5 or list the wider exemption as a change for the approver. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| traceability.json parse and ID check (python: parse; upstream_ids against the NFRx.y rows defined in construction/rules-access/nfr-requirements/*.md; one coverage entry each) | PASS: valid JSON; upstream_ids equal the 46 defined ids; 46 coverage entries, one each, none extra. | Structure is sound. |
| Numbers across designs and requirements (50 ms, 3 s, 10 s, 8 labels and 256 MB, 1 hour, 10 min step-up, 30 min and 8 h, 180 days, 5-minute delivery, 1,000 jump, 60 s against 90 s) | PASS: consistent; the 90 s transaction limit sits above the 60 s p95. | One budget gap in R-10. |
| Q1 to Q3 honoured | PASS: Q1 A, Q2 A, Q3 A. | None. |
| Flagged changes for the approver | PASS with notes: STEP_UP_REQUIRED, LIBRARY_BUSY, the `pinSnapshot` return shape, the 2,000-edit limit, the pause command, the BR5.8 relaxation and the accepted risk of named accounts are flagged. | The remaining unflagged items are in R-11 and R-12. |

### Summary

All four Major findings and the five Minor findings of iteration 1 are resolved, the traceability file is exact and the numbers agree. Three Minor findings remain (a snapshot-check budget, outbox-related inconsistencies, and a fallback edge case with a wider step-up exemption), none blocking: zero Critical and zero Major, so the verdict is READY.
