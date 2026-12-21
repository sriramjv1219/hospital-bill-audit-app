# Reliability Design — document-intake (U3)

This file says how document-intake keeps a good file safe and a deleted file deleted, through retries, crashes, parallel calls and store failures (`nfr-requirements/reliability-requirements.md`, NFR3.1 to NFR16.1). It also covers the unit's share of correct results: pages that keep reading quality, trace to their source and come out the same every time.

## Sources

- Requirements: `construction/document-intake/nfr-requirements/reliability-requirements.md`, `security-requirements.md` (NFR8.2 to NFR8.5) and `scalability-requirements.md` (NFR14.6, NFR14.8).
- The open points R-03, R-15, R-17 and R-18: `nfr-requirements/reviews/review-02.md`.
- Workflows W3, W4, W7, W10, W15 and W16, and the state machines: `construction/document-intake/functional-design/functional-spec.md`. Rules BR3.10, BR3.11, BR4, BR7.4 and BR9: `rules.md`.
- The contract's time-limit and retry table, CN-6 and contracts BR5.9 (late-write guard), CN-DI1 and CN-DI4: `inception/contract-design/contract-summary.md`.
- The contracts job runner: `contracts/server/jobs/scheduledJobs.ts`. The renderer pool: `units/test-set-quality/render/pool.ts`.
- Answers Q1, Q2 and Q2a: `nfr-design-questions.md` in this folder.

## 1. Availability and how it is measured (NFR3.1, R-17)

**The good-call ratio.** Every call ends with one outcome label: `ok`, a refusal code, `busy`, `unavailable` or `internal`.
- `busy` is a `STORE_UNAVAILABLE` given by design: no renderer permit within 10 s, a bounded wait that ran out, or a session lock not taken within 5 s. A `busy` completion changes nothing in the store (section 3).
- `unavailable` is a `STORE_UNAVAILABLE` because a store or the renderer could not be reached.
- The good-call ratio counts `busy`, `unavailable` and `internal` as failed. Designed busy answers still count, so the 99.5% target is not loosened (R-17).
- The capacity of scalability-design section 2 keeps `busy` near zero under the arrival model.

**The probe.** An external probe runs every 5 minutes, from outside the hosting provider, through the public routes:
1. Create a session and pass the gates with a fixed synthetic consent.
2. Set the bill stage.
3. Announce, send in one chunk and complete a one-page synthetic PDF of about 2 KB.
4. List the files.
5. Discard the session.

