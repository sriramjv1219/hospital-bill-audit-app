# NFR Requirements Questions — case-processing (U5)

case-processing queues each family's check, runs its five steps on a worker (read, bill model, checks, findings, report), re-runs from the step a change needs, tells document-intake to release each original after reading, and runs every other unit's scheduled jobs on the same worker. Its design is in `construction/case-processing/functional-design/` (rules BR1 to BR9, workflows W1 to W12). This stage turns the inception non-functional requirements (NFR1 to NFR21) into measurable targets for this unit and picks its technology. The unit is tagged a service unit, so all five requirement areas apply. Most of what it needs is already settled upstream, so only the gaps below are asked.

## Already settled (not asked again)

- Speed targets from inception: the first look within 5 minutes of upload completion at the 90th percentile for typed or PDF bills and 10 minutes for photographed bills (NFR1); the full report within 15 minutes (NFR2). The urgent-case queue priority in NFR2 is Phase 1.5, so the queue has no priority (BR2.4, US11.3).
- Time limits from Contract Design: read step 4 minutes (8 with photos), 6 pages at a time; bill model 60 s; checks 60 s; findings and report one shared 60 s; whole job 15 minutes of running time; any store call 5 s with up to 3 retries; session deletion per owner 10 s (contract time-limit table, D-CD15, BR3.7, BR3.8).
- Other units' targets this unit relies on: a page is read within 22 s (PDF) or 45 s (photo) at the 99th percentile, and the worker has a pool of six reader processes (bill-analysis NFR1.1, NFR Design); bill model within 10 s and checks within 5 s (bill-analysis NFR1.2); findings and report within 5 s (findings-report NFR1.1); `pagesToProcess`, `recordReadResults` and `billModelInputs` within 500 ms (document-intake NFR1.4).
- Sizing at 10 times pilot volume: 10,000 checks a month, about 15 pages each, a busy hour at 4 times the average (NFR14), as bill-analysis and document-intake sized it. That is about 55 first runs an hour and about 830 pages an hour.
- The records are held in the project's PostgreSQL-compatible store, reached with `pg`, as for every unit (document-intake TS-1). The product is chosen with hosting (OQ2); Vercel is a working assumption only.
- No record, log, metric or alert holds bill content, and metrics carry no session, job or file ID (BR1.2, BR8.1). Log events and alert names are from the contracts' closed lists (CN-CP5).
- Family routes resolve the session through session-privacy, check the Origin header and answer `Cache-Control: no-store` (D-CD8, FR2.10). Browser-to-server calls are REST route handlers described with OpenAPI.
- Coverage is at least 80% with Jest and Playwright on synthetic bills only (NFR20). Next.js usage reporting is off (NFR21). Every component reports a health metric and an error-rate metric (NFR18).
- No real bill reaches any environment until the founder decides residency (NFR9).
- Free tools are preferred in every choice. Where only a paid option exists, this file says so.

Applied directly as requirements (one sensible resolution each, listed in the artifacts):

- **Response targets**, measured at the server at the 95th percentile at the 10x load: `progress` within 200 ms, because it is polled every 3 s; `isPreparing` and `cancel` within 200 ms; `startJob` and `retryJob` within 1 s, because `startJob` asks `pagesToProcess` (500 ms); `deleteSessionData` within 2 s, well inside the 10 s owner limit.
- **The queue is a table in the record store**, not a separate queue product. A worker claims the oldest queued job with a row lock that skips rows another worker holds (`FOR UPDATE SKIP LOCKED`), and each change to a session's jobs is one transaction checked against `SessionProcessing.revision` (BR2.4, BR2.8). This needs no new service and keeps BR2.8 in one transaction.
- **No backups of the processing records.** They live at most as long as a session (at most about 31 minutes idle, then deletion). If the store is lost, an empty store with the current schema is in place within 2 hours, as for document-intake (its NFR3.2). Sessions in progress start their check again.
- **Availability:** processing shares the family service's 99.5% monthly availability (NFR3). A worker restarts automatically within 60 seconds. The "no worker" absence alert fires after 3 minutes without a queue gauge (BR8.2).
- **Alerts** follow the pattern document-intake chose: the builder owns every alert and is paged for each; the founder gets a weekly summary of interrupted jobs, failed build steps and queue-age alerts.
- **Rate limit:** `POST /processing` and `POST /processing/retry` count in the family route limit of 300 calls a minute per session; `GET /progress` at one call every 3 s is 20 a minute.
- **The worker's store role** can read and write only this unit's schema; the app's role can queue, read progress, cancel and delete, but never claim a job or write a step.

