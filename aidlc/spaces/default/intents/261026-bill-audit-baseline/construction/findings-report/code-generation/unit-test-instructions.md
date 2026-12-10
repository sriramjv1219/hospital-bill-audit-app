# Unit Test Instructions — findings-report (U6), Bolts 15 to 21

These instructions cover only the tests for this unit. The strategy is Comprehensive: 10 to 15 tests per component, made up of unit, in-process integration, end-to-end, performance and security tests. The methodology is test-after (see the Testing Contract in `code-generation-plan.md`). Every bill, outcome, snapshot, recorded GitHub response and fixture is synthetic. No real or redacted bill is ever read or used.

## Setup

- Run `nvm use` first. It picks Node v24.19.0 from `.nvmrc`. Then run `npm ci` once. This unit adds no dependency, because fast-check and esbuild are already development dependencies.
- Set `NEXT_TELEMETRY_DISABLED=1` for every `next build` and Playwright run.
- **Jest** is configured through `next/jest` in `jest.config.ts`:
  - `testMatch` is `tests/unit/**`, which covers `tests/unit/findings-report/` with no change to the config;
  - `server-only` maps to `tests/mocks/empty.js`;
  - coverage is collected from `units/`, `contracts/`, `app/`, `text/` and `scripts/`, with a global 80% line threshold. That threshold stays unchanged.
- **The performance tests** use their own configuration, `jest.findings-report-perf.config.ts`, created in Step 2. It matches `tests/perf/findings-report/**/*.perf.test.ts` and collects no coverage.
  - `FINDINGS_REPORT_PERF=short` gives the pull-request form, with a 10-minute load.
  - `FINDINGS_REPORT_PERF=full` gives the nightly and release form, with a one-hour load.
  - With the variable unset, the suite runs `short`.
- **Playwright** uses `playwright.config.ts`, with `testDir` `tests/e2e`. Its web server runs `npm run build && npm run start`, so the specs run against a production build.
- The unit and integration tests need no Docker, no network and no database. The TLS test opens a local test server on 127.0.0.1 only, with a throwaway certificate generated in the test. Nothing in this unit's tests holds a credential.

## Commands (this unit only)

Runnable before the first test step (Step 2), as the runner-readiness check:

```bash
npx jest tests/unit/findings-report/runner-smoke.test.ts
npx jest -c jest.findings-report-perf.config.ts tests/perf/findings-report/perf-smoke.perf.test.ts
```

All of this unit's Jest tests:

```bash
npx jest tests/unit/findings-report
```

The same, with this unit's coverage:

```bash
npx jest tests/unit/findings-report --coverage --collectCoverageFrom='units/findings-report/**/*.{ts,tsx}' --collectCoverageFrom='scripts/check-wording-approval.mjs' --collectCoverageFrom='scripts/lib/approved-runs.mjs' --coverageThreshold='{"global":{"lines":80}}'
```

One layer at a time, as the steps reach it:

```bash
npx jest tests/unit/findings-report/model             # Step 5
npx jest tests/unit/findings-report/store             # Step 7 (conformance suite, TLS)
npx jest tests/unit/findings-report/format tests/unit/findings-report/ids tests/unit/findings-report/wording   # Step 10
npx jest tests/unit/findings-report/build tests/unit/findings-report/report tests/unit/findings-report/properties   # Step 14
npx jest tests/unit/findings-report/publish           # Step 16 (attempt rules, fake store)
npx jest tests/unit/findings-report/content tests/unit/findings-report/letters tests/unit/findings-report/session tests/unit/findings-report/classifier   # Step 18
npx jest tests/unit/findings-report/facade tests/unit/findings-report/security   # Step 20
npx jest tests/unit/findings-report/architecture tests/unit/findings-report/size # Step 23
npx jest tests/unit/findings-report/approval          # Step 24
npx jest tests/unit/findings-report/release tests/unit/findings-report/telemetry # Steps 25 and 26
```

