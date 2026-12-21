# Logical Components — document-intake (U3)

This file lists the logical components of document-intake: where each NFR pattern of this design applies, which failure domain each one sits in, and how far a failure in it reaches. It is the bridge to Infrastructure Design, which places them on the host chosen with hosting.

## Sources

- The design files in this folder: `performance-design.md`, `security-design.md`, `scalability-design.md`, `reliability-design.md` and `observability-design.md`.
- The functional design: `construction/document-intake/functional-design/functional-spec.md` (sections 1, 2a and 10).
- The contracts unit's shared parts: `contracts/server/routes/boundary.ts`, `origin.ts`, `chunkBody.ts`, `contracts/server/log/logger`, `contracts/server/jobs/scheduledJobs.ts`; and the renderer pool `units/test-set-quality/render/pool.ts`, which intake does not use.
- The first review of this stage: `reviews/review-01.md` in this folder.
- Answers Q2, Q3 and Q4: `nfr-design-questions.md` in this folder.

## 1. Components

| ID | Component | Runs in | Responsibility | NFR patterns applied |
|---|---|---|---|---|
| LC-1 | **Intake routes** (`app/api/**` for C1) | Web process | The REST route handlers for every family call | Boundary order, Origin check, `no-store`, per-request rendering (security-design section 2); zod strict inputs (section 4) |
| LC-2 | **Rate counter** | Web process, record store | 300 calls a minute per session | Fixed window in `intake_rate_count`; rows expire (security-design section 3) |
| LC-3 | **Intake service** | Web process and worker | Workflows W1 to W16: announce, chunks, completion, unlock, types, remove, keep, skip, beta codes, reading calls, release, session deletion | Answers by state; bounded waits; split attempts; deletion mark (reliability-design sections 3 to 8) |
| LC-4 | **Intake repository** | Web process and worker | Every query of the intake schema, with the session ID first | Session-scoped queries, same `NOT_FOUND` (security-design section 9); the per-session row lock (reliability-design section 4); the unique pending-replacement index (section 7) |
| LC-5 | **Byte store adapter** | Web process and worker | Keys, chunk writes, the join and hash, part writes, streamed reads, batched deletes | The bounded key space with attempt-keyed parts (security-design sections 1 and 12); streaming with no whole-file buffer (performance-design section 3) |
| LC-6 | **Intake renderer client** (new, document-intake's own; test-set-quality's pool is unchanged) | Web process | Takes a service-wide renderer permit, starts a fresh renderer per cut (no warm renderer), streams the input and the answer, applies the 30 s limit with one retry on the same permit, checks the framing as bytes stream, and gives the permit back on every exit | Service-wide permits in the record store, at most 10 waiting and one per session, as the pressure valve and the bulkhead (scalability-design section 2); streaming with no whole-file buffer (performance-design section 3); length and bound checks (security-design sections 6 and 7) |
| LC-6a | **Renderer permits** (`renderer_permit`, `renderer_ticket`) | Record store | 4 permits with 90 s leases, tickets in arrival order, `NOTIFY` on release | Leases end on their own when a holder dies; dead tickets are skipped after 15 s and removed by the sweep (scalability-design section 2) |
| LC-7 | **Renderer, intake modes** | A separate process, in the form the host allows | `intake-inspect` and `intake-cut`: unlock, clean, split, check twice, photos and HEIC | No network, credentials or files except its program folder; 1 GiB; 50 megapixels; qpdf 12.2.0 and libheif 1.23.7 as WebAssembly; pdf.js second check (security-design sections 6 to 8, 17) |
| LC-8 | **Clean-up job** (`document-intake-sweep`) | Worker, via the contracts job runner | Ended sessions, the 24-hour cap, stuck-cut resets, rate-count expiry, dead renderer tickets, keys with no record | No overlap; 200 sessions a run; set-based updates; the reset only when still `splitting` with the same attempt (reliability-design sections 3 and 9) |
| LC-9 | **Session-data owner** | Web process or worker, whichever session-privacy calls from | `deleteSessionData` and the registry entries | The deletion mark, the 5 s wait for live writes, then every key deleted before any record (security-design section 12) |
| LC-10 | **Beta hand-over client** | Worker (release) | `acceptBetaOriginal` in the closed beta only | 30 s, 3 retries, cancelled by the deletion mark; production profile refuses the beta (security-design section 14) |
| LC-11 | **Metrics and log registration** | Web process and worker | The unit's closed lists, metrics and request IDs | No ID labels; the renderer logs nothing (observability-design) |
| LC-12 | **External probe** | Outside the hosting provider | A synthetic one-page upload every 5 minutes | Probe as the availability signal at low volume (reliability-design section 1) |

