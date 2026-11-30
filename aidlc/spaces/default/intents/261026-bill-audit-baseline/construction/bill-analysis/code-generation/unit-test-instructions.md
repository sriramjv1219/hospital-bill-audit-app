# Unit Test Instructions — bill-analysis (U4), Bolts 2 to 10

How to set up, run and extend the tests for the bill-analysis unit. Methodology is test-after (implement a layer, then write and run its tests) at the Comprehensive strategy: 10 to 15 tests per component, unit plus integration plus end to end, with security and performance tests where the NFRs ask for them. Line coverage must stay at or above 80% of application source.

## Prerequisites

- Node v24.19.0: run `nvm use` in the repository root before any `npm` or `npx` command.
- Dependencies installed from the lockfile: `npm ci`.
- Playwright's Chromium, once per machine: `npx playwright install chromium`.
- For the reader test environment only: Docker, able to run a container with network mode "none". Without Docker the reader tests skip locally with a message; in CI they fail.
- No real or redacted bill anywhere. Every fixture is generated from invented values by `scripts/synthetic-bills/`.

## Test framework setup

| Tool | Configuration | Used for |
|---|---|---|
| Jest through `next/jest` | `jest.config.ts` (existing): environment `node`; `@/` mapped to the root; `server-only` mapped to an empty module in tests only; `testMatch` under `tests/unit/`; `collectCoverageFrom` adds `units/**` and `reader/src/**`; `coverageThreshold.global.lines` 80 (unchanged) | Unit and property tests of shapes, parsers, store, vault, gateway, pool (with a fake reader process), reader program modules, builder, corrections, views and checks; integration tests through the facade and the skeleton routes in-process |
| Jest, reader environment | `jest.reader.config.ts`: `testMatch` under `tests/reader/`, long timeouts, not part of the default run | Isolation, timing, load, restart and alert-injection tests against the real reader image (run by the `reader-checks` job) |
| Playwright | `playwright.config.ts` (existing), with a throwaway identifier key generated at start | The skeleton journey with the real bill-analysis on phone and desktop |

## How to run this unit's tests

All commands are scoped to this unit; none runs the whole project suite.

Runner readiness (Step 2 of the plan, before the first test-writing step):

```bash
nvm use
npx jest tests/unit/bill-analysis/runner-smoke.test.ts
npx jest -c jest.reader.config.ts tests/reader/runner-smoke.test.ts
```

Regenerate the synthetic fixtures (deterministic; the output is committed):

```bash
npx tsx scripts/synthetic-bills/generate.ts
```

Unit and integration tests for this unit, with coverage:

```bash
nvm use
npx jest tests/unit/bill-analysis --coverage
```

One layer at a time (each is a subfolder of `tests/unit/bill-analysis/`):

```bash
npx jest tests/unit/bill-analysis/model       # Steps 4, 16, 22: shapes, parsers, snapshot, definitions
npx jest tests/unit/bill-analysis/data        # Steps 6, 18, 23: store, key-usage index, vault, key retirement, gateway, pool, telemetry, alerts, TLS
npx jest tests/unit/bill-analysis/reading     # Steps 8, 13: reader program modules, readPage, probe, log scan
npx jest tests/unit/bill-analysis/builder     # Step 20: bill model, confirmations, corrections, views, data inventory
npx jest tests/unit/bill-analysis/checks      # Step 25: runner, the 33 checks, scenarios, reproducibility
npx jest tests/unit/bill-analysis/facade      # Steps 10, 26: shape suite, wiring, deletion, in-process journey
```

Reader test environment (needs Docker):

```bash
nvm use
npx jest -c jest.reader.config.ts tests/reader
```

End-to-end skeleton journey with the real bill-analysis:

```bash
nvm use
npx playwright test tests/e2e/skeleton
```

## Expected coverage

