# Scalability Design — document-intake (U3)

This file says how document-intake handles 10 times pilot volume (`nfr-requirements/scalability-requirements.md`, NFR14.1 to NFR14.8). Everything the unit holds lives for a session only, so it grows with the number of sessions uploading at once, not over time. The one scarce resource is the renderer.

## Sources

- Requirements: `construction/document-intake/nfr-requirements/scalability-requirements.md` (arrival model and NFR14.1 to NFR14.8), `performance-requirements.md` (NFR1.2, the resource limits) and `security-requirements.md` (NFR7.7, NFR7.16).
- The open point R-04: `nfr-requirements/reviews/review-02.md`.
- The renderer pool and launcher as built: `units/test-set-quality/render/pool.ts` (slots counted per process, 2 warm renderers per process), `renderer/launcher/hbc-renderer.socket` (at most 8 connections a host).
- The first review of this stage, findings R-03 and R-10: `reviews/review-01.md` in this folder.
- Answers Q2, Q2a and Q4: `nfr-design-questions.md` in this folder.

## 1. The load the design is sized for

As in the arrival model:
- about 56 checks in the busy hour;
- 10 sessions uploading at once (50 as a stress figure only);
- about 5 files and 15 pages a check, at most 3 files at once per session;
- about 280 completions in the busy hour, about 5 a minute, with bursts of up to 10 within 10 s.

## 2. Renderer capacity (NFR14.2, R-04, Q2 C, Q2a A)

**Slots are shared service-wide permits (R-03).** The test-set-quality pool as built counts its slots per process, so it cannot share 4 slots across processes. Intake therefore does not use that pool's counting. It takes a **renderer permit** from the record store instead (Q2 C: 4 permits across the service).
- **The permit table.** `document_intake.renderer_permit` has one row per permit, 4 rows (`slot` 1 to 4). Each row holds the holder's `file_id`, `session_id`, process ID and a `lease_until` time.
- **Waiting in order.** A completion that needs a cut first inserts a row in `document_intake.renderer_ticket`, with its session, file, process and arrival time. At most 10 live tickets may wait across the service. An 11th is refused at once with `busy`.
- **Taking a permit.** In one short transaction, a waiter takes a free permit (`lease_until` in the past) with `SELECT ... FOR UPDATE SKIP LOCKED`. It may do so only when no older live ticket is waiting, and when no permit is already held by its own session (R-10: one cut in flight per session). It sets the lease to 90 s and deletes its ticket.
- **Waking waiters.** Every permit release sends `NOTIFY renderer_permit`. Each web process holds one listening connection and wakes its waiters at once. A waiter also tries again every 250 ms, in case a notification is missed. A wait over 10 s deletes its ticket and answers `busy` (reliability-design section 3, step 3).
- **Giving it back.** Every exit after a permit is taken releases it in a `finally` block: success, failure, refusal and timeout. A process that dies holding a permit loses it when the lease ends, 90 s after it was taken. That is longer than the longest cut (30 s + a 30 s retry + about 10 s of writes = about 70 s). A ticket whose process has died is skipped once it is 15 s old, past the 10 s wait limit.
- **Per process.** A process may hold as many permits as the service has (4), so the timing of a burst does not depend on how the load balancer splits it. The web process can hold 4 cuts at once because it streams the renderer's input and answer and keeps no whole file (performance-design section 3).
- **Which renderer.** The intake client starts a fresh renderer for each cut once it holds a permit. It keeps no warm renderer, so a permit is one renderer process, and the start, about 0.3 s, is part of the 2 s cut budget. The cut's one retry runs in another fresh renderer on the same permit (reliability-design section 3).

