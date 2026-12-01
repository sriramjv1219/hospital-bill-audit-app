# Code Generation Plan — contracts (U1), walking skeleton (Bolt 1)

This plan builds the contracts unit together with Bolt 1, the walking skeleton: the repository checks (slice 1a), the shared types, interfaces and seven stand-ins (slice 1b), and the end-to-end path from uploading a synthetic bill to a stub report downloaded as a device-built PDF, with the original deleted once read (slice 1c). Application code goes to the repository root; nothing is deployed (hosting is not decided).

## Sources

- Unit design: `construction/contracts/functional-design/functional-spec.md` (workflows 1 to 7, stand-in table, failure-path tests, change notes CN-1 to CN-6), `rules.md` (BR1.1 to BR10.6), `entities.md` (registries and shapes).
- Security: `construction/contracts/nfr-requirements/security-requirements.md` (NFR5.1 to NFR21.1), `tech-stack-decisions.md` (TS-1 to TS-9), `construction/contracts/nfr-design/security-design.md` (module layout, boundary wrapper, logger, guard, stand-in specifics).
- Contracts: `inception/contract-design/contract-summary.md` (C1 routes, C3, C5, C6, C7 to C14, time limits, error mapping).
- Unit and Bolt: `inception/units-generation/unit-of-work.md` (U1), `inception/delivery-planning/bolt-plan.md` (Bolt 1a, 1b, 1c and the Definition of Done).
- Requirements: `inception/requirements-analysis/requirements.md` (FR2.3, FR2.10, FR4.4, FR10.3, NFR5 to NFR8, NFR12, NFR13, NFR16, NFR19 to NFR21).
- Answers Q1, Q1a, Q2 and Q3 in `code-generation-questions.md` in this folder: Gitleaks and CodeQL on a public repository; a small text-only PDF writer; all three slices in one pass.
- Team practice: `aidlc/spaces/default/memory/team.md` and `project.md`.

## Story traceability

U1 has no stories of its own. Bolt 1 builds thin versions of three stories that later Bolts complete:

| Story | Thin version in Bolt 1 | Plan steps | Completed in |
|---|---|---|---|
| US2.1 Upload bills and documents from files | Upload a synthetic bill through the chunked REST upload routes, with the 20-file and 25,000,000-byte limits | 9, 11, 14 | Bolt 27 |
| US7.5 Have my original files deleted once read | The document-intake stand-in deletes each original once read, including when reading fails, and at session end | 9, 10, 15 | Bolt 30 |
| US5.4 Download the report on desktop | The stub report downloads as a PDF built on the device; nothing is sent back to the server | 14, 15 | Bolt 38 |

Rules and security requirements map to steps as follows; `traceability.json` (written after generation) names the exact file for each ID.

| IDs | Steps |
|---|---|
| BR1.1 to BR1.8, BR2.1 to BR2.6, BR3.1 to BR3.5, BR4.1 to BR4.4, NFR7.1 to NFR7.3, NFR7.6, NFR13.1, NFR16.1 | 5, 6, 17 |
| BR5.9, BR6.2, BR6.4, NFR7.4, NFR8.1, NFR8.4, BR1.8 (retry policies) | 7, 8 |
| BR5.1 to BR5.10, BR6.1, BR6.3, BR7.1 to BR7.3, BR8.1, BR8.2, BR9.1 to BR9.4, BR10.1 to BR10.6, NFR5.1, NFR6.1, NFR8.2, NFR8.3, NFR19.1, NFR20.1 | 9, 10 |
| BR1.6, BR1.7, BR10.5, NFR7.5, NFR7.7, NFR7.8, NFR7.1 (upload limits) | 11, 12, 13 |
| NFR12.1, NFR7.7 (browser), NFR8.3 (end to end) | 14, 15 |
| NFR7.9, NFR21.1, NFR7.6 (build fixture) | 1, 3, 16 |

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

How this plan applies it: every layer below is implemented first, then its tests are written and run, and the next layer starts only when they pass. The "database" layer for this unit is the shared shapes and schemas (there is no database); the "repository" layer is the shared server-side store, guard, retry and logging pieces the stand-ins hold data through. Volume: 10 to 15 tests per component, unit plus integration (route handlers called in-process) plus end to end (Playwright), with security tests where the NFRs ask for them (log scan, Origin, cross-session, upload limits).

## Ground rules for every step

