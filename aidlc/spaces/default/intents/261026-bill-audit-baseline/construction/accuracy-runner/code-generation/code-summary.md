# Code Summary — accuracy-runner (U12), Bolt 14

This summary records what was built for the accuracy-runner unit, group by group (Q2 A). Both groups are complete: all 24 plan steps are ticked and every check passes. The founder reviewed Group 1 on 2026-12-07 and said to continue. Nothing is committed.

## Sources

- The approved plan and unit test instructions: `code-generation-plan.md` and `unit-test-instructions.md` in this folder.
- Answers Q1 to Q9: `code-generation-questions.md` in this folder. Q5 to Q9 were raised while Group 1 was being built, and the plan was approved again after each change.
- Design: `construction/accuracy-runner/nfr-design/security-design.md` and `construction/accuracy-runner/infrastructure-design/`.
- Contract change note CN-17: `inception/contract-design/contract-summary.md`.

## Group 1 — generator, scoring, runner and launcher (Steps 1 to 13)

### Files created

| Area | Files |
|---|---|
| Shared (launcher and runner) | `units/accuracy-runner/shared/{reasons,schemaPath,manifest,files,logLabels}.ts` |
| Runner model | `units/accuracy-runner/runner/model/{common,billFiles,runLog,buildInfo}.ts` |
| Test-set reading and synthetic proof | `units/accuracy-runner/runner/testset/{listing,pages,billFiles,snapshot,modelLock,proof}.ts` |
| Scoring | `units/accuracy-runner/runner/scoring/{lines,findings,figures}.ts` |
| Reader pool | `units/accuracy-runner/runner/reading/{channel,pool,readBill}.ts` |
| Output | `units/accuracy-runner/runner/output/{runFolder,safeOutput}.ts` |
| The run | `units/accuracy-runner/runner/{run,main,start}.ts` |
| Launcher | `units/accuracy-runner/launcher/{main,paths,isolation,summary,cleanup}.ts` |
| bill-analysis accuracy operations (Q5 A, Q8 B) | `units/bill-analysis/accuracy/accuracyEntry.ts` |
| Generator extension (TS-6) | `scripts/synthetic-bills/testset/{version,inputs,bill,writer}.ts` |
| Builder command | `scripts/accuracy/make-set.ts` |
| Canonical JSON | `scripts/lib/canonical-json.ts` |
| Tests | `tests/unit/accuracy-runner/{runner-smoke,model,testset,output,generator,proof,scoring,run,pool,launcher,end-to-end}.test.ts`, `tests/unit/accuracy-runner/samples.ts`, `tests/unit/bill-analysis/accuracy-entry.test.ts` |
| Test fixtures (synthetic) | `tests/fixtures/synthetic/accuracy-runner/{fake-reader.mjs,recordedReader.ts}` |

### Files modified

| File | Change |
|---|---|
| `package.json`, `package-lock.json` | esbuild 0.28.2 as an exact dev dependency. The scripts `accuracy:run`, `accuracy:make-set` and `accuracy:snapshot` (the last has its target in Step 15) |
| `eslint.config.mjs` | The runner reaches other units only through their `index.ts`. The launcher imports only `shared/` and `isolation.ts` from the runner |
| `tsconfig.json` | Includes `units/accuracy-runner/**` and `scripts/accuracy/**` |
| `scripts/lib/reader-accuracy.ts` | Adds `lineKey` and the one-to-one `matchPage`. The existing `accuracyOf` is unchanged until Step 21 |
| `units/bill-analysis/index.ts` | Exports the four accuracy operations. The existing operations are unchanged |
| `contracts/server/schemas/operations.ts`, `contracts/types/interfaces/units.ts` | Strict schemas and types for the four accuracy operations (CN-17) |
| `contracts/server/log/events.ts`, `contracts/server/log/logger.ts` | The runner's and launcher's log events, and the allow-listed fields, including `filePath` for schema-error paths |
| `inception/contract-design/contract-summary.md` | Change note CN-17 |

### Key decisions

