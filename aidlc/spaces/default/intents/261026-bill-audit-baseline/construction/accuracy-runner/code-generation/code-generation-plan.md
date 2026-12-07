# Code Generation Plan — accuracy-runner (U12), Bolt 14

This plan builds the accuracy-runner unit, the second half of milestone M3: the offline runner that measures line-reading accuracy and finding precision on synthetic bills and writes the strict result file (C5), US9.4. The demo is accuracy figures per check. There are two parts. The launcher runs on the Mac, where the repository is. The runner runs inside a container with no network. The work is built in two groups, with a stop after Group 1 for your review, and you commit once after Group 2 (Q2 A). Application code goes to the repository root. Nothing is deployed.

## Sources

- Requirements: `construction/accuracy-runner/nfr-requirements/security-requirements.md` (NFR4.1 to NFR20.1) and `tech-stack-decisions.md` (TS-1 to TS-7).
- Design: `construction/accuracy-runner/nfr-design/security-design.md` (sections 1 to 12, the STRIDE table).
- Infrastructure: `construction/accuracy-runner/infrastructure-design/` (`infrastructure-specification.md`, `monitoring-design.md`, `cicd-pipeline.md` sections 1 to 9).
- Contracts: `inception/contract-design/contract-summary.md` (C5, C10 `readPage` and `runChecksOnLabelled`, C13 `loadSnapshotFile` and `exportSnapshotFile`, D-CD6, D-CD7). The result-file schema is `AccuracyRunResult` in `contracts/server/schemas/shapes.ts`.
- Unit and Bolt: `inception/units-generation/unit-of-work.md` (U12, D-UG6), `inception/delivery-planning/bolt-plan.md` (Bolt 14). Story: `inception/user-stories/stories.md` (US9.4, AC9.4.1 to AC9.4.7).
- Requirements: `inception/requirements-analysis/requirements.md` (FR16.7, FR16.9, FR16.10, FR16.12, FR16.13, NFR4, NFR6 to NFR9, NFR16, NFR19, NFR20).
- Existing code it builds on: `scripts/synthetic-bills/`, `scripts/lib/reader-accuracy.ts`, `scripts/lib/reader-run.ts`, `scripts/reader-trial.ts`, `reader/` (`Dockerfile`, `reader-image.lock.json`), `units/bill-analysis/index.ts`, `units/rules-access/index.ts`, `scripts/rules-access/load-sample.ts`, `scripts/rules-access/test-db.mjs`, `scripts/lib/logic-digest.mjs`.
- Answers Q1 to Q4 and the decisions applied directly: `code-generation-questions.md` in this folder.
- Team practice: `aidlc/spaces/default/memory/team.md` and `project.md`.

## Story traceability

| Story | Acceptance criteria | Plan steps |
|---|---|---|
| US9.4 Measure accuracy and coverage | AC9.4.1 line accuracy for PDFs and good photos, precision per check | 7, 8, 9, 10, 23 |
| | AC9.4.2 a release can link a run (run log records commit, versions, checksums, digest) | 3, 9, 14 |
| | AC9.4.3 coverage by State, hospital type, procedure, format and capture quality | 3, 7, 8 |
| | AC9.4.4 a check below its target is listed as "stays in shadow" (binding decision with U10) | 11, 12 |
| | AC9.4.5 line figures over the Labelled Test Set (exact matching, NFR4.1) | 7, 8, 23 |
| | AC9.4.6 per-feature and drug-line figures in the run log and summary (Q3 A) | 3, 7, 9, 11 |
| | AC9.4.7 no real bill can run at all in this build (NFR7.2, NFR9.1) | 5, 6 |

Requirements map to steps as follows. `traceability.json`, written after generation, names the exact file for each ID.

