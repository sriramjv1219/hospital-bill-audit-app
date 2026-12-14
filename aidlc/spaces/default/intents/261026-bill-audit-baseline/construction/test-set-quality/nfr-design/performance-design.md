# Performance Design — test-set-quality (U10)

This document says how the unit meets its speed targets (NFR1.1 to NFR2.2). It covers reads, pages and uploads, the renderer, exports, the dashboard, imports and promotions, the beta hand-over and the hourly jobs. No response is cached, because every response is `no-store` (security-design section 10), so speed comes from indexes, streaming and doing slow work in the worker.

## Sources

- Requirements: `construction/test-set-quality/nfr-requirements/performance-requirements.md` and `scalability-requirements.md`.
- Workflows and the dashboard rules: `construction/test-set-quality/functional-design/functional-spec.md` (W1 to W12).
- Contract time limits and D-CD16: `inception/contract-design/contract-summary.md`.
- Job runner limits (intervals from 60 s; a missed-run alert after two intervals): `contracts/server/jobs/scheduledJobs.ts`.
- Answers: Q1 A, and the decisions applied directly, in `nfr-design-questions.md` in this folder.

## 1. Reads (NFR1.1)

- **Lists use keyset pages** of up to 100 rows, ordered by `(createdAt, testBillId)`, with no offset scans. Each filter has an index:
  - TestBill: `(state, createdAt)`, `(source, state)`, `(consentId)`
  - Label: `(testBillId)`
  - AccuracyRun: `(ranAt DESC, runId DESC)`
  - PromotionRecord: `(checkId, status)`
- **Detail reads** fetch one bill with its pages' metadata and labels in at most three indexed queries. They never read page bytes.
- **Differences** are computed in memory from the two stored labels (BR5.1). One label is at most 4 MiB, which is about 2,400 lines, so the comparison is linear in lines and well under 100 ms.
- **The coverage report** is one `GROUP BY` query per label kind over in-set bills, using the `(state)` index. At 2,000 bills this is a few milliseconds of database work.
- **Pools.** The app role pool holds up to 5 connections per web process, each with a 5 s connect limit. At most 5 staff work at once, so the pool never queues in normal use.

## 2. Pages, uploads and pictures (NFR1.2, Q1 A)

- **Opening a page.** The route reads the BillFile row, writes the access-log entry, then streams the stored picture from the file area to the browser. It never buffers the whole file. First byte within 1 s needs:
  - one indexed row read;
  - one `authorize` call, which writes the entry;
  - the first read from the object store.

  Each is in the order of tens of milliseconds in one region. A 5 MB picture streams in full well within 2 s.
- **Pictures are made ahead (Q1 A).** Every page opens from a stored picture, at the speed above, except in one case:
  - **Redacted PDF pages** get their picture at upload completion, in the same renderer call as the one-page check (security-design section 4). A redacted page can never be opened before its picture exists, so the 1 s first-byte target holds for every redacted page, which is what labelling uses.
  - **PNG and JPEG pages** are served as stored and need no picture.
  - **PDF beta originals** are rendered by a background task that the one-minute render job starts: all pages of one original, in order (security-design section 5). At a typical 1 to 3 s a page, a 60-page original is fully rendered within about 1 to 4 minutes of the next tick, so within about 5 minutes of hand-over. The worst case, 20 s for every page, is 20 minutes.
  - **The one exception.** An original's page opened before the task reaches it is rendered on demand in the web app, in about 3 s for a typical page, and the picture is stored, so later openings take the normal path. So the 1 s target covers every redacted page and every original page already rendered. An original's page opened in the first minutes after hand-over takes about 3 s. Originals are only opened by ops in the quarantine view to redact them, so this is listed for the founder at the approval step rather than restating NFR1.2.