- Run `nvm use` before any `npm` or `npx` command (Node v24.19.0 from `.nvmrc`). Read the relevant guide in `node_modules/next/dist/docs/` before writing Next.js code (Next.js 16.4.3 differs from older versions).
- Synthetic bills only. No real or redacted bill anywhere in code, fixtures, logs or screenshots.
- No `^` or `~` on runtime dependencies; development tools may keep caret ranges, held by the lockfile. `npm ci` must work from the committed lockfile.
- No secrets in any file. Configuration comes from environment variables with a committed `.env.example` holding only non-secret placeholders.
- Never lower the 80% line-coverage floor or disable a check to make a step pass; report the gap instead.
- `data-testid` on every interactive element of the skeleton screens.
- No commits, pushes or branch creation; files are grouped by slice in `code-summary.md` so the founder can commit them as three pull requests (Q3).

## Target layout

```
contracts/
  types/          client-safe: type-only exports (Result, ErrorCode, typed IDs, Paise, dates,
                  shapes, C6 interfaces, C7 to C14 unit interfaces); uses `import type` only
  server/         every file starts with `import "server-only"`
    schemas/      zod 4 schemas: primitives, shapes, C1 request bodies, C7 to C14 operation inputs
    errors/       error code registry (31 codes), Result helpers, message keys
    ids/          newId and parseId
    money/        roundPaise and the money field policy
    versioning/   known versions and the version-first reader
    registry/     session-keyed entity registry, deletion list, wiring check, stand-in list
    store/        per-session keyed in-memory store, per-session temporary file store
    guard/        late-write guard (closed sessions, writes in flight)
    retry/        retry policies from the time-limit table and withRetry
    jobs/         ScheduledJob validation and the one-run-at-a-time runner
    log/          allow-list logger, closed event list, alerts
    routes/       boundary wrapper, Origin check, session cookie, chunk body reader
    config/       build profile, site origin, adapter allow-list
  standins/       server-only: session-privacy, document-intake, bill-analysis (with the
                  recorded-output adapter and recordings), case-processing, findings-report,
                  feedback-insights; plus the container that wires them
text/             the text catalogue (user-facing English text, message keys error.<code>)
app/              skeleton screens (/, /upload, /progress, /report) and C1 route handlers under app/api/
openapi/          generated family-api.json (C1) and internal-api.json (C2)
scripts/          OpenAPI generation and check, exact-version check, accepted-findings check,
                  CodeQL results check, client-import guard check
tests/
  unit/contracts/ Jest unit and integration tests for this unit
  e2e/skeleton/   Playwright end-to-end tests
  fixtures/synthetic/  synthetic bill files (one readable, one marked to fail)
.githooks/        pre-commit secret scan
.github/workflows/checks.yml
security/accepted-findings.json
```

## Steps

### Slice 1a — repository and checks

- [x] **Step 1: Project structure and production configuration skeleton.**
  - `package.json`: add the `engines` field (`"node": "24.19.0"`) and `.npmrc` with `engine-strict=true`; scripts `dev`, `build`, `start`, `lint`, `format`, `format:check`, `typecheck` (`next typegen && tsc --noEmit`), `test`, `test:contracts`, `test:e2e`, `openapi:generate`, `openapi:check`, `check:versions`, `check:findings`, `check:client-import`, `prepare` (sets `core.hooksPath` to `.githooks`).
  - Runtime dependencies at exact current stable versions: `zod` (major 4), `pino`. Development dependencies: `jest`, `jest-environment-jsdom`, `@types/jest`, `@testing-library/react`, `@testing-library/jest-dom`, `@playwright/test`, `@axe-core/playwright`, `prettier`, `eslint-config-prettier`, `tsx`.
  - `next.config.ts`: remove `experimental.agentFeedback` (TS-9, team practice); set `poweredByHeader: false`; add baseline headers on every route (`Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: frame-ancestors 'none'`); keep `cacheComponents`, `partialPrefetching` and the Tailwind rule.
  - `eslint.config.mjs`: ignore `.claude/**`, `aidlc/**`, `coverage/**`, `playwright-report/**`, `test-results/**`, `openapi/**`; add `eslint-config-prettier` last; restricted imports so only `contracts/server/log` imports `pino`, only `contracts/server/ids` imports secure random from `node:crypto`, and `contracts/types` may import other modules only with `import type`.
  - Prettier: `.prettierrc.json` and `.prettierignore` (`aidlc`, `.claude`, `PRDs`, `.next`, `coverage`, `playwright-report`, `test-results`, `package-lock.json`).
  - `tsconfig.json`: include `tests/**`; keep `strict` and the `@/*` alias. `.gitignore`: add `coverage/`, `playwright-report/`, `test-results/`, `.env*` except `.env.example`.
  - Create the empty folders of the target layout.
