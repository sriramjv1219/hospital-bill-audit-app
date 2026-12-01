# Unit Test Instructions — contracts (U1), walking skeleton (Bolt 1)

How to set up, run and extend the tests for the contracts unit and its walking-skeleton stand-ins. Methodology is test-after (implement a layer, then write and run its tests) at the Comprehensive strategy: 10 to 15 tests per component, unit plus integration plus end to end, and security tests where the NFRs ask for them. Line coverage must stay at or above 80% of application source.

## Prerequisites

- Node v24.19.0: run `nvm use` in the repository root before any `npm` or `npx` command (`.nvmrc`; the `engines` field and `engine-strict=true` refuse other versions).
- Dependencies installed from the lockfile: `npm ci`.
- Playwright's Chromium, once per machine: `npx playwright install chromium`.
- No real or redacted bill anywhere: every fixture is a made-up file under `tests/fixtures/synthetic/`.

## Test framework setup

| Tool | Configuration | Used for |
|---|---|---|
| Jest through `next/jest` | `jest.config.ts`: environment `node` by default, `jsdom` per file with a `@jest-environment jsdom` docblock for screen tests; `@/` mapped to the root; `server-only` mapped to `tests/mocks/empty.js` in tests only; `testMatch` under `tests/unit/`; `coverageThreshold.global.lines` 80 | Unit tests of shapes, schemas, helpers and stand-ins; integration tests that call route handlers in-process; component tests of the skeleton screens' client logic |
| Playwright with `@axe-core/playwright` | `playwright.config.ts`: `webServer` builds and starts the app on port 3100 with `APP_BUILD_PROFILE=skeleton`, `SITE_ORIGIN=http://localhost:3100`, `SKELETON_TMP_DIR` set to a test-owned folder, `NEXT_TELEMETRY_DISABLED=1`; projects `phone` (Pixel 7 Chromium) and `desktop` (Chromium) | End-to-end skeleton journey, failure fixture, cookie and URL checks, two-session isolation, accessibility check |

## How to run this unit's tests

All commands are scoped to this unit's test folders; none runs the whole project suite.

Runner readiness (Step 2 of the plan, before the first test-writing step):

```bash
nvm use
npx jest tests/unit/contracts/runner-smoke.test.ts
npx playwright test tests/e2e/skeleton/runner-smoke.spec.ts --project=desktop
```

Unit and integration tests for this unit, with coverage:

```bash
nvm use
npx jest tests/unit/contracts --coverage
```

One layer at a time (each is a subfolder of `tests/unit/contracts/`):

```bash
npx jest tests/unit/contracts/checks       # Step 4: exact-version and accepted-findings scripts
npx jest tests/unit/contracts/model        # Step 6: primitives, shapes, registry, IDs, rounding, versioning
npx jest tests/unit/contracts/infra        # Step 8: keyed store, temp files, guard, retry, jobs, logger, config
npx jest tests/unit/contracts/standins     # Step 10: shape suite, behaviour, failure paths, log scan
npx jest tests/unit/contracts/api          # Step 12: boundary wrapper, routes, limits, coverage, cookie, catalogue
npx jest tests/unit/contracts/openapi      # Step 13: OpenAPI generation and match
npx jest tests/unit/contracts/screens      # Step 15: screen logic and the PDF writer (jsdom)
```

Type-level tests (branded IDs, closed error codes) are checked by the type check, not by Jest:

```bash
npm run typecheck
```

End-to-end tests for the skeleton:

```bash
nvm use
npx playwright test tests/e2e/skeleton
```

## Expected coverage

- At least 80% of lines across application source (`contracts/**`, `app/**`, `text/**`, `scripts/**`), enforced by `coverageThreshold` and the automatic checks. The threshold is never lowered to make a run pass.
- Every operation of every stand-in is covered by the shape suite; every implemented operation by behaviour tests with the happy path and at least two error or edge cases.
- Every rule BR1.1 to BR10.6 and security requirement NFR5.1 to NFR21.1 of this unit has at least one test or check, named in `traceability.json`.

