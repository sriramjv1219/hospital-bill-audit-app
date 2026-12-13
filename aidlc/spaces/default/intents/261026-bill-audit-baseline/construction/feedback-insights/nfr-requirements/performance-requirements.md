# Performance Requirements — feedback-insights (U7)

These are the speed targets for the family's feedback calls, for storing the consented record at close, for the deletion job and for the staff quality view. Each target names a metric, a percentile, a load and a way to measure it. The timing of a store attempt, and how long it can hold back session deletion, is a reliability requirement (`reliability-requirements.md`, NFR3.3), because it decides what happens when the store is slow.

## Sources

- Inception requirements NFR1, NFR2, NFR14: `inception/requirements-analysis/requirements.md`.
- The workflows W1 to W7 and the rules BR1 to BR8: `construction/feedback-insights/functional-design/functional-spec.md` and `rules.md`.
- Contract time limits (any store call 5 s; consented-record store at close 10 s with up to 3 retries; session deletion 10 s per owner): `inception/contract-design/contract-summary.md`, Cross-Cutting Rules.
- Answers Q1 and Q4, the sizing and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR1.1 | The family's feedback calls (`rateFinding`, `clearRating`, `recordPlan`, `addInsuranceInterest`, through their C1 routes) answer within 300 ms at the 95th percentile and 1 s at the 99th, measured at the server from request received to response sent. The target holds at the 10-times load of `scalability-requirements.md` (NFR14.1). Each call makes at most two store reads and two store writes. | Load test of the four routes against the test environment with synthetic sessions at the NFR14.1 rate; the server's timing metric gives the percentiles. | NFR1; decision applied directly |
| NFR1.2 | The quality view (`groupedRatings`) is counted in the store on each request, from the records' findings only; lines are never read. It answers within 5 s at the 95th percentile at 150,000 unexpired records, with each record holding up to 50 findings. It makes one store query with a 15 s limit and no retries (an exception to the contracts' store-call retries, change note CN-FI11), enforced by a server-side `statement_timeout` on the reader role's query as well as the client limit. At 15 s the request is stopped and answers `INTERNAL`, and the view shows an error with no partial counts. | Timing test with a synthetic store of 150,000 records (20 requests); a test with a slowed store checks the 15 s stop and that no partial counts are returned. | NFR1; Q4 A |
| NFR1.3 | A failed or slow feedback call never stops or slows the check, the report or a letter. No feedback call runs inside a processing job, and the report page does not wait for any feedback call before showing. | A test with the feedback store down: the full check, report and letters still work; a review of the report route finds no wait on feedback-insights. | NFR1; decision applied directly |
| NFR2.1 | No operation of this unit runs inside a processing job, so none counts against the 15-minute full report. The deletion job runs in the worker on its own 60 s schedule. One run takes at most 10 s at the 95th percentile when up to 2,000 records are due, deleting in batches of 500, so it never delays the idle sweep or a queued job by more than one tick. | Timing test of one run over 2,000 due synthetic records; a worker test runs the idle sweep and the deletion job together and finds the sweep still on time. | NFR2; BR6.4; D-CD9 |

## Resource limits (starting values)

| Resource | Limit | Reason |
|---|---|---|
| One store call inside a store attempt | 5 s, no retries of its own; a record-store query also has a 4 s server-side `statement_timeout` | The contracts' store-call limit; session-privacy retries the whole attempt (NFR3.3, CN-FI11) |
| Session deletion (`deleteSessionData`) | 10 s: wait for the guard at most 5 s, deletion calls in the remaining 5 s | `OWNER_DELETION_POLICY`; an overrun is a failed attempt and is retried (NFR3.3) |
| One store attempt at close | answers within 10 s | `CONSENTED_RECORD_POLICY` (C12 time limit) |
| One deletion batch | 500 records | BR6.4; keeps each delete short |
| One quality-view request | 15 s hard stop, one query, no retries | Q4 A; CN-FI11 |
| One stored record | up to 200 lines and 50 findings, at most 64 KB as stored | The record schema refuses a larger record (`scalability-requirements.md`, NFR14.2) |

## Assumptions & Open Questions

- The time targets assume the store is in the same region as the app and the worker. If hosting puts them far apart, NFR Design checks NFR1.1 and NFR1.2 again. [assumption]
- The 64 KB record limit is an estimate from about 150 bytes per stored line and 300 bytes per stored finding, with room to spare. The timing test of NFR1.2 measures real sizes. [assumption]