- [x] **Step 2: Test runner readiness.**
  - `jest.config.ts` through `next/jest`: default environment `node` (component tests opt into `jsdom` per file); `moduleNameMapper` for `@/` and for `server-only` mapped to an empty module (`tests/mocks/empty.js`), in the test configuration only (`security-design.md` section 1); `testMatch` under `tests/unit/`; coverage from `contracts/**`, `app/**`, `text/**`, `scripts/**` excluding tests and type-only files, with `coverageThreshold.global.lines` at 80.
  - `playwright.config.ts`: `webServer` runs `npm run build && npm run start -- -p 3100` with `APP_BUILD_PROFILE=skeleton`, `SITE_ORIGIN=http://localhost:3100`, `SKELETON_TMP_DIR` set to a test-owned folder and `NEXT_TELEMETRY_DISABLED=1`; projects for a phone-sized Chromium (Pixel 7) and desktop Chromium; `testDir` `tests/e2e`.
  - One runner smoke test per tool; run `npx jest tests/unit/contracts/runner-smoke.test.ts` and `npx playwright test tests/e2e/skeleton/runner-smoke.spec.ts --project=desktop` and record both exact commands in `unit-test-instructions.md`.
- [x] **Step 3: Repository checks (implement).**
  - Secret scan (Q1, Q1a): `.githooks/pre-commit` runs Gitleaks on the staged changes and blocks the commit on a finding; it also blocks with a plain message if Gitleaks is not installed. `.gitleaks.toml` extends the default rules; any allow-list entry needs a reason.
  - `scripts/check-exact-versions.mjs`: fails if any entry in `dependencies` uses `^`, `~`, a range, a tag or a URL (TS-6, NFR7.9).
  - `scripts/check-accepted-findings.mjs` and `security/accepted-findings.json` (starts empty): each accepted security finding needs an ID, a written reason, the date accepted and an expiry at most 90 days later; an expired or reasonless entry fails the check (team practice).
  - `.github/workflows/checks.yml` on pull requests and pushes to `main`: `permissions: contents: read`; `NEXT_TELEMETRY_DISABLED=1` for the whole workflow (NFR21.1); Node from `.nvmrc`; `npm ci`; `npm audit --audit-level=high`; `npm audit signatures`; exact-version check; accepted-findings check; lint; format check; type check; Jest with coverage; OpenAPI check; Playwright (Chromium installed by the job); client-import guard check; Gitleaks over the full history (pinned release, checksum verified). Code security scan (Q1a: the repository is public, so CodeQL is free): a separate `codeql` job with `security-events: write` runs GitHub CodeQL for JavaScript and TypeScript with the `security-extended` query suite and uploads its results; `scripts/check-codeql-sarif.mjs` then reads the results file and fails the job on any finding with a security severity of 7.0 or above (high and critical), and lists medium findings without failing. Every third-party action is pinned to a full commit SHA looked up at generation time, with its tag in a comment; if a SHA cannot be looked up, that is flagged in `code-summary.md`, not guessed.
- [x] **Step 4: Repository checks (tests).** Jest tests for `check-exact-versions.mjs` (exact passes; `^`, `~`, range, tag and URL each fail; development dependencies with carets pass), `check-accepted-findings.mjs` (empty passes; missing reason, expiry over 90 days and an expired entry each fail; an accepted finding suppresses only its own ID) and `check-codeql-sarif.mjs` (synthetic results files: no findings passes; a 7.0 and a 9.5 finding fail; a 5.0 finding is listed and passes; an accepted, unexpired finding passes). A shell-level test of the pre-commit hook is out of scope for Jest; the hook is demonstrated in the Bolt 1a demo (planted fake secret blocked).

### Slice 1b — contracts and stand-ins

