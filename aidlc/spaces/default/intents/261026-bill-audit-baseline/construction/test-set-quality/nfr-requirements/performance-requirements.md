# Performance Requirements — test-set-quality (U10)

These are the speed targets for the staff operations of the test set (reads, page viewing and upload, labelling, the dashboard and coverage report, importing a run, promotion and export), for the beta hand-over and for the hourly jobs. Each target names a metric, a percentile, a load and a way to measure it. All times are measured at the server, from request received to response sent, unless stated otherwise. The load is the sizing of `scalability-requirements.md`.

The unit is an internal tool used by at most 10 staff. Only one operation is on a family's path: the beta hand-over, and only during the closed beta. What happens when a call is slow or fails is in `reliability-requirements.md`.

## Sources

- Inception requirements NFR1, NFR2, NFR14: `inception/requirements-analysis/requirements.md`.
- The workflows W1 to W12 and the rules BR1 to BR11: `construction/test-set-quality/functional-design/functional-spec.md` and `rules.md`.
- Contract time limits: `inception/contract-design/contract-summary.md`.
  - any store call 5 s with up to 3 retries
  - the beta hand-over 30 s with up to 3 retries (C6, C14)
  - the ratings view 15 s (CN-34)
  - 4 MiB chunks (D-CD16)
- The `setCheckLive` wait of 30 s: `rules.md` BR8.7.
- The base stack: `aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`.
- Answers Q3 and Q4, the sizing and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR1.1 | **Reads.** List and detail reads (bills, consents, labelling data without page bytes, labels, differences, runs, a promotion record) answer within 1 s at the 95th percentile at 2,000 bills. The coverage report answers within 2 s at the 95th percentile at 2,000 bills; it is counted in the database on each request (BR9.6). | Timing test against a synthetic store of 2,000 bills (20 requests per operation); the server's timing metric gives the percentiles. | NFR1; decision applied directly |
| NFR1.2 | **Pages.** Opening one page sends its first byte within 1 s and a 5 MB page in full within 2 s, both at the 95th percentile. Each 4 MiB upload chunk is accepted within 2 s at the 95th percentile. Completing a page of up to 25,000,000 bytes, including the content check of security NFR7.7 and the fingerprint, takes at most 5 s at the 95th percentile. | Timing tests with synthetic PDF and PNG pages of 1 MB, 5 MB and 25 MB. | NFR1; Q3 A |
| NFR1.3 | **Dashboard.** It answers within 5 s at the 95th percentile with 50 runs held and up to 10 shown. Its own part, the runs and flags, takes at most 1 s. The ratings come from `groupedRatings`, which has a 15 s limit (CN-34). When that limit is reached, the dashboard answers with "ratings unavailable" and no partial counts (BR9.5). The runs are read while the ratings are awaited, not after. At the 99th percentile the dashboard answers within 16 s. Its worst case is the longer of the ratings limit and the run reads with their store retries (5 s per call, up to 3 retries). A store failure after its retries answers `STORE_UNAVAILABLE`. | Timing test; a test with a slowed `groupedRatings` answers at 15 s with ratings unavailable; a test with a slowed store answers `STORE_UNAVAILABLE` after the retries. | NFR1; BR9.5; CN-34 |
| NFR1.4 | **Import and promotion.** Importing a result file of up to 4 MiB (up to 2,000 bills) takes at most 10 s at the 95th percentile, including the strict schema, the bill checks and the fingerprint. A promotion answers within 5 s at the 95th percentile and 35 s at the 99th when the store and rules-access answer normally. Its worst case is the sum of the limits of its calls with their retries. Those calls are `authorize`, the two `promotionBasis` reads, the pending write, the status write (each under its contract limit, with store calls at 5 s and up to 3 retries) and `setCheckLive` (30 s, no retry). If a call fails after its retries, the promotion answers that call's error. Before the pending write, nothing is stored. After it, the pending record is settled by reliability NFR3.5. | Timing test of an import with 2,000 bills; fake-clock tests of a promotion whose `setCheckLive` times out and of one whose store is slow on the status write (record left pending, then settled). | NFR1; BR7; BR8.7 |
| NFR1.5 | **Export.** The build runs in the worker under the export role (security NFR7.2 matrix), never inside a request. The request answers the export ID at once, and the client polls its state. An archive of up to 2 GiB is ready within 15 minutes. Each 4 MiB part answers within 2 s at the 95th percentile. | Timing test with a synthetic 2 GiB selection; part timing over a full download. | NFR1; Q4 A |
| NFR1.6 | **Writes.** Registering a bill, submitting labels of up to 4 MiB, reconciling, the identifier check and recording a withdrawal's transaction each answer within 2 s at the 95th percentile. A withdrawal deletes the files of a 60-page bill in the same request within 30 s at the 95th percentile. Any file left over is handled by reliability NFR3.6. | Timing tests at 2,000 bills; a 60-page synthetic bill withdrawn. | NFR1; BR4; BR5; BR6 |
| NFR2.1 | **Beta hand-over.** `acceptBetaOriginal` answers within 10 s at the 95th percentile for a 25,000,000-byte file, and never later than the contract's 30 s limit (C6, C14). It runs after document-intake has read the bill, so it adds nothing to the time of the family's first insight or full report. Document-intake owns where it runs. | Timing test with a 25 MB synthetic file; a fake-clock test shows document-intake's 30 s limit. | NFR2; C6 |
| NFR2.2 | **Hourly jobs.** `test-set-quarantine-sweep`, `test-set-withdrawal-retry` and `test-set-promotion-settle` each finish within 10 minutes at the planned load: 50 expired originals, 50 open withdrawals, 20 pending promotions, 20 expired archives or uploads. They run in the worker through `ScheduledJob` and never delay the family jobs there by more than one 60 s tick. | Timing test of each job at that load; a worker test runs them with the idle sweep and finds the sweep still on time. | NFR2; D-CD9; BR11.6 |

## Resource limits (starting values)

| Resource | Limit | Reason |
|---|---|---|
| Page file | 25,000,000 bytes, one page | Q3 A; same as FR4.4 |
| Pages per bill | 60 | Q3 A; same as FR4.4 |
| Upload chunk; export part | 4 MiB | D-CD16; the working-assumption host's 4.5 MB body limit |
| Request body (default; chunk, labels, result file) | 64 KiB; 4 MiB | security NFR7.5 |
| One export archive | 2 GiB (any one bill fits) | security NFR7.11 |
| Store call | 5 s, up to 3 retries (contracts) | Cross-Cutting Rules |
| `setCheckLive` | 30 s, no retry (the settle step instead) | BR8.7; BR8.12 |
| `groupedRatings` | 15 s | CN-34 |
| Calls per staff session | 120 a minute | CN-15 |

## Assumptions & Open Questions

- The time targets assume the database and the file area are in the same region as the app and the worker. If hosting puts them far apart, NFR Design checks NFR1.1 to NFR1.6 again. [assumption]
- A 60-page bill of 25 MB pages takes 360 chunk calls, about 3 minutes at the 120-a-minute limit. Typical redacted pages of about 1 MB need one chunk each. The limit is not raised for uploads. [assumption]
