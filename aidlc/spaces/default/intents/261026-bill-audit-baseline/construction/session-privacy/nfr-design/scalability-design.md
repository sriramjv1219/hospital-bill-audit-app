# Scalability Design — session-privacy (U2)

This file shows how session-privacy carries 10 times pilot volume (`nfr-requirements/scalability-requirements.md`, NFR14.1 to NFR14.7). The unit scales by being stateless in the app and small in the store. Any number of app processes and workers share only the session server; the sweep runs once a minute on one worker at a time; and the store's work per request is one or two indexed statements.

## Sources

- The requirements: `construction/session-privacy/nfr-requirements/scalability-requirements.md` (load model), `reliability-requirements.md` ("Sweep arithmetic").
- The design: `construction/session-privacy/functional-design/rules.md` (BR1.5, BR1.6, BR5.7, BR6.6).
- case-processing's run lock and worker: `construction/case-processing/nfr-design/reliability-design.md` section 6.
- The points applied directly (pools, counters): `nfr-design-questions.md` in this folder. The design check: `reviews/review-01.md` in this folder (R-09).

## 1. Load and capacity (NFR14.1, NFR14.2)

| Figure at 10x | Value | Design answer |
|---|---|---|
| `resolveSession` calls | about 20 a second (40 in the test) | A primary-key read; under one busy connection per app process (performance-design section 2) |
| Live sessions | about 60; at least 600 must not slow anything | The sweep's queries use partial indexes on ACTIVE and ENDING rows (security-design section 1). Their cost grows with the due rows, not with all rows |
| New sessions | about 55 an hour plus 12 probe sessions | One `INSERT` and one counter add each |
| Endings | about 55 an hour | About 1 per sweep run; 30 starts per run available (reliability-design section 3) |
| Store size | a few kilobytes per session | All deleted at session end (section 4) |

The load test seeds 600 live and 100 ENDING sessions, runs the NFR14.1 request rate at twice the expected level, and compares the 95th percentiles and `session.sweep` durations with a run at normal load.

## 2. Bursts of endings (NFR14.3)

| Case | Per run | 200 sessions due at once |
|---|---|---|
| Healthy owners | A healthy ending takes about 2 s, so 10 slots starting work for 45 s get through about 200 | Marked in the first run within 10 s; first attempts within 3 minutes |
| One owner down | Each ending takes up to 15 s, so 30 start | First attempts over about 7 runs. New endings come first, stuck ones wait (reliability requirements, "Sweep arithmetic") |

The marking pass takes at most 200 sessions per run; any more are marked by the next run and are refused at 30:00 meanwhile (performance-design section 4).

## 3. Scaling out with no code change (NFR14.4)

- **App processes are stateless.** The session state, the call limit and every counter are in the store, so any number of app processes give the same answers. A route never relies on an earlier request having reached the same process.
- **The sweep** runs on whichever worker takes case-processing's run lock, once per interval. Inside a run, slots claim sessions with `FOR UPDATE SKIP LOCKED` and the claim token (reliability-design section 3). So two workers, or a sweep and a family request, never work on one session at once.
- **Nothing runs on a timer in an app process.** The gauges and alerts come from the worker's sweep (observability-design section 2), so short-lived app processes are fine.

## 4. Records stay small (NFR14.5)

- **A session's rows** (session, owner attempts, consent, declaration, rate counts) are deleted by one cascading delete of the session row.
- **Call counters** are deleted as they are emitted.
- **Start counters** are deleted after 15 minutes by the sweep.
- **`alert_state`** holds one row per alert name.
- **Each owner schema's** expired markers and rows are removed by its `remove_expired` every run.

The store-size check after the load test, and again after every session has ended, finds no session row and no expired marker.

## 5. Sessions never wait for each other (NFR14.6)

- Each family write is conditional on its own session's `revision`; there is no lock across sessions.
- Two tabs of one browser can collide on one row. The loser reads again and decides again, at most 3 times.
- The concurrency test (50 sessions × 10 writes from two tabs) expects fewer than 1% second tries and none that use up their 3.

## 6. Bounded connections on the shared server (NFR14.7)

| Process | Role | Connections |
|---|---|---|
| Each app process | `session_privacy_app` | at most 5 |
| Each app process, per owner schema | `session_<owner>_app` (feedback-insights first) | at most 2 |
| The worker | `session_privacy_worker` | at most 12 |
| The worker, per owner schema | `session_<owner>_worker` | at most 5 |
| The configuration check | `session_privacy_check` | 1, during the check only |

With feedback-insights as the one owner, this unit and its owner schema add **7 connections per app process and 17 in the worker** to the session server (review-01 R-09). A route waits at most 50 ms for a connection. Infrastructure Design adds these to document-intake's and case-processing's pools on the session server and checks the total against the chosen product's limit, with room for one deploy's overlap. On a host with short-lived app instances, a transaction-mode pooler connects as each role. This works with the design, because every call is one explicit transaction and its time limit is set inside it (reliability-design section 2).

## 7. Tests

- The load and capacity tests of section 1.
- The burst tests of section 2, with healthy owners and with one timing-out owner.
- Two app processes and two workers: the call limit holds across both, each sweep runs once a minute, and no session has two runners.
- The concurrency test of section 5 and the store-size check of section 4.

## Added beyond the answers (for the approval step)

- At most 200 sessions marked per run (section 2).
- The connection total checked with room for a deploy's overlap (section 6).
- The owner-schema pools in the total (section 6, review-01 R-09).

## Assumptions & Open Questions

- The chosen product's connection limit leaves room for every unit's pools; if a small free plan does not, Infrastructure Design lowers the app pool or adds a connection pooler, and states any paid need. [assumption]