| IDs | Steps |
|---|---|
| NFR4.1, NFR4.2, NFR4.3, NFR4.4, NFR4.6 (scoring, empty cases, coverage) | 7, 8 |
| NFR4.5 (run time, pool) | 9, 10, 23 |
| NFR6.1 (repeatability) | 9, 10, 20 |
| NFR7.1 (container isolation) | 11, 17, 19, 20 |
| NFR7.2, NFR9.1 (synthetic proof, no real-bill path) | 3, 4, 5, 6, 11 |
| NFR7.3, NFR16.2 (input checks, manifest only) | 3, 4, 5, 6 |
| NFR7.4, NFR7.5, NFR8.2, NFR8.3 (result file, fingerprint, detailed report, pruning) | 9, 10, 11, 12 |
| NFR7.6 (code version) | 11, 12, 14, 17, 20 |
| NFR7.7, NFR7.8 (no store, no secret) | 9, 11, 16 |
| NFR8.1 (safe output) | 9, 10, 11, 12 |
| NFR16.1, NFR19.1 (versions from the components, approved reader) | 9, 10 |
| NFR20.1 (tests and coverage) | every step's tests, 13, 24 |
| NFR7.11, NFR7.12 (rules-access requirements cited by this unit) | 5, 15 |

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

How this plan applies it: each layer is implemented first, then its tests are written and run, and the next layer starts only when they pass. For this unit, the "data model" layer is the strict zod schemas for the bill files, the manifest, the run log and the detailed report. There is no database. The "data access" layer is the file-system code: reading a bill folder safely, writing through a temporary name and a rename, and pruning. The "business logic" layer is the generator extension, the synthetic proof, the scoring and the run itself. The "API" layer is the two command-line entry points (the runner's `main.ts` and the launcher's `npm run accuracy:run`), plus the builder commands. There is no frontend layer. Volume: 10 to 15 tests per component, as unit tests plus in-process integration tests with the recorded-output reader. The end-to-end level is the synthetic run in Step 12 and the container test in Step 20. The security tests are the refusal, canary and isolation cases the NFRs ask for, and the timing check is Step 23.

## Ground rules for every step

- Run `nvm use` before any `npm` or `npx` command (Node v24.19.0). No Next.js file is changed by this unit.
- Synthetic data only. Every bill, label file, snapshot and fixture is made up. No real or redacted bill, and no real price list presented as real. The runner has no code path that reads a bill without the synthetic proof, and no setting or flag that skips it (NFR7.2, NFR9.1).
- The runner calls the other units only through their interfaces: bill-analysis's C10 operations, including the accuracy operations added in Step 9 (Q5 A), and C13 `loadSnapshotFile` from rules-access. It never imports their internals, enforced by an ESLint restricted-imports rule. It never connects to any store and holds no credential (NFR7.7).
- Planted issues (Q6 A): the generator plants the six issues it can make from one bill document without reference data: CAL-01, CAL-03, CAL-07, DUP-01, LOS-01 and LOS-03. Every other check is listed in `perCheck` with `billsWithError` 0, shown as "not measured" in the summary, and so can never be promoted. Widening the generator (bills with several documents, issues priced from the snapshot) is a follow-up recorded in `code-summary.md`.
- Every result a check produces counts as a finding when precision is scored, guidance results included (Q7 A). This is the cautious reading: a check can never look better than it is.
- No new run-time dependency. esbuild is added to `devDependencies` at an exact version (Q1 A). `npm audit --audit-level=high` and `npm audit signatures` stay clean.
- No secrets in any file. The only values passed into the container are the run ID, the commit and the clean flag (NFR7.8).
- All screen output and the run log go through the contracts unit's allow-list logger. A schema error is logged as a code plus the failing field's path, and an uncaught error as `internal-error` with the run ID only (NFR8.1).
- Never lower the 80% line-coverage floor or disable a check. Report the gap instead.
- Decisions built as applied directly (`code-generation-questions.md`): exact line matching, which is stricter than AC9.4.5's normalisation; the runner lists checks below target but never changes a check's state. The answers raised during Group 1 (Q5 to Q9 in `code-generation-questions.md`) are built as stated above. All are listed in `code-summary.md`.
- No commits, pushes or branches. Generation stops after Step 13 for your review, and after Step 24 for your one commit (Q2 A).

## Target layout

