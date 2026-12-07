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

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-08T09:21:24Z — contracts: chose an in-process per-session guard for late writes in the skeleton over store-level atomic checks, because skeleton stores are in memory in one process; real stores must replace it with an atomic store check.
- 2026-11-30T07:45:37Z — bill-analysis: warm recycled reader pool (Q1 A) chosen over a process per page; model load time would have consumed the page budget, and recycling every 200 pages limits cross-page residue.
- 2026-12-06T16:18:56Z — accuracy-runner: no memory, CPU or process limits (Q3 B); a runaway reader is bounded only by Docker Desktop's VM, accepted for simplicity on an offline tool.
- 2026-12-06T16:18:56Z — accuracy-runner: an interrupted run writes nothing and restarts (Q2 A), trading lost hours for result files that always come from one complete run.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-08T09:24:40Z — contracts: the design check passed with two major points to weigh at the gate: the late-write guard waits for in-progress writes with no time bound and needs a guaranteed release when a write fails; and the logger can still leak through stack-trace properties, a temp-folder name derived from the session ID, and process output the log-scan test does not cover.
- 2026-11-08T09:24:40Z — contracts: minor points from the same check: chunk-size cap for binary bodies, Origin check keyed on method rather than a handler flag, the deletion-list design belongs in this document too, and in-memory stores need one process-wide holder under Next.js route bundling.
- 2026-12-06T16:18:56Z — accuracy-runner: R-09 from the requirements review is closed in design section 2 (every bill file is regenerated and compared); U10 must treat the photo figure as measured only when good-quality photo coverage is above 0.
- 2026-12-06T16:28:01Z — accuracy-runner: design check passed on the second pass (first pass NOT-READY on the read-only root's temp, home and cache folders and /dev/shm, now fixed); two minor points left for the gate: the threat table's privilege row omits /dev/shm, and the test does not say how it shows /reader-tmp and /dev/shm are gone after the run.