- **bill-analysis accuracy operations (Q5 A, Q8 B, CN-17).** There are four additive operations. They run the checks on a labelled bill, read one page with a given reader and return its lines, look up whether a reader is approved, and give each check's class. Each is built from bill-analysis's own internals, so the runner imports nothing else from bill-analysis.
- **Check classes.** 16 checks are "Likely error" and 10 are "Worth asking". Seven have no class in their definitions:
  - DUP-01 and PKG-01, whose class is decided per result;
  - DOC-01, DOC-02, DOC-05, DOC-06 and DOC-07, which are "Explained" guidance.
  The summary lists them as "no class" and judges them against no target. DUP-01 is planted, so its precision is measured but not judged.
- **Planted issues (Q6 A).** The generator plants CAL-01, CAL-03, CAL-07, DUP-01, LOS-01 and LOS-03. A test shows the real checks find each one, and that none fires on another check's bills. The other 27 checks have `billsWithError` 0, are shown as "not measured", and cannot be promoted.
- **Guidance results count as findings (Q7 A).** So DOC-06 scores precision 0.
- **A refused labelled-bill file is `bad-file` (Q9 A).** The checks run before reading. A refused bill is never read, feeds no figure (coverage and the detailed report included) and is listed in the run log.
- **"Stays in shadow" (AC9.4.4).** A check is listed when its precision is below 90% ("Likely error") or 75% ("Worth asking"). A check with no labelled issue is "not measured" and not judged. The runner changes no check's state.
- **Exact line matching (NFR4.1).** It is stricter than AC9.4.5's "after normalisation".

### Smaller decisions made while building

- Issue labels are written beside the LabelledBill in `labelled-bill.json`, because the strict LabelledBill shape has no label field. The synthetic proof covers them byte for byte.
- An extra reason code, `model-checksum-mismatch`, stops the run before reading. There is also an extra `no-class` code, plus launcher reason codes.
- A labelled issue with no lines is a whole-bill issue and matches by bill. Otherwise, a finding must name a labelled line.
- Pruning returns its reason code, and the launcher logs it.
- The launcher accepts a result only through the shared version-first reader. So a result with an extra field is deleted even when its fingerprint matches.
- There is an optional `--readers <n>` setting for the pool size. It is passed into the container only when set.
- The recorded-reader fixtures and the test snapshot are built from the answer keys when the tests run, not committed as files.
- `serviceApproved` is always false with the committed approved-reader list. That is correct for a synthetic-only build.

### Test results (Step 13 check set, Node v24.19.0)

| Check | Result |
|---|---|
| `npm audit --audit-level=high` | Pass. 24 moderate findings, reported, none blocking |
| `npm audit signatures` | Pass |
| Exact versions, accepted findings | Pass |
| Lint, format, type check | Pass |
| `npx jest --coverage` (whole suite) | 121 suites, 1,919 passed, 1 skipped, 0 failed |
| `npx jest tests/unit/accuracy-runner tests/unit/bill-analysis/accuracy-entry.test.ts` (re-run by the orchestrator) | 12 suites, 222 tests, all passed |

Line coverage is 97.47% for `units/accuracy-runner` and 92.76% globally (floor 80%, unchanged). The gaps are the command-line start blocks: `runner/start.ts`, and parts of `runner/main.ts`, `launcher/main.ts` and `make-set.ts`. The container test in Group 2 runs them for real.

## Group 2 — image, snapshot command, container test, job, reader trial and demo (Steps 14 to 24)

### Files created

| Area | Files |
|---|---|
| Image | `accuracy-runner/Dockerfile`, `.dockerignore`, `scripts/accuracy/bundle.mjs` (esbuild bundles plus `build-info.json`) |
| Snapshot command (Q4 A, Q10 A) | `scripts/accuracy/snapshot.ts` |
| Container test | `tests/accuracy-runner/container/{container.ts,container.test.ts}` |
| Tests | `tests/unit/accuracy-runner/{image,snapshotCommand}.test.ts`, `tests/unit/rules-access/setup/snapshotExport.test.ts`, `tests/db/accuracy-runner/snapshot.test.ts` |
| Documentation | `units/accuracy-runner/README.md` |

### Files modified