```
units/accuracy-runner/
  shared/            manifest schema and reason codes, shared by launcher and runner (one module, section 5.4)
  runner/
    main.ts          the container entry point: start-up checks, the run, exit codes
    model/           strict zod schemas: answer key, generator inputs, coverage, run log, detail report
    testset/         safe bill-folder listing (no links), page limits, the synthetic proof
    scoring/         line matching (from scripts/lib/reader-accuracy.ts), finding accuracy, coverage, empty cases
    reading/         the reader pool behind C10 readPage: 4 processes, 200-page recycling, 120 s, 3 retries
    output/          canonical sorted JSON, temporary-name writes, result file, fingerprint, run log, detail report
  launcher/
    main.ts          npm run accuracy:run: paths, git, image build, run folder, container, result check, summary
    isolation.ts     the docker build and docker run arguments, reused by the container test
    cleanup.ts       left-over files and pruning of older detailed reports
    summary.ts       the screen summary: counts, figures, "not measured", "stays in shadow", per-feature figures
scripts/synthetic-bills/   extended: GENERATOR_VERSION, generator inputs, planted issues, test-set writer
scripts/accuracy/          make-set.ts (npm run accuracy:make-set), snapshot.ts (npm run accuracy:snapshot)
scripts/lib/reader-accuracy.ts   the one-to-one line matching, used by the runner and the reader trial
accuracy-runner/Dockerfile and .dockerignore
tests/unit/accuracy-runner/      Jest unit and in-process tests (no Docker)
tests/accuracy-runner/container/ the container test (jest.reader.config.ts)
tests/fixtures/synthetic/accuracy-runner/   recorded reader outputs and small fixed synthetic sets
```

## Steps

### Group 1 — generator, scoring, runner and launcher, with their Jest tests. Stop for your review after Step 13.

- [x] **Step 1: Project structure and production configuration skeleton.**
  - Create the target layout's folders.
  - `tsconfig.json` includes `units/accuracy-runner/**` and `scripts/accuracy/**`.
  - Add ESLint restricted imports: the runner imports bill-analysis and rules-access only through their `index.ts` facades, and the launcher imports nothing from the runner except `shared/` and `isolation.ts`.
  - `jest.config.ts` already collects coverage from `units/` and `scripts/`. Check that it picks up the new folders, and leave the 80% global threshold unchanged.
  - Add the `package.json` scripts `accuracy:run`, `accuracy:make-set` and `accuracy:snapshot`, run with `tsx` like the existing scripts.
  - Add esbuild to `devDependencies` at the current stable version, pinned exactly (Q1 A).
- [x] **Step 2: Test runner readiness.** Check that Jest runs `tests/unit/accuracy-runner/` with a smoke test, `runner-smoke.test.ts`. Record the exact commands in `unit-test-instructions.md`. Check that `server-only` resolves under Jest for the facades, the same way the bill-analysis and rules-access tests already do.
- [x] **Step 3: Data model layer — bill files, manifest, run log and detailed report (implement).**
  - Strict zod schemas, refusing unknown fields and versions at every level:
    - the manifest, with a schema version and the list of test-bill IDs, in `shared/`;
    - `generator-inputs.json`, with the generator version, seed, template, line content, planted issues, format and capture quality;
    - `answer-key.json`, with lines and cells page by page, and a feature tag per line (lakh and crore grouping, table across pages, handwritten note, drug line), for AC9.4.6 (Q3 A);
    - `coverage.json`, with State, hospital type, procedure, format, and capture quality `digital`, `good` or `poor`;
    - the run log and the detailed report.
  - `labelled-bill.json` uses bill-analysis's `LabelledBill` schema, taken through the contracts operation schema, not by import from bill-analysis internals.
  - The run log holds every field in security-design section 5.3, plus the fields Infrastructure Design added: pages read per minute, reader process replacements, the model checksum set, the check-logic digest and the generator version. It also holds the per-feature figures (Q3 A).
  - Reason codes in `shared/`: `extra-file`, `missing-file`, `not-synthetic`, `unknown-generator`, `not-regular-file`, `bad-file`, `bad-manifest`, `bad-snapshot`, `no-labelled-lines`, `reader-failed`, `checks-failed`, `nothing-scored`, `invalid-result`, `internal-error`, `prune-skipped-bad-manifest`.