- [x] **Step 5: Data model layer — shared shapes and schemas (implement).**
  - `contracts/server/schemas/primitives.ts`: typed ID schemas for the 18 kinds (prefix plus exactly 22 URL-safe base64 characters for random kinds; the named pattern for `CheckId`), branded so one kind cannot stand in for another (BR3.1); `paise(field)` enforcing a whole number, magnitude at most 100,000,000,000 and the sign from the money field policy (BR2.1 to BR2.3); `calendarDate` (ISO 8601 date), `instant` (ISO 8601 date-time in UTC), `quantity` (at most 3 decimal places, not negative).
  - `contracts/server/errors/registry.ts`: the 31 codes from `entities.md` with `raisedBy`, browser code, HTTP status by point in the flow (`LIMIT_PAGES` 409 at announce, 422 at completion), message key `error.<code in lower kebab case>` and the handling entry for codes that never reach a browser. `ErrorCode` is the closed union of these codes (BR1.2). Result helpers `ok`, `okVoid`, `fail(code, reason, limit?)` and `internal()`; `fail` truncates the reason to 200 characters (BR1.4).
  - `contracts/server/ids/newId.ts`: kind prefix plus URL-safe base64 of 16 bytes from `node:crypto` secure random (BR3.2, TS-4); `parseId(kind, text)` returns `VALIDATION_FAILED` on a wrong prefix or length.
  - `contracts/server/money/roundPaise.ts`: the only rounding helper for money, half away from zero (BR2.5); `money/policy.ts`: the money field policy table (16 rows; unlisted fields are non-negative).
  - `contracts/server/versioning/`: known versions per shape (`consented-record`, `rule-snapshot`, `accuracy-run-result`, all `[1]`), and `readVersioned(shape, raw)` that reads `schemaVersion` first and returns `SCHEMA_VERSION_UNKNOWN` before any other check (BR4.1, BR4.3).
  - Shapes as zod schemas with derived types: `RuleSnapshot`, `CheckSetting`, `LabellingSettings`, `PageReading`, `ReadValue`, `ReadLine`, `Position`, `EndingProgress`, `ClosedSessionMarker`, `AccuracyRunResult` (strict at every depth; an unknown field becomes `UNLISTED_FIELD`; `serviceApproved` required) (BR4.2, NFR7.2, NFR16.1). File shapes and request bodies are strict objects at every depth.
  - C1 request body schemas for every C1 route that takes a body (session, consent, declaration, storage consent, bill stage, uploads announce, password, type, case confirmation, line correction, mark, rating, plan); C2 request body schemas where `contract-summary.md` defines them (check state, promotions; the accuracy-run file is C5).
  - C7 to C14 operation input schemas and the TypeScript unit interfaces derived from them in `contracts/types/interfaces/` (`SessionPrivacy`, `DocumentIntake`, `CaseProcessing`, `BillAnalysis`, `FindingsReport`, `FeedbackInsights`, `RulesAccess`, `TestSetQuality`), each operation returning `Promise<Result<T>>`; C6 interfaces `SessionDataOwner`, `ScheduledJob` (with the added `intervalSeconds`, CN-1), `BetaHandoverSink`, `BillReaderAdapter`. Shapes that a provider unit's Functional Design still owns (for example `ReportContent`, `CheckOutcome`, `ExtractionResult`, `Case`) are declared as the minimal shape the skeleton uses, each marked in a comment with its owning unit, to be extended there additively.
  - `contracts/server/registry/`: the session-keyed entity registry (12 entries, `entities.md`), the stand-in list (7 entries), and `deletionList()` derived from the registry as the distinct owners other than session-privacy (BR5.1, BR5.2).
  - `contracts/types/index.ts` re-exports every type with `export type` only; it never imports `contracts/server` at runtime (NFR7.6).