| File | Change |
|---|---|
| `units/rules-access/setup/commands.ts` | `runSnapshotExport`, a builder-machine set-up command beside `runLargeImport` and `runPause` (Q10 A). It is reachable only through the set-up path, and is not on the C13 interface or the facade (review R-01). In order, it: refuses the launch profile and an unreadable profile; checks its input against a strict schema; requires an active account with the `ops` role; writes the access-log entry with channel `command` first, exporting nothing if that write fails; and returns the same bytes as `exportSnapshotFile`. The web export is unchanged and still needs the second factor |
| `inception/contract-design/contract-summary.md` | Change note CN-18. C13 does not change. The note lists what the set-up command enforces, and states that only the set-up credentials (NFR7.10) decide who can reach it |
| `.github/workflows/checks.yml` | The `accuracy-runner` job. It runs on pull requests, pushes to `main` and nightly, with `permissions: contents: read` and `timeout-minutes: 120`. The path filter includes `tsconfig.json`. Every third-party step is pinned to a full commit, Trivy to the same commit as the reader job. It uploads run logs only. The database job's filter gains `scripts/accuracy/` |
| `jest.reader.config.ts` | `testMatch` also matches `tests/accuracy-runner/container/**` |
| `scripts/lib/reader-accuracy.ts`, `scripts/reader-trial.ts`, `tests/unit/bill-analysis/build/trial.test.ts` | The reader trial's line figure uses the one-to-one `matchPage` (TS-5). Notes say the figures may go down. There are new tests for surplus cells and for duplicates read once. The trial's value figure keeps its old rule |
| `units/accuracy-runner/runner/{run.ts,reading/pool.ts}` | The runner creates the temp, home and cache folders under `/reader-tmp` at start (security-design section 1). Clearing after each page removes files but keeps the folders, which stopped the reader crashing in the container |
| Review fixes (R-03, R-04, R-08) | `units/accuracy-runner/shared/fatal.ts` adds top-level handlers for uncaught exceptions and unhandled rejections, in the runner and the launcher. They log only `internal-error` and the run ID, then exit 1, proved by `tests/unit/accuracy-runner/fatal.test.ts` with a canary. The container write probe also shows that writes fail to `/tmp`, `/var/tmp`, `/run`, `/test-set` and `/snapshot.json`. The run stops with `commit-mismatch` when `--commit` differs from `build-info.json` |

### Test results (Step 24 check set)

| Check | Result |
|---|---|
| `npm audit --audit-level=high`, `npm audit signatures` | Pass. 24 moderate findings, reported, none blocking |
| Exact versions, accepted findings, client-import guard, logic digest, OpenAPI check | Pass |
| Lint, format, type check | Pass |
| `npx jest --coverage` | 124 suites, 1,943 passed, 1 skipped. 93.37% of lines overall (floor 80%, unchanged) |
| Container test (`npx jest -c jest.reader.config.ts tests/accuracy-runner/container`) | 7 of 7 passed. Two real-reader runs gave identical files, so NFR6.1 holds without narrowing |
| Database tests (`npm run test:db`) | 8 suites, 89 passed, 1 skipped |
| Secret scan (gitleaks) on every touched path | Clean |
| This unit's tests, re-run by the orchestrator | 16 suites, 252 tests, all passed |
| After the review fixes: `npx jest --coverage`, container test (rebuilt image), `npm run test:db` | 125 suites, 1,953 passed, 1 skipped, 93.36% of lines. Container test 7 of 7. Database tests 8 suites, 89 passed, 1 skipped. Lint, format, type check and OpenAPI check pass |

### The demo run (Step 23, Bolt 14 demo)

The run used a synthetic set of 40 bills made from seed 2026: 14 PDF bills and 26 photo bills (14 good, 12 poor). The snapshot came from `accuracy:snapshot`. The run used the real reader in Docker. Figures only:

