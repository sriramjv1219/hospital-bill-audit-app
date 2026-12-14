<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs. Add observations at the review step, not by editing here directly.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-30T09:55:39Z — bill-analysis: library unit produces only cicd-pipeline.md, so the hosting requirements D-CD11 calls for (store, secret store, reader isolation, region, supervisor) were written as a requirements table in it rather than named services, because hosting is not decided.
- 2026-12-06T17:02:41Z — accuracy-runner: a never-deployed packaging unit; 'infrastructure' is the builder's Mac, Docker Desktop and one unpublished image, and 'monitoring' is the run log, launcher summary and exit codes.
- 2026-12-13T13:19:15Z — test-set-quality: kept "started for one file at a time" from the NFR design after making the renderer an image, by a warm pool of 2 single-use renderers per process, so container start-up stays off the request path.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- bill-analysis: review 1 led to key retirement moving out of the worker into its own process and identity (CN-IF1), which supersedes the NFR design step where every process destroyed keys at reload. Recorded as a change note for the Code Generation plan and the NFR design gate.
- 2026-12-13T13:19:15Z — test-set-quality: one private file area became two buckets (versioned pages bucket for bills/, unversioned working bucket), because stores version whole buckets and a versioned quarantine would keep unredacted originals past 7 days (Q3 A); the renderer child became its own image with no network and 1 GiB (Q4 A); the 500-bill file-area figure was corrected to about 10 GB (the 6 GB in scalability design and the 7 GB in the questions file left out the fixed quarantine and export parts).

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-13T13:19:15Z — test-set-quality: kept the job, export and render credentials in one worker process (separated by module and an ESLint rule) instead of splitting processes; the web app already reads every prefix and untrusted files open only in the credential-free renderer, so a split buys little for its cost.
- 2026-12-13T13:19:15Z — test-set-quality: own database server (Q2 A) over sharing the library server, accepting that a third server may be the paid part, so a test-set restore never rolls back the library or access log.
- 2026-12-13T13:30:17Z — test-set-quality: after review 1 (NOT-READY, 2 Major), gave the timing tests their own always-reporting job and put the alert tests in the Jest job; the renderer is now built once, tested, then signed and pushed as that same image with a signed test attestation; the export role got a 15 s statement limit so its 10 s lock wait is real; claims are serialized with a transaction-level advisory lock; new originals are refused at 95% of the working quota rather than planning for the 75 GB permitted maximum.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- bill-analysis: review 2 was READY with R-04 (Major: publishedDigest follow-up pull request re-triggers publishing, workflow-token pull requests skip required checks, job permissions unnamed), R-09 (Trivy accepted-findings matching), R-10 (release record retention; tag rule applies to production only) and R-11 (key-retirement retired-status source, grace period, permissions, build and tests) still open; carry them into this unit's Code Generation plan.
- 2026-12-06T17:02:41Z — accuracy-runner: NFR Design review points R-11 (threat row omits /dev/shm, frozen file) and R-12 (how the test proves in-memory places are gone, now settled in cicd-pipeline section 3) carried to the stage approval.
- 2026-12-06T17:10:14Z — accuracy-runner: design check passed on the second pass (first pass NOT-READY: test config match, /out ownership for nonroot on Linux runners, image recipe and build-time check-logic digest, path filter, NFR7.12 citation); two minor points left for the gate and Code Generation: add tsconfig.json to the path filter, and copy named folders only with a .dockerignore and a named generator-version source.
- 2026-12-13T13:19:15Z — test-set-quality: if the chosen web host cannot isolate the renderer, uploads and first openings of unrendered original pages move to the worker and take about a minute; the founder must hear this before such a host is chosen. The renderer image's follow-up digest pull request shares bill-analysis's open R-04.
- 2026-12-13T13:35:00Z — test-set-quality: review 2 READY; two Minors carried to the CI Pipeline stage: R-11 (registry push and signing rights sit in the same job as pull-request runs; split the publish step or grant write rights only on the `main` push path) and R-12 (the renderer launcher has no stated source, pin or hash check tying the tested launcher to the installed one).