- [x] **Step 6: Data model layer (tests).** Malformed-input matrix for each primitive and shape (wrong type, out of range, wrong ID prefix, wrong length, negative value in a non-negative money field, value over the bound, fraction of a paisa, bad date, non-UTC instant): each refused with `VALIDATION_FAILED`; one extra field at top level and one nested refused for request bodies (`VALIDATION_FAILED`) and for the accuracy file (`UNLISTED_FIELD`); accuracy file with unknown `schemaVersion` gives `SCHEMA_VERSION_UNKNOWN` before any other check, and a missing `serviceApproved` is refused; 10,000 generated IDs all distinct, 22 characters after the prefix, URL-safe, and generated only through the secure source (spy); a type-level test file (checked by `npm run typecheck`, with `@ts-expect-error` lines) proves a `LineId` is not accepted where a `FindingId` is expected and that an unknown error code does not compile; `roundPaise` half cases in both signs (2.5 to 3, -2.5 to -3, 1.4999 to 1) and repeatability; registry has 31 unique codes, every browser-facing code has a message key of the right pattern, and `LIMIT_PAGES` has both statuses; session-keyed registry has 12 unique entities and the deletion list is exactly document-intake, bill-analysis, case-processing, findings-report and feedback-insights; `fail` never produces a reason over 200 characters.
- [x] **Step 7: Repository / data access layer — shared server pieces (implement).**
  - `store/keyedStore.ts`: an in-memory store keyed by `(sessionId, recordId)`; a lookup with another session's record ID takes the same path and returns the same `NOT_FOUND` as a missing ID (BR3.3, NFR7.4).
  - `store/tempFileStore.ts`: one temporary folder per session under `SKELETON_TMP_DIR` (default the system temporary folder), named by a random value that is not the session ID, created with owner-only permissions (folder 0700, files 0600); write, read, delete file, and delete the whole session folder.
  - `guard/lateWriteGuard.ts`: per owner, the closed-session set (with `closedAt`, removed after 24 hours) and the count of writes in flight per session; `beginWrite` refuses with `SESSION_INVALID` once a session is closed; `close(session)` marks it closed and resolves when no write is in flight (BR5.9, NFR8.2).
  - `retry/policies.ts` and `retry/withRetry.ts`: the time-limit table as named policies (store 5 s with 100, 200, 400 ms; owner deletion 10 s with 5 retries from 1 s doubling; consented record 10 s with 3; beta hand-over 30 s with 3; bill reader 120 s per attempt with 3 retries at 2, 4, 8 s plus jitter and 6 minutes in total); nothing else retries (BR1.8).
  - `jobs/scheduledJobs.ts`: `validateScheduledJob` (name unique, interval 60 to 86,400 seconds, else `VALIDATION_FAILED`; BR6.1) and `runOnce(job)` that skips a run while the previous one is still going (BR6.2) and raises an alert when a run fails (BR6.4).
  - `log/logger.ts`: the only logging entry point, `log(event, fields)`, over pino writing JSON lines to standard output; `event` from a closed list; fields limited to `code`, `step`, `durationMs`, `count`, `ruleLibraryVersion`, `correlationId` and IDs of the non-session kinds (`JobId`, `CheckRunId`, `ReportId`, `StaffId`, `TestBillId`, `ChangeId`); any other field or value is dropped; stack traces only for `INTERNAL` faults with the message replaced by the event name (NFR8.1, NFR8.4, BR1.4, BR3.4, BR9.1). `log/alerts.ts`: `raiseAlert(event, fields)` writes an alert line through the same logger (the alerting service is chosen with hosting).
  - `config/`: build profile from `APP_BUILD_PROFILE` (`test`, `skeleton`, `launch`), site origin from `SITE_ORIGIN`, and the bill-reader adapter allow-list (only `recorded-output` in `test` and `skeleton`) (BR9.4, NFR19.1).
  - A container held on `globalThis` under a `Symbol.for` key, so every route handler in the one Node.js process sees the same stand-in instances.
