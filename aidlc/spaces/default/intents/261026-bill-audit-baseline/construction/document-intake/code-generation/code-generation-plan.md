# Code Generation Plan — document-intake (U3), Bolts 27, 28, 29 and 30

This plan builds document-intake in four parts, one per Bolt of M6 that belongs to this unit:
- **Group 1 (Bolt 27: US2.1, US2.11, US2.3):**
  - the "When are you checking?" answer and real uploads with the 20-file, 25,000,000-byte and 60-page limits;
  - the record store and byte store, the renderer permits and the intake renderer client;
  - the renderer's intake modes, with PDF cutting and cleaning, photos and HEIC;
  - the separate intake launcher.
- **Group 2 (Bolt 28: US2.4, US2.10):**
  - document types: the title-word table, suggestions, family corrections, refinement from printed titles, not-a-hospital-document and confirm-type;
  - resumable 4 MiB uploads with the file list;
  - the cross-unit change CN-DI1, in which bill-analysis joins pages by document and the reader returns the printed title.
- **Group 3 (Bolt 29: US2.8, US2.5, US2.6):**
  - password-protected PDFs;
  - reading results, page order, missing and duplicate pages;
  - re-uploads of unreadable or failed pages, and skipping them.
- **Group 4 (Bolt 30: US2.7, US2.9, US7.5):**
  - summary-bill help and the document checklist;
  - release of originals after reading, session deletion and the clean-up job;
  - the closed-beta hand-over, metrics and alerts, the probe path and the marker test.

The unit replaces the stand-in `contracts/standins/documentIntake.ts` behind the same contracts. That stand-in already deletes originals for real, and no step may weaken that. Each group is generated as its own pass and ends with a founder review stop and a founder commit (Q1). Within each group the steps follow the Testing Contract: implement a layer, then write and run its tests. The unit has no screens, because family-ui (U8) builds them, so the frontend slot holds end-to-end route checks on the production build. Synthetic, script-generated files only, ever. No real bill is placed anywhere, in any environment, by any step.

## Sources

- Stage rules: `.claude/aidlc-common/stages/construction/code-generation.md` (Steps 1 and 2).
- Functional design: `construction/document-intake/functional-design/`:
  - `functional-spec.md` (W1 to W16, section 2a, S1 to S27, section 10 change notes CN-DI1 to CN-DI5, section 13 RF1 and RF2);
  - `rules.md` (BR1.1 to BR11.2);
  - `entities.md`;
  - `reviews/`.
- NFR requirements: `construction/document-intake/nfr-requirements/` (NFR1.1 to NFR21.1, TS-1 to TS-11, the alert table).
- NFR design: `construction/document-intake/nfr-design/`:
  - `reliability-design.md` (completion steps 1 to 10, the lock, answers by state, chunks, the pending-replacement index, deletion, the sweep);
  - `security-design.md` (data inventory, key layout, content checks, the renderer forms, PDF cutting steps 1 to 7, the protocol, the route-test record, producer-style PDFs, deletion order, the wording-changes and additions lists);
  - `performance-design.md`, `scalability-design.md` (permits, tickets, burst definition), `observability-design.md` and `logical-components.md` (LC-1 to LC-12);
  - `reviews/review-02.md`.
- Infrastructure design: `construction/document-intake/infrastructure-design/`:
  - `infrastructure-specification.md` (record store and bucket settings, the renderer, "Renderers on a host", "Corrections to the NFR Design" R-11 to R-14);
  - `monitoring-design.md` (metrics, alerts (a) to (l), SLIs);
  - `cicd-pipeline.md` (stages 1 to 11, the job changes, section 8);
  - `infrastructure-design-questions.md` (Q1 to Q4);
  - `reviews/review-01.md` (findings R-01 to R-09).
- Inception: `inception/user-stories/stories.md` (US2.1, US2.3 to US2.11, US7.5, AC3.8.3), `inception/delivery-planning/bolt-plan.md` (Bolts 27 to 30), `inception/units-generation/unit-of-work.md` (U3) and `unit-of-work-story-map.md`, `inception/contract-design/contract-summary.md` (C1, C3, C6, C8, C9, C10, D-CD3, D-CD8, D-CD9, D-CD10, D-CD16, CN-6, CN-20, CN-41, the time-limit and retry table), `inception/domain-design/components.md`.
- Precedent: `construction/test-set-quality/code-generation/code-generation-plan.md`, `unit-test-instructions.md` and `code-generation-questions.md`.
- Built code read for this plan:
  - contracts: `contracts/types/interfaces/units.ts` (C8 `DocumentIntake`), `contracts/types/interfaces/c6.ts`, `contracts/standins/documentIntake.ts`, `contracts/standins/container.ts`, `contracts/standins/familyApi.ts` (the C1 route table), `contracts/server/routes/` (`boundary.ts`, `origin.ts`, `chunkBody.ts`), `contracts/server/store/tempFileStore.ts`, `contracts/server/jobs/`;
  - routes: `app/api/uploads/route.ts`, `app/api/uploads/[fileId]/` (`route.ts`, `complete/`, `password/`, `type/`), `app/api/checklist/route.ts`, `app/api/case/bill-stage/route.ts`;
  - test-set-quality: `units/test-set-quality/render/` (`pool.ts`, `protocol.ts`, `transports/`), `units/test-set-quality/files/` (`objectStore.ts`, `keys.ts`, `inMemoryObjectStore.ts`, `s3/`), `units/test-set-quality/store/` (`migrate.ts`, `pg/`), `migrations/test-set/`, `infra/test-set/s3-policies/`, `monitoring/alerts/test-set-quality.yml`, `scripts/test-set-quality/`;
  - the renderer: `renderer/src/main.ts`, `renderer/src/render.ts`, `renderer/Dockerfile`, `renderer/launcher/hbc-renderer.socket`, `renderer/launcher/hbc-renderer@.service`;
  - repository files: `.github/workflows/checks.yml` (`database`, `renderer-checks`), `jest.config.ts`, `jest.db.config.ts`, `jest.renderer.config.ts`, `package.json`, `eslint.config.mjs`.

## Testing Contract