## Q1. How to handle the points carried from the Functional Design review

The Functional Design passed its second review (review-02.md), but six points were left open, plus one scenario's wording. The design was frozen once it passed, so they could not be fixed there:

- **R-06 (Major):** a protected PDF added after the first report is completed by `POST /uploads/{fileId}/password` (unlocking it), not by `POST /uploads/{fileId}/complete`. That route is not in the list of routes that queue a follow-up, so the new document is never read. The design also does not say what happens when the family removes a file (`DELETE /uploads/{fileId}`) after processing started: the report would keep that file's lines.
- **R-13 (Major):** the shared session-data registry (`contracts/server/registry/sessionKeyed.ts`) lists only `ProcessingJob` for this unit. The design also deletes `SessionProcessing`, so the start-up wiring check fails until the registry gets a change note.
- **R-14:** case-processing is not in the list of units that may register log value checks (`LOG_VALUE_UNITS`), so its `reasonCode` check cannot be registered, and its failure codes would be dropped from the logs.
- **R-15:** a few paths can still leave originals held until session end: a job resumed at the read step that fails before the step starts again (the rule version cannot be read, or the 15-minute limit passes); and a worker that stops between ending a job and releasing its files. The order of the two is not stated. Also, when a lease runs out between two steps, the step to resume from is not defined.
- **R-16:** one rule's test condition (BR2.9's violation clause) would wrongly fail a correct retry. It should read "a run starting later than the failed job's retry start".
- **R-17:** what happens when recording a page's result (`recordReadResults`) fails is not stated.
- **S20:** the scenario still says deletion waits for writes under way, which no longer matches BR9.1 and S31 (deletion answers at once).
- The reviewer also could not check that the other units the worker calls refuse a late write once a session's deletion has started, now that cancel no longer waits.

Some of these are quality targets this stage can set as requirements. The rest only change the design's wording.

A. (Recommended) Settle these here as requirements:
   - R-06: the report always reflects the family's current files. Both completion routes (`/complete` and `/password`) queue a read of that file once processing has started, and removing a file after processing started queues a rebuild from the bill model. The route list is extended by a change note entered in Code Generation.
   - R-13: `SessionProcessing` is added to the session-data registry by a change note, so the deletion list is complete and the wiring check passes.
   - R-14: case-processing joins `LOG_VALUE_UNITS`, so the `reasonCode` values are checked and kept.
   - R-15: every original a job took for reading is released however the job ends, except cancellation, also when a resumed job fails before its read step starts again. The release calls are made before the step that ends the job, so a stop between them leaves the job running and the lease check finishes it. A lease that runs out between steps resumes from the first step not done.
   - R-17: a page whose result cannot be recorded after the store's retries counts as failed, its file is still released, and the job carries on.
   - The late-write check: an integration test in Build and Test shows that every unit the worker calls refuses a write once the session's deletion has started.

   Correct the rest at the Functional Design approval and carry them to Code Generation as explicit items: R-16's wording and S20's wording.

   Reason: each settled point is a measurable guarantee (no lost document, complete deletion, no original held too long) that tests can check, while R-16 and S20 are wording only.
B. Reopen the Functional Design to fix all of them there, with a third design review.
C. Carry every point to Code Generation unchanged.
X. Other (please specify)

[Answer]: A

## Q2. How many jobs run at once, and on how many workers

The design leaves `maxConcurrentJobs` (jobs one worker runs at once) to this stage (BR2.5). Each worker has six reader processes, shared by all the jobs it runs (bill-analysis NFR Design). At the 10x load, the busy hour brings about 55 first runs and about 830 pages, and a typical job takes about 1 to 2 minutes. bill-analysis sized the reading for two workers at that load. The worker must run the self-hosted reader, so it cannot run on serverless functions; an always-on host with enough CPU is likely a paid need at the 10x size, which bill-analysis already recorded.

A. (Recommended) Two jobs at once per worker. The 10x load test runs with two workers (four jobs at once, twelve readers). At pilot volume one worker is enough, and the queue-age alert (Q3) tells the builder when to add the second. Reason: two jobs per worker keep the readers busy while one job is in its build steps, two workers match bill-analysis's sizing, and starting with one worker keeps the pilot cost down.
B. One job at a time per worker, two workers. Each job has all six readers, but at the busy hour jobs would often wait in the queue (about a minute on average), which puts the 5-minute first-look target at risk.
C. Three jobs at once on one worker only. Cheapest at 10x, but one worker's six readers cover only about 480 photographed pages an hour, and a worker restart stops all processing until it is back.
X. Other (please specify)