## 2. Shared resources

| Resource | Shared with | How the unit stays isolated |
|---|---|---|
| The PostgreSQL-compatible database | Other units' schemas | Own schema and roles; at most 15 connections, 2 of them listening for permit notifications (scalability-design section 4); short transactions only |
| The S3-compatible object store | Other units' areas, such as test-set-quality's | Own private area (`intake/`) with its own credentials; no listing for the web credential |
| Server processes (web and worker) | Every unit's routes and jobs | Renderer work is out of process; the permit wait is bounded at 10 waiting and 10 s, so a burst never ties up the process |
| The renderer program and its transports | test-set-quality's render and count modes, and its pool | Same isolated program, one process per file; intake modes added beside the old ones, and a streaming entry point added to the transports beside the present one (CN-DI5); test-set-quality's pool and its 2 warm renderers per process are unchanged, and the launcher's connection limit and the host memory cap count both (scalability-design section 2) |
| The contracts job runner | Every unit's jobs | One registered job; no overlap; failures alerted |
| The alerting and log service | Every unit | Closed lists; no IDs |

## 3. Failure domains and blast radius

| Failure | Domain | Blast radius | Contained by |
|---|---|---|---|
| One renderer crashes, times out or is exploited | That renderer process | One file: retried once on the same permit, then `FILE_DAMAGED`; an exploit sees only that file and cannot send it anywhere | LC-6, LC-7 |
| All renderer permits busy | Renderer capacity of the service | Completions wait up to 10 s, then `busy` 503 with the file unchanged, and retry; other calls unaffected | LC-6, LC-6a |
| One web process dies | That process | Its calls in flight: chunks resent; a permit it held comes back when its 90 s lease ends; a file it was cutting is reset by the sweep 2 minutes after the cut started, at the next run (within about 7 minutes); other processes carry on | LC-3, LC-6a, LC-8 |
| The record store is down | The database | Every upload and reading call answers 503; no partial state; no permit can be taken, so no cut starts | LC-4, reliability-design section 2 |
| The object store is down | The area | Chunks, completions and page reads answer 503; a started cut is put back to its state before the cut; session deletion keeps every record until its keys are deleted | LC-5, reliability-design section 3, security-design section 12 |
| The worker is down | The worker | No reading calls or sweeps; uploads go on; the sweep-missing alert pages within 15 minutes; the 2-day lifecycle rule is the last backstop | LC-8, observability-design section 2 |
| One session's lock is held long | That session | Only that session's calls wait at most 5 s; other sessions never wait | LC-4 |
| Session deletion cannot confirm | That session | It stays `ENDING`; session-privacy retries and alerts; the sweep deletes it later | LC-9, LC-8 |
| A qpdf or libheif package problem | The renderer build | Caught by the signature and provenance checks before merge; a bad build's parts must still pass the pdf.js check | LC-7, Q3 A |

## 4. Isolation strategy

- **Process isolation** for the only code that parses a file's contents: the renderer (LC-7), one process per file, in a form that blocks the network from outside.
- **Bulkhead** for the renderer: 4 service-wide permits, at most 10 waiting, and at most one permit per session, so one family's files cannot take more than one of the 4. A process's memory is bounded by streaming, not by a per-process slot count.
- **Data isolation** by schema, role, credential and key prefix (security-design section 1), and by the session ID in every query (section 9).
- **Time isolation**: every call has a limit, every wait is bounded, and every transaction is short. No transaction is held across a renderer call.

## 5. For Infrastructure Design

Infrastructure Design places these components. It must decide:
- the renderer form the host allows (container, launcher socket, child process, or the founder's written risk acceptance), and the host-wide cap on all renderers' memory (security-design section 6);
- the hosts the permits' renderers run on, the launcher's connection limit (raised from 8) and the host-wide memory cap, by the formulas of scalability-design section 2, counting test-set-quality's warm renderers;
- the database and object-store products, with the intake schema excluded from backups, the area's versioning off, no replication, and the 2-day lifecycle rule (security-design section 1);
- a configuration check that deleting an absent key answers success or "not found", never another error (security-design section 12);
- the runner of the external probe and the alerting service with its absence alert (reliability-design section 1, observability-design section 2);
- residency, before any real bill (NFR9.1).

## Assumptions & Open Questions

- LC-3 runs in both the web process (family routes, Discard) and the worker (reading calls, idle expiry, sweep). The same code is used in both, with each process's own credentials. [assumption]
- The probe (LC-12) may run in the alerting service or as a scheduled job of the code host. Either is outside the hosting provider, and the choice is made with hosting (OQ2).