- [x] **Step 8: Repository / data access layer (tests).** Keyed store: put, get, cross-session `NOT_FOUND` identical to missing, delete-by-session leaves other sessions intact; temp file store: folder and file permissions, folder name is not the session ID, delete removes chunks and the folder; guard: a write in flight when `close` starts finishes and `close` waits for it, a write after `close` gets `SESSION_INVALID`, idempotent `close`, marker removed after 24 hours (fake timers); retry: each policy's attempt count, backoff and total limit (fake timers), and a non-retryable call returns its failure at once; scheduled jobs: interval 59 and 86,401 refused, 60 and 86,400 accepted, duplicate name refused, overlapping run skipped, failed run raises an alert; logger: disallowed fields and values dropped, a session ID value dropped, free text never written, `INTERNAL` stack trace has no input values; config: unknown profile refused, adapter allow-list.
- [x] **Step 9: Business logic layer — the seven stand-ins (implement).** Each stand-in implements every operation of its interface; the operations listed in `functional-spec.md` section 7 behave as stated there, and every other operation returns `Failure NOT_IMPLEMENTED` with reason "stand-in" (BR10.1). Every operation validates its input with its schema, returns a `Result`, and turns any unexpected fault into `INTERNAL` (BR1.1, BR1.5). Every stand-in that holds session data uses the keyed store, the late-write guard and, for files, the temp file store.
  - session-privacy (C7): `startSession` (new `SessionId`; existing live session kept), `resolveSession` (with gates), `recordConsent` (`betaConsent` ignored), `recordDeclaration` (`DECLARATION_INCOMPLETE` when a required declaration is missing), `touchActivity`, `endSession` for every reason following `functional-spec.md` section 3 with `EndingProgress` recorded after each step, the deletion list from the registry, owner calls under the owner-deletion retry policy, an alert and `ENDING` kept when an owner does not confirm, and `consentedRecordStep` always `not-needed` in the skeleton; `discardEverything`; `idleSweep` as a `ScheduledJob` (60 s) whose `run` ends ACTIVE sessions idle 30 minutes or more that are not preparing, and resumes every `ENDING` session from its progress without repeating a step (BR5.6, BR5.10, BR6.3).
  - document-intake (C8): `announceFile` (`LIMIT_FILES` for a 21st file, `LIMIT_FILE_SIZE` over 25,000,000 bytes, each with `limit`; chunk size 4,194,304), `receivedOffset`, `appendChunk` (`UPLOAD_OFFSET_MISMATCH`; a second chunk for the same offset arriving at once is refused, so no chunk is written twice), `completeFile` (SHA-256 check, `CHECKSUM_MISMATCH`; each file becomes one page of type "itemised bill"), `pagesToProcess`, `pageImage`, `checklist` (all lists empty), `releaseOriginal` (when the beta is on and the session has beta consent, hand the original to a `BetaHandoverSink` under the beta retry policy with an alert on failure; in every case delete the original and every chunk; no sink is wired in any build profile of the skeleton) (BR7.1 to BR7.3, BR10.2), `deleteSessionData` (guard, then remove the session folder and records, answer `deleted` only when nothing remains), `listSessionKeyedEntities`.
  - bill-analysis (C10) with the recorded-output adapter (C3): the adapter answers from recordings keyed by the SHA-256 of the page bytes: the readable fixture gets its fixed synthetic `PageReading` (including one reversal line with a negative net amount, BR2.4), the fixture marked to fail gets `READ_REJECTED`, and any other file gets `READ_REJECTED` with reason "no recording"; it never logs page content (BR9.1, BR9.3). `readPage`, `buildBillModel` (stub case with the fixture's lines, no consistency issues, the snapshot's versions recorded; BR8.1), `runChecks` (every check in the stub snapshot as "could not run: stand-in"), `viewCase`, `viewLines`, `deleteSessionData`, `listSessionKeyedEntities`.
  - case-processing (C9): `startJob` from `read` runs read, bill model, checks, findings and report in order in the same process, one job per session (`JOB_RUNNING`); after the read step it calls `releaseOriginal` for each file whatever the read outcome; the page read uses the bill-reader retry policy and a failed page is marked failed while the job continues (BR9.2); pins the stub rule snapshot `stand-in-0` (deep-frozen, so it cannot change; BR8.2); `progress` (C1 `Progress` shape), `isPreparing`, `cancel`, `registerScheduledJob` (validates and records; nothing is scheduled in the skeleton), `deleteSessionData`, `listSessionKeyedEntities`. Tests can await the session's job.
  - findings-report (C11): `buildFindings` (no findings), `buildReport` (stub report that states plainly it is a test report from the stand-in, lists every check as not run, and carries `ruleLibraryVersion` `stand-in-0` and its reference versions; BR10.4, NFR5.1), `firstLook` (count 0, no topics), `reportContent`, `checkWording` (passes), `deleteSessionData`, `listSessionKeyedEntities`.
  - feedback-insights (C12, owner only): `deleteSessionData` records the marker and answers `deleted`; `listSessionKeyedEntities` lists its three registry entities (BR5.8).
  - The container wires the stand-ins and, at start-up, fails if any registry owner has no wired implementation (BR5.8), if the adapter is not on the allow-list (BR9.4), or if the build profile is `launch` (no stand-in may be wired at launch; BR10.6).
- [x] **Step 10: Business logic layer (tests).** A reusable shape suite (`tests/unit/contracts/harness/shapeSuite.ts`, kept for the real units) runs against every operation of every stand-in: returns a `Result` of the declared shape, uses only registry codes, never throws on garbage input; `NOT_IMPLEMENTED` operations return exactly that code. Behaviour tests for every implemented operation (happy path plus at least two error or edge cases each). The registry drift test fails when an owner's `listSessionKeyedEntities` differs from its registry entries or a registry owner is not wired (BR5.3). The four Bolt 1 failure-path tests from `functional-spec.md` section 7: original deleted when reading fails (no original, chunk or temporary copy left); late write during deletion (a held chunk gets `SESSION_INVALID` and nothing of the session remains); owner fails its first delete (session stays `ENDING`, one sweep run ends it, and only the unconfirmed owner is asked again); deletion list drift. Also: cross-session lookups on every stand-in lookup give `NOT_FOUND`; beta on and off with a fake sink, including sink failure (original still deleted, alert raised); launch profile refuses to start; adapter allow-list; idle sweep catches up sessions from a skipped run; two runs of the fixture give stub reports identical apart from IDs and times (NFR6.1); the log-scan test pushes synthetic bill text, a synthetic password, a session ID and amounts through every failure path of every stand-in and finds none of them in captured log output or results' reasons (NFR8.1, NFR8.4).

