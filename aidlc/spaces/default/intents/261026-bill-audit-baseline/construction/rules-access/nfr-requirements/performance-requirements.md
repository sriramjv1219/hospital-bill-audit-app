# Performance Requirements — rules-access (U9)

These are the speed targets for what rules-access does on the processing path (pinning and rebuilding a snapshot) and for the internal tools it serves. Each target names a metric, a percentile, a load and a way to measure it.

## Sources

- Inception requirements NFR1, NFR2, NFR14: `inception/requirements-analysis/requirements.md`.
- The workflows and library sizes: `construction/rules-access/functional-design/functional-spec.md` (W1 to W7) and `rules.md` (BR5, BR6).
- Contract time limits (store call 5 s with 3 retries; job step 60 s; whole job 15 minutes): `inception/contract-design/contract-summary.md`.
- Answers Q4 and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR1.1 | Pinning a snapshot (`pinSnapshot`, `snapshotAt`) takes at most 50 ms at the 95th percentile when the label is already cached in the worker process, including the one small read of the latest library version number from the store (at most 20 ms); a pin by an existing label (`snapshotAt`) needs no store read. Building the snapshot from the store takes at most 3 s at the 95th percentile at launch size (20,000 catalogue entries, 5,000 reference items) and at most 10 s at the hard limit of 100,000 catalogue entries. Pins are made only in the worker (case-processing's long-lived process), never in a family request. | Timing test with a synthetic library of each size, cached and uncached; 100 pins each. | NFR1; Q4 A |
| NFR1.2 | Approving a change set of up to 50,000 edits, including the re-checks of BR3.2 and the snapshot check of BR5.11, takes at most 60 s at the 95th percentile, and a change of up to 100 edits at most 3 s. Reading and validating an import file of 50,000 items (BR6.2) takes at most 60 s through the builder's command (a file of that size does not fit through the screen). A change is applied in one transaction, so a timeout leaves nothing applied. | Timing test with a synthetic 50,000-item file and a 100-edit change; failure test that stops the approval mid-way. | NFR1; BR2.5; BR6.5 |
| NFR1.3 | The internal tools answer list and read routes (checks, items, changes, overdue items, access log) within 500 ms at the 95th percentile and write routes within 2 s, for 5 staff sessions at 120 requests a minute each, over a library of launch size. Pages of results are at most 200 rows. | Load test of the C2 routes against the test environment with a synthetic library. | NFR1; Q4 (sizing) |
| NFR2.1 | A pin is at most 0.5% of the 15-minute full-report target: 3 s at the 95th percentile at launch size, once per run. A fallback pin (reliability NFR3.1) adds no store call. | Timing test of a whole job with case-processing at launch size; the pin's share of job time is reported. | NFR2; D-CD15 |

## Resource limits (starting values)

| Resource | Limit | Reason |
|---|---|---|
| Cached snapshots per process | 8 labels and at most 256 MB together; the oldest label is dropped first | A 100,000-entry snapshot may take about 100 MB (NFR14.2) |
| Fallback age | 1 hour at most | The cache keeps runs going during a short store outage (reliability NFR3.1) |
| One change set | 50,000 edits | BR6.5 |
| One import file | 50,000 items; 4,000,000 bytes through the screen, 100,000,000 bytes through the builder's command | BR6.5; NFR7.7 |

## Assumptions & Open Questions

- The time targets use a store in the same region as the app. If hosting puts them far apart, NFR Design re-checks NFR1.1 and NFR1.3. [assumption]
- The 100 MB per 100,000 entries figure is an estimate from about 1 KB per entry; the timing test of NFR1.1 measures the real size. [assumption]
