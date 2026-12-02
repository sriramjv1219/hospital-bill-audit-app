# Reliability Requirements — rules-access (U9)

Two paths matter. The processing path (every run reads a pinned snapshot) must keep working, and its results must be the same every time for the same label. The internal tools (rules, accounts, log) can be a little less available, because they serve a handful of staff and a short outage delays staff work without stopping a family's check.

## Sources

- Inception requirements NFR3 (99.5% availability), NFR5, NFR6, NFR15: `inception/requirements-analysis/requirements.md`.
- The workflows and rules: `construction/rules-access/functional-design/functional-spec.md` (W1 to W3, section 14) and `rules.md` (BR2.5, BR3.5, BR5, BR11.2, BR12.2).
- Time limits and retries: `inception/contract-design/contract-summary.md` (store call 5 s, 3 tries at 100, 200 and 400 ms).
- Answers Q4, Q5 and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR3.1 | The processing path (pin, rebuild, grievance timelines) meets 99.5% availability each calendar month. A pin reads the latest version number from the store (NFR1.1). If that read fails because the store cannot be reached, the worker uses the last snapshot it built, if that was built under 1 hour ago, returns that snapshot's own label (an earlier version and day), and the run records `rulesFallback: true`; after 1 hour, or for a worker that has built none, the pin fails with `STORE_UNAVAILABLE` and the job retries. During a fallback, an approval or a price that started today is missing for up to 1 hour; this relaxes BR5.8 for that case and is flagged below. The worker is a long-lived process (D-UG3), and pins are made only there, so the cache survives between runs. | Failure test with the store stopped: a worker with a cached snapshot pins and flags the run, a fresh worker fails, a snapshot older than 1 hour fails; a test that restarts the worker mid-outage. | NFR3; Q4 A; R-01, R-04 |
| NFR3.2 | The internal tools, sign-in and the access log are available 99% each calendar month, measured by a probe of the sign-in start route and one read route. They are not on the families' path. | Monthly probe report once deployed. | NFR3; decision applied directly |
| NFR3.3 | The library store loses at most 24 hours of data after a failure (RPO 24 hours) and is back within 4 hours (RTO 4 hours). Daily backups are kept 30 days; the launch import files and an exported snapshot are also kept in the founder's own storage. Because a restore can lose up to a day of library versions: each library version records a chain hash (the SHA-256 of the previous version's hash and of its change), runs and consented records record that hash with their label, and the restore procedure moves the next version number forward by 1,000 so a lost number never means two things; it then checks every label recorded on live runs and on consented records against the restored library and lists any that cannot be rebuilt. Access-log entries lost in a restore are re-created from the second copy in the logging service (NFR7.8). | Restore test before launch, then quarterly: restore into a clean store, compare the library and a rebuilt snapshot byte for byte, run the label check and the log re-creation, and confirm the next version number. | NFR3; Q5 A; R-05 |
| NFR3.4 | Applying a change is all or nothing: the new revisions, the library version and the change's status are stored in one transaction. A crash or timeout leaves either the old library or the new one, never part of a change, and version numbers have no gaps and no repeats, even with two approvals at once. | Fault-injection test that fails the last write of a change set; concurrent-approval test; version-sequence check. | BR2.5; BR3.5; BR3.6 |
| NFR3.5 | Each failure has a stated behaviour: library store down (pin falls back as NFR3.1, writes return `STORE_UNAVAILABLE`); log store down (every logged action is refused, nothing is queued, BR11.2); identity provider down (no sign-in and no bypass; running reports are unaffected); cache full (rebuild); a damaged snapshot file (refused, BR5.9). | One failure test per row. | NFR3; BR11.2; BR12.2 |
| NFR3.6 | A stale or invalid change never partly applies: if any item changed since it was written, or any edit fails the checks again at approval, the change becomes stale and nothing is applied. | Tests of BR3.2 for both causes. | BR3.2 |
| NFR5.1 | Every run, check run, finding and report records the snapshot's label and its per-list reference versions, so each finding names the rule version it used. rules-access returns both with every snapshot and rebuilds the same content from the label. | Test that reads the recorded label from a run and rebuilds the snapshot from it. | NFR5; BR5.4; BR5.6 |
| NFR6.1 | The same label always rebuilds a snapshot with the same content, byte for byte, whatever releases or approvals have happened since: it reads only stored rows, no clock and no live declarations, and serialises with sorted keys and arrays in key order. | Pin, publish more versions, change the check declarations, rebuild from the label and compare bytes; property test over generated libraries and days. | NFR6; BR5.3; BR5.9; BR1.6 |

## Graceful degradation (what each dependency's failure does)

| Dependency | If it fails | What families see | What staff see |
|---|---|---|---|
| Library store | Cached snapshots serve runs for up to 1 hour | Nothing, unless the outage passes 1 hour: then new runs retry | Library tools return `STORE_UNAVAILABLE` |
| Access-log store | Logged actions are refused | Nothing | Sign-in, test-set reads, account changes and exports refused |
| Identity provider | No new sign-ins | Nothing | Cannot sign in; no bypass |
| Process restart | The cache is empty; the first pin of each label rebuilds | A pin takes up to 3 s once | Nothing |

## Assumptions & Open Questions

- NFR3.1 relaxes BR5.8 for up to 1 hour during a store outage, adds a `rulesFallback` field to the run record (a contract change to list at the approval step), and means a fallback run carries an earlier label. The approver should confirm this trade-off. [assumption]
- NFR3.3 adds a chain hash to the library version and to runs and consented records, and a deliberate gap of 1,000 in version numbers after a restore, which is an exception to BR5.1's 'no gaps'. Both are changes for the approver to confirm. [assumption]
- Whether the library store and the access-log store are one database or two is decided in Infrastructure Design; the requirements hold either way, but a shared store means a store outage also stops logged actions. [assumption]
- The 99.5% for the processing path is measured with the rest of the processing path (NFR3); this unit's share is the pin and rebuild only.
