# Performance Design — feedback-insights (U7)

This design shows how the unit meets its speed targets:

- feedback calls: 300 ms at the 95th percentile and 1 s at the 99th;
- the store attempt at close: an answer within 10 s;
- the deletion job: 10 s for 2,000 due records;
- the quality view: 5 s at the 95th percentile at 150,000 records, stopped at 15 s.

Nothing here is cached. The unit's data is a family's live feedback or de-identified records, and the team rule forbids a shared cache, a prebuilt page or prefetched output for a user's data.

## Sources

- Requirements: `construction/feedback-insights/nfr-requirements/performance-requirements.md` (NFR1.1 to NFR2.1) and `scalability-requirements.md` (NFR14.1 to NFR14.5).
- Workflows W1 to W7: `construction/feedback-insights/functional-design/functional-spec.md`.
- Contract time limits: `inception/contract-design/contract-summary.md`, Cross-Cutting Rules; CN-FI11 in `construction/feedback-insights/nfr-requirements/security-requirements.md`.
- The tables, roles and functions: `security-design.md` in this folder.
- Answers Q1 and Q2 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Latency budget for a feedback call (NFR1.1)

The target is 300 ms at the 95th percentile, measured at the server. A call touches the session store and, for ratings and the Insurance Check, an in-process read of another unit. It never touches the record store, except for the Insurance Check increment.

| Step | Calls | Budget at the 95th percentile |
|---|---|---|
| Origin, cookie and session resolve | 1 session-store read (session-privacy) | 40 ms |
| Rate counter | 1 `incrementIfOpen` | 30 ms |
| Schema check | in memory | 5 ms |
| Finding check (`rateFinding`, `clearRating`) or case read (`addInsuranceInterest`) | 1 in-process read of findings-report or bill-analysis | 60 ms |
| The write | 1 guarded write; for the Insurance Check also 1 `increment_insurance_total()` on the record store | 60 ms (120 ms for the Insurance Check) |
| Response and logging | in memory | 15 ms |
| Total | at most 2 reads and 2 writes of the operation, plus the counter | 210 ms (270 ms for the Insurance Check) |

The rate counter is the one extra write beyond NFR1.1's "two reads and two writes", and it is counted in this budget (R-11). The margin covers network jitter. If the timing test shows the session resolve as the largest cost, the first step is to reuse session-privacy's resolve within the same request; no cache is added.

## 2. The store attempt at close (NFR3.3, NFR1.3)

| Phase | What happens | Limit |
|---|---|---|
| Reads | The two extracts and the session's ratings and plan answer, in parallel (W5 step 1) | 5 s each, together under the attempt limit |
| Build and check | Pure, in memory; record schema and the 64 KB limit | under 50 ms for 200 lines and 50 findings |
| Token | 1 `insertIfAbsentIfOpen` | 5 s |
| Record | 1 `store_record(...)` call on the writer pool: the record and its group rows in one statement | 4 s on the server, 5 s on the client |
| Answer | at the end, or at 10 s, whichever is first | 10 s |

The attempt runs at close, after the family has left the report, so it never slows a page (NFR1.3). One `store_record` call writes about 24 group rows for a typical record and at most 10,000 in theory (50 findings, 20 check IDs, 10 procedures). That is a single round trip, typically well under 100 ms, and well under the 4 s limit even at the theoretical maximum.

Once the attempt has answered, at its 10 s limit or earlier, it starts no further call, and an extract answer that arrives after that is discarded (NFR3.3). Fake-clock tests check both (reliability design, section 1).

## 3. The quality view (NFR1.2; Q2 A; R-02 to R-04)

`grouped_counts(now)` reads the `record_groups` rows (security design, section 2). It never unpacks the JSON record, never reads lines and needs no join.

- It reads the `record_groups_view` index in key order, keeping rows with `delete_by > now`. That is an index-only scan.
- It groups by hospital key, city key, procedure and check ID. Because of the grain, each count is a plain count: records are `record_first` rows, findings are rows, and ratings and reasons are rows with that rating or reason. There is no `count(distinct)` per group.
- Inside the same function it applies the threshold of 5, builds "Other" and decides whether the total is shown (BR7.3). The only distinct count is over the rows of the small groups, for "Other". The total is a count over the `records_delete_by` index.
- It returns only the shown groups, "Other" and the total, so the answer is at most one row per 5 records.

**Size at the 10-times case.** These are estimates, made with typical record sizes from NFR14.2 (about 10 KB a record):

| Case | Rows per record | Rows at 150,000 records |
|---|---|---|
| Typical: 10 findings, 1.2 check IDs each, 2 procedures | about 24 | about 3.6 million |
| Heavy mix for the timing test: 95% typical, 5% at the maximum shape (50 findings, 2 check IDs each, 10 procedures, 1,000 rows) | about 73 on average | about 11 million |

