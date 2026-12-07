<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs. Add observations at the review step, not by editing here directly.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-08T09:15:13Z — contracts: produced only security-requirements and tech-stack-decisions for this spec unit, as the stage's per-kind outputs specify; speed, scaling, availability and monitoring targets are left to the service and UI units and marked N/A in traceability with reasons.
- 2026-11-30T06:53:08Z — bill-analysis: as a library unit only security-requirements and tech-stack-decisions are produced, so the speed, accuracy, capacity and monitoring targets D-CD11 requires were written in their own section of security-requirements.md rather than in separate files.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-08T09:15:13Z — contracts: added NFR12.1 (an automated accessibility check on the stand-in screens) although full accessibility belongs to family-ui, so the skeleton's screens are not exempt from WCAG checks.
- 2026-12-06T15:50:35Z — accuracy-runner: the founder cannot create a separate computer account (Q1 Other), so the runner's test-set folder sits just above the repository, inside the AI assistant's reach; it is limited to synthetic bills and real bills are refused until a home outside the assistant's reach is recorded (Q1a A).

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-08T09:15:13Z — contracts: chose zod 4's built-in JSON Schema output for the OpenAPI documents over a dedicated zod-to-OpenAPI library, to avoid a dependency; the cost is a small script that adds paths and responses.
- 2026-11-30T06:53:08Z — bill-analysis: free self-hosted reader first (Q1 A) trades possible photo accuracy and a heavier worker host for zero per-page cost and no outside data processor; digital PDFs read from their text layer to protect the 95% PDF target.
- 2026-12-06T15:50:35Z — accuracy-runner: the reader runs inside the runner's own no-network container instead of its separate reader container, to avoid starting a container from inside another; isolation still holds because the whole container has no network (bill-analysis NFR7.5). NFR Design to confirm.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-08T09:18:06Z — contracts: the design check passed but noted that NFR7 and NFR8 are only partly covered here (encryption, staff sign-in, role-based access, access logging, security testing and 3-month consented retention belong to the service units); traceability marks them OK without saying so. Raise at the stage gate.
- 2026-12-06T15:50:35Z — accuracy-runner: the home for real bills (for example a separate machine) is not chosen and must be before the first real bill; test-set-quality (U10) must record the result file's fingerprint at import and show it at promotion (NFR7.5).