[Answer]: A

## Q3. How long a job may wait in the queue before an alert

The design raises `alert.case-processing.queue-age` when the oldest queued job is older than a threshold set here, below NFR1's 5 minutes, at most once per 5 minutes per worker (BR8.2). A typed bill's whole first look must fit in 5 minutes, and its read step alone may take up to 4.

A. (Recommended) Target: at the 10x load, 90% of jobs start within 30 seconds of being queued. Alert when the oldest queued job is older than 60 seconds. Reason: with four jobs at once a wait is rare, so 60 seconds is an early and quiet warning that still leaves time to add a worker before a typed bill misses 5 minutes.
B. Target 60 seconds; alert at 2 minutes. Fewer alerts, but a large typed bill that waited 2 minutes can no longer make 5 minutes.
C. Target 2 minutes; alert at 3 minutes. Least noise, but the alert would often come after the target is already missed.
X. Other (please specify)

[Answer]: A

## Q4. What happens to running jobs when the worker is restarted for a deploy

A deploy stops the worker. A job whose worker stops is resumed once from its interrupted step; a second interruption fails it with `INTERRUPTED` (BR5.2). So two deploys during one job would fail it, and every deploy would use up the job's one resume.

A. (Recommended) On a stop signal the worker stops claiming new jobs and new scheduled-job runs, lets its running jobs and runs finish for up to 5 minutes (or the longest the chosen host allows), and then exits. A job still running after that is resumed by the lease check. Worker deploys are made outside the busy hours. Reason: most jobs finish within 2 minutes, so a deploy fails no job, and no new path is added to the frozen design.
B. A stopping worker hands its running jobs back at once, as queued, without using their one resume. Deploys are fastest, but this adds a new path to the design (a change note) and a way to bypass the resume limit.
C. Nothing special: a deploy interrupts running jobs, which then resume once.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The worker host, the record store product, the logging service and the alerting service are chosen with hosting (OQ2). This stage records what each must provide. [assumption]
- The 10x sizing uses the arrival model bill-analysis and document-intake used: 10,000 checks a month, about 15 pages each, a busy hour of 4 times the average, and about 3 report builds per check (findings-report NFR14.1). [assumption]
- The lease length is set in NFR Design (BR5.1); this stage requires only that it is shorter than every step's limit and that an interrupted job is resumed within 2 minutes. [assumption]

## Summary of answers

- **Q1, the carried design points (A).** Settled here as requirements:
  - R-06: the report always reflects the family's current files. Both completion routes (`/complete` and `/password`) queue a read of that file once processing has started, and removing a file after processing started queues a rebuild from the bill model. The route list is extended by a change note entered in Code Generation.
  - R-13: `SessionProcessing` is added to the session-data registry by a change note.
  - R-14: case-processing joins `LOG_VALUE_UNITS`, so its `reasonCode` values are checked and kept.
  - R-15: every original a job took for reading is released however the job ends, except cancellation, also when a resumed job fails before its read step starts again. The release calls come before the step that ends the job. A lease that runs out between steps resumes from the first step not done.
  - R-17: a page whose result cannot be recorded after the store's retries counts as failed, its file is still released, and the job carries on.
  - The late-write check: an integration test in Build and Test shows every unit the worker calls refuses a write once the session's deletion has started.

  Corrected at the Functional Design approval and carried to Code Generation: R-16's wording and S20's wording.
- **Q2, jobs and workers (A).** Two jobs at once per worker (`maxConcurrentJobs` 2). The 10x load test runs with two workers. At pilot volume one worker is enough; the queue-age alert tells the builder when to add the second. The always-on worker host is likely a paid need at 10x, as bill-analysis recorded.
- **Q3, queue wait (A).** At the 10x load, 90% of jobs start within 30 seconds of being queued. `alert.case-processing.queue-age` fires when the oldest queued job is older than 60 seconds, at most once per 5 minutes per worker.
- **Q4, deploys (A).** On a stop signal the worker stops claiming jobs and scheduled-job runs, lets running ones finish for up to 5 minutes (or the longest the chosen host allows), then exits; anything left is resumed by the lease check. Worker deploys are made outside the busy hours.
- **Applied directly:** the points listed under "Applied directly as requirements" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