- [x] **Step 4: Data model layer (tests).**
  - Each schema refuses an unknown field and an unknown version, at the top level and nested.
  - Capture quality accepts only `digital` for a PDF bill and only `good` or `poor` for a photo bill.
  - A run log with any bill-content field cannot be built: the schema has no such field, and a test tries one.
  - Every reason code is used in at least one place, checked by a code-search test.
- [x] **Step 5: Data access layer — reading the test set and writing the output (implement).**
  - `testset/`: the bill-folder listing never follows links. It refuses any entry that is not a regular file or folder (`not-regular-file`), and skips names equal to `.DS_Store` or starting with `._` at any depth, counting them. It reads only the folders the manifest lists (NFR16.2). Pages must be an image or a one-page PDF of at most 25,000,000 bytes (bill-analysis's limits).
  - The snapshot is read from `/snapshot.json` and passed to rules-access's `loadSnapshotFile`. Any refusal becomes `bad-snapshot` (NFR7.12).
  - `output/`: a canonical JSON writer with sorted keys at every level, and a write that goes to `<name>.partial`, flushes, then renames. A SHA-256 fingerprint of the final file's bytes (`node:crypto`, TS-3).
  - `launcher/cleanup.ts`: deletes left-over `.partial` files and the result file of any earlier run whose run log is missing or not `complete`. It then prunes older detailed reports of bills no longer in the manifest, using the shared manifest schema, and skips pruning with `prune-skipped-bad-manifest` when the manifest is bad (security-design section 5.4).
- [x] **Step 6: Data access layer (tests).** All tests use made-up folders under a temporary directory.
  - A link, a device-like entry and a folder link are refused and never followed.
  - `.DS_Store` and `._x` are skipped and counted.
  - An unlisted bill folder is never opened.
  - An oversize page and a two-page PDF are refused.
  - A damaged snapshot gives `bad-snapshot`.
  - The canonical writer gives the same bytes for objects with keys in a different order.
  - A write interrupted before the rename leaves only `.partial`.
  - The fingerprint equals a fresh hash.
  - Clean-up removes left-overs and the result file of an incomplete run. Pruning removes a withdrawn bill's entries and keeps the rest. A bad manifest skips pruning and logs the code.
- [x] **Step 7: Business logic layer — generator extension, synthetic proof and scoring (implement).**
  - **The generator.** `scripts/synthetic-bills/` gains the following (TS-6):
    - one exported `GENERATOR_VERSION` constant (Q1 A);
    - a function that makes every file of one bill from its `generator-inputs.json` alone: pages, answer key with feature tags, LabelledBill with the planted issue labels, coverage and the inputs file. It reads no clock, system font, locale or outside file;
    - planted issues for CAL-01, CAL-03, CAL-07, DUP-01, LOS-01 and LOS-03 (Q6 A), spread so that a 500-bill set has at least 10 bills with each issue and at least 30 without (FR16.12);
    - a test-set writer that makes N bills and the manifest from one seed.
    The existing fixtures it already writes stay byte-identical.
  - **The proof** (security-design section 2.2). It regenerates the bill into `/reader-tmp/regen/<billId>/` (a temporary folder in tests) and compares the file lists and every byte. The refusal codes are `extra-file`, `missing-file`, `not-synthetic` and `unknown-generator`. The regenerated copy is deleted when the comparison ends, pass or fail.
  - **Line scoring.** `scripts/lib/reader-accuracy.ts` gains the one-to-one `matchPage` on the canonical JSON key of sorted `[field, text]` pairs, with empty cells dropped and extra lines counted (TS-5, section 4.1). The runner imports it from there.
  - **Finding scoring** (section 4.2). A line check's finding is correct if it names a labelled line. A whole-bill check's finding is correct if the issue is labelled on the bill. A labelled issue with no correct finding is missed. The figures are `precision`, `missedIssueRate`, `billsWithError` and `billsWithout`. `perCheck` lists every check in the snapshot, sorted.
  - **Coverage.** Coverage counts, the admitted-bill table (section 4.2a), the empty-case values (section 4.3), and per-feature and drug-line figures with "not measured" where no lines are behind them (Q3 A).
- [x] **Step 8: Business logic layer (tests).**
  - **Generator.**
    - It gives identical bytes twice for each bill type and capture quality.
    - A test pins the SHA-256 of a fixed sample for the current `GENERATOR_VERSION`.
    - The existing bill-analysis fixtures are unchanged.
    - A 500-bill set from one seed has at least 10 bills with and 30 without each planted issue. This is checked on the inputs only, so the test stays fast.
  - **Proof.**
    - A generated bill is accepted.
    - One changed byte is refused, in a page, in `answer-key.json`, in `labelled-bill.json` (one issue label) and in `coverage.json`.
    - An extra file, a missing file, a missing `generator-inputs.json` and an unknown generator version are each refused with their codes.
    - The regenerated copy is gone after a pass and after a refusal.
  - **Scoring.**
    - Two identical lines read once score one of two.
    - An extra line leaves the score unchanged and is counted.
    - Swapped cells do not match, and neither does a surplus non-empty cell.
    - Empty cells are ignored.
    - A poor photo stays out of the photo figure.
    - A finding on the right bill but the wrong line is wrong. A whole-bill finding matches by bill. A missed issue raises the missed rate.
    - There is one test for each empty case, with its value and its run-log note.
    - There is one test for each row of the admitted-bill table.
    - `perCheck` lists every snapshot check, including one with no findings.
    - A feature with no lines is "not measured".
  - **Labels.** A property test (fast-check): the scoring never writes to a label structure, because a reading result never reaches a label (NFR4.3).
- [x] **Step 9: Business logic layer — the run (implement).**
  - **bill-analysis accuracy operations (Q5 A).** bill-analysis's own public entry point (`units/bill-analysis/index.ts`) and its C10 interface in contracts gain three additive operations, built from bill-analysis's own internals, so no other unit touches them:
    - run the checks on a labelled bill with no store or reader setup;
    - read one page with a reader process the caller supplies, and return the read lines (header, totals and line cells) instead of only storing them;
    - look up whether a named reader is approved for real bills, from bill-analysis's approved-reader list;
    - give each check's class ("Likely error" or "Worth asking") from bill-analysis's own check definitions (Q8 B), recorded in the same change note CN-17. The launcher's "stays in shadow" list (Step 11) uses this class. Test-set-quality will need the same source when it judges promotion.
  - **A refused labelled-bill file (Q9 A).** When bill-analysis refuses a bill's `labelled-bill.json`, the bill is `bad-file`: it is left out of every figure and listed in the run log, as security-design section 3 says.
    Each has a strict schema in `contracts/server/schemas/operations.ts`. Change note CN-17 in `contract-summary.md` records them in the same change (contracts BR4.4). bill-analysis's existing operations and tests are unchanged. Its new operations get their own tests in `tests/unit/bill-analysis/accuracy-entry.test.ts`: the happy path, a refused input, a reader failure, and checks that give the same outcomes as the existing `runChecksOnLabelled`.
  - **Reading** (`runner/reading/`). The reader pool runs behind the page-reading accuracy operation above, with the reader gateway pointed at in-container reader processes `/nodejs/bin/node /reader/src/main.ts`. It has 4 processes by default, set from the launcher's settings. A process is replaced after 200 pages, after a crash and after a timeout. Each page attempt has 120 s, with up to 3 retries (D-CD6). The pages of a bill are read in parallel and put back into page order. A reader process's scratch files are cleared after each page.
  - **Checks.** The labelled-bill check operation above runs on each admitted bill's LabelledBill.
  - **The run** (`runner/main.ts`).
    1. It creates the folder values under `/reader-tmp` and checks the model checksums against `/reader/reader-image.lock.json`. If any differs, it stops before reading.
    2. It loads the snapshot, then the manifest. A bad one stops the run before any bill is read.
    3. For each bill in sorted order, it runs the proof and the input checks, then reads and scores the bill.
    4. It writes the detailed report, then the result file (checked against the shared `AccuracyRunResult` schema, otherwise `invalid-result` and no file), then the run log last with `"complete": true`.
    It sets exit code 0 when every bill was scored, 2 when some were refused or failed, and 1 for a failed run or `nothing-scored`. A top-level handler catches uncaught errors.
  - **Versions.** `readerName`, `readerVersion` and `promptOrModelVersion` come from the reader's start-up self-check and model checksums. `ruleLibraryVersion` and `referenceDataVersions` come from the snapshot. `serviceApproved` comes from bill-analysis's approved-reader lookup above. The check-logic digest and the generator version come from `/app/build-info.json` (NFR16.1, NFR19.1).
- [x] **Step 10: Business logic layer (tests).** These run in process, with the recorded-output reader from `tests/fixtures/synthetic/accuracy-runner/`.
  - A small synthetic set runs through, and `AccuracyRunResult.parse` accepts its file.
  - Two runs give byte-identical files apart from `runId` and `ranAt` (NFR6.1).
  - A reader failure on one bill gives `reader-failed`, and the bill still counts in `perCheck`.
  - A check failure gives `checks-failed`, and the bill still counts in the reading figures.
  - Refused bills give exit code 2. A run with nothing scored gives exit code 1 and no result file. A bad snapshot or manifest gives no result file.
  - A changed model checksum stops the run before reading.
  - Pool behaviour, with a fake reader process: recycling after 200 pages, replacement after a crash, the timeout and retries, and page order restored after parallel reading.
  - The versions in the file equal those reported by the reader and the snapshot. `serviceApproved` is checked for each case.
  - Canary strings planted in synthetic bills never appear in the screen output, the run log or the result file, on every path: a reader message, a schema error, a check failure and an uncaught exception (NFR8.1).
  - An interrupted run leaves no complete result file.
- [x] **Step 11: API layer — the launcher and the builder commands (implement).**
  - `launcher/main.ts`:
    1. It resolves the test-set, snapshot and output paths to their real locations. It refuses a test-set or output folder that is the repository, or inside or above it, including through a link.
    2. It reads `git rev-parse HEAD` and `git status --porcelain`, and refuses to build when the base image's Node version differs from `.nvmrc`.
    3. It builds `accuracy-runner:<commit>` with `CODE_COMMIT`, runs the clean-up, creates `runs/<runId>/` and starts the container with the arguments from `isolation.ts`.
    4. It accepts the result only when the container exited 0 or 2, the run log says `complete`, and its own hash of `accuracy-result.json` equals the logged fingerprint. Otherwise it deletes the result file and any `.partial`, and exits 1.
    5. It prints the summary: counts by reason, figures, "not measured" figures, checks below their class target listed as "stays in shadow", with the class taken from bill-analysis's check-class operation (Q8 B, AC9.4.4), per-feature figures, the result file's path and its fingerprint.
  - `launcher/isolation.ts`: `--rm`, `--network none`, `--read-only`, the read-only mounts `/test-set` and `/snapshot.json`, the writable `/out`, `--tmpfs /reader-tmp`, the label `accuracy-run=<runId>`, and the run-time values `--run-id`, `--commit` and `--clean`. Nothing else is passed (NFR7.8).
  - `scripts/accuracy/make-set.ts` (`npm run accuracy:make-set -- --out <folder> --count <n> --seed <s>`) writes a synthetic set with the generator. It refuses a folder inside the repository.
- [x] **Step 12: API layer (tests).**
  - Launcher tests on a temporary git repository, with Docker replaced by a fake command runner:
    - a clean checkout and a changed one give the right commit and clean flag;
    - the image tag equals the commit;
    - a Node version that differs from `.nvmrc` is refused;
    - a test-set or output folder inside, equal to or above the repository is refused, including through a link;
    - the isolation arguments are exactly the list in security-design section 1;
    - an exit code other than 0 or 2, a run log that is not complete, and a fingerprint mismatch each delete the result file and exit 1;
    - the summary lists "not measured" figures and "stays in shadow" checks, and holds no canary.
  - `make-set` refuses a folder in the repository and writes a manifest that the shared schema accepts.
  - An end-to-end in-process run: `make-set` with 6 bills, then the runner with the recorded-output reader, then the import schema accepting the file.
- [x] **Step 13: Group 1 checks and summary.**
  - Run the local check set as the workflow does: `npm ci`, audit, signatures, exact versions, accepted findings, lint, format, type check, and Jest with coverage at or above 80% of lines.
  - Record the results and the files of Group 1 in `code-summary.md`.
  - **Stop for your review.**

### Group 2 — the image, the container test, the job, the reader trial and the demo run. Final stop after Step 24.

- [x] **Step 14: Environment and build configuration — the image (implement).** `accuracy-runner/Dockerfile` has three stages, as in `cicd-pipeline.md` section 4:
  - `reader-build` repeats the reader's own install from `reader/package-lock.json` with `npm ci --omit=dev --ignore-scripts`.
  - `runner-build` runs `npm ci --ignore-scripts` from the root lockfile, then bundles `units/accuracy-runner/runner/main.ts` and the generator into `runner.mjs` and `generator.mjs` with esbuild, using the repository's `server-only` resolver. It runs `node scripts/check-logic-digest.mjs` and writes `build-info.json` with the commit, the digest and `GENERATOR_VERSION`.
  - The final stage uses the reader image's pinned distroless Node 24 `nonroot` base. It copies only named folders into `/app` and `/reader`, both root-owned and read-only (Q1 A). It sets `TMPDIR`, `READER_TMP`, `HOME`, `XDG_CACHE_HOME`, `npm_config_cache` and `NEXT_TELEMETRY_DISABLED`, and the entry point is `/nodejs/bin/node /app/runner.mjs`.
  - A `.dockerignore` leaves out everything not named: `node_modules`, `.git`, `aidlc`, `.claude`, `tests`, and any local output.
- [x] **Step 15: Environment and build configuration — the snapshot command (implement, Q4 A).** `scripts/accuracy/snapshot.ts` (`npm run accuracy:snapshot -- --out <file>`) does the following:
  1. It starts the throwaway PostgreSQL with `scripts/rules-access/test-db.mjs`.
  2. It applies the migrations and loads rules-access's synthetic sample launch files, labelled "SYNTHETIC - NOT REAL DATA", with `scripts/rules-access/load-sample.ts`.
  3. It exports through a new builder-machine export in rules-access (Q10 A). The export runs through the command channel, like `runLargeImport` and `runPause`: it needs the ops role, writes an access-log entry with channel `command`, and returns the same bytes as `exportSnapshotFile` for the same library version. It is recorded with a change note on C13 (CN-18) in `contract-summary.md`. The command writes the file outside the repository.
  4. It stops the database.
  The web export `exportSnapshotFile` is unchanged and still needs the ops role and a fresh second factor. Tests for the new export: refused without the ops role, logged with channel `command`, and byte-identical to `exportSnapshotFile` for the same version. These go in `tests/db/accuracy-runner/snapshot.test.ts` and rules-access's command tests.
- [x] **Step 16: Environment and build configuration — tests for Steps 14 and 15.**
  - A Dockerfile lint test: every base is pinned by digest, the final stage runs as `nonroot`, and only named folders are copied. It also checks that `.dockerignore` leaves out `aidlc/`, `.claude/`, `.git/` and `tests/`.
  - A `build-info.json` content test.
  - The snapshot command's test runs in the database job only, with Docker: the exported file loads through `loadSnapshotFile` and its source field says synthetic.
  - A code-search test finds no store connection, credential or environment-variable secret in `units/accuracy-runner/` (NFR7.7, NFR7.8).
- [x] **Step 17: The container test (implement).** `tests/accuracy-runner/container/` takes its isolation arguments from `launcher/isolation.ts`. It makes each throwaway run folder writable (mode `0777`, test only), and each probe uses `--entrypoint /nodejs/bin/node`. It checks the following, as in `cicd-pipeline.md` section 5:
  - an outbound connection fails;
  - writes to `/`, `/app`, `/reader`, `/etc` and `/home` fail, and writes to `/out`, `/reader-tmp` and `/dev/shm` succeed;
  - marker files are gone after `--rm`: the test polls `docker ps -a` with the run label for up to 30 s, searches the run folder and its temporary parent, and checks that a second container starts empty;
  - the real reader reads one synthetic page under the settings;
  - a test-only image with one changed model file stops at start-up;
  - two real-reader runs give the same file apart from `runId` and `ranAt`;
  - the commit, `build-info.json` and the image tag agree.
- [x] **Step 18: Environment and build configuration — test configuration.** Widen `jest.reader.config.ts` `testMatch` to also match `<rootDir>/tests/accuracy-runner/container/**/*.test.ts`. The reader job keeps passing `tests/reader`, so it never runs the runner's container test.
- [x] **Step 19: Environment and build configuration — the job (implement).** In `.github/workflows/checks.yml`, add the `accuracy-runner` job, shaped as in `cicd-pipeline.md` sections 2 and 3:
  - It runs on every pull request, on every push to `main` and nightly, with `timeout-minutes: 120` and `permissions: contents: read`.
  - Its changed-paths step covers every path listed there, plus `tsconfig.json` (Q1 A). When none changed, it reports success.
  - The heavy steps are: Node from `.nvmrc`, `npm ci`, `node scripts/reader-lock.mjs`, the image build, Trivy pinned to the same commit as the reader job, `scripts/check-trivy.mjs`, and the container test.
  - It uploads the run logs only, never pages or detailed reports.
  - Every third-party step is pinned to a full commit identifier.
- [x] **Step 20: Container test run (tests).** Run `npx jest -c jest.reader.config.ts tests/accuracy-runner/container` locally with Docker Desktop. If the real reader is not byte-repeatable, record the differences, narrow the check as NFR6.1 allows, take the tolerance from this run, and raise it in `code-summary.md`.
- [x] **Step 21: The reader trial moves to the shared scoring (TS-5).** `scripts/reader-trial.ts` uses the one-to-one `matchPage`. Its notes record that the figures may go down, because surplus cells and duplicates no longer count. Its existing tests are updated to the new rule, and a new test covers duplicates read once.
- [x] **Step 22: Documentation.**
  - TSDoc on every exported type and function, naming the requirement IDs it enforces.
  - `units/accuracy-runner/README.md`: the two parts, the three writable places, the commands (`accuracy:make-set`, `accuracy:snapshot`, `accuracy:run`), the exit codes, what to carry (the result file, picked by its printed path, with its fingerprint), the overnight 500-bill run, and that no real bill may ever be used.
- [x] **Step 23: The demo run.** Make a 40-bill synthetic set above the repository (`02.medical-bill-audit-tol/accuracy-test-set/`). Export the snapshot with `accuracy:snapshot`, then run `accuracy:run` with the real reader. Record in `code-summary.md` the figures per check, `lineAccuracyPdf` and `lineAccuracyPhoto`, the per-feature figures, the timing per page and the fingerprint. Record figures only, never bill content.
- [x] **Step 24: Group 2 checks, summary and traceability.**
  - Run the whole local check set as in Step 13, plus the container test and the snapshot command's database test.
  - Record the results and all files of Bolt 14 in `code-summary.md`.
  - Write `source-manifest.json` and `traceability.json` for the unit.
  - **Final stop for your one commit.**

## Design points shown at the stage approvals (Q1 A)

- NFR Design R-11: the threat table's elevation-of-privilege row in the frozen `security-design.md` names `/out` and `/reader-tmp` but not `/dev/shm`. The code and the container test use all three places.
- Story AC9.4.5's "after normalisation" is built as exact matching (NFR4.1), and AC9.4.4's "marked for shadow mode" is built as a summary listing (the binding decision stays with U10). Both are listed in `code-summary.md`.

## Out of scope for this unit

- Any real bill, the home for real bills and the real-bill code path (NFR9.1). These come in a later, reviewed change, after the founder's data-residency decision.
- The import of the result file, the fingerprint comparison at promotion and the "measured" rule (test-set-quality, U10, security-design section 11).
- The full 500-bill timing run (NFR4.5): it is yours to run overnight with the same commands.
- Entries in `accuracy/approved-runs.json`: none are added in a synthetic-only build.
- Planted issues for the 27 checks that need reference prices or a second document (Q6 A). This is a follow-up to widen the generator. Until then those checks are not measured and cannot be promoted.
