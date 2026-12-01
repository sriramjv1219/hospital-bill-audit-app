## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-11-22T14:58:00Z
**Iteration:** 2

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | contracts/server/store/tempFileStore.ts > `ensureFolder`, `createFolder`, `settleCreation` | The creation promise is registered in `creating` before the first await, a known folder short-circuits, and `folders.set` runs before `creating.delete`, so there is no window for a second folder. A failed creation is forgotten. `deleteFile` and `deleteSession` wait for a creation in flight. Four concurrency tests and the failed-creation test cover the cases and would fail against the old code. | None. | Resolved |
| R-02 | Major | contracts/standins/documentIntake.ts > `releaseOriginal`, `release`, `appendChunk`, `completeFile` | `releasing` is set synchronously inside the guard, so later chunks are refused. `release` waits on `appendInFlight`, and `appendChunk` drops its bytes and refuses when a release began during the write. `completeFile` builds no page after a read that overlaps a release. The page build has no await after the `removed()` check. No deadlock: `LateWriteGuard` counts writes and is not a mutex, and the wait is bounded by the store retry policy. The six stand-in tests and the route-level DELETE-versus-PATCH test would fail without the fix. | None. | Resolved |
| R-03 | Minor | contracts/standins/caseProcessing.ts > `readStep` | Unchanged. The read step releases only `COMPLETE` files, and a failure of `pagesToProcess` skips release. This is now disclosed as open issue 6 and the code is unchanged. | Release every file of the session after the read step, or carry the work into the real document-intake unit (as open issue 6 says). | Unresolved |
| R-04 | Minor | contracts/server/store/tempFileStore.ts, runtimeConfig.ts | Unchanged. No start-up sweep of orphaned `hbc-*` folders, and the idle sweep is not scheduled. The summary now lists this as open issue 7, so the disclosure part of the finding is closed. | Add a start-up sweep and schedule the idle sweep, or carry both into the real document-intake unit. | Unresolved |
| R-05 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/contracts/code-generation/traceability.json > BR1.6, BR1.7, BR3.5, BR4.2, BR5.4, BR7.2, BR10.5, NFR13.1, NFR20.1 | Unchanged. Nine targets are source or config files and not the test that proves the rule. | Point each to its proving test, or mark it as covered by a named check. | Unresolved |
| R-06 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/contracts/code-generation/code-summary.md > Deviations 3 and 4 | Unchanged. Gitleaks and the code scan did not run locally, so the security checks are unverified until the first CI run. | Confirm both pass in the first CI run before the Bolt merges. | Unresolved |
| R-07 | Minor | contracts/standins/documentIntake.ts > `completeFile` checksum-mismatch branch | The summary says a removed file's state is never changed. This branch awaits `deleteFile` and then sets `received = 0` and `state = "RECEIVING"` with no `removed()` re-check. If a release starts during that await and its own delete finishes first, the file goes from `ORIGINAL_DELETED` back to `RECEIVING` and a later chunk at offset 0 is accepted. The window is narrow (a wrong checksum and a removal at the same moment), and the next completion or the session end deletes the bytes. No test covers it. | Re-check `removed()` after the delete in the mismatch branch and leave the state alone if the file is being removed. Add a test with the delete held, or note it under open issue 8. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| npm run typecheck | PASS | Clean. |
| npm run lint | PASS | Clean. |
| npm run format:check | PASS | All files match Prettier style. |
| npx jest tests/unit/contracts --coverage | PASS: 39 suites, 644 tests; lines 97.82%, branches 93.18% | Matches the summary. tempFileStore.ts 95.18% lines and documentIntake.ts 98.84% lines, both above the 80% floor. |

### Summary

The two fixes close R-01 and R-02: the folder creation is single-flight, and a removal now waits for a chunk write and refuses later chunks. The tests exercise the race points and would fail against the old code. One new minor gap remains (R-07, the checksum-mismatch branch can revive a removed file), and R-03 to R-06 stay open as the founder chose. There are no Critical findings and no Major findings, so the verdict is READY.