- **Run.** Exit code 0. 40 bills listed, admitted and scored. None refused or failed. No reader process replacements. Run `arn_h_CPO0xz_zlZ1JihG9Tp0g`. `clean: false`, because the tree has uncommitted changes. Fingerprint `9a90387dd8e43b3b24ab1b46c4f62057dd0d794b1b5cc6d540f670feee2ba558`.
- **Line accuracy.**
  - `lineAccuracyPdf` is 1.
  - `lineAccuracyPhoto` is 0. The current reader finds no table lines on synthetic photo pages: 202 labelled lines missed and 44 extra lines read. bill-analysis's own synthetic photo fixtures also read 0 line items, while its PDF fixture reads 5 of 5. So this is a limit of the current reader on photos, not a fault in the runner or the renderer.
- **Per check.** The six planted checks each have 5 or 6 bills with the error and 34 or 35 without. Each has precision 1 and missed-issue rate 0. The other 27 checks are not measured.
- **Per feature.** Drug lines 22 of 66 (0.333). Lakh and crore grouping 4 of 14 (0.286). Tables across pages 28 of 106 (0.264). Handwritten notes are not measured, because the generator draws none. These fractions are low because most of their lines are on photo pages.
- **Timing.** 79 pages in 15.4 s of reading, about 194 ms a page across a pool of 4 (309 pages a minute). Regeneration took 1.8 s, and the whole run 17.4 s. At this rate, 7,500 pages would take well under the 8-hour target. Photo pages that really are read would be slower, so the full timing run (NFR4.5) is still needed.

The set, the snapshot and the run folder are outside the repository, in `02.medical-bill-audit-tol/accuracy-test-set/`, `accuracy-snapshot.json` and `accuracy-runs/`.

### Deviations and findings in Group 2

- **Photo reading is 0** with the current reader (see the demo). The runner measures it correctly, but no photo figure means anything until the reader reads photo tables.
- **Node version in the final image.** The distroless base runs Node v24.22.3, not v24.19.0 from `.nvmrc`. The launcher compares only the build stages' Node version. The reader image has the same gap. Bills made on the Mac with v24.19.0 still regenerated byte for byte in the container, so the proof held in the demo. But security-design section 1 asks for the same version, and a different Node could one day change the generator's bytes.
- **Unused code in the image.** `runner.mjs` bundles `openid-client` and `oauth4webapi` through the rules-access facade, and they are never called. Trivy did not flag them. `generator.mjs` is built as planned, but the runner uses the generator already inside `runner.mjs`.
- **Coverage of `scripts/accuracy/snapshot.ts`.** It is 51% in the default suite, because its database path runs in the database tests. The overall floor holds.
- **Reader settings.** The reader needed only `PATH` and `READER_TMP` in the container.

## Follow-ups

- Widen the generator to plant the other 27 checks' issues, using bills with several documents and issues priced from the snapshot (Q6 A).
- Test-set-quality (U10) takes check classes from the same bill-analysis operation when it judges promotion (Q8 B).
- The reader reads no table lines on synthetic photo pages. Photo reading needs work before the 90% photo target can be measured.
- Pin the final image's Node version to `.nvmrc`, or widen the launcher's check to the final stage. This applies to the reader image as well (review R-02, minor). A different runtime Node can only cause a false refusal of a bill, never a false acceptance.
- Points from the first review that stay open (all minor):
  - **R-05.** The synthetic proof certifies that a bill came from the generator, not that its free-form text is made up. That holds while the generator's inputs are made up, which this build ensures. The later real-bill change must not rely on the proof for anything more.
  - **R-06.** The result file cannot tell test-set-quality how many bills feed each format figure. `perBill` has no capture quality, and the coverage counts include bills left out of the figures. Test-set-quality (U10) needs this for AC9.4.5's 100-bill minimum. It would be an additive C5 field, designed with U10.
  - **R-07.** Photo line accuracy is 0, and the demo cannot separate the reader's limits from the exact-line rule. AC9.4.5's 100-bill launch gate and NFR4.5's 500-bill timing are built as measurements, but neither has been run at full size yet.
  - **R-09.** The synthetic proof and the later label and page reads each read the bill's files. This is a small time cost, well within the run-time target.

## Assumptions & Open Questions

- The full 500-bill timing run (NFR4.5) is the founder's to run overnight. The demo's rate suggests it fits well within 8 hours, but no photo table was really read in the demo. [assumption]
