**Reviewer:** aidlc-architecture-reviewer-agent

**Verdict:** READY
**Date:** 2026-12-10T14:53:32Z
**Iteration:** 2
**Unit:** rules-access (U9), stage nfr-requirements, mode adversarial

All four iteration-1 Major findings are resolved in the documents. The repairs introduced no new Critical or Major problems. Seven Minor findings from iteration 1 are carried unchanged, and three new Minor wording and as-built notes are added. Zero Critical and zero Major remain, so the verdict rule gives READY.

### Iteration-1 Major findings

**R-01 (Major): Resolved.**
- NFR3.4 now says "no gaps" holds with one exception, the deliberate 1,000 gap of a declared restore. NFR3.3 points back to it, so the two requirements no longer contradict each other.
- The reliability Assumptions record what is built (the `chain_hash` column on library versions) and what is not: BR5.1 in rules.md still says "no gaps" with no restore exception, and contract-summary.md has no chain-hash field on runs or consented records. Both are carried to named approval steps.
- That carry is an honest, bounded deferral. The records involved belong to units not yet built, so nothing is broken today. I checked rules.md line 282 and the contract CN-13 to CN-16 entries: the upstream gap is exactly as described.

**R-02 (Major): Resolved.**
- The security Assumptions now map each item to the contract entry that owns it, with as-built status:
  - step-up: CN-13, CN-14 and CN-15;
  - anonymise: CN-16 (`/accounts/anonymise`, `anonymiseAccount`);
  - the retention and relay jobs: CN-15;
  - the store-down fallback: CN-13 (`usedFallback`).
- I confirmed these entries exist in contract-summary.md.
- The 100-a-day refused-entry cap is stated to have no business rule and no contract entry, and the Functional Design update is carried to its approval step.
- A developer now has a reading path from each NFR to an owning description.

**R-03 (Major): Resolved.**
- NFR7.11 now matches CN-16:
  - the header is named by `STAFF_CLIENT_ADDRESS_HEADER`, the first value is used, and a value over 64 characters counts as unreadable;
  - the connection address is never used;
  - the launch profile refuses to start without the header;
  - a missing or unreadable header gets `429 RATE_LIMITED` and is not counted;
  - only non-launch profiles share one bucket.
- The verification column has a test for each case. The shared-bucket denial-of-service hole is closed in the text. See R-12 for the one as-built caveat.

**R-04 (Major): Resolved.**
- The arithmetic checks out. A 30-day month is 43,200 minutes, and 0.5% of that is 216 minutes. Restore at the 240-minute RTO minus 60 minutes of fallback is 180 minutes, which leaves 36 minutes for every other cause.
- NFR3.1 states the budget split, and the Assumptions explain that one restore uses 83% of it.
- Extending the fallback is left as an open founder decision and not applied. No quality target was lowered.
- I confirmed in `units/rules-access/library/rulesLibrary.ts` that the fallback of 60 minutes (`FALLBACK_MS`) is measured from the last successful pin, so the 60-minute cover from the start of an outage holds for a worker that is pinning regularly. See R-13.

### New findings

| ID | Severity | Location | Defect | Suggested fix |
|---|---|---|---|---|
| R-12 | Minor | security-requirements.md, NFR7.11 | CN-16 states that the launch-profile refusal and the 429 rule bind only when the launch composition root builds internal access through `readStaffAuthSettings`, which no launch start path does yet. NFR7.11 reads as if the behaviour is already in force. | Add a one-line as-built note and make "launch composition root uses `readStaffAuthSettings`" an explicit launch checklist item. |
| R-13 | Minor | reliability-requirements.md, NFR3.1 (and the questions file, Q4 A) | The text says the fallback uses a snapshot "built under 1 hour ago". The code measures the age from the last successful pin (`readAt` in `fallbackOr`), not from the build. Also, a worker that has not pinned in the last hour has no fallback. A tester following the text could write the wrong test. | Reword to "last successful pin under 1 hour ago", and say that a worker idle for over an hour has no fallback. |
| R-14 | Minor | reliability-requirements.md, NFR3.1 and Assumptions | The field is called `rulesFallback` on the run record, while the contract names the pin result `usedFallback` (CN-13). The run-record field is a listed future contract change, but the two names are not tied together. | Note that `rulesFallback` on the run is the recording of `usedFallback` from the pin, and fix the name at the Contract Design redo. |

### Iteration-1 Minor findings, carried unchanged

R-05 (probe should use `GET /health`), R-06 (exemptions by channel and the snapshot-export command), R-07 (2,000-edit route limit and one byte figure; performance-requirements.md lines 17, 27 and 28 still show 50,000 edits and no timing for 2,000), R-08 (rate-limit counter behaviour when the store is down, and client-address retention), R-09 (retention-table wording and the basis of "2,000 a day"), R-10 (retention-job credential in NFR7.10) and R-11 (identity-provider decision deadline and the paid-only note). Status: Unresolved, none blocking. They go to the approval step as agreed.

### Check results

| Check | Result | Note |
|---|---|---|
| required-sections | Pass | Sources and Assumptions & Open Questions sections present where needed; no templates armed. |
| upstream-coverage | Pass | `traceability.json` parses; 21 entries, NFR1 to NFR21, none missing. |
| linter | Not applicable | Markdown and JSON only. |
| type-check | Not applicable | No code in this stage. |
| traceability | Pass | Each requirement cites an inception NFR; review IDs appear in Source columns. |
| contract drift | Pass with notes | NFR7.11 now agrees with CN-16; step-up, anonymise, jobs and `usedFallback` agree with CN-13 to CN-16. Known and recorded divergences: BR5.1 versus the 1,000 gap, no chain-hash field in the contract, and the run-record fallback field (R-14). |
| Team constraints | Pass | Hosting not assumed; no real bills in tests; no target lowered; free options preferred (paid-only note still open under R-11). |

### Summary

The four Majors are resolved: the version-gap contradiction is now an explicit exception, the Functional Design gap is mapped to the contract entries that own each item, the client-address rule matches CN-16, and the availability budget is shown with correct arithmetic. The remaining items are Minor wording and as-built notes, so no Critical or Major findings remain. No design file was edited.

READY
