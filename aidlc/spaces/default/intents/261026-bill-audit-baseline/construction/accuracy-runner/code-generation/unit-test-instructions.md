# Unit Test Instructions — accuracy-runner (U12), Bolt 14

These instructions cover this unit's tests only. The strategy is Comprehensive (10 to 15 tests per component, unit plus in-process integration plus end to end), and the methodology is test-after (`code-generation-plan.md`, Testing Contract). Every bill, label, snapshot and fixture is synthetic.

## Setup

- Run `nvm use` first (Node v24.19.0, from `.nvmrc`), then `npm ci` once.
- Jest is configured through `next/jest` in `jest.config.ts`, which matches `tests/unit/**`. That covers `tests/unit/accuracy-runner/` with no config change, and coverage is collected from `units/` and `scripts/`. The container test uses `jest.reader.config.ts`, whose `testMatch` is widened in Step 18 to include `tests/accuracy-runner/container/`.
- The unit tests need no Docker, no network and no database. The container test needs Docker Desktop running. The snapshot command's test needs Docker, and runs with the database tests.

## Commands (this unit only)

Runnable before the first test step (Step 2), as the runner-readiness check:

```bash
npx jest tests/unit/accuracy-runner/runner-smoke.test.ts
```

All of this unit's Jest tests (Group 1 and the Group 2 unit tests):

```bash
npx jest tests/unit/accuracy-runner
```

The same, with this unit's coverage:

```bash
npx jest tests/unit/accuracy-runner --coverage --collectCoverageFrom='units/accuracy-runner/**/*.ts' --collectCoverageFrom='scripts/accuracy/**/*.ts' --collectCoverageFrom='scripts/synthetic-bills/**/*.ts' --collectCoverageFrom='scripts/lib/reader-accuracy.ts' --coverageThreshold='{"global":{"lines":80}}'
```

The reader trial's changed tests (Step 21):

```bash
npx jest tests/unit/accuracy-runner/reader-trial.test.ts
```

The container test (Group 2, needs Docker Desktop):

```bash
npx jest -c jest.reader.config.ts tests/accuracy-runner/container
```

The snapshot command's database test (Group 2, needs Docker):

```bash
npx jest -c jest.db.config.ts tests/db/accuracy-runner
```

## Test files

| File | Covers |
|---|---|
| `tests/unit/accuracy-runner/runner-smoke.test.ts` | Runner readiness |
| `tests/unit/accuracy-runner/model.test.ts` | Schemas: manifest, generator inputs, answer key, coverage, run log, detailed report, reason codes (Steps 3 and 4) |
| `tests/unit/accuracy-runner/testset.test.ts` | Safe listing, links refused, Mac files skipped, unlisted folders, page limits, snapshot loading (Steps 5 and 6) |
| `tests/unit/accuracy-runner/output.test.ts` | Canonical JSON, temporary-name writes, fingerprint, clean-up, pruning (Steps 5 and 6) |
| `tests/unit/accuracy-runner/generator.test.ts` | Determinism, pinned sample hashes, existing fixtures unchanged, planted-issue spread (Steps 7 and 8) |
| `tests/unit/accuracy-runner/proof.test.ts` | The synthetic proof and every refusal code (Steps 7 and 8) |
| `tests/unit/accuracy-runner/scoring.test.ts` | Line matching, finding accuracy, coverage, empty cases, admitted-bill table, per-feature figures, labels never written (Steps 7 and 8) |
| `tests/unit/bill-analysis/accuracy-entry.test.ts` | bill-analysis's three accuracy operations: happy path, refused input, reader failure, same outcomes as the existing `runChecksOnLabelled` (Step 9). Run with `npx jest tests/unit/bill-analysis/accuracy-entry.test.ts` |
| `tests/unit/accuracy-runner/run.test.ts` | The whole run with the recorded-output reader: repeatability, failures, exit codes, versions, canaries (Steps 9 and 10) |
| `tests/unit/accuracy-runner/pool.test.ts` | Reader pool: recycling, crash, timeout, retries, page order (Steps 9 and 10) |
| `tests/unit/accuracy-runner/launcher.test.ts` | Paths, git commit and clean flag, Node version, isolation arguments, result acceptance, summary (Steps 11 and 12) |
| `tests/unit/accuracy-runner/end-to-end.test.ts` | `make-set`, then the run, then the import schema (Step 12) |
| `tests/unit/accuracy-runner/image.test.ts` | Dockerfile and `.dockerignore` lint, `build-info.json`, no store or secret in the runner (Step 16) |
| `tests/unit/accuracy-runner/reader-trial.test.ts` | The reader trial on the shared scoring (Step 21) |
| `tests/db/accuracy-runner/snapshot.test.ts` | The snapshot command exports a file that `loadSnapshotFile` accepts (Step 16) |
| `tests/accuracy-runner/container/isolation.test.ts` | Network, writable places, clean-up, real reader, model checksum, repeatability, code version (Step 17) |

## Coverage targets

- At least 80% of lines, measured over the unit's source: `units/accuracy-runner/`, `scripts/accuracy/`, the generator extension and `scripts/lib/reader-accuracy.ts`. The project-wide 80% floor in `jest.config.ts` stays as it is, and is never lowered.
- The container entry point's Docker-only paths (the real reader processes) are covered by the container test, not by line coverage. Every branch that the recorded-output reader can reach is unit-tested.

## Mocking and stubbing

- **Reader.** The unit tests use the recorded-output reader: stored reader answers for the synthetic pages in `tests/fixtures/synthetic/accuracy-runner/`, served through the same C10 `readPage` boundary. Pool tests use a small fake reader process (a Node script) that can answer, crash, hang or write to stderr on command.
- **Docker and git.** Launcher tests replace `docker` with a fake command runner that records its arguments and returns a chosen exit code. They use a real temporary git repository made in the test.
- **Checks and snapshot.** These are never mocked. The tests call bill-analysis's real `runChecksOnLabelled` and rules-access's real `loadSnapshotFile`, on a small synthetic snapshot file in the fixtures.
- **Clock.** Times come from an injected clock, so `ranAt` and timings are fixed in tests. The repeatability test compares files with `runId` and `ranAt` removed.

## Test data

- Only synthetic data, from `scripts/synthetic-bills/`. Tests make bills in temporary folders under the system temp directory, never inside the repository, and delete them afterwards.
- Canary strings are planted in synthetic line text, amounts and label values, to prove they never reach the screen, the run log or the result file.
- Fixed fixtures (recorded reader answers, a small snapshot file and a fixed 6-bill set) live in `tests/fixtures/synthetic/accuracy-runner/`. Each is made by a documented command, and none holds a real bill.