The changes this unit makes in other units (Steps 5, 12, 19 and 20):

```bash
npx jest tests/unit/bill-analysis/checks tests/unit/bill-analysis/views tests/unit/bill-analysis/facade tests/unit/bill-analysis/build/scripts.test.ts
npx jest tests/unit/rules-access
npx jest tests/unit/contracts
npx jest tests/unit/accuracy-runner/image.test.ts
```

Performance tests (stage 6), in the short form and the full form:

```bash
FINDINGS_REPORT_PERF=short npx jest -c jest.findings-report-perf.config.ts tests/perf/findings-report
FINDINGS_REPORT_PERF=full npx jest -c jest.findings-report-perf.config.ts tests/perf/findings-report
```

Playwright (Step 22), against the production build:

```bash
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/findings-report
NEXT_TELEMETRY_DISABLED=1 npx playwright test tests/e2e/skeleton/accessibility.spec.ts
```

## Test files

| File or folder | Covers |
|---|---|
| `tests/unit/findings-report/runner-smoke.test.ts` | Runner readiness (Step 2) |
| `tests/unit/findings-report/model/` | Contract shapes, stored shapes with `schemaVersion`, registry, logger events and labels, step-key enum (Step 5) |
| `tests/unit/findings-report/store/conformance.ts`, `inMemoryStore.test.ts`, `tls.test.ts` | Store conformance suite with the interleaving scheduler and the cross-session case; 256 KB items; TLS minimum (Step 7) |
| `tests/unit/findings-report/format/`, `ids/`, `wording/` | Formatters, finding IDs, outcomes digest, catalogue schema, wording guard, reading ease of at least 60, disclaimers, content version, `checkWording` (Step 10) |
| `tests/unit/bill-analysis/checks/lineShares.test.ts`, `tests/unit/bill-analysis/views/reportDetails.test.ts` | `lineShares` for each result type (R-11); `reportDetails` without identifiers (Step 12) |
| `tests/unit/findings-report/build/`, `report/`, `properties/` | Grouping, money counted once, class, route, withholding, Bill Breakdown, ladder, scenarios S1 to S21, worked examples, R-08 build half, R-25, R-26, R-27, property tests (Step 14) |
| `tests/unit/findings-report/publish/` | The attempt rules with a fake store: dead store and the 50 s deadline, two concurrent builds, a step timeout with a retry, the R-10 shared `checkRunId`, a late first-look build, clean-up while a third build opens, sweep at open, no left-over revision (Step 16) |
| `tests/unit/findings-report/content/`, `letters/`, `session/`, `classifier/` | Top 3, desk summary, checklist, dispute pack, audience, marks, five letters, R-08 read half, R-15, deletion, extract, FindingClassifier (Step 18) |
| `tests/unit/findings-report/facade/` | W1 to W8 through the facade with the real bill-analysis and rules-access units; R-10 through the case-processing stand-in (Step 20) |
| `tests/unit/findings-report/security/` | Data inventory, log scan with canaries, reproducibility, cross-session and late writes, no letter or audience stored (Step 20) |
| `tests/unit/findings-report/architecture/` | Import boundaries, outbound calls, `checkWording` isolation, dynamic routes, family-facing strings, log vocabulary, approval-script imports (Step 23) |
| `tests/unit/findings-report/size/` | Report gzip of at most 300 KB on 2,000 lines; `checkWording` bundle of at most 15 KB (Step 23) |
| `tests/unit/findings-report/approval/` | Wording approval script: the nine failure cases, a passing case, the placeholder ID, fail-closed without a previous record (R-15), the first release (R-18), report mode (Step 24) |
| `tests/unit/findings-report/release/` | `approved-runs.mjs`: `findingsReportExercised` read as false when missing; digest match (Step 25) |
| `tests/unit/findings-report/telemetry/` | Alert rule definitions parse; evaluator unit tests (Step 26) |
| `tests/perf/findings-report/` | Build timing at 2,000 and 20,000 lines, reads under load, payload sizes, `checkWording` timing, alert injection (Step 26) |
| `tests/e2e/findings-report/report-routes.spec.ts`, `literal-text.spec.ts`, `letter-chunk.spec.ts` | `no-store` and no caching on `/api/report`; markup shown literally on the skeleton screen and in the PDF; letter-page chunk check ("letter page not built yet" until family-ui) (Step 22) |