### Slice 1c — end to end

- [x] **Step 11: API layer (implement).**
  - `text/catalogue.ts`: user-facing English text for every message key of a browser-facing code, in plain words; plus the skeleton screens' labels and the stub report labels (NFR13.1). The contracts unit holds no user-facing text.
  - `contracts/server/routes/boundary.ts`: `boundary({ changesState, needsGates, input, activity }, handler)` running, in order: `Cache-Control: no-store` on every response; the Origin check on POST, PUT, PATCH and DELETE (missing or foreign `Origin` gives `403 ORIGIN_REJECTED`); session resolution from the `hbc_session` cookie read from the request headers (`401 SESSION_INVALID`; `403 GATE_NOT_PASSED` when gates are needed and not passed); strict input parsing of path, query and body (`422 VALIDATION_FAILED` with no detail of which value failed); the unit call, with a thrown fault becoming `INTERNAL`; mapping the `Result` through the registry to the browser code, the status for that point in the flow and the catalogue text, with `limit` only for `LIMIT_*` codes and the reason written only to the log. A per-request random correlation ID (not derived from the session) is attached to log lines. Handlers produced by the wrapper carry a marker for the coverage test. Real user actions call `touchActivity`; `GET /api/progress` never does (D-CD2).
  - `routes/cookie.ts`: `hbc_session` set HttpOnly, Secure, SameSite=Lax, path `/`, no `Domain`, no `Max-Age`; cleared on `DELETE /api/session` and `POST /api/session/finish` (NFR7.7).
  - `routes/chunkBody.ts`: reads a chunk body refusing anything over 4,194,304 bytes (by `Content-Length` first, then while streaming) with `VALIDATION_FAILED` before reading it fully.
  - Route handlers under `app/api/` for every C1 route, each built with the wrapper. Implemented through the stand-ins: `POST` and `DELETE /session`, `POST /session/finish`, `POST /consent`, `POST /declaration`, `POST /uploads`, `HEAD`, `PATCH` and `DELETE /uploads/[fileId]`, `POST /uploads/[fileId]/complete`, `GET /checklist`, `POST /processing`, `GET /progress`, `GET /report`. Every other C1 route (`/session/keep-alive`, `/session/status`, `/storage-consent`, `/case/bill-stage`, `/uploads/[fileId]/password`, `/uploads/[fileId]/type`, `/processing/retry`, `/case`, `/lines`, `/lines/[lineId]`, `/first-look`, `/findings/[findingId]/mark`, `/findings/[findingId]/rating`, `/letters/[letterType]`, `/plan`, `/insurance-interest`) answers `500 INTERNAL` through the registry's mapping of `NOT_IMPLEMENTED` (BR10.6). No route returns an original file, accepts a PDF, or carries a session or case ID in its URL.
  - Every `/api` route is rendered per request: the build output is checked in Step 16, guided by the Next.js 16.4.3 route handler and Cache Components guides.