**Renderers counted on a host.** test-set-quality's pool keeps its own 2 in flight and 2 warm per process. On a host, the launcher's connection limit and the host-wide memory cap must count both:
- connections: test-set-quality's (2 in flight + 2 warm) × its processes on the host, plus the intake permits that may run there;
- memory: (test-set-quality's in-flight renderers + intake permits) × 1 GiB, plus each warm renderer at about 128 MB idle.

With 2 server processes on one host and 4 permits, that is 8 + 4 = 12 connections and 8 GiB + 0.5 GiB. With 6 permits on 3 processes, it is 12 + 6 = 18 connections. The present `MaxConnections=8` is too low for either, so Infrastructure Design raises it to the figure for the chosen layout. That change is additive to the launcher unit (CN-DI5).

**The arithmetic, for a cut of at most 2 s:**

| Case | Completions at once | Rounds on 4 permits | Last one finishes after | Target |
|---|---|---|---|---|
| Outside a burst | 1 to 4 | 1 | about 2.7 s | 5 s |
| A burst | 10 within 10 s, split any way across processes | 3 | 3 × 2 s + about 1 s = about 7 s | 7 s (Q2 C, Q2a A) |
| Stress | 30 at once | 8 | the last would start after about 14 s, past the 10 s queue limit | some `busy` answers and a successful retry allowed (NFR14.3) |

Because the permits are service-wide and taken in arrival order, the 3 rounds hold however the 10 completions are spread over the server processes. A family with several files in the burst has them cut one after another, since one session holds at most one permit. Its last file can therefore finish later than 7 s when that family alone sends more than 3 files in the burst. The arrival model allows at most 3 files at once per session, which fits in 3 rounds.

**Burst, as measured (R-10).** A completion is "inside a burst" when the service has seen at least 5 completions in the 10 s before it arrived. The count is read from the ticket and permit tables when the completion starts, and it becomes the `burst` label of the completion-time metric (observability-design section 1). The 5 s target applies to the label `no`, and the 7 s target to the label `yes`.

**The load test (NFR14.1, Q2a A).**
- It follows the arrival model: 10 sessions each send 5 files of about 3 pages, at most 3 at once, at a family's pace.
- Completions arrive at about 5 a minute, with three bursts of 10 within 10 s in the run.
- Every 95th-percentile target of NFR1.1 to NFR1.6 is met, with the 7 s target for files inside a burst.
- One of the three bursts sends all 10 completions to one server process, so the uneven split is measured (R-03). The timing test of NFR1.2 repeats that case on its own.
- 30 completions at once is part of the stress test instead.

**Step-up rule.** If the timing test measures a typical cut over 2 s, the service moves to 6 permits (6 rows in the permit table, with renderer room on the hosts for them) before any target is changed again (Q2a A). With 6 permits a burst of 10 needs 2 rounds, about 5 s.

**Memory for the permits.** Each renderer has a 1 GiB limit with swap off (Q4 B). The host-wide cap on all renderers together is set in Infrastructure Design by the formula above, which counts warm renderers too. Typical use is far below the limit: a typical cut uses about 200 to 400 MB (performance-design section 3).

## 3. Stress (NFR14.3)

With 50 sessions uploading at once, or 30 completions together:
- **Pressure valve.** The queue limit (10 waiting tickets, 10 s) is the valve. Calls past it answer `STORE_UNAVAILABLE` (outcome `busy`), and family-ui retries with backoff.
- **No file is lost or stuck.** A completion refused before it holds a permit has changed nothing: the file is still `receiving` (reliability-design section 3, step 3). A cut that fails after it started puts the file back in its state before the cut (step 9). Only a process that dies mid-cut leaves a file `splitting`, and the sweep resets it.
- **The test** runs the stress load. As soon as the load drops, and before any sweep runs, it checks that no file is `splitting` and no permit is held. After all sessions end, it checks every file's state and the object-store area: no stray key, and every retried call succeeded once the load dropped.

## 4. Stateless processes and pools (NFR14.8)

- **Nothing between requests.** No process keeps anything in memory between requests. The session lock, the split-attempt number, `chunkWriteStartedAt`, `deletionStartedAt`, the renderer permits and tickets, and every file's state live in the record store, and the bytes live in the object store (reliability-design sections 3, 4 and 6).
- **Scaling out** means adding server processes for the web load. Renderer capacity is the permit count, which is raised separately, with renderer room on the hosts.
- **Pools per process:**

| Pool | Size | Reason |
|---|---|---|
| `di_web`, per web process | 5 connections, plus 1 listening connection for the permit notifications | At 10 sessions, about 3 calls in flight per process. Each call holds a connection for one or two short transactions, never during a renderer call, a permit wait or a multi-chunk write. |
| `di_worker` | 3 connections | case-processing reads 6 pages at once (D-CD15), mostly by object streams, plus the sweep |
| Object store, per process | 20 sockets | Chunk writes, part writes and page reads in flight |

At 2 web processes plus the worker, this unit holds at most 15 database connections (13 in pools and 2 listening), which leaves room in a small managed database for the other units. The test with two server processes serving one session checks that chunks, completion and the lock work across them.

## 5. Bytes and records held (NFR14.4, NFR14.5, R-19)

| Figure | Value |
|---|---|
| Worst case for one session | about 2.5 GB in about 200 objects at once: 20 originals of 25,000,000 bytes, chunks while uploading, and up to 100,000,000 bytes of parts per file (R-19). The keys a deletion names, counting every attempt a file may have had, are at most about 6,200 (security-design section 12). |
| Planning figure for one session | about 40 MB: 15 pages of about 1.3 MB, held as original and parts [assumption] |
| At 10 sessions | about 400 MB |
| At the stress figure (50) | about 2 GB |
| Alert | the area at 80% of the chosen plan's quota (observability-design section 2) |
| Records per session | at most 20 files plus replacements, 60 pages, their documents, one checklist and a few rate-count rows: a few kilobytes, deleted at session end |

Nothing grows from month to month. After every session of the load test has ended, the store holds no intake row and the area holds no key.

## 6. Locks and the clean-up job (NFR14.6, NFR14.7)

- **Locks.** The per-session lock is a row lock on that session's checklist row (reliability-design section 4), so sessions never wait for each other. Within a session, the lock is never held during a cut, so a 30 s cut does not block the same session's chunks or announcements. The concurrency test announces and sends chunks for another file during a 60-page cut, within NFR1.1.
- **The clean-up job** takes the 200 oldest sessions a run and continues on the next run. The 24-hour cap, the stuck-cut reset, the rate-count expiry and the removal of dead tickets are set-based updates over the whole area, so they run every run whatever the session count. The sweep test with 300 synthetic sessions needs two runs, and no file passes 24 hours.

## Assumptions & Open Questions

- The figures of about 15 pages, 5 files and 1.3 MB a page, and the cut of at most 2 s, are planning assumptions. They are measured once live, and the cut time in the timing test. [assumption]
- The number of server processes, the hosts the permits' renderers run on, the launcher's connection limit and the host-wide memory cap are set in Infrastructure Design with the renderer form, by the formulas in section 2. [assumption]
- If the chosen object store's free plan does not cover the peak bytes held, the paid need is stated when it is chosen with hosting (OQ2). [assumption]