## Coverage targets

- At least 80% of lines, measured over this unit's application source: `units/findings-report/**`, `scripts/check-wording-approval.mjs` and `scripts/lib/approved-runs.mjs`. The command above enforces it.
- The project-wide 80% floor in `jest.config.ts` also has to hold on the full `npx jest --coverage` run (Step 27). Neither floor is ever lowered, and no file is excluded to reach it.
- Tests, fixtures and `wording/` text constants are not excluded. The founder-owned wording modules count as source.
- Performance and Playwright tests do not count toward line coverage. Every branch they reach is also covered by a Jest test, apart from the Playwright-only letter-page measurement, which is inactive until family-ui exists.

## Mocking and stubbing

- **Fake store.** `tests/unit/findings-report/publish/fakeStore.ts` wraps the real in-memory `ReportStore`. It adds:
  - per-call delays;
  - a "stop answering" switch, used for the dead-store case;
  - failure injection on any call;
  - the injectable scheduler, which yields between every read and write step so two builds interleave.

  The performance tests use the same store with a fixed configured delay. No test talks to a real store.
- **Fake clock.** Every deadline, retry backoff and timestamp comes from an injected clock. The 50 s deadline and the 5 s per-call limit are tested on fake time, never by waiting. The reproducibility test compares results with times removed.
- **Recorded GitHub responses.** The approval script takes an injected `fetch` and git runner. The fixtures in `tests/fixtures/synthetic/findings-report/github/` are made-up API responses (commit-to-pull-request lookups, pull requests, reviews) and made-up `git diff --name-status -M` outputs, one set per case. No test calls GitHub.
- **Other units.** bill-analysis and rules-access are never mocked in the integration tests. The facade tests use the real units through the container, on synthetic inputs. A grievance-timelines failure is injected by wrapping the rules-access facade, not by replacing its logic.
- **Logger.** Tests capture log lines through the contracts logger's test sink and scan them for canaries. Label registration is reset between tests, so a validator registered in one test never leaks into another.
- **Browser APIs.** The `checkWording` isolation tests replace `fetch`, `XMLHttpRequest`, `localStorage`, `sessionStorage` and `indexedDB` with stubs that throw.

## Test data

- **Synthetic generator.**
  - `tests/fixtures/synthetic/findings-report/scenarios.ts` builds business scenarios S1 to S21 and the worked examples of functional-spec section 11 as `ReportBillDetails` plus check outcomes.
  - `lineGenerator.ts` makes seeded bills at any line count (2,000 and 20,000 for timing and size), using `seededRandom` from `scripts/synthetic-bills/raster.ts`. Each fixture is labelled SYNTHETIC - NOT REAL DATA.
  - The facade journey tests read `tests/fixtures/synthetic/skeleton-bill.pdf` through the real bill-analysis unit.
- **Canary strings** come from `scripts/synthetic-bills/canaries.ts`. They are planted in line descriptions, hospital names, amounts and the six identifier fields, to prove they never reach a log, metric, error, extract or another session. They are also planted as markup and script text, to prove that text is shown literally.
- **Grievance timelines.** `tests/fixtures/synthetic/rules-access/grievance-timelines.json` is rewritten in Step 19 to the six step keys with made-up day counts.
- **No real data.** Tests make temporary data in memory or under the system temp directory, never inside the repository, and delete it afterwards. No real bill, real price list presented as real, or real GitHub account ID appears in any fixture.