- [x] **Step 12: API layer (tests).** Wrapper: order of the six steps; every failure class gives a body with exactly `code` and `message` (and `limit` for `LIMIT_*`), never the unit's reason, a stack trace or a path; foreign and missing `Origin` refused on every state-changing method, `GET` and `HEAD` not checked; `Cache-Control: no-store` on successes and failures; a thrown handler becomes `500 INTERNAL`; an unknown code becomes `INTERNAL` (BR1.3); codes with no browser code follow their handling entry (BR1.7). Route integration tests call each exported handler with a standard `Request`: happy path plus at least two error cases per implemented route; gates enforced on the server (an upload before consent gets `GATE_NOT_PASSED`); `GET /progress` does not touch activity; every not-implemented route gives `500 INTERNAL`. Upload limits: exactly 25,000,000 bytes accepted and one byte more refused with `limit`; the 20th file accepted and the 21st refused; a chunk over 4,194,304 bytes refused without reading it fully; a resumed upload from `HEAD` offset completes with the right checksum. Coverage test: lists every `route.ts` under `app/api/` and fails if an exported handler lacks the wrapper's marker. Catalogue test: every browser-facing code has catalogue text. Cookie test: attributes on `Set-Cookie`.
- [x] **Step 13: OpenAPI documents (implement and test).** `scripts/generate-openapi.ts` (run with `tsx` under the `react-server` condition) builds `openapi/family-api.json` (C1, OpenAPI 3.1) and `openapi/internal-api.json` (C2, with the paths of `contract-summary.md` and the request schemas defined in Step 5) from the zod schemas with zod 4's JSON Schema output, adding paths, the cookie security schemes and the error responses; `openapi:check` regenerates to a temporary folder and fails if the committed documents differ (TS-2). Tests: generation is deterministic; every C1 path in `contract-summary.md` is present with the error schema; the committed documents match.
- [x] **Step 14: Frontend layer — skeleton screens (implement).** Thin client screens that read and write only through `/api` (all `no-store`), so no bill data is ever in a prerendered page or prefetched shell. Replace the Create Next App page. Phone-first layout with Tailwind, native labelled form controls, visible focus, and `data-testid` on every interactive element (NFR12.1). Text from the text catalogue.
  - `/` start: starts the session, shows the notice with the processing consent choice, and the relationship and authority declarations; errors shown from the catalogue by code.
  - `/upload`: file picker (native input), announce, 4 MiB chunks with progress, resume from the `HEAD` offset after an `UPLOAD_OFFSET_MISMATCH`, SHA-256 computed in the browser, complete, then "Start check" (`POST /api/processing`).
  - `/progress`: polls `GET /api/progress` every 3 seconds (D-CD2) and shows each step; moves to the report when it is ready.
  - `/report`: shows the stub report from `GET /api/report`, labelled as a test report, with the rule and reference versions; "Download PDF" loads a small text-only PDF writer only on tap (Q2) and saves the file built in the browser, sending nothing to the server (ADR-007, FR10.3); "Discard everything" and "I'm done" end the session.
- [x] **Step 15: Frontend layer (tests).** Jest component tests (jsdom) for each screen's client logic: consent and declaration validation messages, chunk splitting and offset resume, checksum, progress polling stops when ready, error messages chosen by code (never a raw reason), and the PDF writer producing a valid PDF (header, objects, trailer) that contains the report text and the versions. Playwright end to end on phone-sized and desktop Chromium: the full skeleton journey with the readable fixture (start, consent, declarations, upload, progress, stub report with its test-report label and versions, Download PDF with no request sending the file to the server, discard), then the session's temporary folder is empty and the old cookie gets `SESSION_INVALID`; the fixture marked to fail (page failed, original still deleted, stub report lists checks as not run); cookie attributes (`hbc_session` HttpOnly, Secure, SameSite=Lax) and no session ID in any visited URL; two browser contexts see only their own data; the axe check reports no WCAG 2.2 AA violations on the start, upload, progress and report screens (NFR12.1, TS-7).

### Across slices

- [x] **Step 16: Environment and build configuration.** `.env.example` with `APP_BUILD_PROFILE`, `SITE_ORIGIN` and `SKELETON_TMP_DIR` (no secrets). `scripts/check-client-import-guard.mjs`: creates a temporary client component that imports `contracts/server`, runs `next build`, expects it to fail, and removes the file (NFR7.6). Run `next build` and check the route table: every `/api` route is per request; screens hold no bill data. Run the whole check set locally as the workflow does (`npm ci`, `npm audit --audit-level=high`, `npm audit signatures`, exact versions, accepted findings, lint, format check, type check, Jest with coverage at or above 80% of lines, OpenAPI check, Playwright, client-import guard) and record the results in `code-summary.md`; Gitleaks and Semgrep run locally when installed, otherwise this is stated.
- [x] **Step 17: Documentation and traceability.** TSDoc on every exported type, interface and helper in `contracts/`, naming the rule IDs it enforces. `README.md`: how to run the skeleton, the checks and the tests, the Node version, the pre-commit hook and Gitleaks install, and that no real bill may ever be used. Enter change notes CN-1 to CN-6 from `functional-spec.md` section 11 under "Change Notes" in `inception/contract-design/contract-summary.md`, as that design requires for the commit that lands this unit (BR4.4).

## Out of scope for this unit

- Real stores, the background worker host, the scheduler, the alerting service and deployment (chosen with hosting, OQ2).
- Real reading services; only the recorded-output adapter is wired (NFR19).
- Everything the stand-ins answer with `NOT_IMPLEMENTED`; each real unit replaces its stand-in in its own Bolt.
- shadcn/ui components and the family screens' full design and script policy (family-ui).
