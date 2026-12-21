# Code Summary: document-intake (U3)

Code Generation for the whole unit, in four groups of the approved plan:

- Group 1 (Bolt 27, Steps 1 to 25), commit `344901a` (#14);
- Group 2 (Bolt 28, Steps 26 to 38), commit `92ae60c` (#15);
- Group 3 (Bolt 29, Steps 39 to 50), commit `b44f2eb` (#16);
- Group 4 (Bolt 30, Steps 51 to 64), uncommitted, waiting for the founder's review and commit.

Method: test-after, as the plan's Testing Contract says. Each layer was implemented first, then its tests were written and run. The unit has no screens, because family-ui (U8) builds them. Its frontend slot holds end-to-end route checks on the production build. Every test file and fixture is synthetic and made by script. No real bill was used anywhere.

## What was built

### Group 1 (Bolt 27): uploads, stores and the renderer's intake modes

- **Contracts.**
  - The C8 additions from CN-DI2 and the CN-DI3 IDs (`DocumentId`, `ChecklistId`).
  - The CN-DI4 interfaces `SessionLiveness` and `BetaConsentLookup`, with their stand-ins.
  - A shared migration runner.
  - The renderer protocol, moved to `contracts/server/renderer/`.
- **Stores.**
  - The data model.
  - In-memory and PostgreSQL record stores, with migration 0001 and the roles.
  - The S3 byte store and its bucket policies.
  - Renderer permits and the streaming intake client.
- **Renderer (CN-DI5).**
  - The intake modes: qpdf clean and split, photos and HEIC.
  - The intake socket and service, sharing the renderer slice.
- **Uploads.**
  - The bill stage, announce, 4 MiB chunks, completion, removal, the file list and the rate limit.
- **CI.**
  - The intake database and bucket, the renderer's intake modes, the launcher units, and the end-to-end checks with the unit on.

### Group 2 (Bolt 28): document types and resumable uploads

- **Document types.**
  - The title-word table and type suggestions.
  - The family's own choice, which can apply to one file or the whole document.
  - Refinement from printed titles, not-a-hospital-document, and keep.
- **Uploads and storage.**
  - Resumable uploads.
  - Migration 0002.
- **Bill-model inputs and CN-DI1.**
  - The bill-model inputs for case-processing.
  - CN-DI1: bill-analysis joins pages by document, and the reader returns `printedTitle` and `contentFound`.
  - The check-logic digest moved from `12162b72...` to `84463d0d...`. An accuracy run is required before go-live (NFR16.1).

### Group 3 (Bolt 29): protected PDFs, reading results and re-uploads

- **Protected PDFs.**
  - Five password tries.
  - The password goes only to the renderer's standard input.
- **Reading results.**
  - `recordReadResults`, `pagesToProcess`, `pageImage`, and the first form of `releaseOriginal`.
- **Page order and re-uploads.**
  - Page order from printed numbers.
  - Re-uploads of one page into its old place, and skip.
  - Migration 0003.
- **Prompts and wiring.**
  - The checklist page prompts, first form.
  - From Step 50 the container uses the unit by default.

### Group 4 (Bolt 30): the checklist, deleting originals, the sweep, the beta, alerts and the marker test

- **Contracts (Step 51).**
  - The beta operations `betaReferenceCodes` and `confirmBetaReferenceCodesShown`, with their C1 routes `GET /beta/reference-codes` and `POST /beta/reference-codes/shown`.
  - The probe-session declaration (`contracts/server/routes/probe.ts`: `PROBE_TOKEN_HEADER`, `PROBE_TOKEN_PATTERN`) and `markProbeSession`, with `POST /probe/session`.
  - `listSessionKeyedEntities` now names UploadedFile, UploadedDocument, DocumentChecklist and IntakeRateCount.
  - Log events and labels for release, deletion, the sweep, the beta and the probe.
- **Migration 0004 (Step 53).**
  - `beta_reference_code` and the sweep's indexes.
  - Also `document_checklist.probe_session` (see decision 1).
  - Migrations 0001 to 0003 are untouched.
- **Checklist (Step 54).**
  - The fixed table for each stage, with item codes.
  - An item counts as present from the session's files, released files included.
  - `itemised-bill` is added as missing after a summary-only bill.
  - Duplicate-page and summary-bill prompts from the bill-model lists.
- **Release (Step 55).**
  - Takes the write slot, then makes the beta hand-over (in the beta only).
  - Deletes the file's bounded key space and checks that none remains, then sets `released`.
  - Answers `STORE_UNAVAILABLE`, unchanged, until every delete succeeds.
- **Session deletion and the beta (Step 56).**
  - Sets the deletion mark and cancels a hand-over under way through an abort signal. It waits at most 5 s for live writes.
  - Deletes keys first, then records, with the checklist row last.
  - `acceptBetaOriginal` gets 30 s and 3 retries, checks the mark before each try, and raises `alert.beta-handover-failed` on failure.
  - Reference codes are kept until they are confirmed shown.
- **Sweep (Step 57).** `document-intake-sweep` runs every 5 minutes. Each run:
  - takes the 200 oldest sessions and asks liveness for each (started in dev and E2E by the job driver, see the founder fixes);
  - applies the 24-hour cap with `TIMED_OUT`;
  - restarts stuck cuts;
  - finishes `cleanupPending` files (R-04), including the retry of failed key deletes;
  - expires rate counts, tickets and arrivals;
  - deletes keys that have no record;
  - logs counts and gauges only.
- **Probe, metrics and start-up checks (Step 58).**
  - A probe-only session needs `DOCUMENT_INTAKE_PROBE_TOKEN`. The token comes from the environment or the secret store and is compared in constant time.
  - Probe calls are labelled `intakeProbe: yes`.
  - `scripts/document-intake/probe.ts` (`npm run document-intake:probe`) refuses to run without the token and base URL, and always ends its session.
  - The sweep sets the health gauges.
  - `intakeStartupChecks` refuses the beta in the launch profile, and refuses a start without a residency decision in force.
- **Routes and alerts (Step 60).**
  - The three new route files, re-exporting `FAMILY_API`. OpenAPI was regenerated.
  - `monitoring/alerts/document-intake.yml` holds rules (a) to (l).
  - The evaluator moved to `scripts/lib/check-alerts.ts`. It gained the condition kinds `ratio` and `low-volume`, and new options on `absent`, `gauge` and `consecutive`.
  - Both units' scripts are thin wrappers over it. test-set-quality's alert tests are unchanged and pass.
- **Tests (Steps 59, 61, 62 and 63).**
  - Unit tests for the checklist, release, session deletion, the beta, the sweep, start-up, the probe, Group 4 contracts, routes and alerts.
  - Database tests for deletion order and the sweep, run against PostgreSQL and the local S3 server.
  - `tests/e2e/document-intake/bolt30.spec.ts`.
  - The marker test, `tests/unit/document-intake/marker/marker.test.ts`. It runs with the real child-process renderer in the stage 1 Jest job.
- **Final steps (Step 64).**
  - **Stand-in removed.** `contracts/standins/documentIntake.ts` and its test were deleted, as was the architecture test that guarded its imports. `boundaries.test.ts` stays.
  - **Port 3102 server folded in.** The separate port-3102 end-to-end server is now part of the main server; `INTAKE_BASE_URL` is `BASE_URL`. Each intake spec still ends its sessions, so no check was weakened.
  - **CI.** `test:db` gains `tests/db/document-intake`. The generic database step leaves those tests to the dedicated in-band intake step.

## Founder fixes after the Group 4 review

1. **The sweep runs in dev and E2E (Q11 A).**
   - `instrumentation.ts` `register()` starts the contracts job driver once per Next.js server process over the container's JobRunner. This Next.js version supports `register()` for the Node.js runtime (`node_modules/next/dist/docs/01-app/02-guides/instrumentation.md`).
   - The rules are in `contracts/standins/devJobDriver.ts`. The driver starts only when `NEXT_RUNTIME` is `nodejs` and the profile is `skeleton` (`next dev`, and the Playwright production build). It never starts during `next build`, in the `launch` profile, in production without a stated profile, or under Jest.
   - It is held as a process singleton, so there is one driver per process, and `stopDevJobDriver` stops it. Its interval is unref'd. The container is built on the first tick, not at start-up.
   - `document-intake-sweep` now runs every 5 minutes there, and the other registered jobs run on their own intervals.
   - All ten registered jobs ran with no fault on a skeleton production server started by hand. With the beta off in E2E, the quarantine and render jobs find nothing to do, and the idle sweep only ends sessions idle for 30 minutes. So the driver runs every job, not just the sweep.
2. **The beta try timer is cleared.** `Sleep` takes an optional `AbortSignal`, and `realSleep` clears its timer when the signal aborts. `oneTry` passes its 30 s wait a signal of its own and aborts it in `finally`, so the timer is cleared once the sink answers, the try times out, or the deletion cancels it. Fake sleeps in tests keep working and stay deterministic.

## Decisions and deviations

1. **The probe mark is a column.** Migration 0004 adds `document_checklist.probe_session`. Only the session's checklist row exists in both the web and the worker process, so the probe mark must live there for both to see it. The plan named only `beta_reference_code` and indexes.
2. **The probe route records what a session needs.** `POST /probe/session` records a synthetic consent, a declaration and the bill stage `at-discharge`. Without them, announce answers `BILL_STAGE_REQUIRED`. If any step fails, the session is discarded.
3. **Where production gets the residency decision is open.** `intakeStartupChecks` takes the decision as an input. The container cannot read test-set-quality's decision synchronously, and it never runs in the launch profile, so it runs `checkLaunchBeta` only.
4. **The marker test leaves out one segment.** The renderer's answer carries the page-1 text by design (BR6.2), so the test checks the answer headers, the stores, logs, answers and the temporary folder, but not that page-1 text segment.
5. **Beta reference codes cover released files only.**
6. **`cleanupPending` lowers the attempt number by one only.**
7. **The late chunk is answered as built (W15).**
   - During deletion it answers `SESSION_INVALID`; afterwards it answers `NOT_FOUND`.
   - The 24-hour closed-session marker was not built.
8. **Inception edit.** `inception/contract-design/contract-summary.md` gained:
   - the C1 paths `/beta/reference-codes`, `/beta/reference-codes/shown` and `/probe/session`;
   - the C8 operations `betaReferenceCodes`, `confirmBetaReferenceCodesShown` and `markProbeSession`.

   The OpenAPI and coverage tests read their paths from this file.

9. **No packages changed in Group 4.**
10. **The logic digest is unchanged.** `npm run check:logic-digest` is still `84463d0d0b0e9579162ef34cb1e94933edf26b6c4358bd986fee86fd293888bf`.

## Open points for the founder

- **Hosting needs paid plans (infra R-01).** The renderer's memory, at least 2 web processes, an always-on worker, the probe, paging, and 30-day logs on no-training terms mean no free host fits.
- **The residency decision in production (decision 3).**
- **The marker test's page-1 text segment (decision 4).**
- **The 24-hour closed-session marker for late chunks (decision 7).**
- **The sweep batch can be held up.** "The 200 oldest sessions" can be held up by old sessions that are still live.
- **NFR16.1.** An accuracy run on the Labelled Test Set must pass before CN-DI1 goes live.
- **Deferred items.** The lifecycle rule (NFR3.10), the third-party security test (NFR7.13) and the load and stress tests (NFR14.1, NFR14.3) belong to Environment Provisioning, a founder purchase, and Build and Test.

## Checks (Group 4 working tree, after the founder fixes)

| Check | Result |
|---|---|
| `npx jest tests/unit/document-intake --coverage --collectCoverageFrom='units/document-intake/**/*.ts'` | 47 suites, 732 tests passed; lines 96.19% |
| `npx jest --coverage` | 282 suites; 4,398 passed, 1 skipped (the existing rules-access FULL timing test); lines 92.62% |
| `npm run test:db -- --testPathIgnorePatterns=tests/db/document-intake` | 275 passed, 2 skipped |
| `npx jest --config jest.db.config.ts --runInBand tests/db/document-intake` | 58 passed |
| `npx jest -c jest.renderer.config.ts tests/renderer` | 16 suites passed, 2 skipped (environment-gated); 165 passed, 13 skipped |
| `CI=1 npm run test:e2e` | 114 passed (44.6 s, so the driver's first 60 s tick may fall after the last test) |
| Skeleton production server started by hand on port 3197 | after the first tick, all ten registered jobs logged `scheduled-job.ran`, `document-intake-sweep` included, with no fault |
| Marker test | passed (real renderer) |
| `npm run lint`, `typecheck`, `format:check` | clean |
| `openapi:check`, `check:versions`, `renderer:lock`, `reader:lock` | pass |
| `check:logic-digest` | `84463d0d...888bf`, unchanged |
| Traceability sensor | pass, 0 findings |

## Records

- `traceability.json` covers 59 acceptance criteria, 64 rule IDs and 70 NFRs: 174 OK, 15 N/A and 4 Deferred.
  - The 59 acceptance criteria are the 45 of the unit's 11 stories plus the document-intake parts of US3.9, US6.7, US7.3 and US9.5.
  - The 64 rule IDs are the 62 of `rules.md` plus bill-analysis BR1.6 and contracts BR5.9.
  - It also records change notes CN-DI1 to CN-DI5 with their commits.
- `source-manifest.json` lists the 282 application paths created, modified or deleted across the four groups. It leaves out `aidlc/` records and an untracked `.claude/launch.json` that this build did not write.