- At least 80% of lines across application source, now including `units/**` and `reader/src/**`, enforced by `coverageThreshold` and the automatic checks. The threshold is never lowered.
- Every C10 operation is covered by the contracts shape suite and by behaviour tests with the happy path and at least two error or edge cases.
- Every BR1.1 to BR16.4, every NFR ID of `security-requirements.md` and every AC assigned to U4 has at least one test or check, named in `traceability.json`.

| Component | Tests (approximate) | Main cases |
|---|---|---|
| Reading shapes, page checks, scripts, fingerprints | 12 | unknown fields; size limit at and over; file types by leading bytes; Indian scripts; stable fingerprints |
| Store and key-usage index | 14 | marker-conditional writes; sweep; cross-session; index on write, re-read, sweep, repeat |
| Vault and key ring | 12 | sealing; session and field binding; missing key; reload; `open` only from two modules |
| Key retirement job | 10 | in-use kept; under 24 hours kept; destroyed when retired and unused; current never destroyed; no overlap |
| Gateway and tiers | 12 | each tier; unlisted reader; paid terms; region; `production-real` accuracy record |
| Pool and channel | 12 | crash, hang, malformed answer, socket self-check, 200-page recycle, unhealthy |
| Telemetry and alerts | 12 | every event and field survives; free text dropped; each alert fires and clears; left-out minutes alert |
| TLS policy | 4 | TLS 1.1 refused; TLS 1.2 passes; plain refused |
| Reader program modules | 12 | text layer rows and confidence; multi-page refused; self-check; temp folder empty |
| `readPage` and probe | 15 | read, unreadable, failed, malformed, Devanagari, instruction-like text, re-read, after deletion, S8; probe rules |
| Value parsers | 15 | lakh and crore, credits, ambiguity, day-first dates, times, quantities, property tests |
| Bill model builder | 15 per step group | duplicate pages, documents, lines, matching, supporting records, case details, primary bill, totals, re-apply, consistency; S2, S4, S5, S11, S13, S14, S16, S17 |
| Confirmations, corrections, views, extract | 15 | W3, W4, W7; data inventory of the six restricted values |
| Check runner | 15 | states, could-not-run, waiting, tolerance, faulting check, labelled bills, digest |
| Each check family (calculation, duplicate, stay and room, price, package, document, shadow) | 10 to 15 each | both sides of tolerances; missing inputs; scenario cases |
| Facade and wiring | 12 | shape suite; registry drift; deletion; in-process journey |
| Reader test environment | 8 | isolation; checksum refusal; multi-page refusal; job timing; load; restart; alert injection |
| End to end | existing skeleton set | journey on phone and desktop with the real bill-analysis; fixture marked to fail |

## Mocking and stubbing

- No network in unit tests. Code tests run under the `code-tests` tier, where only the recorded-output adapter is allowed (a configuration test enforces this).
- The pool is tested with a fake reader process (a small script under `tests/unit/bill-analysis/data/fakes/`) that can crash, hang, answer badly or report an open socket.
- The secret store is the in-memory implementation; each test file generates its own throwaway key; no key is committed.
- Time: Jest fake timers for key reload, retirement ages, probe minutes, recycle limits and the job's no-overlap rule.
- Logs are captured by pointing the logger at an in-memory destination; the log-scan tests read that capture, every `Result` reason and every metric event.
- The rule snapshot is the fixture snapshot (`units/bill-analysis/fixtures/snapshot.ts`); tests that need other settings derive a copy from it.

## Test data management

- Every bill, page image, recording and answer key is produced by `scripts/synthetic-bills/` from invented values and committed under `tests/fixtures/synthetic/bill-analysis/`. Regenerating gives byte-identical files; a test checks this.
- Canary strings for the log scans (a made-up patient name, UHID, phone number, address, policy number, age and line description) are defined once in a test helper and planted in synthetic pages.
- Each test creates its own sessions and store; nothing is shared between test files, and the container is reset between files.
- The reader test environment uses only the generated synthetic set; its timing results are written to a build artifact, never into the repository.