**Storage.** A `record_groups` row with its two index entries takes about 300 bytes. That adds about 1.1 GB at the typical case and about 3.3 GB in the heavy mix. With the records themselves, the store holds about 2.6 GB at typical sizes and at most about 13 GB when every record is at 64 KB in the heavy mix. That upper figure is above NFR14.2's "about 10 GB", which did not count the group rows. The NFR14.2 figure is corrected to about 13 GB at the approval gate, and the capacity alert uses the corrected figure (observability design).

**The timing test.** NFR1.2's timing test runs `grouped_counts` against a synthetic store of 150,000 records in the heavy mix, on the store plan Infrastructure Design picks. An index-only scan with plain counts over 11 million narrow rows is expected to take about 2 to 4 s on a plan with 2 virtual CPUs. That is an estimate, not a measurement.

**The pre-approved fallback.** If the timing test's 95th percentile is above 4 s, or the live view's is (alert in the observability design), the fallback is built without a new decision:

- a summary table `group_totals`, keyed by hospital key, city key, procedure and check ID, holding counts only: records, findings, per rating and per reason. It holds no record ID and no time;
- `store_record` adds to it and `delete_due_records` subtracts from it, in the same statement as the rows they write or delete, so it never disagrees with `record_groups`;
- `grouped_counts` reads `group_totals`, and subtracts the rows of records that are already due but not yet deleted. Those are a few, found through `records_delete_by` and the primary key. "Other" is still counted from the detail rows of the small groups only;
- it needs no extra plan size, and adds about 50 ms to a store attempt.

**The stop.** The reader role's server-side `statement_timeout` is 15 s, with the client's 15 s limit as a backstop (R-09). There is no retry (CN-FI11). At the stop the view answers `INTERNAL` with no partial counts.

## 4. The deletion job (NFR2.1, NFR14.3)

- Each call to `delete_due_records(now, 500)` deletes up to 500 due records, found through `records_delete_by`. The `ON DELETE CASCADE` deletes their group rows through the leading `record_id` column of `record_groups_pkey`, so each record's rows are one index range (R-01). A full batch of typical records is about 12,000 group rows, and about 36,500 in the heavy mix.
- A test deletes a 500-record batch in the heavy mix from a store of 150,000 records within 4 s.
- The job repeats the call until it deletes fewer than 500.
- Each call is one statement under the deletion role's 4 s limit. At 2,000 due records that is 4 calls, expected well under 10 s in all.
- In normal running, about 2 records fall due a minute at the 10-times case, so a run is one short call.
- After each run, the job calls `count_due_records(now, 5 minutes)`, `count_due_records(now, 1 hour)`, `record_store_size()` and `record_store_upkeep()` for the metrics. All are index or catalogue reads.

## 5. Connection pools (applied directly)

Pool sizes follow the sizing rule: calls a second × time per call × 1.5. Record-store calls are rare: one store attempt per consenting close and one increment per eligible click, a few a minute at the 10-times case.

| Process | Pool | Size | Reason |
|---|---|---|---|
| Web app | writer | at most 5 | store attempts at close and Insurance Check increments, with room for bursts |
| Web app | reader | at most 2 | the quality view is used by a few staff |
| Worker | writer | at most 2 | `endSession` resumed by `idleSweep` (CN-4) |
| Worker | deletion | at most 2 | one deletion run at a time, plus the metric calls |

These sizes assume long-lived processes. If the chosen host runs short-lived instances, such as a serverless host, each instance holds its own pools and the number of instances is not bounded (R-12). Then:

- each instance's pool is 1 per role it holds;
- a connection pooler in transaction mode sits in front of the record store, which most PostgreSQL-compatible products offer. The roles' settings still apply, because the pooler connects as each role;
- the server's connection limit per role (security design, section 2) caps the total. The capacity alert on connections in use (observability design) raises a ticket at 70% of the store's limit.

Infrastructure Design states which case applies once the host is chosen.

Getting a connection waits at most 1 s, inside the 5 s call limit. Idle connections close after 10 minutes, and connections are replaced after 30 minutes. A connection whose query hit the client time limit is destroyed, not returned to the pool (TS-2).

## 6. Payload and resource limits

| Resource | Limit |
|---|---|
| Feedback request body | 1 KB |
| One stored record | 200 lines, 50 findings, 64 KB as stored |
| One deletion batch | 500 records |
| Quality-view response | one group per hospital, city, procedure and check ID combination with at least 5 records, plus "Other" and the total: at most one row per 5 records |

## Assumptions & Open Questions

- The budgets assume the stores are in the same region as the app and the worker. Infrastructure Design checks this against the chosen host. [assumption]
- The typical record shape (10 findings, 1.2 check IDs, 2 procedures) and the 5% share at the maximum shape are estimates. The pilot's store-size and row-count metrics replace them with measured values. [assumption]
- The session resolve time belongs to session-privacy, which is not built yet. Its budget here (40 ms) is a starting value. [assumption]