```json
{
  "version": 1,
  "methodology": "test-after",
  "source": "team",
  "ordering": "For every testable layer, we implement the code first, then write and run that layer's tests, and the Bolt cannot merge until they pass.",
  "scope": "enterprise",
  "test_strategy": "comprehensive",
  "project_type": "brownfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra`, `classic` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "- **Methodology**: test-after\n- **Ordering**: For every testable layer, we implement the code first, then write and run that layer's tests, and the Bolt cannot merge until they pass.\n- Tests are a first-class deliverable in every Bolt. Test Strategy is Comprehensive.\n- Coverage floor: at least 80% of lines covered overall, measured on application source. The automatic checks run the tests before every merge. We never lower the floor or skip a check to get a step through.\n- Tools: Jest (configured through `next/jest`) for unit and component tests; Playwright for end-to-end tests.\n- `async` Server Components cannot be unit-tested with Jest, so they are covered by end-to-end tests.\n- Tests, fixtures, logs, screenshots and git never contain real bills. The code test suite uses made-up (synthetic) bills only.\n- Tests confirm that the original uploaded file is deleted once it has been read, including when reading fails, and that no copy is left in temporary folders, logs or error reports.\n- Accuracy is checked separately from the code test suite, against the Labelled Test Set. Targets: at least 95% of lines read correctly on digital PDFs and at least 90% on good photos; at least 90% of \"Likely error\" findings and at least 75% of \"Worth asking\" findings correct.\n- The accuracy check runs before a check goes live and on every change to prompts, models or rules, not on every merge. Real bills in the test set are kept outside git and out of the AI assistant's reach, and accuracy runs happen only on services that have passed the data-processor check.\n- Speed and capacity get a basic timing and load test in Build and Test, against a test environment with made-up bills (first insight, full report, availability and 10x pilot volume, at a basic level)."
    }
  ],
  "obligations": {
    "strategy": "comprehensive",
    "strategy_volume": [
      "Ten to fifteen tests per component.",
      "Unit, integration, and E2E tests.",
      "Add performance and security tests when NFRs demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "test-after",
    "runner_step": "Verify the existing test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Verify the existing test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - implement.",
      "Data model / database behavior - write and run its tests after implementation.",
      "Repository / data access - implement.",
      "Repository / data access - write and run its tests after implementation.",
      "Business logic - implement.",
      "Business logic - write and run its tests after implementation.",
      "API / endpoint - implement.",
      "API / endpoint - write and run its tests after implementation.",
      "Frontend behavior - implement.",
      "Frontend behavior - write and run its tests after implementation.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:3045cf4a1f888cfd3faef5dee951bdc95fb2436abee214ce7d53e2e7c5558708",
  "contract_sha256": "sha256:75ee7a36d3a8c93a16a076f64b2e68f01b209e5ceff703a4a5b7172bbc2df9d2"
}
```

## Story traceability

The exact acceptance-criterion IDs of each story are taken from `inception/user-stories/stories.md` when `traceability.json` is written. The ones the design cites are listed here.

| Story | Acceptance criteria (cited by the design) | Rules | Steps |
|---|---|---|---|
| US2.11 Say where I am in the hospital stay | AC2.11.1, AC2.11.2 | BR1.3, BR1.4 | 3, 5, 17, 20 to 23 |
| US2.1 Upload bills and documents from files | AC2.1.2, AC2.1.4 | BR1.1, BR1.2, BR1.5, BR3.1, BR3.5, BR3.8, BR4.1, BR4.2 | 3 to 25 |
| US2.3 Stay within the upload limits | AC2.3.1 to AC2.3.5 | BR2.1 to BR2.5, BR3.11 | 5, 17, 20 to 23 |
| US2.4 Have each file recognised and corrected if needed | AC2.4.1, AC2.4.2, AC2.4.3 | BR6.1 to BR6.7, BR11.1, BR11.2 | 26 to 38 |
| US2.10 Keep my upload going on a patchy connection | AC2.10.1, AC2.10.4 | BR3.2, BR3.3, BR3.9, BR3.10 | 26 to 38 |
| US2.8 Open a password-protected PDF | AC2.8.1 to AC2.8.4 | BR5.1 to BR5.5 | 39 to 50 |
| US2.5 Be told about missing, duplicate or shuffled pages | AC2.5.1, AC2.5.3, AC2.5.4 | BR4.3 to BR4.5, BR7.1, BR7.2, BR7.5, BR7.6 | 39 to 50 |
| US2.6 Re-upload an unreadable page | AC2.6.1, AC2.6.2, AC2.6.3; AC3.8.3 | BR2.4, BR7.3, BR7.4, BR7.7 | 39 to 50 |
| US2.7 Get help when I only have a summary bill | AC2.7.1, AC2.7.3 | BR7.6, BR10.3 | 51 to 64 |
| US2.9 See which documents I have and which are missing | AC2.9.1, AC2.9.2, AC2.9.3 | BR10.1 to BR10.4 | 51 to 64 |
| US7.5 Have my original files deleted once read | AC7.5.1 to AC7.5.8 | BR8.1 to BR8.7, BR9.1 to BR9.4 | 51 to 64 (and the deletion paths of Steps 17, 44) |

**Rules to steps.**

| Rules | Implemented | Tested |
|---|---|---|
| BR1 (session, what is kept, bill stage) | 3, 5, 17 | 6, 20, 23, 63 |
| BR2 (limits) | 5, 17, 44 | 6, 20, 23, 47 |
| BR3 (upload, format, cutting, answers by state, the lock) | 5, 9, 13, 17, 31 | 6, 10, 14, 20, 34 |
| BR4 (documents and order) | 17, 43 | 20, 47 |
| BR5 (protected PDFs) | 42 | 47, 49 |
| BR6 (types) | 27, 31 | 28, 34, 36 |
| BR7 (reading results, prompts, re-upload) | 43, 44 | 47, 49 |
| BR8 (deletion, beta) | 17, 55, 56, 57 | 20, 59, 63 |
| BR9 (clean-up job) | 57 | 59 |
| BR10 (checklist) | 54 | 59, 61 |
| BR11 (bill-model inputs) | 29, 31 | 30, 34 |

**NFR identifiers to steps.**

| Identifiers | Steps |
|---|---|
| NFR1.1 to NFR1.6, NFR2.1, NFR14.1 to NFR14.8 | 9, 11, 13, 15, 17, 57; timing and load in Build and Test (cicd-pipeline stage 7) |
| NFR3.1 to NFR3.11 | 7, 9, 11, 13, 17, 44, 55 to 57, 59 |
| NFR4.1 to NFR4.3, NFR5.1, NFR6.1 | 15, 16, 17, 42 |
| NFR7.1 to NFR7.17, NFR8.1 to NFR8.7 | 1, 7, 11, 13, 15, 16, 21, 22, 42, 55, 56, 58, 63 |
| NFR9.1, NFR19.1 | 1, 58 |
| NFR10.1, NFR18.1 to NFR18.5 | 3, 58, 60, 61 |
| NFR11.1, NFR11.2 | 17, 31, 34 |
| NFR13.1, NFR16.1 | 3, 29 |
| NFR20.1, NFR20.2, NFR21.1 | every test step; 1 (no usage reporting); 63 (marker test) |
| TS-1 to TS-11 | 1, 7, 9, 11, 13, 15 |

## Ground rules for every step

- **Node and npm.** Run `nvm use` first (Node v24.19.0 from `.nvmrc`). Use `npm ci` and the committed lockfile. Every command runs with `NEXT_TELEMETRY_DISABLED=1`.
- **Next.js 16.** Read the bundled documents before writing or changing a route:
  - `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`;
  - `01-app/01-getting-started/08-caching.md`;
  - `01-app/03-api-reference/03-file-conventions/route.md`;
  - `01-app/03-api-reference/03-file-conventions/02-route-segment-config/`.

  `cacheComponents` is on. Every intake GET reads request data (the session cookie) before anything else, so it is never prerendered. `params` is a Promise.
- **Routes.** The family routes stay REST route handlers declared in the C1 route table `contracts/standins/familyApi.ts`, with their OpenAPI entries. No Server Actions. Every state-changing route passes the contracts boundary: session, gates, the Origin check (D-CD8), body limits read before the body, and `Cache-Control: no-store`. Route files under `app/api/` hold no logic.
- **Unit boundaries.**
  - `units/document-intake/**` imports only `contracts/**`.
  - Other units arrive through contracts interfaces injected by the container: `BetaHandoverSink` (test-set-quality), `SessionLiveness` and `BetaConsentLookup` (CN-DI4, with contracts stand-ins until session-privacy is built), `ScheduledJob` registration.
  - The renderer is started only through the intake renderer client (LC-6) or test-set-quality's pool. The unit never imports test-set-quality's code. The shared renderer protocol helper is moved to `contracts/server/renderer/` (Step 3) so that both units use it without a unit dependency.
- **Synthetic data only.**
  - Every fixture is made by a script in `scripts/document-intake/make-fixtures.ts` with made-up content and the synthetic notice. This covers the PDFs (12 pages titled "FINAL BILL", shuffled pages, a script and an attachment, protected ones, producer-style ones) and the photos (with location data, and HEIC).
  - No real bill is placed in the repository, CI, a developer machine, staging or production.
- **No bill data in shared caches.** Every answer carries `Cache-Control: no-store`. No `use cache`, no prerendered bill data, no module-level cache of file content.
- **Dependencies.** Free and open-source only, exactly pinned, checked by `npm audit` and `npm audit signatures`:
  - in `renderer/package.json`: `@neslinesli93/qpdf-wasm` 0.3.1 (Apache-2.0) and the exact `libheif-js` release that ships libheif 1.23.7 (LGPL-3.0), named in Step 15 after its registry signature and provenance are checked (Q4);
  - no new dependency in the app: `pg` and `@aws-sdk/client-s3` are already installed.

  No paid service is used.
- **Secrets and environment names.** These names are read only through `units/document-intake/config.ts`. Values come from the environment only, never from a file in the repository.
  - `DOCUMENT_INTAKE_PROCESS` (`web` or `worker`)
  - `DOCUMENT_INTAKE_WEB_DATABASE_URL`, `DOCUMENT_INTAKE_WORKER_DATABASE_URL`
  - `DOCUMENT_INTAKE_MIGRATION_DATABASE_URL` (migration step only)
  - `DOCUMENT_INTAKE_S3_ENDPOINT`, `DOCUMENT_INTAKE_S3_REGION`, `DOCUMENT_INTAKE_BUCKET`
  - `DOCUMENT_INTAKE_FILE_WEB_ACCESS_KEY_ID` and `DOCUMENT_INTAKE_FILE_WEB_SECRET_ACCESS_KEY`, and the same pair for `WORKER`
  - `DOCUMENT_INTAKE_BUCKET_QUOTA_BYTES`
  - `DOCUMENT_INTAKE_RENDERER_TRANSPORT` (`child`, `socket` or `container`), `DOCUMENT_INTAKE_RENDERER_SOCKET`
  - `DOCUMENT_INTAKE_PERMITS` (4 by default; read only to check against the permit rows at start-up)
  - `DOCUMENT_INTAKE_PROBE_TOKEN` (R-06)
  - `DOCUMENT_INTAKE_BETA` (off by default; the production profile refuses it on)

  Start-up refuses a credential the process does not need: the web process holds only web, the worker only worker.
- **Random IDs** come only from `contracts/server/ids/newId.ts`, with the new kinds `DocumentId` (`doc_`) and `ChecklistId` (`chk_`) of Step 3.
- **Logs.** Only events and fields on the contracts logger's list are allowed, with counts and closed-list labels only. No session, file, document or page ID, file name, password, title or page text is logged. The marker test (Step 63) and the log-capture tests check this.
- **Quality bars.** Never lower a target, skip a test, widen a limit or exclude a file from coverage to make a step pass. A failing check stops the step.
- **Digest paths.** Do not edit any path in `scripts/lib/logic-digest.mjs` LOGIC_PATHS except where CN-DI1 needs it (the reader prompt, Step 29). `npm run check:logic-digest` is then run and its new value recorded in Step 38, which means a new accuracy run before the prompt change goes live (CN-20; `team.md` Testing Posture).
- **No commits, pushes or branches by the developer agent.** The founder commits at each group's stop (Q1). Each cross-unit change and every consumer of it land in the same commit (D-CD4).

## Target layout

```text
units/document-intake/
  index.ts                     createDocumentIntake (C8 facade + C6 SessionDataOwner + the sweep job)
  config.ts                    environment names, process kind, credential refusal, beta switch
  model/                       states, transitions, limits, formats (magic bytes), title words, types,
                               documents and order, prompts, checklist table, bill-model inputs (pure)
  store/
    store.ts                   IntakeStore port and transaction types
    inMemoryStore.ts           including in-memory permits and tickets
    pg/                        pool.ts, webClient.ts, workerClient.ts, pgStore.ts, permits.ts
  files/
    byteStore.ts               ByteStore port; keys.ts (c/<i>, o, a<n>/p<k>); inMemoryByteStore.ts
    s3/                        s3ByteStore.ts, webClient.ts, workerClient.ts
  render/
    intakeClient.ts            LC-6: permit, fresh renderer per cut, streaming, 30 s, one retry, 80 s stop
    permits.ts                 the permit and ticket rules (R-11), wake-up and 250 ms retry
    transports/                childProcess.ts, socket.ts, container.ts (streaming entry points)
  uploads/                     announce, chunks, completion, unlock, remove, keep, list
  types/                       suggestion, family correction, refinement, not-a-hospital, confirm-type
  reading/                     pagesToProcess, pageImage, recordReadResults, billModelInputs,
                               recordBillModelResults, skipReupload
  checklist/                   checklist and page prompts
  deletion/                    releaseOriginal, deleteSessionData, beta hand-over, reference codes
  jobs/sweep.ts                document-intake-sweep
  telemetry/                   events, metric names, burst label
renderer/
  src/intake/                  inspect.ts, cut.ts, clean.ts, check.ts (qpdf + pdf.js), photos.ts, heic.ts
  launcher/                    hbc-renderer-intake.socket, hbc-renderer-intake@.service, hbc-renderer.slice
migrations/document-intake/    0001_schema_and_grants.sql, 0002_types_and_reading.sql, 0003_reupload_and_order.sql,
                               0004_deletion_and_sweep.sql
infra/document-intake/         s3-policies (web.json, worker.json, lifecycle.json), roles.sql (R-05)
monitoring/alerts/document-intake.yml
scripts/document-intake/       migrate.ts, make-fixtures.ts, test-s3.mjs (bucket set-up and self-check), probe.ts
contracts/server/renderer/     protocol.ts (moved from test-set-quality, re-exported there)
contracts/server/ids/          kinds for DocumentId, ChecklistId
contracts/standins/            sessionLiveness.ts, betaConsentLookup.ts (CN-DI4); documentIntake.ts removed in Step 64
tests/unit/document-intake/    runner-smoke, config, contracts, model, store, files, render, uploads, types,
                               reading, checklist, deletion, jobs, routes, architecture, logs, alerts
tests/db/document-intake/      diDbHarness.ts, s3Harness.ts, role matrix, lock, permits, completion, key space,
                               deletion, sweep, rate count, migrations
tests/renderer/document-intake/ route test, PDFs, cleaning, passwords, photos, HEIC, limits, launcher
tests/e2e/document-intake/
tests/fixtures/synthetic/document-intake/
```

## Steps

### Group 1 — Bolt 27: bill stage, real uploads and limits, stores, permits and the renderer's intake modes (US2.11, US2.1, US2.3). Stop for your review after Step 25.

#### Structure and runner

- [x] **Step 1: Unit skeleton, import boundaries and production configuration skeleton (implement).** (TS-1, TS-9, NFR7.2, NFR9.1, NFR21.1)
  - Create `units/document-intake/` with `index.ts` (an empty facade), `config.ts` (the names above, the process kind, the credential refusal, the beta switch with the production profile refusing it on) and the folders of the target layout.
  - Add ESLint restricted-import rules:
    - `units/document-intake/**` imports only `contracts/**`;
    - each credential's client is built only in its own module;
    - the renderer is reached only through `render/intakeClient.ts`;
    - no usage-reporting package.
  - Record `NEXT_TELEMETRY_DISABLED=1` in the unit's README.

- [x] **Step 2: Verify the runners and record the unit-scoped commands.** (NFR20.1) Add one runner-smoke test each in `tests/unit/document-intake/`, `tests/db/document-intake/` and `tests/renderer/document-intake/`. Run the exact commands of `unit-test-instructions.md`, "Before the first test step". The step passes only when all three run.

#### Contracts (cross-unit, additive)

- [x] **Step 3: Contract additions for Group 1 (implement).** (CN-DI2, CN-DI3, CN-DI4, CN-DI5; BR1.2, BR1.3, BR2.5, BR3.5, BR3.6, BR3.7)
  - **IDs:** add `DocumentId` (`doc_`) and `ChecklistId` (`chk_`) to the ID kinds.
  - **Error codes:** add BILL_STAGE_REQUIRED (409), UNSUPPORTED_FORMAT (415), ALREADY_UPLOADED (409), FILE_DAMAGED (422), PASSWORD_ATTEMPTS_USED (422), REPLACEMENT_NOT_ONE_PAGE (422), and the refusal code TIMED_OUT. `ErrorInfo` gains optional `attemptsLeft` and `fileId`. Each limit code's fixed message names the limit (BR2.5).
  - **Types:** `DocumentType` gains the 14 values of `entities.md`, and `unclassified-bill` replaces the stand-in's `itemised-bill`.
  - **C8 input:** `announceFile` gains `groupingKey` (required, at most 64 characters) and `replacesPageId?`.
  - **C8 operations:** add `listFiles` and `removeFile`. C1's DELETE maps to `removeFile`.
  - **Answers:** `pagesToProcess` gains `documentId`. `checklist` gains `billStage`, and its items become item codes.
  - **Interfaces (CN-DI4):** declare `SessionLiveness.isLive` and `BetaConsentLookup.betaConsentFor` in `contracts/types/interfaces/c6.ts`, with contracts stand-ins answering from the stand-in session store.
  - **Renderer protocol:** move `units/test-set-quality/render/protocol.ts` to `contracts/server/renderer/protocol.ts`, re-exported from its old path so test-set-quality is unchanged. Add the intake request header (`mode`, `requestId`), the 4-byte password length and the streamed answer framing of security-design section 7.
  - **Event registry:** add this unit's closed lists (operations, outcomes, refusal codes, renderer modes and outcomes, busy reasons, deletion kinds) and `alert.document-intake.stale-original`.
  - **Stand-in:** update the current stand-in only as far as the shape changes need, so the skeleton keeps working until Step 50 swaps it out.

- [x] **Step 4: Contract tests.** Schema tests for every new input and answer, including the strict rejection of unknown fields. Error-registry tests for each code and its HTTP status. ID-kind tests. A drift test that test-set-quality's re-export of the protocol is the same module. Stand-in tests for `SessionLiveness` (`ended` only on a positive read, `unavailable` on any error) and for `BetaConsentLookup`.

#### Data model and database

- [x] **Step 5: Data model for Group 1 (implement).** (BR1.3, BR1.4, BR2.1 to BR2.5, BR3.1 to BR3.6, BR3.10, BR4.1, BR4.2; entities.md)
  - Pure modules in `model/`:
    - the file states and allowed transitions of functional-spec section 6;
    - the limits (20 files counted as in BR2.1, 25,000,000 bytes, 60 pages as in BR2.3);
    - the five formats by magic bytes (security-design section 5);
    - the answer-by-state table (BR3.10);
    - document placement (a PDF alone; a photo by `groupingKey`; position by `announceSeq`);
    - the key layout (`intake/<sessionId>/<fileId>/c/<i>`, `o`, `a<n>/p<k>`) with the bounds (at most `chunkCount` chunk keys, attempts 1 to 5).
  - Fields kept per file are exactly those of `entities.md` plus `splitAttempt`, `chunkSize`, `chunkCount`, `chunkWriteStartedAt`, `deletionStartedAt` (on the checklist row) and `replacementApplied`. No file name, claimed media type, password, title or text is kept (BR1.2).

- [x] **Step 6: Data model tests.** At least 15 tests:
  - every allowed and refused transition;
  - the limits at 19, 20 and 21 files, at 25,000,000 and 25,000,001 bytes, and at 55 + 5 and 55 + 10 pages;
  - each magic-byte rule, with a renamed .docx and a ZIP refused;
  - document placement with out-of-order first chunks;
  - the key bounds.

- [x] **Step 7: Migration runner and the first migration (implement).** (NFR7.2, NFR7.14, NFR8.4; infra R-05)
  - Generalise test-set-quality's runner `units/test-set-quality/store/migrate.ts` into `contracts/server/store/migrate.ts`, taking the directory and the migrations table as arguments (Q7). test-set-quality calls the shared runner unchanged in behaviour, and its migration tests still pass.
  - `migrations/document-intake/0001_schema_and_grants.sql` creates:
    - the `document_intake` schema, owned by `di_owner`;
    - the tables `document_checklist`, `uploaded_document`, `uploaded_file` and `page`;
    - `renderer_permit` with its 4 rows and `renderer_ticket`;
    - `completion_arrival` (arrival time only, R-12);
    - `intake_rate_count`;
    - the indexes of performance-design section 1 and the partial unique index `one_pending_replacement`.
  - Grants: `USAGE` on the schema and select, insert, update and delete on the tables for `di_web` and `di_worker`, nothing else (R-05).
  - Roles, logins and passwords are made by `infra/document-intake/roles.sql` and the test set-up, never by a migration (R-05). Per-role statement timeout 5 s, lock timeout 5 s, idle-in-transaction timeout 30 s, connection limits `di_web` 26 and `di_worker` 6 (infrastructure specification).
  - Each file and its migrations-table record are applied in one transaction.

- [x] **Step 8: Migration and role tests.** In the database job:
  - every file applies from empty and is re-applied as a no-op;
  - a failing test migration leaves the schema unchanged;
  - `di_web` cannot change structure;
  - the role settings read back as specified;
  - test-set-quality's migration tests still pass on the shared runner.

#### Data access

- [x] **Step 9: Record store port, in-memory store and PostgreSQL store (implement).** (NFR3.3 to NFR3.5, NFR3.7, NFR7.15, NFR14.6, NFR14.8)
  - `IntakeStore` port: every query takes the session ID first (security-design section 9).
  - The per-session lock is `SELECT ... FOR UPDATE` on the checklist row with `lock_timeout = '5s'`. A timeout answers `STORE_UNAVAILABLE` (outcome `busy`).
  - Conditional updates by state and split attempt (`WHERE state = 'splitting' AND split_attempt = $m RETURNING`).
  - Every chunk, completion and deletion write checks `deletionStartedAt`.
  - The in-memory store gives the same behaviour for unit tests and the dev and E2E profile (Q2).

- [x] **Step 10: Store tests.**
  - Unit tests (at least 12) against the in-memory store: the lock's one-at-a-time rule, conditional updates, session scoping (another session's ID answers `NOT_FOUND`), and the pending-replacement rule.
  - Database tests against PostgreSQL:
    - 21 parallel announcements across two processes give exactly one `LIMIT_FILES`;
    - a lock held for 6 s answers `busy` at 5 s;
    - the partial unique index refuses a second pending replacement.

- [x] **Step 11: Byte store, S3 adapter and bucket set-up (implement).** (NFR1.3, NFR3.10, NFR7.1, NFR7.2, NFR8.4, NFR14.4; infra R-08)
  - `ByteStore` port: chunk put, the streamed join into `o` while hashing, streamed part writes, ranged and streamed reads, and batched deletes of up to 1,000 keys.
  - A read of an absent key answers "absent" on either 404 or 403, because the web credential cannot list (R-08). A delete of an absent key answers success.
  - In-memory and S3 adapters.
  - `infra/document-intake/s3-policies/`: web (put, get and delete on `intake/*`, no listing), worker (get, delete and listing), lifecycle (objects 2 days, incomplete multipart 1 day).
  - `scripts/document-intake/test-s3.mjs` (new npm script `test:s3:intake`) creates the unversioned intake bucket and the web and worker credentials on the RustFS server that `npm run test:s3:up` already starts, applies the policies, and writes `.document-intake-s3.json` (git-ignored). Its self-check fails in four cases: the web credential can list; the worker can put; the lifecycle does not read back; deleting an absent key errors.

- [x] **Step 12: Byte store tests.**
  - Unit tests (at least 12) against the in-memory adapter: key bounds, the streamed join with the hash, 403 and 404 treated as absent, batch deletes.
  - Database-job tests against RustFS: the policy matrix, the absent-key delete, the self-check, and a 25 MB join that raises the process's memory by less than 64 MB.

#### Business logic

- [x] **Step 13: Renderer permits and the intake renderer client (implement).** (NFR1.2, NFR14.2, NFR3.6; LC-6, LC-6a; scalability-design section 2; Q1 corrections R-11, R-12, R-14; infra R-09)
  - **Permits:**
    - 4 rows with 90 s leases, taken with `FOR UPDATE SKIP LOCKED`;
    - at most 10 waiting tickets in arrival order and one permit per session;
    - the R-11 skip: a waiter may pass older live tickets whose sessions already hold a permit;
    - `NOTIFY renderer_permit` on release, one listening connection per web process, and a 250 ms retry;
    - a wait over 10 s deletes its ticket and answers `busy`;
    - released and expired permits have their holder fields cleared (R-14).
  - **Burst label (R-12, R-09):** each completion writes its `completion_arrival` row when it starts, refused or not, and counts the rows of the 10 s before its own row, its own row excluded. `burst` is `yes` at 5 or more.
  - **Client:** a fresh renderer per cut, no warm renderer. It streams the original from `o` to the renderer's standard input and the answered parts to `a<n>/p<k>` as they arrive, checking the framing and the bounds as bytes stream. The 30 s working limit kills the renderer, with one retry in a fresh renderer on the same permit. The client stops any cut 80 s after taking the permit (R-14), and gives the permit back on every exit.
  - **Transports:** the child-process transport for dev and tests, the launcher-socket transport and the container transport, each with a streaming entry point beside test-set-quality's buffered one.

- [x] **Step 14: Permit and client tests.** At least 15 unit tests against the in-memory permits and a fake renderer transport:
  - permits held never exceed 4 and a session never holds two;
  - the R-11 skip;
  - the 11th waiter answers `busy`;
  - a dead ticket is skipped after 15 s;
  - an expired lease is retaken;
  - the 30 s kill and the one retry on the same permit;
  - the 80 s stop;
  - framing and bound violations make the file `damaged`;
  - the burst label at 4 and 5 arrivals with a fake clock;
  - the permit returned on every exit path.

  The same permit tests run against PostgreSQL in the database job, with the `NOTIFY` path and with the listening connection cut.

- [x] **Step 15: The renderer's intake modes, the qpdf route test first (implement).** (CN-DI5, BR3.7, BR3.8, NFR4.1, NFR4.2, NFR7.7 to NFR7.10, NFR7.16, NFR7.17; security-design sections 6 to 8)
  - **Stop condition, before anything else.** Add `@neslinesli93/qpdf-wasm` 0.3.1 to `renderer/package.json` with its integrity hash, after checking its registry signature and provenance. Then run the route test: the shipped build inside the renderer under `--permission --allow-fs-read=<program folder>`, on its in-memory file system, with a synthetic encrypted 2-page PDF and the password through `--password-file`.
    - **If it fails, Code Generation stops here** and the point goes back to the NFR Design (security-design section 7). Nothing after this step is built until the founder decides.
    - **Outcome, 2026-12-20, and the founder's decision of 2026-12-21.** The route test failed under `--permission`, with `ERR_ACCESS_DENIED process.binding`. Without the flags it passed fully. The cause is that qpdf.js's Emscripten file-mount set-up reads the file-open flags through `process.binding("constants")`, which the permission model blocks. The founder chose the small shim:
      - `renderer/src/intake/qpdfLoad.ts` replaces `process.binding` only while qpdf.js loads, then puts the original back.
      - The replacement answers `"constants"` with `{ fs: fs.constants }`, Node's public constants. Every other name throws `ERR_ACCESS_DENIED`. It grants no file, process or native access.
      - The renderer still runs under the same `--permission --allow-fs-read=<program folder>` flags. Nothing in the sandbox is loosened. qpdf's host-folder mount is never used; qpdf works only on its in-memory file system.
      - Tests:
        - The route test passes under `--permission` with `--password-file`, for both the right and the wrong password.
        - Asking the shim for any name other than `"constants"` throws.
        - `process.binding` is the original function again after the load.
        - A changed qpdf.js build fails a check of the hash of the pinned `qpdf.js`, so the shim is looked at again on every update.
      - The security-design section 7 wording, "that the same build runs inside the renderer under `--permission`", is carried to the approval step as a design correction. The NFR Design is not reopened.
  - `renderer/src/intake/`:
    - `inspect.ts`: format, page count, encrypted or not, and page-1 text of at most 500 characters.
    - `cut.ts`: unlock, dump, clean, split, then check with qpdf and with pdf.js (evaluation off), and bounds of 25,000,000 bytes a part and 100,000,000 bytes a file. Any part that fails makes the file `damaged`.
    - `photos.ts`: JPEG, PNG and WebP decoded and re-saved without metadata, applying EXIF orientation (NFR4.2), with photos over 50 megapixels refused.
    - `heic.ts`: HEIC/HEIF decoded with libheif (the pinned `libheif-js` build) and saved as JPEG. Its LGPL notices ship beside it in the program folder.
  - The answer is written only after every part has passed. The renderer writes nothing to standard error and exits when its connection or standard input closes (R-02).
  - The Dockerfile copies `qpdf.wasm` and `libheif.wasm` into the read-only program folder. The renderer lock gains both packages. Both are also pinned to the same exact versions in the root `package.json` `dependencies`, as `pdfjs-dist` and `@napi-rs/canvas` already are, so `npm run renderer:lock` passes.
  - **Launcher (R-02, R-03):**
    - `hbc-renderer-intake.socket`, with `MaxConnections` equal to the permit count, 4;
    - `hbc-renderer-intake@.service`, with `RuntimeMaxSec=35` and otherwise the same isolation as `hbc-renderer@.service`;
    - `hbc-renderer.slice`, with the host-wide `MemoryMax` that both services join;
    - install order: the slice and launcher first, permit rows second.

    test-set-quality's socket keeps `MaxConnections=8`. With 2 web processes and 4 permits on one host, the slice cap is (4 test-set-quality in flight + 4 intake) × 1 GiB + 4 warm × 128 MB = 8.5 GiB. At the step-up to 6 permits it is 10.5 GiB, and the intake socket gets `MaxConnections=6`.

- [x] **Step 16: Renderer tests.** In `tests/renderer/document-intake/`, with `jest.renderer.config.ts`, in both forms:
  - the route test;
  - synthetic PDFs of 1, 10 and 60 pages at 1 MB, 5 MB and 25,000,000 bytes, with each part keeping its page text (NFR4.1, the pdf.js text);
  - the producer-style PDFs (word-processor tagged, browser print, report writer with `/PieceInfo`, scanned, form fields), each passing;
  - the crafted PDFs with JavaScript, an attachment, launch, URI and XFA, coming out clean or refused;
  - owner-password-only PDFs (NFR4.3);
  - photos with each EXIF orientation and with location data, the 50-megapixel refusal, and HEIC to JPEG;
  - memory over 1 GiB ending `memory`, and a hanging file ending `timeout`;
  - in the launcher form, **the renderer process is gone after a timeout and after its client closes the connection** (R-02);
  - no network and no inherited environment;
  - the intake socket refuses the 5th connection while test-set-quality's 8 are served;
  - the slice cap holds both;
  - test-set-quality's renderer tests still pass unchanged.

- [x] **Step 17: Bill stage, announce, chunks, completion, remove and the session lock (implement).** (W1 to W4, W7; BR1.1 to BR1.5, BR2.1 to BR2.5, BR3.1 to BR3.8, BR3.10, BR3.11, BR4.1, BR4.2, BR6.2 for the file-name match only; NFR3.3, NFR3.4, NFR3.6, NFR3.11, NFR11.1; reliability-design sections 3 to 6; R-13, R-04)
  - **`setBillStage` and the checklist row (W1):** set the stage, creating the checklist row if needed.
  - **`announceFile` (W2):** in order, the stage gate, the size limit, resume or ALREADY_UPLOADED by size and SHA-256, the 20-file limit under the lock, then the file-name match kept in memory until completion. Answer `fileId` and `chunkSize`.
  - **Chunks (W3, reliability-design section 6):** lock, mark, write `c/<i>` outside the lock, then lock and raise `receivedBytes`. Check the format on the chunk at offset 0 and place the file in its document. Refuse an unknown format with no bytes kept. A write after the deletion mark answers `SESSION_INVALID`. A `chunkWriteStartedAt` older than 30 s counts as abandoned.
  - **`completeFile` (W4)**, completion steps 1 to 10:
    - check, join and hash, wait for a permit (busy leaves the file `receiving`), start, cut, write parts, commit, then delete the original and the chunks;
    - step 9 reverts a started cut that fails for a platform reason: delete the `a<n>/` keys, then put the file back and lower `splitAttempt` to n−1 in one statement (R-13);
    - **R-04:** if the `a<n>/` keys cannot be deleted, the file is put back with `splitAttempt` kept and marked `cleanupPending`, and the sweep deletes the keys and lowers the number. A platform failure therefore never uses up one of the 5 attempts;
    - a sixth needed cut refuses the file FILE_DAMAGED;
    - the page limit is checked under the lock after the cut, and a replacement of more than one page is refused (BR2.4).
  - **`removeFile` (W7):** waits at most 5 s for a cut under way, deletes the bytes and sets `removed`.
  - **Wiring:** an `IntakeService` composing the store, the byte store, the permits and the client, with each operation answering by state.
  - **Document-type columns:** migration 0001 has none yet. If this step must store a document type, those columns go into `0001_schema_and_grants.sql`. That file is not committed or deployed yet. The store must not refuse the write in the meantime.

- [x] **Step 18: Dev and E2E container wiring (implement).** (Q2, Q3) A `createDocumentIntake` profile with in-memory stores and in-memory permits and the child-process renderer transport. The contracts container uses it behind a switch, with the stand-in still the default until Step 50 (moved from Step 24, founder decision 2026-12-21).

- [x] **Step 19: Telemetry for Group 1 (implement).** (NFR18.1, NFR18.4) The metrics of monitoring-design used so far: calls and durations by operation and outcome, the `waited` label, completion duration with `burst` and `outcome`, refusals, busy answers by reason, permits held, renderer outcomes and durations, permit wait, and reverted cuts. Also request IDs, passed to the renderer header.

- [x] **Step 20: Business-logic tests for Group 1.** At least 15 tests per component (uploads, completion, removal, the lock) against the in-memory profile and a fake or child-process renderer:
  - S1, S4 to S9 and S12;
  - completion crash points 1 to 10;
  - the R-03 order (a sweep reset, a new attempt, then the old process's cleanup);
  - R-13 and R-04 with the byte store failing during part writes, and during key deletion;
  - five renderer failures refuse the file with no key left;
  - a removal during a cut answers within 5.5 s;
  - the bill stage changed and read back (AC2.11.2);
  - the log capture finds no file name or bytes.

#### API

- [x] **Step 21: Group 1 routes (implement).** (C1; NFR7.3 to NFR7.5, NFR11.2; D-CD8)
  - Update the C1 route table in `contracts/standins/familyApi.ts` and its OpenAPI entries for the changed inputs and the new error codes.
  - Add `GET /uploads` (list, first form: states and limits).
  - Route the existing upload, chunk, complete, delete, bill-stage and checklist routes to document-intake through the container.
  - The chunk route reads at most 4 MiB plus framing, streamed.
  - The rate count lives in `intake_rate_count`: a fixed 1-minute window, 300 calls a minute per session, 429 `RATE_LIMITED` (NFR7.4).
  - Every state-changing route checks Origin, and every answer is `no-store`.

- [x] **Step 22: Route tests for Group 1.** At least 12 tests:
  - the boundary order (session, gate, Origin, body limit before the body);
  - a foreign Origin answers 403 and no session answers 401;
  - each error code's HTTP status and its limit field;
  - a 4 MiB + 1 byte chunk is refused before it is read;
  - the 301st call in a minute gets 429;
  - `no-store` on every answer;
  - the OpenAPI document matches the schemas (`npm run openapi:check`).

#### Frontend slot: end-to-end route checks

- [x] **Step 23: Playwright route checks on the production build for Group 1.** In `tests/e2e/document-intake/`, with the in-memory profile and the child-process renderer:
  - announce, send in chunks and complete a synthetic 12-page PDF and a photo;
  - the 21st file refused with the limit named (the Bolt 27 demo);
  - a 25,000,001-byte file refused at announce;
  - a renamed .docx refused on its first chunk;
  - the bill stage answered, changed and read back.

  The skeleton's own E2E test still passes.

#### Environment and build configuration

- [x] **Step 24: Update CI for Group 1.** (cicd stages 1 to 5)
  - **Founder decision, 2026-12-21:** the default swap moves to Step 50. Making the unit the default now broke 60 contract tests. case-processing needs `pagesToProcess`, `pageImage` and `releaseOriginal`, which are built in Step 43. The skeleton journey also never sets the bill stage. Until Step 50 the stand-in stays the container's default, and the unit runs with `DOCUMENT_INTAKE_WIRING=unit`, as the Step 23 checks already do.
  - CI runs `npm run renderer:build` before the end-to-end job, and runs the Step 23 checks with the unit switched on.
  - `.github/workflows/checks.yml`:
    - the `database` job gains the intake switch with its path filter, the intake database, `migrations/document-intake/` from empty and the intake bucket (cicd-pipeline section 2);
    - `renderer-checks` gains the intake paths, the lock check for both new packages, and the intake-mode tests in both forms;
    - the launcher tests install all three new units.

- [x] **Step 25: Documentation and traceability for Group 1.** The unit README (process kinds, environment names, the profiles, the renderer forms), the updated `infra/document-intake/` README, and the part of `traceability.json` for Group 1's IDs. The founder reviews and commits.

### Group 2 — Bolt 28: document types, resumable uploads and CN-DI1 (US2.4, US2.10). Stop for your review after Step 38.

#### Contracts and other units (cross-unit, one commit with every consumer)

- [ ] **Step 26: Contract additions for Group 2 (implement).** (CN-DI1, CN-DI2)
  - `setDocumentType` gains `scope` (`document` or `file`).
  - New C8 operations: `keepFile`, `billModelInputs`, `recordBillModelResults`.
  - C1 routes: `POST /uploads/{fileId}/keep`, and `GET /uploads` completed with every field of BR3.9.
  - C9 `startJob.from` gains `bill-model`.
  - `buildBillModel` gains the optional `documents` input. Its answer gains `duplicatePages` and `summaryBillFileIds`.
  - `ExtractionResult` and the reader adapter's output gain the optional `printedTitle` (at most 80 characters, page 1 only) and `contentFound`.

- [ ] **Step 27: Type rules (implement).** (BR6.1 to BR6.7) Pure modules:
  - the title-word table in its fixed order;
  - the suggestion from PDF words, else the file name, else `unclassified-bill`, applied to a whole photo document;
  - the family correction by scope;
  - refinement from printed titles, with untitled photos taking the nearest titled photo before them;
  - not-a-hospital-document, for one file only;
  - one confirm-type per document.

- [ ] **Step 28: Type rule tests.** At least 15:
  - each table row, and the order ("Discharge Summary" never becomes a final bill);
  - S2, S3 and S18;
  - a family type is never overwritten;
  - IMG_0042 stays `unclassified-bill`;
  - a title in another script matches nothing.

- [ ] **Step 29: CN-DI1 in bill-analysis, the reader adapter and the case-processing stand-in (implement).** (CN-DI1, CN-20, NFR16.1; Q8)
  - bill-analysis `buildBillModel` uses the listed types, leaves removed files out, and keys `type|doc:<documentId>` when `documents` is given. This applies whenever `documents` is given, so a bill number only merges documents (FD R-03).
  - Its answer carries `duplicatePages` (from `pages.ts`, the page read first kept) and `summaryBillFileIds`.
  - The reader prompt asks for `printedTitle` and `contentFound`. The recorded-output adapter accepts them, and the adapter accepts a one-page PDF part.
  - The case-processing stand-in calls `billModelInputs` before each build and `recordBillModelResults` after it, and accepts `from: bill-model`.
  - Run `npm run check:logic-digest` and record the new value. An accuracy run is required before this prompt goes live.

- [ ] **Step 30: Tests for Step 29.** bill-analysis's existing tests still pass, plus new ones:
  - eight photos of one document with no bill number build one bill;
  - a corrected type makes the final bill primary;
  - a removed file gives no lines;
  - the duplicate pairs and summary IDs are answered.

  Also: reader adapter tests for the new fields and for one-page PDF parts, the case-processing stand-in tests, and the logic-digest check.

#### Data model and database

- [ ] **Step 31: Types, resume, listing and bill-model inputs (implement).** (W2 step 3, W3, W6, W7 step 3, W11; BR3.2, BR3.3, BR3.9, BR6.2 to BR6.6, BR11.1, BR11.2)
  - Migration `0002_types_and_reading.sql`: the type columns and the reading columns of `page`, and `duplicate_pages` and `summary_bill_file_ids` on the checklist.
  - Resume by re-announce, and `receivedOffset`.
  - `listFiles` with every field of BR3.9, with no names.
  - `setDocumentType` by scope.
  - `keepFile`.
  - `billModelInputs` with the bill stage and every read or removed file.
  - `recordBillModelResults` replacing the lists.
  - The type suggestion at completion from the renderer's page-1 text, else the file-name match. The text is dropped after matching.

- [ ] **Step 32: Migration and store tests for Group 2.** The migration from empty and as a no-op. Store tests for the new columns, and for scope `document` updating every photo of the document in one transaction.

- [ ] **Step 33: Resumable-upload logic hardening (implement).** (US2.10; NFR11.1; reliability-design section 6)
  - Answers for a chunk at the wrong offset, a parallel chunk, a chunk after a dropped connection, and an abandoned write after 30 s.
  - The offset answer reflects only durably stored bytes.

- [ ] **Step 34: Business-logic tests for Group 2.** At least 15 tests per component:
  - S8 (a drop at 12 MB of 20 MB, the page reloaded, resumed from 12,582,912);
  - S9;
  - S21 (a type correction followed by a rebuild, with no reader call);
  - a re-announce resumes and adds no new place in the limits;
  - parallel chunks give one `UPLOAD_OFFSET_MISMATCH`;
  - `listFiles` carries no name;
  - the type suggestion from PDF words and from the name.

#### API

- [ ] **Step 35: Group 2 routes (implement).** The keep route and the completed list route. The type route with scope, and the offset route (`HEAD /uploads/{fileId}`). OpenAPI entries.

- [ ] **Step 36: Route tests for Group 2.** At least 10: Origin on keep and type, the scope values, `no-store`, the list's fields, and the offset header.

#### Frontend slot

- [ ] **Step 37: Playwright route checks for Group 2.**
  - Drop and resume mid-upload (the Bolt 28 demo): the route test aborts the chunk stream at 12 MB and resumes from `HEAD`.
  - A type correction with scope `document`.

#### Documentation and traceability

- [ ] **Step 38: Configuration, documentation and traceability for Group 2.**
  - CI path filters gain bill-analysis's changed paths for the database and accuracy jobs where they already apply.
  - Record the new logic digest.
  - The `traceability.json` part for Group 2.
  - The founder reviews and commits. CN-DI1 and all its consumers are in this one commit.

### Group 3 — Bolt 29: protected PDFs, reading results, page order and re-uploads (US2.8, US2.5, US2.6). Stop for your review after Step 50.

#### Contracts (cross-unit)

- [ ] **Step 39: Contract changes for Group 3 (implement).** (CN-DI2)
  - `recordReadResults` replaces `recordPageQuality`. This is breaking for the case-processing stand-in only, which is updated in this same step.
  - New operations: `skipReupload` and the C1 route `POST /pages/{pageId}/skip`.
  - C1 `Checklist.pagePrompts` items gain `documentId`, `pageId?`, `missingPageNumbers?` and `orderUsed?`, and the kinds `read-failed` and `confirm-type`. `fileId` becomes optional.
  - `PASSWORD_WRONG` carries `attemptsLeft`.

- [ ] **Step 40: Contract tests for Step 39.** Schema tests, the case-processing stand-in calling `recordReadResults` after each read, and the prompt shape.

#### Data model and database

- [ ] **Step 41: Data model for Group 3 (implement).** (BR4.3 to BR4.5, BR5.2, BR5.3, BR7.1 to BR7.5, BR7.7) Pure modules:
  - page order from printed numbers, with a repeated number right after its first;
  - `orderChanged`;
  - the missing-page rule, which waits while a re-upload is pending;
  - the unreadable and read-failed prompts with their wording inputs;
  - the replacement placement;
  - password attempts left.

- [ ] **Step 42: Protected PDFs (implement).** (W5; BR5.1 to BR5.5; NFR7.11, NFR8.7)
  - `unlockPdf` by state.
  - The password goes only on the renderer's standard input after the 4-byte length, for one attempt, never in a log, error or argument. Its buffer is overwritten after the write.
  - A wrong password returns the file to `locked` and raises `wrongPasswordCount`. The fifth refuses the file with PASSWORD_ATTEMPTS_USED and deletes its bytes.
  - The right password continues from completion step 5. The original is deleted once the parts exist, also in a beta session.

- [ ] **Step 43: Reading results and re-uploads (implement).** (W8, W9, W12; BR4.5, BR6.3, BR6.5, BR6.6, BR7.1 to BR7.4, BR7.7)
  - `pagesToProcess` in document order with `documentId` and the current type, a replacement standing in the replaced page's place.
  - `pageImage` only for held parts.
  - `recordReadResults`, which replaces a result only while the part is held. When every page of a document has a result, it runs refinement, not-a-hospital-document, confirm-type and page order. The titles are dropped.
  - A re-upload with `replacesPageId`: only for a requested page, counted nothing, one page only, taking the old page's place.
  - `skipReupload`.

- [ ] **Step 44: Migration `0003_reupload_and_order.sql` and store additions for Group 3 (implement).** `replacement_applied`, `reupload_requested`, `reupload_skipped` and `replaced_by_file_id` as needed, and the page-order columns. Store methods for the reading results, in one transaction per document.

- [ ] **Step 45: Store tests for Group 3.** The migration, the replacement index with a replacement in `splitting`, and a result after release refused.

#### Business logic tests

- [ ] **Step 46: Checklist prompts, first form (implement).** (W13 steps 3 and 4; BR7.5) The page prompts derived from files, pages and documents (unreadable, read-failed, missing-page, out-of-order, not-a-hospital-document, confirm-type). Duplicate-page and summary-bill follow in Group 4 from the bill-model lists.

- [ ] **Step 47: Business-logic tests for Group 3.** At least 15 tests per component:
  - S10 and S11 (attempts left 4, 3, 2, 1; then the fifth refuses with no bytes; Skip removes it);
  - S13 to S17 (the missing page named, the unreadable prompt before missing, the order prompt, a re-upload at 20 files and 60 pages accepted, a 3-page replacement refused, a read failure asking for the page again);
  - two parallel replacements give one `ALREADY_UPLOADED`;
  - the password in no log, error or process list (S10).

#### API

- [ ] **Step 48: Group 3 routes (implement).** The password route with `attemptsLeft`, the skip route, and the prompt fields in `GET /checklist`. OpenAPI entries.

- [ ] **Step 49: Route tests for Group 3.** At least 10: the password never echoed, `attemptsLeft`, PASSWORD_ATTEMPTS_USED, the skip route's Origin check, and the prompt shapes.

#### Frontend slot and documentation

- [ ] **Step 50: Playwright checks, configuration and traceability for Group 3.**
  - **Swap the stand-in (moved from Step 24, founder decision 2026-12-21):**
    - The container uses document-intake by default. The old stand-in stays importable only by its own tests until Step 64.
    - The skeleton journey and the contract journey tests set the bill stage before uploading.
    - The contract suite passes with the unit as the default, including case-processing reading pages through `pagesToProcess`, `pageImage` and `releaseOriginal`.
    - If recorded reader outputs keyed by fixture bytes no longer match the cleaned, split pages, re-key them with the same synthetic fixtures. Nothing is re-recorded from a real bill.
  - A synthetic protected PDF: four wrong passwords, then the right one.
  - A 7-page synthetic bill missing page 3, with the missing page named (the Bolt 29 demo).
  - The `traceability.json` part for Group 3.
  - The founder reviews and commits.

### Group 4 — Bolt 30: summary bills, the checklist, deletion of originals, the sweep, the beta, alerts and the marker test (US2.7, US2.9, US7.5). Final stop after Step 64.

#### Contracts

- [ ] **Step 51: Contract additions for Group 4 (implement).**
  - The beta operations `betaReferenceCodes` and `confirmBetaReferenceCodesShown`, with their C1 routes `GET /beta/reference-codes` and `POST /beta/reference-codes/shown`.
  - `listSessionKeyedEntities` names UploadedFile, UploadedDocument, DocumentChecklist and IntakeRateCount.
  - The probe-session declaration for R-06.

- [ ] **Step 52: Contract tests for Step 51.** Schemas, and the registry test that fails when an intake table holding `sessionId` is missing from `listSessionKeyedEntities`.

#### Data model and database

- [ ] **Step 53: Migration `0004_deletion_and_sweep.sql` (implement).** `beta_reference_code` and the sweep's indexes. `deletion_started_at` and `cleanup_pending` already exist from 0001, because Groups 1 to 3 use them. Shipped migration files are never renumbered or edited.

- [ ] **Step 54: Checklist (implement).** (W13; BR10.1 to BR10.4)
  - The fixed table per stage with item codes, present from the session's files (including released ones), and the pairs.
  - `itemised-bill` added as missing after a summary-only bill.
  - Duplicate-page and summary-bill prompts from the bill-model lists (BR7.6).

#### Business logic

- [ ] **Step 55: Release of originals (implement).** (W10; BR8.1, BR8.5; NFR3.8)
  - Take the write slot.
  - In the beta only, hand over as in BR8.5.
  - Delete the file's bounded key space, check that none remains, then set `released` and `originalDeletedAt`.
  - Answer STORE_UNAVAILABLE, unchanged, until every delete succeeds. A second call answers the same.

- [ ] **Step 56: Session deletion and the beta hand-over (implement).** (W15; BR8.4, BR8.5, BR8.6; NFR8.3, NFR8.7; security-design section 12; LC-9, LC-10)
  - Set the deletion mark, cancel a hand-over in this process through an abort signal, and wait at most 5 s for live writes.
  - Delete every key, then the records, the checklist row last. Answer STORE_UNAVAILABLE while anything remains. An empty session answers deleted.
  - `acceptBetaOriginal` gets 30 s and 3 retries, checks the mark before each try, and raises `alert.beta-handover-failed` on failure.
  - The reference codes are kept until confirmed shown.
  - The production profile refuses the beta on.

- [ ] **Step 57: The clean-up job (implement).** (W16; BR9.1 to BR9.4; NFR3.9, NFR14.7; reliability-design section 9; R-04, R-12)
  - `document-intake-sweep` is a `ScheduledJob` every 5 minutes. Until case-processing registers it (Bolt 31), the contracts job driver runs it in the dev and E2E profile (Q11).
  - Each run:
    - takes the 200 oldest sessions and asks `SessionLiveness` for each, deleting `ended` sessions and leaving `unavailable` ones;
    - applies the 24-hour cap with `TIMED_OUT` and the alert count;
    - resets stuck cuts by attempt, and finishes `cleanupPending` files by deleting their `a<n>/` keys and lowering the number (R-04);
    - deletes rate-count rows past their window, tickets older than 15 s and `completion_arrival` rows older than 1 minute;
    - deletes keys with no record once their session is ended or the object is more than 24 hours old;
    - logs counts only.

- [ ] **Step 58: Probe path, metrics and residency checks (implement).** (NFR3.1, NFR9.1, NFR18.1, NFR19.1; infra R-06)
  - A probe-only session started with `DOCUMENT_INTAKE_PROBE_TOKEN` from the secret store. Its calls are labelled `probe` and left out of the good-call ratio, and each probe run ends with `deleteSessionData`.
  - `scripts/document-intake/probe.ts` runs announce, one chunk, complete, list and end with a tiny synthetic PDF.
  - The health metrics, set by the sweep: oldest byte age, files past the cap, time since the last sweep, bytes held, files by state, deletions, sweep duration and sessions deleted.
  - Start-up refuses a production profile without a residency decision, as test-set-quality does.

- [ ] **Step 59: Business-logic and job tests for Group 4.** At least 15 tests per component:
  - S19 and S20;
  - S22 to S26;
  - the checklist for each stage, with a discharge summary moving from missing to present;
  - release with the byte store failing once;
  - session deletion with complete, locked, partial, splitting, mid-hand-over and released files, keys first and records last;
  - a write after the mark is refused;
  - the sweep with 300 sessions taking two runs, backdated files in every state, a stuck cut, a `cleanupPending` file, and no liveness wired;
  - the launch-configuration test (BR8.6).

  Database-job tests: deletion order against PostgreSQL and RustFS, a full synthetic session deleted within 10 s, and the sweep against both stores.

#### API

- [ ] **Step 60: Group 4 routes and the alert definitions (implement).** (NFR18.2, NFR18.3; monitoring-design (a) to (l))
  - The beta reference-code routes and the probe route. OpenAPI entries.
  - `monitoring/alerts/document-intake.yml`, in the JSON-compatible YAML of `monitoring/alerts/test-set-quality.yml`.
  - The local evaluator: move test-set-quality's `scripts/test-set-quality/check-alerts.ts` logic to `scripts/lib/check-alerts.ts`, shared by both units, with test-set-quality's alert tests unchanged and passing (Q6).

- [ ] **Step 61: Route and alert tests for Group 4.**
  - Route tests (at least 10): Origin on the beta routes, `no-store`, and the probe route refused without its token.
  - Alert tests for (a) to (l):
    - a file one second past the cap raises (a);
    - 49 calls with 5 failures raise (j) and not (i);
    - `busy` counts as failed;
    - 9 failed renderer calls raise nothing from (f);
    - a stopped probe raises (l).

#### Frontend slot

- [ ] **Step 62: Playwright checks for Group 4.**
  - A synthetic summary-only bill (through the case-processing stand-in) adds the itemised bill as missing.
  - A failed read followed by a release leaves no bytes (the Bolt 30 demo checks the store and the logs).
  - Discard deletes everything.

#### Environment, the marker test and documentation

- [ ] **Step 63: The marker test (implement, then run).** (BR8.7, NFR8.6, NFR20.2; S27) Script-generated synthetic files carry a marker in their bytes, their name, their page text and, for protected ones, their password. They run through S1 to S26 against the in-memory profile and the child-process renderer. Afterwards the marker is in none of:
  - the record store or the byte store after release and session end;
  - logs, errors, alerts or metrics;
  - renderer output beyond the parts;
  - temporary folders;
  - any answer but the file's own parts.

  It runs in the stage 1 Jest job on every merge.

- [ ] **Step 64: Final configuration, documentation, traceability and change notes.**
  - Delete `contracts/standins/documentIntake.ts` and its tests. Nothing imports it now.
  - `package.json`: `test:db` gains `tests/db/document-intake`.
  - CI:
    - the database job runs every intake test;
    - `renderer-checks` runs every intake-mode test;
    - the alert tests run in the Jest job.
  - Write `code-summary.md`, `source-manifest.json` (every application path created, modified or deleted) and the full `traceability.json`, with every AC of the 11 stories and every BR and NFR ID.
  - Record the change notes CN-DI1 to CN-DI5 with their commits.
  - The founder reviews and commits.

## Carried points and decisions

### Carried Infrastructure Design findings

Infrastructure Design passed its review with two Major and seven Minor findings (`infrastructure-design/reviews/review-01.md`). Its files are frozen, so each finding is settled here (approving this plan approves the handling) or carried on:

| Finding | What is wrong | Handling in this plan |
|---|---|---|
| R-01 (Major) | The specification says only the record store may need a paid plan. The renderer memory, at least 2 web processes, an always-on worker, the probe, paging and 30-day logs on no-training terms mean no free host fits | Not code. Stated to the founder at the hosting decision and at this stage's approval |
| R-02 (Major) | In the launcher form the app cannot stop an overrun renderer; `hbc-renderer@.service` allows 1,300 s | Step 15: a separate intake socket and service pair (`RuntimeMaxSec=35`, renderer exits when its connection closes, `MaxConnections` equal to the permit count). Step 16 tests that the process is gone after a timeout |
| R-03 | The step-up is worked for 3 processes only; no order between the launcher change and the permit rows; no slice for the host-wide cap | Step 15: the intake socket's limit equals the permit count, and `hbc-renderer.slice` holds the host-wide cap, 8.5 GiB for 2 processes and 4 permits, 10.5 GiB at 6. Order: slice and launcher first, permit rows second. Tested in Step 16 |
| R-04 | An object-store outage still uses up the 5 split attempts | Steps 17 and 57: a file whose `a<n>/` keys could not be deleted keeps its number but is marked `cleanupPending`, and the sweep deletes the keys and lowers the number, so platform failures never count toward the limit |
| R-05 | Who creates the roles is unclear | Step 7: roles and passwords are made by `infra/document-intake/roles.sql` and the test set-up; migrations only grant rights; `USAGE` on the schema only |
| R-06 | The probe has no way in | Step 58: a probe-only session path behind a secret from the secret store; probe calls are labelled and left out of the good-call ratio; each probe session ends with `deleteSessionData` |
| R-07 | The Q3 fallback needs 8 worker connections against 6 | Not built in this plan (the fallback is built only if such a host is chosen). When it is, `di_worker` gets a limit of 8 |
| R-08 | A read of a missing key answers 403 without list rights | Step 11: the byte store treats 403 and 404 on a read as absent; tested against RustFS in Step 12 |
| R-09 | The burst count does not say which rows count | Step 13: a completion writes its row when it starts, before the count; its own row is not counted; refused completions also write a row |

### Settled earlier and applied here

- Infrastructure Design "Corrections to the NFR Design" R-11 to R-14 (Steps 13 and 17).
- Infrastructure Design Q1 A, Q2 A (own record-store server, backups off; nothing to build here beyond the role settings), Q3 A (the worker-host fallback is built only if such a host is chosen, so not in this plan), Q4 A (Step 24).
- NFR Design Q2 C (keep 4 permits, loosen the target), Q2a A (7 s within bursts only), Q3 A (pinned qpdf-wasm plus the pdf.js second check), Q4 B (photos up to 50 megapixels, 1 GiB).
- The Functional Design and NFR Requirements carried items settled by the NFR Requirements and NFR Design answers (FD R-03 in Step 29, FD R-06 in Steps 17 and 43, NFR Req R-03 and R-04 in Steps 13 and 17).

### Founder items for the approval step

- **R-01:** the real cost of hosting this unit (above).
- **The wording-changes and additions lists** at the end of `nfr-design/security-design.md`.
- **The qpdf shim (Step 15, founder decision 2026-12-21):**
  - security-design section 7 says the shipped build runs under `--permission`. It does, but only with the `process.binding("constants")` shim of Step 15.
  - This is a design correction for the approval step; the NFR Design is not reopened.
- **Photos over 50 megapixels are refused.**
- **The 7 s completion target inside bursts.**
- **The HEVC patent point** for decoding HEIC photos.
- **The renderer's residual risk,** now for every family's original.
- **The new probe-absent alert (l).**
- **The new logic digest** (Step 29): an accuracy run is needed before the reader prompt change goes live.
- **The workflow's drift advisory:** the outputs of Contract Design and Delivery Planning have drifted from what was approved, and a redo of Contract Design is suggested. This plan follows the approved contract summary plus the change notes CN-DI1 to CN-DI5. No redo is needed for this unit unless the founder asks for one.

## Out of scope for this unit (follow-ups)

- The upload, camera and checklist screens (family-ui, U8).
- The worker's registration of `document-intake-sweep` and the reading job (case-processing, Bolt 31). Until then the contracts job driver runs the sweep in the dev and E2E profile.
- `SessionLiveness` and `BetaConsentLookup` real implementations (session-privacy, Bolts 32 to 35).
- The worker-host fallback (Infrastructure Design Q3 A), built only if such a host is chosen.
- The timing, load and stress tests against a test environment (Build and Test, cicd-pipeline stage 7), and the recovery drill (stage 8).
- The release workflow and the hosting-dependent post-deploy checks (CI Pipeline and Operation).

## Assumptions & Open Questions

Each question below is built on its recommended option. Approving the plan approves those options.

- **Q1. How the unit is generated.**
  - (Recommended) A. One plan and one approval, built in four passes, one per Bolt, each ending in a founder review and a founder commit. Reason: the unit is too large for one pass, and each Bolt has its own demo.
  - B. One pass for the whole unit. Reason: fewer stops, but one very large change to review.
- **Q2. Stores in the dev and E2E profile.**
  - (Recommended) A. In-memory record store, byte store and permits, with the PostgreSQL and S3 adapters tested in the database job and wired when hosting is decided, as test-set-quality did (its Q12). Reason: no database or bucket is needed to run the app locally, and the adapters are still proven.
  - B. Run a local PostgreSQL and RustFS for dev too. Reason: closer to production, but every local run needs two containers.
- **Q3. Renderer transport in dev and E2E.**
  - (Recommended) A. The child-process transport, as test-set-quality uses (its Q14), with the isolated forms tested in `renderer-checks`. Reason: works on the builder's Mac; the isolation is proven where it can be enforced.
  - B. The container form locally. Reason: closest to production, but needs Docker for every dev run.
- **Q4. libheif package.**
  - (Recommended) A. The `libheif-js` build that ships libheif 1.23.7 as WebAssembly, pinned exactly, chosen in Step 15 after its signature and provenance check. If no such build runs under `--permission`, Step 15 stops and the HEIC point goes back to the founder. Reason: matches the NFR Design and keeps the renderer free of native code beyond the canvas add-on.
  - B. Build libheif to WebAssembly ourselves now. Reason: full control, but a build pipeline to maintain from day one.
- **Q5. Where the migration files are numbered.**
  - (Recommended) A. One file per group (0001 to 0004), never renumbered after it ships. Reason: each group's commit carries its own schema change.
  - B. One file for the whole unit. Reason: simpler, but Group 1 would ship columns that Groups 2 to 4 have not designed yet.
- **Q6. The alert evaluator.**
  - (Recommended) A. Move test-set-quality's evaluator to `scripts/lib/check-alerts.ts` and share it, with test-set-quality's alert tests unchanged. Reason: one evaluator, as monitoring-design asks where it can be shared.
  - B. Copy it into `scripts/document-intake/`. Reason: no change to test-set-quality, but two copies to keep in step.
- **Q7. The migration runner.**
  - (Recommended) A. Generalise test-set-quality's runner into `contracts/server/store/migrate.ts`, taking the directory and table, and use it for both units. Reason: one runner, as the cicd-pipeline assumption says, and no unit dependency.
  - B. A separate runner for this unit. Reason: no change to test-set-quality, but duplicate code.
- **Q8. The reader prompt change (CN-DI1).**
  - (Recommended) A. Make it in Group 2 and record the new logic digest. The accuracy run before go-live is a founder item. Reason: printed titles are what makes photo types right (RF2), and nothing real goes live before the residency decision anyway.
  - B. Leave `printedTitle` and `contentFound` out for now, so types come only from PDF words, file names and the family. Reason: no digest change yet, but photo types and the not-a-hospital-document flag would not work until later.
- **Q9. The shared renderer protocol.**
  - (Recommended) A. Move it to `contracts/server/renderer/protocol.ts`, re-exported from test-set-quality's old path. Reason: both units use it without a new unit dependency.
  - B. Copy it into document-intake. Reason: no change to test-set-quality, but the framing could drift between the two.
- **Q10. Where the intake launcher lives.**
  - (Recommended) A. A separate socket and service pair beside test-set-quality's, joined by one shared slice (R-02). Reason: the intake time limit is enforced by systemd, and each unit's connection limit stays its own.
  - B. One socket for both, with `RuntimeMaxSec` lowered for all. Reason: fewer units, but test-set-quality's long page renders would be cut short.
- **Q11. Running the sweep before case-processing exists.**
  - (Recommended) A. The contracts job driver runs `document-intake-sweep` every 5 minutes in the dev and E2E profile, as test-set-quality's jobs run (its Q13). case-processing takes the registration over in Bolt 31. Reason: deletion is proven from this unit's own build.
  - B. Run it only in tests until Bolt 31. Reason: simpler, but a local app would not clean up.
- Assumption: `renderer/` is owned by test-set-quality; the intake modes are additive under CN-DI5 and its existing tests must stay green in every step that touches it. [assumption]
- Assumption: the timing and load figures are measured in Build and Test against a test environment, so a slower cut on the CI runner is reported, not failed. [assumption]
