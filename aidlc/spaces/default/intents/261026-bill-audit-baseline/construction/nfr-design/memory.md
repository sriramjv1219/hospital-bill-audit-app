<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs. Add observations at the review step, not by editing here directly.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-08T09:21:24Z — contracts: produced only security-design and traceability for this spec unit, as the stage's per-kind outputs specify; logical components are listed for service, ui and library units only.
- 2026-11-30T07:45:37Z — bill-analysis: library unit produces only security-design and logical-components, so speed, capacity, availability and alert patterns required by D-CD11 were designed in numbered sections of security-design.md.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-08T09:21:24Z — contracts: with only one open question, asked it directly instead of first asking how the user wanted to answer (guided, file or chat); the answer and summary confirmation were still recorded as usual.
- 2026-12-06T16:18:56Z — accuracy-runner: Q3 answer B (Docker defaults) clashed with approved NFR7.1 (only output folder and temp area writable); follow-up Q3a A kept B and added only read-only system files.
- 2026-12-13T12:45:15Z — test-set-quality: the sandboxed PDF renderer (Q1 A) relaxes NFR7.7(b) from "never parsed by this unit" to "never parsed by the app or worker process"; listed for the founder at the gate.
- 2026-12-13T12:45:15Z — test-set-quality: added a fifth file prefix health/ and a render role beyond the approved four prefixes and role matrix, plus ExportArchive fileKey and lastProgressAt and BillFile renderedAt.
- 2026-12-23T20:33:22Z — case-processing: the read budget starts when a job becomes the earliest reading job on its worker, making Q2 A's 'when its first page gets a reader' exact; also changes BR3.2, W4 step 2 and the contract read-limit row, listed for the gate.
- 2026-12-23T20:33:22Z — case-processing: Q3 A's 'two renewals in a row can fail' corrected to one missed or slow renewal (a store call with all tries is about 21 s).

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-08T09:21:24Z — contracts: chose an in-process per-session guard for late writes in the skeleton over store-level atomic checks, because skeleton stores are in memory in one process; real stores must replace it with an atomic store check.
- 2026-11-30T07:45:37Z — bill-analysis: warm recycled reader pool (Q1 A) chosen over a process per page; model load time would have consumed the page budget, and recycling every 200 pages limits cross-page residue.
- 2026-12-06T16:18:56Z — accuracy-runner: no memory, CPU or process limits (Q3 B); a runaway reader is bounded only by Docker Desktop's VM, accepted for simplicity on an offline tool.
- 2026-12-06T16:18:56Z — accuracy-runner: an interrupted run writes nothing and restarts (Q2 A), trading lost hours for result files that always come from one complete run.
- 2026-12-13T12:45:15Z — test-set-quality: pages are pre-rendered by a 1-minute job, with an on-demand render of about 3 s for a page not yet rendered; chosen over keeping a browser PDF viewer, which the sandbox header would break.
- 2026-12-13T12:45:15Z — test-set-quality: deleting export archives was given to the web credential (Q2 A) rather than only the job, so an archive goes as soon as its last part is served.
- 2026-12-13T12:59:02Z — test-set-quality: after the first design check, an archive is deleted once every part number has been served; a lost response for the final part means a rebuild, accepted to keep immediate deletion.
- 2026-12-13T12:59:02Z — test-set-quality: export builds get a generation number and a key per generation, so a taken-over build can never overwrite or finish over a newer one; this costs one extra column and per-generation keys.
- 2026-12-23T20:33:22Z — case-processing: reader sharing (Q2 A) claims in arrival order with no admission rule; readers serve the earliest reading job first. Two 60-page photographed bills on one worker will time out the second job, accepted as rare and measured by the first-look alerts.
- 2026-12-23T20:33:22Z — case-processing: deletion is serialised against new work by a per-session transaction advisory lock plus a 24-hour closed-session marker; a transaction lock works behind a transaction pooler, unlike the session-held locks Q4 rejected.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-08T09:24:40Z — contracts: the design check passed with two major points to weigh at the gate: the late-write guard waits for in-progress writes with no time bound and needs a guaranteed release when a write fails; and the logger can still leak through stack-trace properties, a temp-folder name derived from the session ID, and process output the log-scan test does not cover.
- 2026-11-08T09:24:40Z — contracts: minor points from the same check: chunk-size cap for binary bodies, Origin check keyed on method rather than a handler flag, the deletion-list design belongs in this document too, and in-memory stores need one process-wide holder under Next.js route bundling.
- 2026-12-06T16:18:56Z — accuracy-runner: R-09 from the requirements review is closed in design section 2 (every bill file is regenerated and compared); U10 must treat the photo figure as measured only when good-quality photo coverage is above 0.
- 2026-12-13T12:45:15Z — test-set-quality: whether the chosen host can block outbound network for the renderer child process is left to Infrastructure Design.
- 2026-12-13T12:59:02Z — test-set-quality: the first design check (NOT-READY, 5 Major) found the export/withdrawal race open, files left with no record, render throughput too low and the sandbox overstated; network blocking and an OS memory limit for the renderer are now conditions of Infrastructure Design, with the residual risk stated for the founder.
- 2026-12-06T16:28:01Z — accuracy-runner: design check passed on the second pass (first pass NOT-READY on the read-only root's temp, home and cache folders and /dev/shm, now fixed); two minor points left for the gate: the threat table's privilege row omits /dev/shm, and the test does not say how it shows /reader-tmp and /dev/shm are gone after the run.
- 2026-12-23T20:33:22Z — case-processing: design check READY on the second pass (first pass NOT-READY, 7 Major: role grants, lease-check takeover, deletion race, step-limit states, job-limit start, run-lock handover and skipped ticks; all fixed). Four Minor points carried: R-13 stale NFR1.5 trace target, R-14 no document-intake calls after a cancel on the marker path, R-15 time limit for the lease check's release calls, R-16 a reader is free only when its dropped call settles.