It never holds a real bill. Its runner (the alerting service's synthetic check, or a scheduled job of the code host) is chosen with hosting.

**When a dependency is down.** When the record store, the object store or the renderer is down, the call answers `STORE_UNAVAILABLE` (HTTP 503) within its limit, and family-ui retries as in the contract's retry table.

## 2. Time limits and retries on store calls

As in the contract's table:
- Every store and object-store call has a 5 s limit.
- Reads, chunk object writes (same key on retry) and deletions retry up to 3 times, at 100, 200 and 400 ms with jitter.
- Transactions that change state (completion's commit, the stuck-cut reset, deletion's record delete) do not retry inside the call. They fail whole with `STORE_UNAVAILABLE`, and the caller retries the operation. That is safe because every operation answers by state (NFR3.3, section 5).
- The renderer call has its own limit (30 s, one retry on the same permit, section 3).
- Session deletion, as session-privacy calls it, has 10 s per attempt and up to 5 retries, with backoff doubling from 1 s (contract table).
- `acceptBetaOriginal` has 30 s and 3 retries (contract table), and is cancelled by session end.

## 3. Completion, split attempts and stuck cuts (NFR3.4, NFR3.6, R-03)

**The split-attempt number.** `UploadedFile.splitAttempt` starts at 0.
- It is raised only when a cut really starts: after a renderer permit is held, in the same transaction that sets `splitting` and `splitStartedAt` (W4 step 4, W5 step 2).
- The renderer's one retry after a breach belongs to the same attempt. It runs in a fresh renderer on the same permit, so it waits in no queue and keeps the number.
- Part keys carry the number (`a<attempt>/p<n>`, security-design section 1).
- A file may have at most 5 attempts. A sixth needed cut refuses the file as `FILE_DAMAGED` and deletes its bytes, so the key space stays bounded (security-design section 12).

**Completion, in order.** Nothing is changed in the store until a renderer permit is held, so a busy service leaves the file as it was (R-01).
1. **Check.** Under the lock: read the state and check `receivedBytes`. No change is written.
2. **Join and hash.** Stream the chunks into the `o` key, hashing as the bytes pass, outside the lock. Two retries joining at once write the same bytes to the same key, which is harmless. A checksum mismatch is handled as in W4 step 2, under the lock.
3. **Permit.** Wait for a renderer permit for at most 10 s (scalability-design section 2). If none comes, answer `STORE_UNAVAILABLE` (outcome `busy`). The file is still `receiving`, with nothing changed, so family-ui's retry starts again from step 1.
4. **Start.** Under the lock: check that the file is still `receiving` (or `locked` for `unlockPdf`) and that `deletionStartedAt` is not set. If so, set `splitting`, set `splitAttempt = n` and `splitStartedAt`, and commit. If another call has already started a cut, give the permit back and take the bounded-wait path (section 5).
5. **Cut.** Cut on the held permit, with at most one retry on the same permit, outside the lock.
6. **Parts.** Write the parts under `a<n>/`.
7. **Commit.** Under the lock, in one transaction:
   - check that the file is still `splitting` with `splitAttempt = n`, and that `deletionStartedAt` is not set;
   - if so, write the Page records, `pageCount`, the suggested type and a replacement's link, and set `complete`;
   - otherwise write nothing.

   Give the permit back.
8. **Committed:** answer success, then delete the original and the chunks (not in a beta session).
9. **Not committed after the cut started.** This covers a lost commit, an unreachable renderer, and an object-store error in step 6. In one statement, only if the file is still `splitting` with `splitAttempt = n`, set it back to its state before the cut: `receiving`, or `locked` for `unlockPdf`. Then delete the keys under `a<n>/`, give the permit back, and answer `STORE_UNAVAILABLE`. family-ui's retry then starts cleanly. If the file has moved on (the sweep reset it, or it is being deleted), only the keys under `a<n>/` are deleted.
10. **A renderer answer** of `damaged`, `wrong-password`, `encrypted` or `too-many-pages` follows W4 and W5 as before. Those are outcomes, not failures.

Only a process that dies after step 4 leaves a file `splitting`. The sweep resets it: 2 minutes after `splitStartedAt`, at the next run, so within about 7 minutes at most. A family retry in that time gets the bounded-wait `busy` answer (section 5), and family-ui keeps retrying on its schedule.

**The stuck-cut reset in the clean-up job.**
- A file is stuck when it is `splitting` and its `splitStartedAt` is more than 2 minutes old.
- The longest normal cut is 10 s of permit wait + a 30 s cut + a 30 s retry on the same permit + about 10 s of writes = about 80 s. The permit wait comes before `splitStartedAt` is set, so the real margin is larger than 40 s.
- The reset is one statement, which applies only when both conditions still hold (R-04): `UPDATE ... SET state = 'receiving', page_count = NULL ... WHERE file_id = $1 AND state = 'splitting' AND split_attempt = $m RETURNING`. In the same transaction, the file's Page records are deleted, only when the update returned a row.
- After the commit, the job deletes the keys under `a<m>/` only.

**Why exactly one side wins.**
- A slow cut that loses the race sees a different state or attempt in step 7, and deletes only its own `a<m>/` keys.
- A cut that commits `complete` just before the reset leaves the state as `complete`, so the reset's condition fails and it changes nothing.
- A new attempt started by a family retry after the reset uses `a<m+1>/`, which neither the old process nor the job touches.
- The original stays in the store until a commit, so the new attempt cuts it again.

**Tests.**
- A crash at each point of completion.
- A renderer delayed past 2 minutes while a sweep runs.
- The order of R-03: the sweep resets the file, a family `completeFile` starts attempt `m+1` and writes its parts, then the old process cleans up and the sweep deletes `a<m>/`. The new attempt's parts must still be there, and its commit must succeed.
- A cut that commits just before the sweep's reset: the file stays `complete` with its pages (R-04).
- A completion refused `busy` by a full permit queue is still `receiving`, and succeeds on its retry (R-01).
- An object-store fault during the join, and another during part writes: the call answers `STORE_UNAVAILABLE`, the file is back in `receiving` with no `a<n>/` keys left, and the retry succeeds (R-01).
- The stress test checks, as soon as the load drops and before any sweep runs, that no file is `splitting` (R-01).
- A file whose cut fails 5 times is refused `FILE_DAMAGED` with no key left.

## 4. The per-session lock (NFR3.5, NFR14.6)

- The lock is a row lock on the session's `document_checklist` row: `SELECT ... FOR UPDATE` inside a short transaction, with `lock_timeout = '5s'`.
- A lock not taken within 5 s answers `STORE_UNAVAILABLE` (outcome `busy`).
- It holds across any number of processes. A holder that dies releases it when its connection ends.
- No transaction that holds it waits for the renderer, an object write of more than one chunk, or another session.
- The checklist row exists before any file of the session (W1 creates it, and W2 needs the bill stage). A call on a session with no row has nothing to lock and answers by its normal rule.

## 5. Answers by state and bounded waits (NFR3.3, NFR3.11, R-15)

- `completeFile`, `unlockPdf`, `removeFile`, `releaseOriginal`, `confirmBetaReferenceCodesShown` and `deleteSessionData` read the current state first and answer by it (BR3.10). A retry after a lost answer returns the same answer.
- A call that finds the file `splitting`, including a `completeFile` whose permit arrives after another call has started the cut (section 3, step 4), reads its state again every 250 ms, for at most 5 s. If the cut has ended, it answers by the new state. Otherwise it answers `STORE_UNAVAILABLE` (outcome `busy`), and family-ui retries. Answers therefore arrive within 5.5 s, and no call waits past its own limit.

## 6. Chunks (NFR11.1, NFR3.3)

1. Lock, then check the state, `receivedBytes`, that no other chunk of the file is in progress, and `deletionStartedAt`. Set `chunkWriteStartedAt` and commit.
2. Write the chunk to `c/<index>`, outside the lock.
3. Lock, then check `deletionStartedAt` again. If it is clear, raise `receivedBytes` and `lastWriteAt`, clear `chunkWriteStartedAt`, and commit. If it is set, delete `c/<index>` and answer `SESSION_INVALID` (R-18).

- A crash between steps 2 and 3 leaves `receivedBytes` unchanged, so the chunk is sent again to the same key.
- A `chunkWriteStartedAt` older than 30 s counts as abandoned, and the next chunk may start.

## 7. One pending replacement per page (NFR3.7)

A partial unique index enforces it:

```sql
CREATE UNIQUE INDEX one_pending_replacement ON document_intake.uploaded_file (session_id, replaces_page_id)
WHERE replaces_page_id IS NOT NULL AND state IN ('announced','receiving','splitting','complete') AND replacement_applied = false;
```

A second announcement hits the index and answers `ALREADY_UPLOADED` with the pending file's `fileId`.

## 8. Release, deletion and the beta hand-over (NFR3.8, R-18)

- `releaseOriginal` deletes the file's bounded key space (security-design section 12). It answers `STORE_UNAVAILABLE`, without changing the state, until every delete succeeds.
- `deleteSessionData` follows security-design section 12:
  - mark;
  - cancel the hand-over;
  - wait at most 5 s for live writes, then go on;
  - delete every key;
  - only then delete the records, the checklist row last.

  It answers `STORE_UNAVAILABLE` while any key or record remains. Because the records that name the keys are deleted last, a retry always knows what is left (R-02). session-privacy retries as the contract table says: 10 s per attempt, up to 5 retries, backoff doubling from 1 s.
- A hand-over checks `deletionStartedAt` before each try and stops when it is set. Its call is cancelled through an abort signal when it runs in the same process. When it runs in another process, it finds the mark at its next try or finds the original gone, and raises `alert.beta-handover-failed`. Session end never waits for it.

## 9. The clean-up job (NFR3.9, NFR3.10, NFR14.7)

`document-intake-sweep` runs every 5 minutes on the worker through the contracts job runner, which prevents overlapping runs and reports failed and missed runs. One run does the following:
1. Lists the area's session prefixes, and the sessions with records, then takes the 200 oldest.
2. Asks `SessionLiveness.isLive` for each. On `ended` it runs the session deletion. On `unavailable`, or with no liveness wired, it leaves the session for the next run (CN-DI4).
3. Over the whole area, in set-based updates:
   - files whose bytes are older than 24 hours are deleted and refused `TIMED_OUT` (alert with the count);
   - stuck cuts are reset (section 3);
   - rate-count rows whose window ended more than 1 minute ago are deleted;
   - renderer tickets more than 15 s old are deleted. Permit rows need no clean-up: a lease that has ended is free (scalability-design section 2).
4. Deletes any key that has no file record, once its session is `ended` or the object is more than 24 hours old (by its stored time). Such a key is left only by a process that died between an object write and its commit.
5. Logs counts only.

The 2-day lifecycle rule on the area is the last backstop and never replaces the 24-hour cap.

## 10. Recovery of a lost store (NFR3.2)

- Nothing is backed up (Q3 A). If the record store or the area is lost, an empty schema is created from the migration scripts, or an empty area with the same settings. The recovery time is at most 2 hours.
- Sessions in progress add their files again.
- For other units, a vanished file is like a removed one: `pagesToProcess` stops listing it, and `pageImage`, `recordReadResults` and `releaseOriginal` answer `NOT_FOUND`. case-processing marks those pages `READ_FAILED` and carries on, and the next `billModelInputs` leaves the file out.
- The recovery drill in the test environment times this.

## 11. Pages that keep their quality, source and order (NFR4.1 to NFR6.1, NFR16.1)

- **Quality (NFR4.1 to NFR4.3).**
  - PDF parts keep the page's text and fonts unchanged.
  - Photos keep their pixel size, upright, re-encoded as JPEG at quality 92 (PNG stays PNG).
  - Owner-password-only PDFs are decrypted without asking (security-design sections 7 and 8).
- **Source (NFR5.1).** Every page has a stable `pageId`, its `documentId`, its file and its position. A replacement takes the replaced page's place.
- **Order (NFR6.1).**
  - Positions come from `announceSeq` and printed page numbers, never from when a read finished.
  - `pagesToProcess` and `billModelInputs` order by document position, then page position, with the IDs as the last tie-break.
  - The fast-check property test records read results in random orders and compares the outputs.
- **Accuracy (NFR16.1).** The prompt change for `printedTitle` and `contentFound` changes the check-logic digest. The accuracy run on the Labelled Test Set, with one-page PDF parts and converted HEIC photos, must pass before it goes live, as checked by test-set-quality's promotion gate.

## 12. Failure modes

| Failure | What happens | Section |
|---|---|---|
| Record store down | Calls answer 503 within 5 s; no partial state; family-ui retries | 1, 2 |
| Object store down | Chunks and completions answer 503; records unchanged; no file is `complete` without its parts | 2, 3 |
| Renderer breaches its limit | One retry on the same permit, then `FILE_DAMAGED` | 3 |
| No renderer permit within 10 s | `busy` 503; the file is unchanged; family-ui's retry starts again | 1, 3 |
| Renderer unreachable, or object-store error during the cut | The file goes back to its state before the cut and its attempt's keys are deleted; 503; the retry starts cleanly | 3 |
| Process dies during a cut | The file stays `splitting`; the sweep resets it 2 minutes after the cut started, at its next run (within about 7 minutes); the retry cuts again | 3 |
| Slow cut overtaken by the sweep | Exactly one wins by the attempt number; each side deletes only its own attempt's keys | 3 |
| Chunk lands while the session is being deleted | The writer finds the mark, deletes its object and answers `SESSION_INVALID` | 6 |
| Process dies between a chunk write and its commit | The chunk is resent to the same key, or deleted with the session's key space | 6 |
| Two replacements for one page | The unique index refuses the second | 7 |
| Release or deletion fails | 503 and a retry; records stay until every key is gone; the sweep, the 24-hour cap and the lifecycle rule follow | 8, 9 |
| Store lost | Empty store within 2 hours; uploads in progress start again | 10 |

## Entity additions carried to Code Generation

These follow from this design. They are added in Code Generation with the functional design's carried items:

- `UploadedFile.splitAttempt` (integer, starting at 0, at most 5).
- `UploadedFile.chunkSize` and `UploadedFile.chunkCount` (integers, set at announcement), so the chunk keys are known whatever the configured size (security-design section 12).
- `UploadedFile.chunkWriteStartedAt` (time or null).
- `UploadedFile.replacementApplied` (boolean), for the unique index.
- `DocumentChecklist.deletionStartedAt` (time or null).
- Two new tables in the intake schema, `renderer_permit` and `renderer_ticket`, for the service-wide renderer permits (scalability-design section 2). Neither is session-keyed except the ticket's `session_id`, which is deleted with the session.

## Assumptions & Open Questions

- A 30 s staleness for `chunkWriteStartedAt` covers a 4 MiB chunk write with its retries (at most about 20 s at the 5 s limit). [assumption]
- The probe's synthetic consent uses the same consent route as a family. If session-privacy's design gives probes a separate path, the probe follows it. [assumption]
- The probe runner and the alerting service are chosen with hosting (OQ2).
