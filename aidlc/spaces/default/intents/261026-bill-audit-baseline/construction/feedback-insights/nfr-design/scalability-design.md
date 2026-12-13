# Scalability Design — feedback-insights (U7)

This design shows how the unit grows from the pilot (about 10,000 audits a month) to the 10-times case of NFR14 (100,000 audits a month, about 150,000 records held). Family calls scale with the web app. The record store stays one database. The quality view is the first thing to slow down.

## Sources

- Requirements and the load model: `construction/feedback-insights/nfr-requirements/scalability-requirements.md` (NFR14.1 to NFR14.5).
- Workflows: `construction/feedback-insights/functional-design/functional-spec.md`.
- Tables, guarded writes and pools: `security-design.md` and `performance-design.md` in this folder.
- Answers Q1 and Q2: `nfr-design-questions.md` in this folder.

## 1. Scaling approach

| Part | How it scales | Why that is enough |
|---|---|---|
| Feedback routes | Run in every web app process. No in-process state except the late-write guard, whose wait is a courtesy; the guarded writes keep deletion safe across processes (security design, section 3) | The burst target of 3,000 calls a minute is 50 a second across all processes |
| Rate counter | One counter per session and minute in the session store, through `incrementIfOpen` | It is correct across processes and needs no shared memory |
| Session-keyed rows | Grow with live sessions only and are deleted with each session (NFR14.5) | No long-term growth |
| Record store | One PostgreSQL-compatible database, no sharding, no read replica | 150,000 records and about 3.6 million group rows at typical sizes, or about 11 million in the heavy mix, fit one database (performance design, section 3). A replica would also be a copy to delete (NFR8.6) |
| Insurance Check total | One row, one atomic `count = count + 1` | 50 at the same moment wait on one row lock for a few milliseconds each (NFR14.4) |
| Deletion job | One run at a time in the worker (the job runner never overlaps runs) | About 2 records fall due a minute at the 10-times case; a 24-hour backlog of 2,000 clears in 4 batches |
| Quality view | One query per request, by a few staff | Section 3 of the performance design |

## 2. Load distribution

- Family calls are spread by the host's load balancer across web app processes. No session affinity is needed.
- The deletion job and `endSession` resumed by `idleSweep` run in the worker. Store attempts at close run where `endSession` runs.
- With long-lived processes, each process has its own small pool per role (performance design, section 5). So the record store sees at most 7 connections per web app process plus 4 per worker. At 4 web processes that is under 40 connections, inside most plans' limits.
- With short-lived instances, such as a serverless host, the number of instances is not bounded (R-12). Then each instance's pool is 1 per role, a connection pooler sits in front of the record store, and the server's connection limit per role caps the total (security design, section 2). The connections ticket below catches growth either way. Infrastructure Design states which case applies.

## 3. Capacity thresholds

These tickets go to the builder before a limit is reached (observability design):

| Measure | Threshold | First action |
|---|---|---|
| Records held | over 200,000 | Re-run the NFR1.2 timing test at the new size |
| Record store size | over 70% of the plan's limit, against the corrected planning figure of about 13 GB at the 10-times case | Choose a larger plan. A paid plan may be needed at the 10-times case (NFR14.2) |
| Group rows per record | average over 50 | Re-run the NFR1.2 timing test with the measured shape |
| Quality view time | 95th percentile over 4 s over a day with at least 20 requests | Build the pre-approved summary-table fallback (performance design, section 3) |
| Feedback calls | over 2,000 a minute for 10 minutes | Check the number of web app processes against the NFR14.1 load test |
| Record-store connections in use | over 70% of the store's limit | Lower the pool sizes, or add the pooler if it is not already there |

## 4. Growth past the 10-times case

These are noted, not designed:

- partitioning `records` by delete-by month, so deletion drops whole partitions;
- moving the quality view to a read replica. A replica would need the same deletion and restore-history rules as the main store.

Either would be a new design decision.

## Assumptions & Open Questions

- The host can run more than one web app process behind a load balancer. Infrastructure Design confirms this. [assumption]
- The connection count for long-lived processes assumes up to 4 web app processes. Infrastructure Design sets the real number, or confirms the short-lived case with a pooler. [assumption]