- **Rendering cost.** At 150 dots per inch, a typical one-page PDF renders in under 1 s, and the worst case is cut off at 20 s (security-design section 5). The worker runs at most 2 renderer children at a time, and each web process at most 2, each with an operating-system memory limit of 1 GiB.
- **Upload chunks** are written straight to `uploads/<uploadId>/<n>` as they arrive, at most 4 MiB each, without being held in memory. Each is accepted within 2 s.
- **Completing a page.** The chunks are joined into one object under `bills/` by streaming, while the fingerprint and the signature check are computed in the same pass. A PDF's one-page check then runs in the renderer, which also returns the page's picture. For a 25,000,000-byte page, the work is one streamed copy of 25 MB plus one renderer call of typically under 1 s, within 5 s at the 95th percentile. A heavy page that takes the renderer's full 20 s misses the 5 s target; that is the price of having its picture ready before anyone opens it.

## 3. Export builds and parts (NFR1.5)

- **Starting.** The build request answers at once with the export ID. The worker's one-minute `test-set-export-build` job claims the oldest unclaimed archive in `building` and raises its generation (security-design section 6). It starts the build as a background task, then returns. The job therefore never holds the runner for more than a moment (NFR2.2). Only one build runs at a time: the claim job takes no new archive while a build of the current generation is making progress, so a second waits for the next tick after the first ends.
- **Streaming.** The build reads its selection from ExportArchiveBill, then each page from `bills/` and the reconciled labels from the database, one bill at a time. It writes the tar stream (`tar-stream`) straight into one streamed upload to `exports/<exportId>/<generation>.tar`, computing SHA-256 on the way, and refreshes `lastProgressAt` at least once a minute. Memory stays at a few chunk buffers, whatever the archive's size.
- **Within 15 minutes.** 2 GiB is read once from `bills/` and written once to `exports/`, both within the same region. At a modest 20 MB/s each way, that is about 2 minutes of transfer, and the time limit adds a large margin.
- **Parts.** Each part is one ranged read (`Range: bytes=…`) of up to 4 MiB from the stored archive, streamed to the browser, within 2 s at the 95th percentile. Each part needs one `checkAccess` call, with no access-log write, and one row update of `partsServed`.

## 4. Dashboard (NFR1.3)

- **Started in parallel.** The `groupedRatings` call (15 s limit) is started first. The unit's own reads run while it is awaited: the newest run, the previous run, up to 10 runs of trend, and the flags. Each read is indexed on `(ranAt DESC, runId DESC)`, and together they take under 1 s.
- **Waiting for ratings.** The response waits for the ratings until the 15 s limit. Past that, it answers "ratings unavailable" with no partial counts (BR9.5).
- **The 99th percentile of 16 s** is the ratings limit plus the store retries on the run reads (5 s per call, up to 3 retries). A store failure after its retries answers `STORE_UNAVAILABLE`.

## 5. Import and promotion (NFR1.4)

- **Import.** The result file of up to 4 MiB is read into memory once, since it is under the body limit. It is then checked in order: version, strict schema, bill checks against an in-memory set of registered bill IDs, then fingerprint. At 2,000 bills the bill check is one indexed `WHERE testBillId = ANY($1)` query.
- **Promotion** makes these calls in sequence:
  1. `authorize`
  2. `promotionBasis`
  3. the pending insert
  4. `promotionBasis` again
  5. `setCheckLive`
  6. the status write

  Each store call is a single-row operation. The p95 of 5 s is dominated by the two rules-access reads and `setCheckLive`'s own transaction. The p99 of 35 s is reached only when `setCheckLive` approaches its 30 s limit.

## 6. Writes and withdrawal (NFR1.6)

- **Registration, labels, reconciliation and the identifier check** are each one transaction of a few rows, plus one `jsonb` write for labels of at most 4 MiB.
- **Withdrawal** first runs the transaction of security-design section 7. It then deletes the files of a 60-page bill (pages, pictures and any original) with up to 8 deletes in parallel, each under 5 s with retries. 60 to 120 keys at 8 at a time finish well within 30 s. Anything left goes to the hourly retry.

## 7. Beta hand-over (NFR2.1)

