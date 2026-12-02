# Reliability Design — rules-access (U9)

This turns the unit's reliability requirements (`construction/rules-access/nfr-requirements/reliability-requirements.md`, NFR3.1 to NFR3.6, NFR5.1, NFR6.1) into patterns.

## Sources

- Requirements: `reliability-requirements.md` and `security-requirements.md` in `construction/rules-access/nfr-requirements/`.
- Unit design: `construction/rules-access/functional-design/` (BR2.5, BR3.2, BR3.5, BR5, BR11.2, BR12.2) and the contract time limits in `inception/contract-design/contract-summary.md`.
- Answers Q2, Q3 and the decisions applied directly: `nfr-design-questions.md` in this folder.

## 1. Store calls and the fallback pin (NFR3.1, NFR3.5)

Every store call uses the contract limits: 5 seconds, up to 3 retries at 100, 200 and 400 ms, then `STORE_UNAVAILABLE`. There is no circuit breaker for the store: with one dependency and a few callers, the retries are bounded and a breaker would only add a state to test.

```
pinSnapshot():
  try  n = store.latestVersionNumber()
  except STORE_UNAVAILABLE:
      last = lastPinned                                # the label pinSnapshot itself last returned
      if last and now - last.readAt < 1 hour and cache.has(last.label):
          return { snapshot: cache.get(last.label), usedFallback: true }
      raise STORE_UNAVAILABLE                          # the job retries
  ... (cache hit or build as in the performance design)
```

- The fallback uses only the label that `pinSnapshot` itself last returned (`lastPinned`), never a label built for a re-run of an old report with `snapshotAt`, and only if the store was last read successfully under 1 hour ago. `pinSnapshot` returns `{ snapshot, usedFallback }`; case-processing records `rulesFallback` and the label on the run, so the run is reproducible and the use is visible (NFR5.1). The changed return shape is a contract change (C13) for the approver to confirm. During the fallback an approval made in the last hour is missing; this is the flagged relaxation of BR5.8.
- A worker that has built nothing, or only older than 1 hour, fails the pin and the job retries (Q2 A: no snapshot is kept on disk, so a restart during an outage waits for the store).
- Pins happen only in the long-lived worker (D-UG3), so the cache survives between runs.

## 2. Applying a change safely (NFR3.4, NFR3.6)

- One transaction under the library-wide lock (30-second wait, then `LIBRARY_BUSY`; 90-second transaction limit; no statement retries inside it; web approvals up to 2,000 edits, larger ones by the builder's command) covers: the stale and validity re-checks (BR3.2), the snapshot check on a copy (BR5.11), the new revisions, the library version (number = highest plus 1) and the change's status. Any failure rolls back everything; there is no partial state to recover.
- Version numbers are issued from the locked sequence, so two approvals never share a number and none is skipped (a restore is the one documented exception, section 4).
- The chain hash of a version is the SHA-256 of the previous version's hash and the change's content, written in the same transaction; runs and consented records store it with their label.

## 3. Failure behaviour by dependency (NFR3.5)

| Dependency | Detected by | Behaviour | Recovery |
|---|---|---|---|
| Library store | Failed call after retries | Pins fall back for up to 1 hour; writes return `STORE_UNAVAILABLE`; alert after 2 minutes | Store returns; next pin reads the latest version |
| Access-log store | Failed log write | Logged actions refused; refused sign-ins still refused | Store returns; nothing queued |
| Identity provider | Sign-in call fails or times out (10 s, no retry) | No sign-in, no bypass in the web | Provider returns; the builder's pause command covers the one urgent case (Q3 A) |
| Worker process | Restart | Cache empty; warm-up builds the latest label at start | Automatic |
| Logging service | The relay cannot deliver | The action goes ahead; the outbox rows wait and are retried; an alert fires if the oldest unsent row is over 15 minutes old | Relay catches up from the outbox; nothing is lost |

## 4. Backup and restore (NFR3.3)

- Daily backup of the store kept 30 days, using the chosen store's own backup feature (TS-11); the launch import files and an exported snapshot are also kept in the founder's own storage.
- **Restore procedure:** restore the latest backup into a clean store; set the next library version number to the highest restored number plus 1,000 (so a lost number never means two things); check every label recorded on live runs and on consented records against the restored library, using the chain hash; list any label that cannot be rebuilt; re-create access-log entries since the backup from the logging service's copy; run the restore test's byte comparison of a rebuilt snapshot.
- A restore test runs before launch and then every quarter, as a written checklist the builder follows; its result is kept with the quarter's records.

## 5. The builder's commands (Q3 A)

The first-account command, its recovery mode, the large import, the large approval, the deployment sync and the pause command run on the builder's machine under the set-up role with the same code as the web routes. The pause command: names a check and a state (shadow or off), refuses live, runs as a named ops account through the normal propose-and-approve path as a self-approval with a typed reason, and writes a log entry with the account's staff ID. If the log store is down it refuses, like every logged action.

## 6. Reproducibility and byte-for-byte rebuilds (NFR6.1)

Snapshot building reads stored rows only, uses no clock beyond the label's day and no live declarations, and serialises with sorted keys and arrays in key order. A property test generates libraries, revisions and days, builds twice, and compares bytes; another test rebuilds an old label after changing the declarations and after later approvals.

## Assumptions & Open Questions

- The `LIBRARY_BUSY` answer, the changed `pinSnapshot` return shape and the 2,000-edit web limit are new contract and design points to list at the approval step. [assumption]
- The pause command and the fallback relaxation of BR5.8 are changes for the approver to confirm (listed in the NFR requirements assumptions and in `nfr-design-questions.md`). [assumption]
- No circuit breaker is used for the store; if hosting makes store calls slow rather than failing, NFR Design for the next iteration may add one. [assumption]

## 7. Test plan (NFR20.1)

Tests accompany every pattern above, with synthetic data only: the fallback cases of section 1 (a fresh worker, a stale snapshot, a re-run label that must not be used); the all-or-nothing approval and the lock wait of section 2, including two approvals at once; each row of the failure table in section 3 (store, log store, provider, worker restart, relay); the restore checklist of section 4 on a clean store; each builder command including the refusal of `live` by the pause command; the byte-for-byte rebuild and the property test of section 6; and the timing tests named in the performance design. Coverage is at least 80% of lines (NFR20.1), and each rule group of BR1 to BR13 has a happy-path test and at least two edge or error cases.