| Component | Tests (approximate) | Main cases |
|---|---|---|
| Repository check scripts | 14 | exact versions pass; `^`, `~`, range, tag, URL fail; accepted findings with no reason, over 90 days, expired fail; CodeQL results at 7.0 and above fail, medium listed only, accepted findings honoured |
| Primitives (IDs, Paise, dates, quantity) | 15 | each malformed class refused; bounds exactly at and one past the limit; per-field sign policy |
| Error registry and Result helpers | 12 | 31 unique codes; message key pattern; `LIMIT_PAGES` two statuses; reason capped at 200 characters |
| Versioned shapes and accuracy file | 12 | version read first; unknown version; unlisted field top level and nested; missing `serviceApproved` |
| ID generator | 10 | 10,000 distinct; 22 characters after the prefix; URL-safe; secure source only; `parseId` wrong prefix and length |
| Session-keyed registry and deletion list | 10 | 12 entities; derived owners; drift fails |
| Keyed store and temp file store | 12 | cross-session `NOT_FOUND` same as missing; permissions; folder name is not the session ID; full cleanup |
| Late-write guard | 10 | in-flight write finishes before delete; late write refused; marker expiry |
| Retry policies and scheduled jobs | 14 | attempts, backoff and totals per policy; interval bounds; duplicate names; no overlap; alert on failure |
| Logger and alerts | 12 | allow-list; dropped fields and values; no session ID; no free text; `INTERNAL` stack without inputs |
| session-privacy stand-in | 15 | start, resolve, consent, declarations, every end reason, resume from progress, idle sweep catch-up |
| document-intake stand-in | 15 | limits, offsets, concurrent chunk, checksum, release after success and failure, beta on and off, delete |
| bill-analysis stand-in and recorded-output adapter | 12 | readable fixture, fixture marked to fail, unknown file, reversal line, versions recorded |
| case-processing stand-in | 12 | five steps in order, one job per session, release after read whatever the outcome, cancel, register job |
| findings-report stand-in | 10 | stub report label, checks not run, versions, repeatability |
| feedback-insights empty owner | 5 | delete answers deleted, entity list |
| Cross-stand-in failure paths and log scan | 8 | the four Bolt 1 failure paths; log scan over every failure path |
| Boundary wrapper and cookie | 15 | step order, body shape per failure class, Origin, no-store, thrown fault, unknown code, cookie attributes |
| C1 route handlers | 15+ | happy path plus two errors per implemented route; gates; progress is not activity; not-implemented routes; upload limits; coverage of the wrapper |
| OpenAPI documents | 5 | deterministic; every C1 path; committed copy matches |
| Skeleton screens and PDF writer | 12 | validation messages, chunking and resume, polling, error text by code, valid PDF with report text |
| End to end | 10 | journey on phone and desktop, failure fixture, folder empty, cookie, URLs, two sessions, axe on four screens |

## Mocking and stubbing

- No network in unit tests. The only bill-reader adapter is the recorded-output adapter; tests never wire anything else (a configuration test enforces this).
- Time: Jest fake timers for retry backoff, marker expiry, idle time and scheduled-job overlap; no real waits over a second.
- The beta hand-over sink is a test double implementing `BetaHandoverSink` (success, failure); no real sink exists.
- Owner failure is injected by wrapping a stand-in owner so its first `deleteSessionData` fails.
- Logs are captured by pointing the logger at an in-memory destination in tests; the log-scan test reads that capture plus every `Result` reason and every route response body.
- Route handlers are called directly with standard `Request` objects and the `Origin` and `Cookie` headers set as a browser would; nothing mocks the boundary wrapper.
- `server-only` is mapped to an empty module only in the Jest configuration; the build keeps the guard, checked by `npm run check:client-import`.

## Test data management

- Synthetic fixtures in `tests/fixtures/synthetic/`: `skeleton-bill.pdf` (a made-up, readable one-page bill), `skeleton-bill-fail.pdf` (a made-up file the recorded-output adapter answers with `READ_REJECTED`), and the recorded `PageReading` for the readable fixture, keyed by its SHA-256. Every value in them is invented; none comes from a real bill.
- Log-scan probes are fixed synthetic strings (a made-up line description, a made-up patient name, a made-up password, amounts) defined once in a test helper and searched for in every capture.
- Each test creates its own sessions through the stand-ins and its own temporary folder under a per-test `SKELETON_TMP_DIR`, and removes it afterwards; tests do not share state, and the `globalThis` container is reset between test files.
- The end-to-end run uses its own temporary folder and checks that it is empty after each journey.