- **The upload.** `acceptBetaOriginal` streams the file of up to 25,000,000 bytes into a temporary key `quarantine/tmp/<uuid>`, with SHA-256 and the signature check on the way. It then copies it to `quarantine/<testBillId>/original.<ext>` and writes the consent, bill and BillFile rows in one transaction, or answers an earlier bill (`reliability-design.md` section 6).
- **The retry check** is one primary-key read of BetaHandoverKey by `sha256`.
- **What stays out of the hand-over.** Rendering is left to the render job, so the hand-over adds nothing beyond one 25 MB streamed write, within 10 s at the 95th percentile.

## 8. Hourly jobs (NFR2.2)

The three hourly jobs, plus the one-minute render and export-claim jobs, run in the worker through `ScheduledJob`. Each hourly job works in batches of 50 rows with one transaction per batch. File deletes run up to 8 at a time. At the planned load, each job finishes in well under 10 minutes:

- 50 expired originals of up to 60 pages each;
- 50 open withdrawals;
- 20 pending promotions;
- 20 expired archives or uploads;
- the orphan listing of `bills/`, `quarantine/`, `uploads/` and `exports/`: about 20,000 keys at 2,000 bills (pages and pictures), which is about 20 list calls of 1,000 keys and one indexed lookup per batch of 1,000 keys.

The render job and the export-claim job each claim at most one item, start its background task, and return.

**How the worker calls the runner.** The worker's driver calls `runDue` on a 60-second timer and does not wait for the previous call to finish. `runDue` itself waits for every job it started, so awaiting it would let a 10-minute hourly job hold up the one-minute jobs and raise false missed-run alerts. The runner's own per-job flag (`running`, `contracts/server/jobs/scheduledJobs.ts`) already skips a job whose previous run is still going, so not awaiting cannot start two runs of one job. A test runs a 10-minute hourly job and the one-minute jobs together on a fake clock, and finds every one-minute job started each minute and no missed-run alert.

## 9. Performance budget (summary)

| Operation | Target | Main costs | Section |
|---|---|---|---|
| List or detail read | p95 1 s | Indexed queries and one `authorize` | 1 |
| Coverage report | p95 2 s | Grouped count over in-set bills | 1 |
| Open a page (every redacted page; any page with a stored picture) | First byte p95 1 s; 5 MB in 2 s | Row read, `authorize`, streamed object read | 2 |
| Open an original's page not yet rendered | About 3 s for a typical page, then stored | Render on demand in the child process | 2 |
| Original fully rendered | Within about 5 minutes of hand-over (worst case 20 minutes) | Background task, pages in order | 2 |
| Upload chunk | p95 2 s | Straight write of 4 MiB | 2 |
| Complete a page (25 MB) | p95 5 s | Streamed join with hashing and a renderer check | 2 |
| Export ready (2 GiB) | Within 15 minutes | One streamed read and write, plus at most 60 s claim delay | 3 |
| Export part | p95 2 s | `checkAccess` and one ranged read | 3 |
| Dashboard | p95 5 s, p99 16 s | Ratings in parallel with run reads | 4 |
| Import (4 MiB, 2,000 bills) | p95 10 s | Schema and one `ANY` query | 5 |
| Promotion | p95 5 s, p99 35 s | Two basis reads and `setCheckLive` | 5 |
| Writes; withdrawal files | p95 2 s; 30 s | One transaction; 8 deletes at a time | 6 |
| Beta hand-over (25 MB) | p95 10 s | Streamed write and fingerprint lookup | 7 |
| Hourly jobs | Under 10 minutes each | Batches of 50; 8 deletes at a time | 8 |

## Assumptions & Open Questions

- The figures assume the database, the file area, the app and the worker are in one region (requirements assumption). Infrastructure Design checks them again for the chosen host. [assumption]
- The renderer's speed is measured in the timing tests of NFR1.2 with synthetic 1 MB, 5 MB and 25 MB PDF pages. If a typical page renders over 1 s, the on-demand path stays and the job still makes the stored picture. [assumption]
- The 20 MB/s figure for the export is a conservative planning value, not a measurement. The timing test with a synthetic 2 GiB selection replaces it. [assumption]
