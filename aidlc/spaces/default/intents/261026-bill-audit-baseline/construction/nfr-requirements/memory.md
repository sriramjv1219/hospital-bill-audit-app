<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs. Add observations at the review step, not by editing here directly.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-08T09:15:13Z — contracts: produced only security-requirements and tech-stack-decisions for this spec unit, as the stage's per-kind outputs specify; speed, scaling, availability and monitoring targets are left to the service and UI units and marked N/A in traceability with reasons.
- 2026-11-30T06:53:08Z — bill-analysis: as a library unit only security-requirements and tech-stack-decisions are produced, so the speed, accuracy, capacity and monitoring targets D-CD11 requires were written in their own section of security-requirements.md rather than in separate files.
- 2026-12-13T12:04:03Z — test-set-quality: the carried review points R-12, R-13 and R-14 are put to the user as Q1; R-14 (two promotions of one check at once) is offered as a requirement here because the design is frozen after its READY review, and R-12/R-13 are offered for the Functional Design approval, as was done for feedback-insights.
- 2026-12-13T12:12:20Z — test-set-quality: a restore must re-apply every deletion, not only withdrawals, so reliability NFR3.3 needs the deletion event of carried point R-13 and a daily copy of withdrawal and deletion IDs to the founder's storage; PDF pages are checked for one page, no encryption, no embedded files and no JavaScript, read as part of 'checked by content'.
- 2026-12-20T12:21:31Z — document-intake: the ten review points carried from Functional Design were split as in test-set-quality: the race, the deletion list, renderer safety, orientation, order, atomic completion and the lock became requirements here; R-03, the rest of R-06, R-09's page number, R-16's positions, R-18 and R-19 go to the Functional Design approval and Code Generation as listed in security-requirements.


## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-08T09:15:13Z — contracts: added NFR12.1 (an automated accessibility check on the stand-in screens) although full accessibility belongs to family-ui, so the skeleton's screens are not exempt from WCAG checks.
- 2026-12-06T15:50:35Z — accuracy-runner: the founder cannot create a separate computer account (Q1 Other), so the runner's test-set folder sits just above the repository, inside the AI assistant's reach; it is limited to synthetic bills and real bills are refused until a home outside the assistant's reach is recorded (Q1a A).
- 2026-12-13T12:12:20Z — test-set-quality: NFR16.2 (a drift flag when a figure falls more than 5 points between runs) was added while writing and is not in the questions file's 'applied directly' list; raise it at the stage gate.
- 2026-12-13T12:22:57Z — test-set-quality: after the design check, NFR16.2 (drift threshold) was removed instead of carried, because BR9.4 has none and the 10-run trend already shows drift; the daily founder copy of deletion IDs was dropped in favour of re-applying withdrawals from rules-access's access log after a restore.
- 2026-12-20T12:21:31Z — document-intake: added beyond the answers and listed in security-requirements for the gate: a 2-hour recovery time for a lost intake store (from the 99.5% budget), ALREADY_UPLOADED reused for a second pending replacement, JPEG quality of at least 92, a pixel limit of at least 50 megapixels, a start-up check refusing the production profile with the beta on, three extra alerts (renderer failures, quota at 80%, error rate) and a 200-session cap per sweep run.


## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-08T09:15:13Z — contracts: chose zod 4's built-in JSON Schema output for the OpenAPI documents over a dedicated zod-to-OpenAPI library, to avoid a dependency; the cost is a small script that adds paths and responses.
- 2026-11-30T06:53:08Z — bill-analysis: free self-hosted reader first (Q1 A) trades possible photo accuracy and a heavier worker host for zero per-page cost and no outside data processor; digital PDFs read from their text layer to protect the 95% PDF target.
- 2026-12-06T15:50:35Z — accuracy-runner: the reader runs inside the runner's own no-network container instead of its separate reader container, to avoid starting a container from inside another; isolation still holds because the whole container has no network (bill-analysis NFR7.5). NFR Design to confirm.
- 2026-12-13T12:12:20Z — test-set-quality: Q4 A asks for step-up on every export part, but the step-up window is 10 minutes, so one archive is capped at 1 GiB with a resume after a fresh second factor, and the runner's real-bill mode reads several archives as one run (CN-TQ4); the alternative of a longer-lived download grant was not taken because it would weaken the confirmed answer.
- 2026-12-13T12:22:57Z — test-set-quality: after the design check, the export cap went from 1 GiB to 2 GiB so any one bill (at most about 1.5 GB) fits; per-part checks write no access-log entry (one entry per export download instead), which needs rules-access changes CN-TQ5 and CN-TQ6; all additions beyond the answers are listed in security-requirements for the approval step.
- 2026-12-20T12:21:31Z — document-intake: WebAssembly qpdf and libheif inside the renderer (Q4 A) keep its no-other-program isolation and host independence, at the cost of builds from smaller projects than the native programs and possibly slower cuts; NFR Design confirms the packages and measures the 60-page, 25 MB cut against the 35 s target.


## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-08T09:18:06Z — contracts: the design check passed but noted that NFR7 and NFR8 are only partly covered here (encryption, staff sign-in, role-based access, access logging, security testing and 3-month consented retention belong to the service units); traceability marks them OK without saying so. Raise at the stage gate.
- 2026-12-06T15:50:35Z — accuracy-runner: the home for real bills (for example a separate machine) is not chosen and must be before the first real bill; test-set-quality (U10) must record the result file's fingerprint at import and show it at promotion (NFR7.5).
- 2026-12-13T12:12:20Z — test-set-quality: Content-Security-Policy sandbox may stop the browser's PDF viewer; NFR Design falls back to server-rendered PNG pages if the end-to-end test shows it.
- 2026-12-20T12:21:31Z — document-intake: whether the chosen store product can exclude one schema from backups is checked in Infrastructure Design; if not, the intake records get a database of their own with backups off.
