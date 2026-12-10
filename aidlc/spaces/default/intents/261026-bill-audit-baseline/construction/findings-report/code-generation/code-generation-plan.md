# Code Generation Plan — findings-report (U6), Bolts 15 to 21

This plan builds the findings-report unit (milestone M4). The unit turns live check results into findings, the report, the first look, marks and letters. It also provides the on-device wording check for edited letters. It is a library that runs inside the worker (builds), the app server (reads, marks and letters) and, for `checkWording` only, the family's browser. It has no separately running part and owns no C1 route. The C1 routes belong to family-ui (U8).

The plan has two parts. Group 1 (Steps 1 to 18) covers the shapes, the store, the rules, the wording and the build and read logic, each with its Jest tests. Group 2 (Steps 19 to 28) covers the wiring, the replacement of the stand-in, the screens the first build slice already has, the checks in the pipeline, and the records. Generation stops after Step 18 for your review, and after Step 28 for your one commit. Application code goes to the repository root. Nothing is deployed, and no real bill is used anywhere.

## Sources

- Functional Design: `construction/findings-report/functional-design/functional-spec.md` (W1 to W8, the state machine in section 4, errors in section 13, `ReportContent` in section 14, and the change table and needs on other units in section 15), `rules.md` (BR1.1 to BR14.3, 80 rules), `entities.md` (52 entities), `traceability.json` (85 acceptance criteria), and `reviews/review-02.md` (R-08, R-11, R-15, R-19, R-24 to R-27).
- NFR Requirements: `construction/findings-report/nfr-requirements/security-requirements.md` (38 NFRx.y IDs and the carried-points table) and `tech-stack-decisions.md` (TS-1 to TS-10).
- NFR Design: `construction/findings-report/nfr-design/security-design.md` (sections 1 to 16, including the section 9 events, the section 10 attempt rules with refinements 1 to 4, the section 13 alerts and the section 16 tests), `logical-components.md` (14 components), and `reviews/review-02.md` (R-10, R-11, R-12).
- Infrastructure Design: `construction/findings-report/infrastructure-design/cicd-pipeline.md` (stages 1 to 11, section 1.1 release additions, section 2 approval rule, section 3 performance job, section 3.1 size checks, section 4 conformance suite, section 6 host needs, section 7 who builds what, section 8 carried points and CN-IF2), and `reviews/review-02.md` (R-15 to R-18).
- Contracts: `inception/contract-design/contract-summary.md` (C1, C10, C11, C13, D-CD4, the change-note list ending at CN-18, the store time limit of 5 s with 3 retries, the 60 s build step).
- Unit and Bolts: `inception/units-generation/unit-of-work.md` (U6), `unit-of-work-story-map.md` (18 stories), `inception/delivery-planning/bolt-plan.md` (Bolts 15 to 21), `inception/user-stories/stories.md`.
- Decisions of 2026-12-08 (given with this task): R-10 (the revision number travels from `buildFindings` to `buildReport`), R-11 (sweep at open), R-12 (256 KB items including keys and metadata).
- Existing code this unit builds on or changes: `contracts/server/schemas/{operations,shapes,snapshotContent}.ts`, `contracts/types/interfaces/units.ts`, `contracts/server/log/{logger,events}.ts`, `contracts/server/registry/sessionKeyed.ts`, `contracts/server/store/keyedStore.ts`, `contracts/standins/{container,caseProcessing,familyApi,findingsReport}.ts`, `units/bill-analysis/{index.ts,checks/,views/,store/inMemoryStore.ts,net/tls.ts,telemetry/}`, `units/rules-access/{index.ts,model/values.ts,import/}`, `scripts/lib/logic-digest.mjs`, `.github/workflows/checks.yml`, `jest.config.ts`, `jest.reader.config.ts`, `playwright.config.ts`, `eslint.config.mjs`, `app/_skeleton/`, `text/catalogue.ts`, `openapi/family-api.json`.
- Precedent plans: `construction/accuracy-runner/code-generation/` and `construction/rules-access/code-generation/`.
- Team practice: `aidlc/spaces/default/memory/team.md` and `project.md`.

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

**How this plan applies it.** Each layer is implemented first. Its tests are then written and run, and the next layer starts only when they pass. The business-logic layer is large, so it is split into five implement-then-test pairs (Steps 8 to 18). Each pair still follows the contract's order. The layers for this unit are:

- **Data model.** The strict zod shapes in contracts (C11 inputs and outputs, `ReportContent`, `FirstLook`, `GeneratedLetter`, the extract, `CheckResult.lineShares`, the grievance step keys) and this unit's stored shapes (revision header and chunks, pointer, first look, marks). There is no database; the session store is the contracts keyed store.
- **Data access.** `ReportStore`: the interface, the in-memory implementation and the store conformance suite.
- **Business logic.** The formatters, IDs, text catalogue, wording guard and `checkWording`; bill-analysis's `lineShares` and `reportDetails`; the finding and report builders; the revision publisher; and the read side.
- **API.** The C11 facade, the `FindingClassifier` implementation, the container wiring, and the stand-in callers. This unit owns no C1 route.
- **Frontend behaviour.** Only the first build slice's report screen and PDF, which read `ReportContent` and must move to the new shape. family-ui's real screens are not planned here.

**Volume.** Each of the 14 logical components gets 10 to 15 tests. There are unit tests, in-process integration tests through the facade with the real bill-analysis and rules-access units, and Playwright end-to-end tests on the production build. The security tests are the ones the NFRs ask for: cross-session, late writes, schema refusals, data inventory, log scan, TLS minimum and literal markup. The performance tests are stage 6, in their own Jest configuration.

## Story traceability

| Story | Acceptance criteria | Plan steps |
|---|---|---|
| US3.3 See a first look while I confirm a few details | AC3.3.1, AC3.3.4, AC3.3.5 (AC3.3.2 and AC3.3.3 Deferred, carried from Functional Design) | 3, 4, 13, 15, 16, 17, 18, 20 |
| US4.9 Understand each finding | AC4.9.1 to AC4.9.10 | 9, 10, 13, 14 |
| US4.10 See similar findings grouped, with no rupee counted twice | AC4.10.1 to AC4.10.3 (AC4.10.3 refined) | 11, 12, 13, 14 |
| US4.11 See the Bill Breakdown | AC4.11.1 to AC4.11.6 (AC4.11.2 and AC4.11.5 refined, R-27) | 13, 14 |
| US4.12 Have low-confidence findings folded away | AC4.12.1 to AC4.12.4 | 13, 14 |
| US4.13 Know whom to ask, and when to get professional advice | AC4.13.1 to AC4.13.5 | 13, 14 |
| US4.14 Know which checks ran and which could not | AC4.14.1 to AC4.14.5 | 13, 14 |
| US5.1 See the top three things to do now | AC5.1.1 to AC5.1.4 | 17, 18 |
| US5.2 Get the full Audit Report | AC5.2.1 to AC5.2.3, AC5.2.5, AC5.2.6 (AC5.2.4 Deferred) | 13, 17, 19, 21, 22 |
| US5.3 Get a one-page Billing Desk Summary | AC5.3.1 to AC5.3.4, AC5.3.7 to AC5.3.9 (AC5.3.5 and AC5.3.6 N/A) | 17, 18 |
| US5.5 Read the report in plain language | AC5.5.1 to AC5.5.3 (AC5.5.4 N/A) | 9, 10 |
| US5.6 Get letters I can edit and send | AC5.6.1 to AC5.6.5 | 9, 17, 18 |
| US5.7 Get an escalation letter and an NPPA complaint pointer | AC5.7.1 to AC5.7.3 | 13, 14, 17, 18 |
| US5.8 See the escalation ladder and its deadlines | AC5.8.1 to AC5.8.3 | 3, 13, 14 |
| US5.9 Get tips for next time | AC5.9.1 to AC5.9.3 | 9, 17, 18 |
| US5.10 Read respectful wording everywhere | AC5.10.1 to AC5.10.5 | 9, 10, 23 |
| US6.1 Choose which findings I will raise | AC6.1.1 to AC6.1.3 | 17, 18 |
| US6.2 Add a dispute pack to my report | AC6.2.1, AC6.2.2 | 17, 18 |

The Deferred and N/A statuses, with their reasons, are taken unchanged from `functional-design/traceability.json`. This plan does not reopen them.

Requirements map to steps as follows. `traceability.json`, written in Step 28, names the exact file for each ID.

| IDs | Steps |
|---|---|
| NFR1.1, NFR1.2, NFR2.1, NFR14.1 (speed, capacity) | 15, 17, 26 |
| NFR3.1 (attempt rules, availability) | 6, 7, 15, 16 |
| NFR4.1, NFR5.1 (live outcomes only, evidence fields) | 13, 14 |
| NFR6.1 (reproducibility) | 8, 13, 14, 20 |
| NFR7.1, NFR8.2 (session scoping, late writes, deletion) | 6, 7, 17, 18, 20 |
| NFR7.2 (strict inputs) | 3, 5, 19, 20 |
| NFR7.3 (encryption, TLS minimum) | 6, 7 |
| NFR7.4 (no-store, dynamic routes) | 22, 23 |
| NFR7.5, NFR11.2, NFR11.3 (on-device check, its size and speed) | 9, 10, 22, 23, 26 |
| NFR7.6 (plain text only) | 3, 21, 22 |
| NFR7.7 (finding IDs) | 8, 10 |
| NFR7.8, NFR19.1 (no internal access, no outside service) | 23 |
| NFR7.9, NFR9.1 (pre-launch test scope, residency) | 28 (recorded as release-gate follow-ups) |
| NFR8.1, NFR18.1 (safe logs, events) | 4, 5, 20, 23 |
| NFR8.3, NFR8.5, NFR8.6 (letters and audience never kept, extract shape) | 17, 18, 20 |
| NFR8.4 (no patient identifiers) | 11, 20 |
| NFR11.1 (payload) | 23, 26 |
| NFR12.1, NFR13.1 (text rows, formatters) | 8, 10, 13, 23 |
| NFR16.1 (rules change needs an accuracy run) | 25 |
| NFR17.1, NFR17.2, NFR17.3 (wording guard, founder sign-off, content version) | 9, 10, 24 |
| NFR18.2, NFR18.3 (alerts) | 26 |
| NFR20.1 (tests and coverage) | every step's tests, 27 |

| Rules | Steps |
|---|---|
| BR1.1 to BR1.7 (inputs, live outcomes, withholding, session checks, digest) | 13, 14, 19, 20 |
| BR2.1 to BR2.6 (grouping, IDs, categories) | 8, 13, 14 |
| BR3.1 to BR3.4 (money on lines, counted once) | 11, 13, 14 |
| BR4.1 to BR4.5 (order, class, folding) | 13, 14 |
| BR5.1 to BR5.7 (Bill Breakdown) | 13, 14 |
| BR6.1 to BR6.5 (routes, Complex label, settling document) | 13, 14 |
| BR7.1 to BR7.4 (first look) | 15, 17, 18 |
| BR8.1 to BR8.9 (revisions, parts, checks list) | 13, 15, 16, 17 |
| BR9.1 to BR9.5 (Top 3, desk summary) | 17, 18 |
| BR10.1 to BR10.7 (letters) | 17, 18 |
| BR11.1 to BR11.4 (marks, checklist, dispute pack, audience) | 17, 18 |
| BR12.1 to BR12.11 (wording) | 9, 10 |
| BR13.1 to BR13.3 (ladder, tips) | 3, 13, 14 |
| BR14.1 to BR14.3 (deletion, extract, registry) | 17, 18, 19, 20 |

## Ground rules for every step

- **Node and npm.** Check `.nvmrc` and run `nvm use` (Node v24.19.0) before any `npm` or `npx` command. Set `NEXT_TELEMETRY_DISABLED=1` for every `next build` and Playwright run. `experimental.agentFeedback` stays off.
- **Next.js.** Before writing or changing any route-related code (Steps 19 and 22), read these files in `node_modules/next/dist/docs/` (Next.js 16.4.6):
  - `01-app/01-getting-started/15-route-handlers.md`
  - `01-app/01-getting-started/08-caching.md`
  - `01-app/03-api-reference/03-file-conventions/route.md`
  - `01-app/03-api-reference/03-file-conventions/02-route-segment-config/`

  Follow any deprecation notices they contain.
- **Routes.** This unit owns no C1 route. `/report`, `/first-look`, `/findings/{findingId}/mark` and `/letters/{letterType}` belong to family-ui (U8). The route files under `app/api/` stay as they are. Only the contracts stand-in handler in `contracts/standins/familyApi.ts` changes, because it calls C11 `reportContent`, whose input changes. D-CD4 says a consumer changes in the same commit as the contract. Browser-to-server calls stay REST route handlers with OpenAPI. Each state-changing route keeps its Origin check.
- **Synthetic data only.** Every bill, outcome, snapshot, recorded GitHub response and fixture is made up. No real or redacted bill is read, copied or used, in the repository or anywhere the assistant can reach. Canary strings come from `scripts/synthetic-bills/canaries.ts`.
- **No bill data in shared caches.** `reportContent` builds content on each call. Nothing is cached, prerendered or prefetched. Report responses are `no-store`.
- **Unit boundaries.** findings-report imports only contracts and the rules-access facade (C13 `grievanceTimelines`, through the container), never bill-analysis, accuracy-runner or the app. New cross-unit calls go through interfaces declared in contracts (`FindingClassifier`, CN-IF2). ESLint restricted-import rules enforce this (Step 1).
- **Dependencies.** No new dependency. fast-check (^4.10.2) and esbuild (0.28.2) are already development dependencies. If a step finds it needs one, it stops and asks. A new dependency would be pinned exactly, `npm audit --audit-level=high` and `npm audit signatures` must stay clean, and the lockfile change is reviewed like code.
- **Secrets.** No secret in any file. The only credential the unit will ever use (the store's) comes from the platform's secret store, and no such store client is built until hosting is chosen.
- **Logs.** All logs go through the contracts allow-list logger. A schema error logs a code and the failing field's path only.
- **Quality bars.** Never lower the 80% line floor or any quality target, and never disable a check. A gap is reported instead.
- **Tests stay out of the digest paths.** No test, fixture or generated file is placed under a folder that `scripts/lib/logic-digest.mjs` lists.
- **No commits, pushes or branches.** Generation stops after Step 18 for your review and after Step 28 for your one commit.

## Target layout

```
units/findings-report/
  index.ts             createFindingsReport(deps): the C11 facade, FindingClassifier, SessionDataOwner
  boundary.ts          server-only marker and the unit's public types
  facade/              the C11 operations: strict parse, session check, Result
  model/               stored shapes (zod): revision header, chunk, pointer, first look, marks, findings
  store/               ReportStore interface, in-memory store, scheduler, chunking, TLS options
  build/grouping/      BR2 grouping and group keys          (check-logic digest path)
  build/money/         BR3 money on lines, counted once      (check-logic digest path)
  build/classing/      BR4.3 class and confidence            (check-logic digest path)
  build/routing/       BR6 route, Complex label, settling doc (check-logic digest path)
  build/               FindingBuilder: candidates, wording, withholding (W1)
  report/              ReportBuilder: parts, Bill Breakdown, checks list, ladder (W2)
  publish/             RevisionPublisher: deadline, open, conditional writes, publish, clean-up
  content/             ContentAssembler (W4), Top 3, desk summary, checklist, dispute pack, FirstLookReader (W3)
  letters/             LetterGenerator (W6) and the letter set
  marks/               setMark (W5)
  session/             deleteSessionData, listSessionKeyedEntities, consentedExtract (W8)
  classifier/          FindingClassifier implementation (CN-IF2)
  guard/               WordingGuard: hedges and citations, plus the shared word rules
  checkWording/        pure, browser-safe check (W7); imports only wording/wordingRules.ts
  wording/             founder-owned, family-facing text (protected path)
    wordingRules.ts    banned words and withholding phrases (the only module checkWording imports)
    profiles/          one check profile per check ID
    letters/           five letter templates, with bereaved variants
    guidance.ts, ladder.ts, tips.ts, disclaimers.ts, glossary.ts, labels.ts
    contentVersion.ts  contentVersion constant
    founder.json       the founder's numeric GitHub account ID (placeholder until supplied)
  ids/                 FindingIdDeriver (HMAC-SHA-256), outcomes digest (SHA-256)
  format/              money (₹, lakh and crore) and IST date and time
  telemetry/           events, labels, alerts.json, alertEvaluator.ts
scripts/check-wording-approval.mjs   founder approval check (Node built-ins only; protected path)
scripts/lib/approved-runs.mjs        reads approved accuracy runs for the release check
tests/unit/findings-report/          Jest unit, integration, architecture and size tests
tests/perf/findings-report/          stage 6 timing and load tests (jest.findings-report-perf.config.ts)
tests/e2e/findings-report/           Playwright: route headers, literal markup, letter-page chunk
tests/fixtures/synthetic/findings-report/   scenario builders S1 to S21, the line-count generator, recorded GitHub responses
```

## Steps

### Group 1 — shapes, store, rules, wording and the build and read logic. Stop for your review after Step 18.

#### Structure and runner

- [x] **Step 1: Project structure and production configuration skeleton.** (NFR20.1, NFR7.8, NFR19.1)
  - Create the target layout's folders and an empty `index.ts` and `boundary.ts` (`import "server-only"` in `boundary.ts` only, never in `checkWording/` or `wording/wordingRules.ts`).
  - Check that `tsconfig.json` includes `units/findings-report/**` through its existing globs.
  - ESLint (`eslint.config.mjs`), in the existing style:
    - findings-report imports no `@/app/**`, no `@/units/bill-analysis/**`, no `@/units/accuracy-runner/**`, and `@/units/rules-access` only through its `index.ts`;
    - `checkWording/**` and `wording/wordingRules.ts` import nothing except `wording/wordingRules.ts` and their own files. They do not import `server-only`, `node:*`, `fetch`, storage APIs or any `contracts/server/**` module;
    - only `units/findings-report/store/tls.ts` may import `node:tls`. The existing message names only bill-analysis's file, so it is widened to list both (see Assumptions, Q3);
    - pino stays restricted as everywhere.
  - Add no `package.json` script beyond what Step 2 needs. Add no dependency.
- [x] **Step 2: Test runner readiness.** (NFR20.1)
  - Check that `jest.config.ts` (`next/jest`, `testMatch` under `tests/unit/**`, `server-only` mapped to `tests/mocks/empty.js`) runs `tests/unit/findings-report/runner-smoke.test.ts`, and that coverage is collected from `units/`. Leave the 80% global threshold unchanged.
  - Create `jest.findings-report-perf.config.ts`, following `jest.reader.config.ts`: `next/jest`, `testMatch` `tests/perf/findings-report/**/*.perf.test.ts`, no coverage, and a long test timeout. Add `tests/perf/findings-report/perf-smoke.perf.test.ts`.
  - Check that Playwright (`playwright.config.ts`, `testDir: "tests/e2e"`, production build web server) picks up `tests/e2e/findings-report/`.
  - Record the exact commands in `unit-test-instructions.md`.

#### Data model

- [x] **Step 3: Data model — shared contract shapes (implement).** (C11, C10, C13; NFR7.2, NFR7.6, NFR12.1; TS-10; R-10, R-24, R-26; functional-spec section 15)
  - In `contracts/server/schemas/operations.ts` and `shapes.ts`, with the derived types in `contracts/types/`, apply every row of functional-spec section 15:
    - `BuildFindingsInput` adds `run { checkRunId, purpose: "first-look" | "full", ruleLibraryVersion }` and `billDetails` (`ReportBillDetailsInput`, at most 20,000 lines, text lengths from `entities.md`).
    - **R-10.** The `buildFindings` output becomes `{ findingIds, revision }`. `BuildReportInput` becomes `{ sessionId, checkRunId, revision, snapshot }`. `revision` is a positive whole number.
    - `FirstLook` adds optional `totalBilled`, `advancesPaid`, `balanceDue` and `largestCategories`, all optional (R-24).
    - `ReportContentInput` is `{ sessionId, audience: { patientDeceased }, includeDisputePack }`.
    - `ReportContent` changes from the stub to the section 14 shape (`schemaVersion` 1, `reportId`, `revision`, `purpose`, `versions`, `limitations`, the seven parts each with `state`, `billingDeskSummary`, `checklist`, optional `disputePack`). All text is lists of plain-text segments.
    - `LetterType` takes the five values. `GenerateLetterInput` adds optional `audience`. `GeneratedLetter` is `{ title, body, disclaimer, text, contentVersion }`.
    - `WordingProblem` is `{ kind: "banned-term" | "withholding-phrase", term, start, end }`. `CheckWordingInput` keeps its 20,000-character maximum.
    - The `consentedExtract` findings are typed as in BR14.2.
    - `CheckResult` adds optional `lineShares` (line ID → paise) (C10, additive).
    - `GrievanceTimeline.step` becomes the enum of the six step keys (R-26): `billing-desk`, `patient-relations`, `medical-superintendent`, `state-authority`, `nppa`, `consumer-commission`.
  - In `contracts/types/interfaces/units.ts`:
    - update `FindingsReport`: the R-10 signatures; `checkWording` returns `{ passes, problems: WordingProblem[] }`, unchanged in where the server facade can call it;
    - add `reportDetails(sessionId)` to `BillAnalysis` (C10, additive);
    - add `FindingClassifier`: `classify({ outcomes, billDetails, snapshot }) → Result<{ findings: ClassifiedFinding[] }>`, where `ClassifiedFinding` is check ID, group key, class, confidence, route, line IDs, amount and unallocated difference, with no wording and no session (CN-IF2).
  - Session-keyed registry (`contracts/server/registry/sessionKeyed.ts`):
    - `ReportContent` becomes `ReportRevision` with children `ReportBillDetails` and `WithheldFinding`;
    - `Finding` keeps `FindingMark`;
    - add `FirstLookSummary`.

    These are the six entities of BR14.3.
  - Add change notes to `inception/contract-design/contract-summary.md`, continuing from CN-18:
    - **CN-19**: the C11 changes of functional-spec section 15 plus R-10;
    - **CN-20**: C10 `reportDetails` and `CheckResult.lineShares`;
    - **CN-21**: `GrievanceTimeline.step` keys (C13);
    - **CN-22**: `FindingClassifier`. This is CN-IF2, numbered in the contract list as R-17 asks;
    - **CN-23**: the logger events and labels of Step 4.

    Also add a dated "Code Generation change" note beside functional-spec section 15 that records the R-10 revision field.
- [x] **Step 4: Data model — unit stored shapes, catalogue types and log vocabulary (implement).** (NFR7.1, NFR8.1, NFR18.1, NFR17.3; R-19, R-25; security-design sections 1, 9 and 10 refinement 4)
  - The stored shapes in `units/findings-report/model/` are strict zod schemas, each with `schemaVersion` 1 (R-19). A reader refuses any other version.
    - **Revision header:** state `building` or `complete`, `checkRunId`, `purpose`, `deadlineAt`, versions, the chunk list, the outcomes digest.
    - **Revision chunk:** an ordered part of the findings, withheld findings, bill details copy and checks list.
    - **Pointer:** `current` (optional) and `latestStarted`.
    - **FirstLookSummary.**
    - **Marks document:** finding ID → mark and time.
    - **Finding.**
    - **WithheldFinding:** check ID, reason, line shares and `affectedAmount` (R-25).
    - **ReportBillDetails.**
  - Catalogue types: `CheckProfile`, `LetterTemplate` (typed slots, TS-1), `GuidanceText`, `GlossaryTerm`, `WordingRule`, each with a zod schema used by the catalogue tests (TS-2).
  - Logger allow-list, in `contracts/server/log/events.ts` and `logger.ts`:
    - **Events** (security-design section 9):
      - `report-build-completed`
      - `report-build-failed`
      - `report-publish-refused`
      - `report-content-served`
      - `report-content-failed`
      - `first-look-served`
      - `letter-generated`
      - `finding-withheld`
      - `timeline-missing`
      - `letter-wording-failed`

      The names are kept as the design writes them (see Assumptions, Q1).
    - **Validated labels:** `fieldName`, `templateId` and `stepKey`, as the design names them, plus `runPurpose` and `letterType`. The section 9 events need these two as well (design-versus-code gap, see Assumptions).
    - **Number fields:** `lineCount`, `findingCount`, `withheldCount` and `revision`, beside the existing single `count`, because `report-build-*` carries three counts.
  - `units/findings-report/telemetry/labels.ts` registers value checks for the five labels only, against the unit's own lists: the field names of the eight finding fields, the template IDs, the six step keys, the two purposes and the five letter types. It never re-registers `checkId`, because `registerLogValueValidator` replaces the earlier check, and bill-analysis already registers the check-ID list.
- [x] **Step 5: Data model tests (write and run).** (NFR7.2, NFR7.6, NFR8.1)
  - Each new or changed contract schema:
    - refuses an unknown field at every level;
    - refuses 20,001 lines, an oversize text, an unknown mark, letter type, purpose or step key, and a 20,001-character `checkWording` input;
    - accepts a valid synthetic value.
  - An old `FirstLook` without the new fields still parses (R-24).
  - Each stored shape refuses an unknown `schemaVersion` (R-19).
  - The registry lists exactly the six entities with their owners (BR14.3).
  - The logger keeps each new event, label and count field. It drops a label value outside its list and a free-text value. Re-registering a label in a test proves why `checkId` is not re-registered.
  - The `GrievanceTimeline` enum refuses an insurer step (R-26).
  - Update `tests/unit/contracts/model/{shapes,registries,rulesAccessShapes}.test.ts` to the new shapes.

#### Data access

- [x] **Step 6: Data access — ReportStore (implement).** (NFR3.1, NFR7.1, NFR7.3, NFR8.2; security-design sections 1 and 10; R-11, R-12)
  - `store/reportStore.ts` declares the interface, with every call taking the session ID first:
    - `openRevision` — an atomic compare-and-set on `latestStarted`, which creates the pointer when none exists and is refused with `SESSION_INVALID` when the marker exists;
    - `writeChunk` and `writeHeader` — each conditional on `latestStarted == n` and no marker;
    - `readPointer`, `readHeader`, `readChunks`;
    - `publish` — one atomic operation that sets `current = n` and, for a first-look revision, writes the first look. It is conditional on `latestStarted == n`, `current < n` and no marker;
    - `deleteRevision` and `deleteRevisionsBelow(n)`;
    - `sweepAtOpen(n)` (R-11) — deletes every revision below n except the current one;
    - `readFirstLook`, `readMarks`, `replaceMarks`;
    - `closeSession` (writes the marker), `listSession`, `deleteSession`, `confirmEmpty`.
  - `store/inMemoryReportStore.ts` implements it on the contracts `KeyedStore`, following `units/bill-analysis/store/inMemoryStore.ts` (marker map, `structuredClone` on every read and write). It takes an injectable scheduler (`store/scheduler.ts`) that yields between every read and write step, so tests can interleave two builds. It answers `NOT_FOUND` for any key outside the caller's session.
  - `store/chunking.ts` splits lines, findings and the checks list so that each serialised item is at most 256 KB including its keys and metadata (R-12). The size is measured on the serialised item as stored, not on the payload alone.
  - `store/tls.ts`: `TLS_MIN_VERSION = "TLSv1.2"` and client options that refuse plain and older connections, for the store client that is built once hosting is chosen (NFR7.3). This is the unit's own module, not an import from bill-analysis (see Assumptions, Q3).
- [x] **Step 7: Data access tests (write and run).** (NFR3.1, NFR7.1, NFR7.3, NFR8.2; cicd-pipeline section 4; R-12, R-13, R-14)
  - `tests/unit/findings-report/store/conformance.ts` is a suite that takes a store factory. `inMemoryStore.test.ts` runs it against the in-memory store. It covers:
    - two concurrent opens get different numbers, and the first open creates the pointer only when none exists;
    - an overtaken build cannot write a chunk or a header;
    - publish with the first look is refused when overtaken, when the marker exists, or when current is not older;
    - marker refusal on every write;
    - **cross-session isolation:** a read, write or delete under one session ID never reaches another session's documents;
    - items at exactly 256 KB serialised are written and read back unchanged, and one byte over is refused by the chunker;
    - list and delete every document of a session, repeated;
    - `sweepAtOpen` leaves the current revision and every number at or above n;
    - a two-build race over 200 seeded schedules, where only the later can publish.
  - The TLS test runs against a local test server (`node:tls` and `node:net` on 127.0.0.1, with a throwaway self-signed certificate generated in the test). The client options refuse a plain connection and one that offers only TLS 1.1 (NFR7.3, R-06).

#### Business logic

- [x] **Step 8: Business logic — Formatters, FindingIdDeriver and outcomes digest (implement).** (NFR6.1, NFR7.7, NFR13.1; TS-5, TS-6; BR2.5, BR1.7)
  - `format/money.ts` writes ₹ with lakh and crore grouping and paise only when not zero, from whole-number paise, with no `Intl`. `format/dateTime.ts` writes IST at +05:30, with no `Intl`.
  - `ids/findingId.ts` produces `fnd_` plus the first 16 bytes of HMAC-SHA-256, keyed by the session ID over the group key, as 22 URL-safe base64 characters, through Web Crypto (`crypto.subtle`). `ids/outcomesDigest.ts` is SHA-256 over the canonical outcomes.
- [x] **Step 9: Business logic — text catalogue, WordingGuard and CheckWording (implement).** (NFR7.5, NFR11.2, NFR17.1, NFR17.3; TS-1 to TS-4, TS-9; BR12.1 to BR12.11, BR13.3)
  - Write the family-facing wording in `units/findings-report/wording/`:
    - a profile per check ID: plain name, explanation, observation, concern, follow-up actions, desk sentence, category, effort note;
    - the five letter templates with bereaved variants and disclaimers kept apart from the body;
    - guidance, the escalation ladder text for the six steps with the fallback "No deadline is published for this step; ask when you can expect a reply", tips with bereaved variants, the glossary, labels and disclaimers.

    The text is drafted from the design and the PRD, and the founder approves it through the pull request (NFR17.2).
  - `wording/wordingRules.ts` holds the banned words and withholding phrases with their common forms. It has no import.
  - `wording/contentVersion.ts` holds the `contentVersion` constant.
  - `wording/founder.json` holds `{ "schemaVersion": 1, "githubAccountId": 0, "placeholder": "PLACEHOLDER - the founder must supply their numeric GitHub account ID" }`. The approval script refuses this value (Step 24).
  - `guard/wordingGuard.ts` normalises text (NFKC, lower case) and runs four checks: banned words at a word start (BR12.1), withholding phrases (BR12.2), hedging (BR12.3) and citations (BR12.4), the last two in the context of a finding's class, confidence and location. It runs on every generated text (BR12.5). It shares the word-start matcher with `checkWording`.
  - `checkWording/index.ts` is pure: text in, `{ passes, problems }` out. It makes one pass with precompiled patterns and imports only `wording/wordingRules.ts`, with no `server-only` (TS-9).
  - Move the root `text/catalogue.ts` `report.stub-*` keys out, since the stub report goes away.
- [x] **Step 10: Business logic tests for Steps 8 and 9 (write and run).** (NFR6.1, NFR7.5, NFR7.7, NFR13.1, NFR17.1, NFR17.3)
  - **Formatters:**
    - ₹0.50, ₹1,00,000, ₹1,00,00,000.05 and negative credits;
    - IST across a UTC midnight;
    - the same output with `Intl` stubbed to return something else.
  - **Finding IDs:**
    - stable for the same session and group key;
    - different across sessions;
    - pass the shared ID pattern;
    - say nothing about the group key (no substring).
  - **Digest:** stable under key reordering.
  - **Catalogue schema:** every profile, template and text parses. Every check ID in bill-analysis's check-ID list (imported in the test only) has a profile.
  - **Guard:** every banned word and phrase at a word start, in mixed case and in NFKC-equivalent forms, is found. No false positive inside a longer word. Hedging and citations are checked per class and confidence.
  - **Reading ease:** an in-unit syllable counter (TS-4, test-only, in `tests/unit/findings-report/wording/readingEase.ts`). Every explanation template and the synthetic corpus must score at least 60.
  - **Disclaimers:** every report part and letter type carries its disclaimer, and a letter's disclaimer sits outside its body.
  - **Content version:** a digest of the catalogue is stored with `contentVersion`. The test fails if the content changes while the version stays the same.
  - **`checkWording`:**
    - S12, "this is a scam", is found as `banned-term` with positions;
    - a withholding phrase is found;
    - clean text passes;
    - 5,000 characters are checked in linear time, using a timing ratio test, not wall-clock;
    - no network or storage API is touched, shown with `fetch`, `localStorage` and `indexedDB` replaced by throwing stubs.
- [x] **Step 11: Business logic — bill-analysis additions (implement).** (C10, CN-20; NFR8.4; BR3.1; Functional Design R-11)
  - **`lineShares`.** Each check in `units/bill-analysis/checks/` fills `lineShares` the same way bill-analysis rule 6.10 computes its affected amount:
    - duplicates (DUP): each repeat carries its own net, and the first line carries ₹0;
    - price checks: each day's own overcharge;
    - CAL-01 and CAL-04 to CAL-07: the named lines;
    - PKG-01: the package lines;
    - CAL-02 (section subtotal) and CAL-03 (bill total): no shares. Their difference is the finding's unallocated difference (R-11).

    A share is never above its line's net amount. When the formula would exceed it, the share is capped at the net amount and the excess becomes the unallocated difference, so no valid finding is withheld (R-11, the "share above net" rule).
  - **`reportDetails(sessionId)`.** Added to the bill-analysis facade (`units/bill-analysis/index.ts`) as a view in `units/bill-analysis/views/`. It returns:
    - the bill documents (number, date, kind, in-case-total, `billKey`);
    - the case total when read, the advances paid and the balance due when printed;
    - the could-not-be-assessed amount;
    - each line's `lineKey`, bill document, page, reading order, description as read, standard description, catalogue entry key, category, kind, service date and net amount in paise.

    It leaves out the patient name, UHID and the other identifiers (NFR8.4). It is session-checked and returns `Result`.
  - The `units/bill-analysis/checks/` files are in the check-logic digest, so this change is a rules change. Any real-bill release now needs a new approved accuracy run (none exists yet). The change is recorded in `code-summary.md`.
- [x] **Step 12: Tests for Step 11 (write and run).** (BR3.1, R-11, NFR8.4)
  - One synthetic scenario per result type: DUP, the price check, CAL-01, CAL-02, CAL-03, CAL-04 to CAL-07, and PKG-01. Each gives a shown finding whose amount equals its shares plus its unallocated difference, to the paisa. A share above net is capped, and the excess is carried as the unallocated difference.
  - The existing bill-analysis check tests stay green.
  - `reportDetails`:
    - returns every listed field;
    - holds none of the six identifier values from a synthetic bill that carries them all;
    - is `NOT_FOUND` across sessions;
    - fails with `STORE_UNAVAILABLE` when the store is down.
- [x] **Step 13: Business logic — FindingBuilder and ReportBuilder (implement).** (W1 steps 3 to 7, W2 steps 2 to 6; NFR4.1, NFR5.1, NFR6.1, NFR12.1; BR1 to BR6, BR8.2 to BR8.9, BR13; R-08, R-25, R-26, R-27)
  - **FindingBuilder** (`build/`):
    - live outcomes only. Shadow outcomes go to the checks list as "still being tested", and outcomes that did not run go there with their reason;
    - one candidate per result;
    - grouping by group key (check, bill, item), taking the largest share per line, the strongest class and the lowest confidence within that class (`build/grouping/`, BR2);
    - money on lines and counted once (`build/money/`, BR3.1 to BR3.4);
    - class and confidence (`build/classing/`, BR4.3);
    - route, Complex label and settling document (`build/routing/`, BR6);
    - category, effort (default medium when absent, BR9.2), folding, and wording from the profile with the guard;
    - the eight-field check. A finding that fails is withheld with its `affectedAmount` and logged as `finding-withheld` with check ID and field name only (R-25);
    - finding IDs.
  - **ReportBuilder** (`report/`) builds the parts in order:
    - limitations;
    - summary, with the scope statement and the reconciled total;
    - Bill Breakdown (BR5.1 to BR5.7, exact whole-number sums with an assertion). There are three parts when no total was read (BR5.7, R-27), and withheld money goes under Could not be assessed (BR5.2, R-25);
    - findings by category with the folded group;
    - line appendix;
    - checks performed and not possible, with withheld checks under "Something went wrong";
    - next steps: letter offers, the NPPA pointer, the ladder from the grievance timelines keyed by the six step keys with a fallback and `timeline-missing`, the tips and the Complex note;
    - disclaimers.

    It also stamps the versions and the outcomes digest.
  - **R-08.** A first-look revision marks the parts that need the full run as `still-checking`. Those parts carry no finding data, and next steps carry only the ladder and tips.
- [x] **Step 14: Tests for Step 13 (write and run).** (NFR4.1, NFR5.1, NFR6.1, NFR12.1, NFR20.1; TS-7)
  - Business scenarios S1 to S11 and S13 to S21 at build level, from `tests/fixtures/synthetic/findings-report/scenarios.ts`. S12 is covered in Step 10, and the read-side parts in Step 18.
  - The worked examples of functional-spec section 11, to the paisa: the duplicate gloves, the three drug days, the two "one rupee counted once" cases, the Bill Breakdown, the printed total above its lines, and the withheld finding.
  - **R-25:** a withheld finding with no line shares, and a totals finding, still give four parts that sum to the bill total, with the money under Could not be assessed.
  - **R-26:**
    - a snapshot step outside the six keys is refused by the schema (Step 5);
    - a missing step gives the fallback and `timeline-missing`;
    - the rules-access launch load refuses a launch library missing any of the six (rules-access test in `tests/unit/rules-access/`, with the fixture updated in Step 19).
  - **R-27:** the refined criteria AC4.11.2 and AC4.11.5 are each tested as refined.
  - **R-08 (build half):** the first-look parts hold no class label, rupee amount or finding name (S21).
  - The Bill Breakdown assertion failure gives `INTERNAL`.
  - Property tests (fast-check):
    - money sums to the paisa (BR3.2, BR3.3, BR5.4);
    - grouping stable under input order (BR2.2);
    - class and confidence changes keep the finding ID (S16).
- [x] **Step 15: Business logic — RevisionPublisher (implement).** (NFR1.1, NFR3.1; security-design section 10 and refinements 1 to 4; refinement 5; R-10, R-11)
  - **Deadline.** `buildFindings` sets `deadlineAt` to 50 s after it starts and stores it in the header. Every store call and the grievance-timelines call get min(5 s, time left). A retry (100, 200, 400 ms) is made only if its backoff and one more attempt still fit. Time comes from an injected clock.
  - **Open (R-01).** A compare-and-set on `latestStarted`, retried while the deadline allows, and `SESSION_INVALID` on the marker. **Refinement 5 (R-11):** opening revision n then sweeps every revision below n except the current one. This replaces W1 step 2 ("delete any older building revision").
  - **Writes.** Chunks first, then the header. Each write is conditional on `latestStarted == n` and no marker.
  - **R-10.** `buildFindings` returns `{ findingIds, revision: n }`. `buildReport({ sessionId, checkRunId, revision, snapshot })` reads only revision `revision`. It returns `VALIDATION_FAILED` if that header is missing, is not `building`, or carries another `checkRunId`. It never resolves "the building revision for a check run".
  - **Publish.** The conditional publish writes the first look for a first-look revision (refinement 1: the first look moves from W1 step 8 to publish). A refused publish logs `report-publish-refused` with the revision number only. It then deletes its own revision and returns `VALIDATION_FAILED` when overtaken or `SESSION_INVALID` when the marker exists (refinement 3).
  - **Clean-up.** Every exit other than a successful publish deletes its own revision, best effort. After a successful publish, revisions below n are deleted (refinement 2: just after the switch, not in the same step). Marks are kept.
  - **Header and pointer fields.** The header carries `deadlineAt`, `purpose` and the chunk list, and the pointer carries `latestStarted` (refinement 4).
  - **Events.** `report-build-completed` and `report-build-failed` carry the duration, the error code and the three counts.
- [x] **Step 16: Tests for Step 15 — attempt rules with a fake store (write and run).** (NFR1.1, NFR3.1; security-design sections 10 and 16; cicd-pipeline stage 2)
  - These tests use `tests/unit/findings-report/publish/fakeStore.ts`. It wraps the in-memory store with a fake clock, per-call delays, failure injection and the interleaving scheduler.
  - **Dead store and the 50 s deadline:** the build fails before 50 s on the fake clock, publishes nothing, and the earlier revision stays served.
  - **Two concurrent builds:** different numbers, and only the later can publish.
  - **Step timeout with a retry while the first build writes:** only the retry's revision is ever served, and the first build's writes after the retry opened are refused.
  - **R-10 retry shares the first build's `checkRunId`:** the late build n calls `buildReport(revision: n)` while the retry holds n+1 with the same `checkRunId`. The late call never touches n+1, and the retry publishes n+1.
  - **Late first-look build:** the first look is never replaced by it.
  - **Clean-up while a third build opens:** the third build's revision is untouched.
  - **Sweep at open (R-11):** a crashed build above current is removed when the next build opens.
  - **No left-over revision:** after every scenario, no revision other than the current one remains once clean-up has run.
  - **Refusal codes:** `VALIDATION_FAILED` when overtaken, `SESSION_INVALID` after the marker.
- [x] **Step 17: Business logic — the read side, letters, marks, session data and FindingClassifier (implement).** (W3 to W8; NFR1.2, NFR2.1, NFR7.1, NFR8.3, NFR8.5, NFR8.6; BR7, BR9, BR10, BR11, BR14; R-08, R-15)
  - **FirstLookReader** (W3) returns the count, topics and the bill's own figures (BR7.3, BR7.4), or `NOT_FOUND`.
  - **ContentAssembler** (W4) builds `ReportContent` on each call, with no cache. It applies:
    - the marks: the Top 3 by cross-multiplied whole-number scores with the fixed tie-break (BR9.2), the Billing Desk Summary (8 items and the more count, BR9.3, BR9.4) and the checklist (BR11.2);
    - the audience: bereaved variants (BR13.3), with the audience never written anywhere (BR11.4);
    - the dispute pack when asked for (BR11.3).

    **R-08:** for a first-look revision, the Top 3, the desk summary, the checklist and the letter offers are not built from its stored findings.
  - **setMark** (W5) returns `NOT_FOUND` when the finding is not in the current revision, and replaces the marks document whole.
  - **LetterGenerator** (W6):
    - **letter set:** only findings of kind finding with class Likely error or Worth asking (R-15, BR10.2), so a guidance finding marked Will ask never enters a letter;
    - a letter type not offered gives `VALIDATION_FAILED`;
    - on a first-look revision it is refused until a full run's revision exists (R-08);
    - the date is in IST, with placeholders;
    - the guard runs, and a failure gives `INTERNAL` with `letter-wording-failed` (template ID only);
    - nothing is stored or logged.
  - **Session data** (W8):
    - `deleteSessionData` writes the marker, then lists, deletes and confirms none remain. It is safe to repeat;
    - `listSessionKeyedEntities` returns the six entities;
    - `consentedExtract` returns check IDs, categories, classes, confidence, amounts, routes, marks and line IDs only (BR14.2).
  - **FindingClassifier** (`classifier/`, CN-IF2) calls the same `build/grouping`, `money`, `classing` and `routing` modules with no wording, no session and no store. It returns classified findings for the accuracy runner.
- [x] **Step 18: Tests for Step 17 (write and run).** (NFR7.1, NFR8.3, NFR8.5, NFR8.6, NFR20.1; TS-7)
  - **Scenarios:** S5, S6, S7, S13, S14, S17 and S21 on the read side. S8: a line correction keeps returning marks and hides others.
  - Top 3 property test: the order equals a reference sort on rational scores.
  - **R-08 (read half):** a first-look `/report` payload scan finds no class or amount, and `generateLetter` refuses on a first-look revision.
  - **R-15:** a bill with a guidance finding marked Will ask produces letters with no sentence for it.
  - **Letters:**
    - each of the five types for a synthetic case;
    - the bereaved variant;
    - the disclaimer apart from the body;
    - an injected guard failure gives `INTERNAL` and the event.
  - `setMark` refuses a finding outside the current revision, and accepts any class.
  - **Extract:** the shape holds no wording or line text.
  - **Deletion:** repeated, over every registry entity. After deletion, every write gives `SESSION_INVALID`.
  - **No letter and no audience in any stored document:** shown by a scan of the in-memory store after each scenario.
  - **FindingClassifier:** the same class and route as the full builder on S1 to S5, and no wording field.

**Review stop.** Generation stops here. You review Group 1 before Group 2 starts.

### Group 2 — wiring, the first build slice's screens, pipeline checks and records. Stop for your one commit after Step 28.

#### API

- [x] **Step 19: API — facade, container wiring and stand-in replacement (implement).** (C11; NFR7.1, NFR7.2; BR1.4, BR1.6; R-10, R-17, R-26; D-CD4)
  - Read the Next.js docs listed under the ground rules first.
  - `units/findings-report/facade/` provides `buildFindings`, `buildReport`, `firstLook`, `reportContent`, `setMark`, `generateLetter`, `checkWording` (delegating to the pure module), `consentedExtract`, `deleteSessionData` and `listSessionKeyedEntities`. Each one parses its input with its strict schema first, checks the session, checks that the run, outcomes, snapshot and bill details belong together (BR1.4), and returns `Result`.
  - `index.ts` exports `createFindingsReport({ store, rulesAccess, clock, logger })`. It also exports `createFindingClassifier()` and `registerFindingsReportLabels()`.
  - **Container** (`contracts/standins/container.ts`):
    - replace `new FindingsReportStandIn()` with `createFindingsReport` on an `InMemoryReportStore`;
    - type `StandInContainer.findingsReport` as the real unit;
    - register the labels next to `registerBillAnalysisLabels`;
    - bind `findingClassifier: FindingClassifier` from a new `contracts/standins/findingClassifier.ts` (`bindFindingClassifier()`). This is the composition point R-17 asks for. The accuracy runner's later change imports it from contracts, never from findings-report, and the runner image already copies `contracts/` and `units/`;
    - keep `checkWiring` passing with the "findings-report" owner.
  - Delete `contracts/standins/findingsReport.ts` and `tests/unit/contracts/standins/findingsReport.test.ts`. The bill-analysis stand-in precedent removed its stand-in the same way.
  - **case-processing stand-in** (`contracts/standins/caseProcessing.ts`): after `runChecks` it calls `billAnalysis.reportDetails`, then `buildFindings({ sessionId, run: { checkRunId, purpose: "full", ruleLibraryVersion }, outcomes, snapshot, billDetails })`, then `buildReport({ sessionId, checkRunId, revision, snapshot })`. The 50 s rule and the step alert stay needs on the real case-processing (U5).
  - **family-api stand-in** (`contracts/standins/familyApi.ts`):
    - the existing `/report` handler passes `{ sessionId, audience: { patientDeceased: false }, includeDisputePack }` from `disputePack=true`, and maps `NOT_FOUND` to 409 while a job runs;
    - `/first-look`, the mark route and `/letters/{letterType}` stay `notBuilt` for family-ui (U8);
    - update `NOT_BUILT_RESPONSE_SCHEMAS` to the new `FirstLook` and `GeneratedLetter`.
  - Regenerate `openapi/family-api.json` (`npm run openapi:generate`).
  - **rules-access (R-26):**
    - `units/rules-access/model/values.ts` uses the step-key enum;
    - the launch load (`units/rules-access/import/`) refuses a launch library that lacks any of the six steps;
    - `tests/fixtures/synthetic/rules-access/grievance-timelines.json` is rewritten to the six step keys with made-up day counts. The current fixture names insurer steps, which BR6.4 rules out.
- [x] **Step 20: API tests (write and run).** (NFR6.1, NFR7.1 to NFR7.3, NFR8.1 to NFR8.6, NFR20.1)
  - **Workflows.** W1 to W8 through the facade, with the real bill-analysis and rules-access units on synthetic inputs. Each has a happy path and at least two error or edge cases from functional-spec section 13: `SESSION_INVALID`, mismatched run and snapshot, no building revision, timelines call failing with `STORE_UNAVAILABLE`, store down, no revision yet giving `NOT_FOUND`, a mark outside the revision, a letter type not offered.
  - **R-10 through the facade.** The case-processing stand-in passes `revision`, and a step retry that reuses the `checkRunId` publishes only the retry's revision.
  - **Data inventory** (Q3 A):
    - the synthetic bill holds all six identifiers plus a canary name in a line description and the hospital name;
    - no identifier appears in any stored document or served content;
    - the canary name appears only in the session's current revision, first look, report content and letters;
    - any revision other than the current one after clean-up is a failure.
  - **Log scan.** Canaries are planted in descriptions, hospital names and amounts across every failure path of section 13, including a refused late publish. No canary appears in any log, metric or error.
  - **Reproducibility.** Every scenario is built twice and the results are compared byte for byte after removing times (BR1.7).
  - **Cross-session.** Reads and marks across sessions give `NOT_FOUND`. Late writes after the marker give `SESSION_INVALID`.
  - **Updated existing tests** (stub-shape consumers):
    - `tests/unit/contracts/standins/{crossSession,shapeSuite,failurePaths,logScan,caseProcessing,container}.test.ts`
    - `tests/unit/contracts/harness/operationTables.ts`
    - `tests/unit/contracts/api/routes.test.ts`
    - `tests/unit/bill-analysis/facade/journey.test.ts`
    - `tests/unit/rules-access/integration/caseProcessing.test.ts`
    - the rules-access grievance tests listed in Step 19
  - `npm run openapi:check` passes.

#### Frontend behaviour (the first build slice only)

- [x] **Step 21: Frontend behaviour — skeleton report screen and PDF on the new ReportContent (implement).** (NFR7.6; US5.2)
  - `app/_skeleton/screens/ReportScreen.tsx` and `app/_skeleton/pdf.ts` draw the new `ReportContent` minimally. Each part's heading and state comes from its segments, rendered as React text nodes and PDF text runs only, never as inner HTML.
  - This keeps the first build slice working. family-ui's real report, first-look, mark and letter screens are not planned here.
- [x] **Step 22: Frontend tests (write and run).** (NFR7.4, NFR7.5, NFR7.6, NFR11.2; R-16)
  - Update `tests/unit/contracts/screens/{screens.test.tsx,pdf.test.ts,logic.test.ts}` to the new shape.
  - Playwright, in `tests/e2e/findings-report/`, run on the production build:
    - `report-routes.spec.ts`: `/api/report` answers with `Cache-Control: no-store`, and a second request is not served from a cache. The other three routes switch on with family-ui;
    - `literal-text.spec.ts`: a synthetic bill whose line description and hospital name hold markup and script text shows them as literal characters on the skeleton report screen and in the PDF. The letter half switches on with family-ui;
    - `letter-chunk.spec.ts`: reports "letter page not built yet" and passes until family-ui's letter page exists. When on, it measures the gzip size (Node `zlib`, default level 6, stated in the test) of the letter-page-only scripts with and without the `checkWording` chunk. The chunk is found by a marker constant exported from `checkWording/index.ts`. The test applies the 15 KB budget to the delta (R-16).
  - Update `tests/e2e/skeleton/accessibility.spec.ts` for the new report screen.
  - The network-capture test on letter editing (no request carries the edited text) is deferred to family-ui with the letter page.

#### Environment and build configuration

- [x] **Step 23: Architecture, build and size checks (implement and run; stages 3 and 4).** (NFR7.4 to NFR7.6, NFR7.8, NFR8.1, NFR11.1, NFR11.2, NFR13.1, NFR19.1)
  - Architecture checks in `tests/unit/findings-report/architecture/*.test.ts`, which read source files only:
    - no internal route (`app/internal/**` and the internal API routes) imports findings-report;
    - findings-report's only outbound calls are the store client and the rules-access interface. There is no `fetch`, `http`, `https` or AI client;
    - `checkWording` imports only the wording-rules module and uses no network or storage API;
    - **dynamic routes:** the four C1 route files exist and are dynamic. None exports static or `force-static` segment config, `revalidate`, or `"use cache"`;
    - **family-facing strings:** none sits outside the text catalogues (`units/findings-report/wording/` and `text/`);
    - every event and label the unit uses is on the logger's fixed lists;
    - the approval script imports only `node:` built-ins.
  - The lint rule against raw HTML in family-ui is **deferred**: family-ui (U8) does not exist yet. Its plan adds the rule with its first screen. The skeleton screens are checked by the text-nodes test in Step 22.
  - Size checks (stage 4):
    - `size/reportPayload.test.ts` builds the report content for the 2,000-line synthetic bill, serialises it as `/report` does, and gzips it with `zlib`. It fails above 300 KB (TS-8, NFR11.1);
    - `size/checkWordingBundle.test.ts` bundles `checkWording/index.ts` for the browser with esbuild (already a development dependency), minified, and gzips it at level 6. It fails above 15 KB. This measures the module's own contribution now, ahead of the Playwright check (R-16).
- [x] **Step 24: Founder wording approval script (implement and test; stage 7, NFR17.2).** (cicd-pipeline section 2; R-15, R-18)
  - `scripts/check-wording-approval.mjs` uses Node built-ins only (`node:child_process` for git, global `fetch`). It exports its functions and runs `main` when executed. It has two modes:
    - **`--mode release`** (blocking). It lists every commit from the last release tag to the release commit that touches a protected path, using `git diff --name-status -M` and checking both paths of a rename. It applies the six conditions of section 2 through the commit-to-pull-request lookup and pull-request reviews. Two rules apply to the founder file:
      - it reads `founder.json` as it was at the last release tag;
      - it refuses the placeholder and any non-positive ID.
    - **`--mode report`** (pull requests, report only). It checks that the founder's latest review is APPROVED on the current head, and writes "founder approval missing" to the job summary.
  - **Protected paths:**
    - `units/findings-report/wording/`
    - `units/findings-report/wording/founder.json`
    - `scripts/check-wording-approval.mjs`
    - `.github/workflows/release.yml` (named now, built by the CI Pipeline stage)
    - `.github/CODEOWNERS`
  - **R-15, fail closed.** In release mode, the script needs `--previous-record <path>` holding the previous release record, with its three hashes and the founder ID. A missing or unreadable record, or a missing baseline, fails, unless there is no earlier release tag. In that case the R-18 rule applies.
  - **R-18, first release.** With no earlier tag:
    - the founder ID comes from `founder.json` at the release commit;
    - the range is every commit on `main` from the first commit (`git rev-list --max-parents=0`) to the release commit, including any made before `founder.json` existed;
    - the output lists the pull request that created `founder.json` as the first approved commit, and shows the ID, the script hash and the workflow hash for the founder to confirm on the first release record.
  - **Tests** (`tests/unit/findings-report/approval/checkWordingApproval.test.ts`) use made-up recorded GitHub API responses in `tests/fixtures/synthetic/findings-report/github/` and a fake git runner. They cover the nine failure cases:
    1. an open or unmerged pull request;
    2. another base branch;
    3. a merge commit that does not match;
    4. a dismissed approval;
    5. a later "changes requested";
    6. an approval on an earlier head commit;
    7. an approval from another account;
    8. a direct push;
    9. a rename out of the folder.

    They also cover a passing case, the placeholder ID refused, a missing previous record failing closed (R-15), the first-release range and baseline (R-18), and report mode.
- [x] **Step 25: Release inputs and `checks.yml` changes (implement and test; stages 7 and 8, section 1.1).** (NFR16.1, NFR17.2; R-04, R-17)
  - **Digest paths.** `scripts/lib/logic-digest.mjs` `LOGIC_PATHS` gains:
    - `units/findings-report/build/grouping`
    - `units/findings-report/build/money`
    - `units/findings-report/build/classing`
    - `units/findings-report/build/routing`

    These hold source files only. Update the header comment and `tests/unit/bill-analysis/build/scripts.test.ts` if it pins the list. Note that `tests/unit/accuracy-runner/image.test.ts` already recomputes the digest from the module.
  - **`findingsReportExercised`.** `accuracy/approved-runs.json` does not exist yet (bill-analysis cicd section 1.1 plans it, written by the founder through a pull request, starting empty). `scripts/lib/approved-runs.mjs` (Node built-ins) defines what the release check reads:
    - an entry's `findingsReportExercised` counts as true only when it is exactly `true`. A missing field means false, which fails closed;
    - `productionRealAllowed(entries, releaseDigest)` is true only when an entry has a digest equal to the release's and `findingsReportExercised === true`.

    Jest tests cover a missing file, an empty list, a missing field, a wrong digest and a passing entry. The accuracy runner, not this unit, writes the field (R-17). That is its follow-up.
  - **`checks.yml`:**
    - the `accuracy-runner` job's path regex gains `units/findings-report/`;
    - the `checks` job adds a report-only "Wording approval (report only)" step on pull requests that touch a protected path. It needs `pull-requests: read` and never fails the job (stage 7, Q4);
    - the `checks` job adds a "Rules change report" step that writes "rules change: an approved accuracy run is needed before a real-bill release" to the job summary when any digest-listed file changed (stage 8, Q4);
    - add the `findings-report-performance` job of Step 26.
- [x] **Step 26: Alerts, performance tests and the performance job (implement and run; stage 6).** (NFR1.1, NFR1.2, NFR2.1, NFR11.1, NFR11.3, NFR14.1, NFR18.2, NFR18.3)
  - **Alerts.** `units/findings-report/telemetry/alerts.json` holds the five rules of security-design section 13:
    - content gap: any single `finding-withheld`, `timeline-missing` or `letter-wording-failed`;
    - builds failing: 3 or more `report-build-failed` in 1 hour;
    - build slow: p90 above 4 s over 1 hour, with at least 20 builds, counting only bills of 2,000 lines or fewer;
    - report or letter slow: p95 above 400 ms over 1 hour, with at least 100 reads;
    - first look slow: p95 above 160 ms over 1 hour, with at least 100 reads.
  - `telemetry/alertEvaluator.ts` is a local evaluator for those rules, following bill-analysis's evaluator but not importing it. It also produces the weekly timing summary.
  - **Performance tests** in `tests/perf/findings-report/` (fake store with a configurable delay, synthetic inputs from `tests/fixtures/synthetic/findings-report/lineGenerator.ts`):
    - build timing at 2,000 lines (target p90 5 s) and 20,000 lines (target p90 30 s), recording the revision's stored size;
    - reads under the NFR14.1 busy-hour rate (about 170 builds and 1,100 reads an hour, compressed in time; 10 minutes in short form, one hour in full form);
    - payload sizes up to 20,000 lines, recorded;
    - `checkWording` timing on 5,000 characters with a CPU slow-down factor for the target phone profile (50 ms target, NFR11.3);
    - alert injection: one of each content-gap event, three failures in an hour, slow builds with 20 samples of 2,000 lines or fewer, and slow reads, letters and first look with 100 samples. Each alert must fire and clear.

    `FINDINGS_REPORT_PERF=short|full` picks the form. Results go to `perf-results/findings-report.json`, compared with the targets and recorded, never blocking merge.
  - **`findings-report-performance` job.** It is always run and follows the `reader-checks` pattern. Its first step works out the changed paths with `git diff --name-only "$range"`. On pull requests and pushes the pattern is `^(units/findings-report/|text/|tests/perf/findings-report/|tests/fixtures/synthetic/findings-report/|jest\.findings-report-perf\.config\.ts|contracts/server/schemas/|package-lock\.json|\.github/workflows/checks\.yml)`. With no match it reports success with "no findings-report paths changed". With a match it runs the short form. On the nightly `schedule` it always runs the full form. It holds no credential, and the artifact is kept 30 days.
- [x] **Step 27: Full verification run.** (NFR20.1)
  - Run `nvm use`, then:
    - `npm run lint`
    - `npm run format:check`
    - `npm run typecheck`
    - `npx jest --coverage`
    - `npm run openapi:check`
    - `npm run check:client-import`
    - `npm run check:logic-digest`
    - `NEXT_TELEMETRY_DISABLED=1 npx playwright test`
    - the performance short form
  - The project-wide 80% line floor and the unit-scoped 80% floor (`unit-test-instructions.md`) must both hold. Any gap is reported, not hidden.
  - Every pre-existing test stays green, or is updated in this plan because its stub shape changed.

#### Documentation and traceability

- [x] **Step 28: Records (write).** (NFR20.1, and every ID)
  - In this folder:
    - `source-manifest.json`: every created, changed and deleted file, with its purpose;
    - `code-summary.md`: what was built, the decisions applied, the change notes CN-19 to CN-23, the digest change and its accuracy-run consequence, the deferred items and the follow-ups below;
    - `traceability.json`: every one of the 85 acceptance criteria (OK, Deferred or N/A as carried), the 38 NFRx.y IDs and the 80 rules BR1.1 to BR14.3, each with its target file and test. Every OK target must be an existing file; a script in the step checks each path.
  - It also records the founder items:
    - the numeric GitHub account ID for `founder.json`;
    - approval of the wording folder pull request;
    - the residual-risk entry. The founder's acceptance with a date and a reason, expiring within 90 days, goes into `security/accepted-findings.json`, whose format (`id`, `reason`, `acceptedOn`, `expiresOn`) can hold an entry such as `process:wording-approval-admin-bypass`.

#### Review fixes (added after code review iteration 1, 2026-12-10)

- [x] **Step 29: Review fixes R-01 to R-05 and the founder's two follow-up decisions (implement, test and record).** (NFR3.1, NFR8.2, NFR16.1, NFR20.1; review-01 R-01 to R-05)
  - Already built after review-01 and kept as they are:
    - R-01: a read that overlaps a publish follows the new revision, or returns the retryable `STORE_UNAVAILABLE`, never NOT_FOUND or an empty extract;
    - R-02: the check-logic digest covers `build/screening`, `build/lineIndex.ts`, `classifier/` and `wording/profiles/`, with an import-walk test;
    - R-03: flagged money counts only on bills in the case total;
    - R-04: `buildReport` cleans up its own revision when the header cannot be read, and a failed sweep at open is logged as `store.call.failed`;
    - R-05: `screenFinding` is one shared withholding function for the build and the classifier.
  - Founder decision 1: move each check's default category out of `wording/profiles/` into the rules code under `build/screening/`, so a wording-only profile edit is not a rules change. Drop `wording/profiles/` from the digest paths, and check that no category value changes, with a test that compares every check's category before and after.
  - Founder decision 2: add `contracts/server/vocabulary/vocabulary.ts` to the check-logic digest paths, because the order of `CATEGORIES` breaks ties between categories. Update the digest-path test.
  - Run `check:logic-digest` and record the new digest. Run the full verification of Step 27.
  - Update `code-summary.md` (the "Review fixes" section, the two decisions, the new digest), `source-manifest.json` (every new path) and `traceability.json` (every OK target exists).

**Final stop.** Generation stops here for your one commit.

## Carried points and decisions

| Point | Fix | Named test | Step |
|---|---|---|---|
| FD R-08 | A first-look revision builds no Top 3, desk summary, checklist or letter offers from its findings; still-checking parts carry no finding data; `generateLetter` refuses until a full run | First-look payload scan finds no class or amount; letter refused on a first-look revision | 13, 14, 17, 18 |
| FD R-11 (Major) | `lineShares` per check kind as rule 6.10; CAL-02 and CAL-03 carry none; share above net capped with the excess as unallocated difference | One scenario per result type: amount equals shares plus unallocated difference | 11, 12 |
| FD R-15 | Letter set takes only kind finding with class LE or WA | Guidance finding marked Will ask gives no letter sentence | 17, 18 |
| FD R-19 | `schemaVersion` on every stored shape | Each stored record carries the version; unknown version refused | 4, 5 |
| FD R-24 | New `FirstLook` fields optional | Old first look still parses | 3, 5 |
| FD R-25 | `WithheldFinding.affectedAmount` | Breakdown with such a finding still sums; money under Could not be assessed | 4, 13, 14 |
| FD R-26 | Six step keys as an enum in the snapshot schema, plus a launch-load check in rules-access; fixture rewritten | Schema refuses an unknown key; launch load refuses a missing key | 3, 5, 14, 19 |
| FD R-27 | AC4.11.2 and AC4.11.5 listed as refined (below) | Each refined criterion tested as refined | 13, 14 |
| Refinement 1 | First look written at publish, not in W1 step 8 | Late first-look build never replaces the first look | 15, 16 |
| Refinement 2 | Previous revision deleted just after the switch | No left-over revision after clean-up | 15, 16 |
| Refinement 3 | Refused publish gives `VALIDATION_FAILED` or `SESSION_INVALID` | Refusal-code tests | 15, 16 |
| Refinement 4 | Header gains deadline, purpose, chunk list; pointer gains `latestStarted` | Stored-shape tests | 4, 5, 15 |
| Refinement 5 (NFR R-11) | W1 step 2 replaced by the sweep at open: every revision below n except current | Crashed build above current removed at next open | 6, 7, 15, 16 |
| Decision R-10 | `buildFindings` returns `revision`; `buildReport` takes it and acts only on it (CN-19) | Retry sharing the first build's `checkRunId` | 3, 15, 16, 19, 20 |
| Decision R-12 | Items at most 256 KB serialised, keys and metadata included | 256 KB item round trip; one byte over refused | 6, 7 |
| CN-IF2 and R-17 | `FindingClassifier` in contracts (CN-22), implemented here, bound in `contracts/standins/findingClassifier.ts`, wired in the container; the runner sets `findingsReportExercised` | Classifier agrees with the builder; approved-runs reader tests | 3, 17, 18, 19, 25 |
| Infra R-15 | Approval script fails closed without the previous record or baseline | Missing previous record fails | 24 |
| Infra R-16 | Letter-page check measures the `checkWording` delta at gzip level 6; esbuild bundle test now | Bundle at most 15 KB; Playwright delta check when the letter page exists | 22, 23 |
| Infra R-18 | First release: founder ID from `founder.json` at the release commit, range from the first commit | First-release range and baseline test | 24 |
| Logger allow-list | Labels `fieldName`, `templateId`, `stepKey` (plus `runPurpose`, `letterType`), the section 9 events, three counts and `revision` (CN-23) | Logger keeps them and drops other values | 4, 5 |

**Refined acceptance criteria (R-27)**, listed beside AC4.10.3:

- **AC4.10.3:** a grouped amount equals the sum of its evidence-line shares plus its unallocated difference, to the paisa. A duplicate's first line carries ₹0 under Q3 A and BR3.1.
- **AC4.11.2:** when no bill total was read, the breakdown shows three parts (Likely errors, Worth asking, Could not be assessed) and says why. With no total there is nothing for Explained to be the remainder of (BR5.7).
- **AC4.11.5:** withheld money is counted under Could not be assessed. A withheld finding is not shown, so its money cannot be presented as a finding, and it must not fall into Explained (BR5.2).

## Out of scope for this unit (follow-ups)

- **family-ui (U8):**
  - the C1 routes `/first-look`, the mark route and `/letters/{letterType}`;
  - the real report, first-look and letter screens;
  - the no-raw-HTML lint rule;
  - switching on the letter-page chunk check, and settling its compression level with the host's (R-16);
  - the network-capture test for edited letters;
  - passing the real audience.
- **case-processing (U5):**
  - call `buildFindings` only when at least 50 s of the step remain;
  - pass `revision` to `buildReport`;
  - alert on failed or timed-out build steps;
  - a first-look run with purpose `first-look`.
- **session-privacy (U2):** expose `patientDeceased` through `resolveSession`, added without breaking it.
- **accuracy-runner:**
  - score finding classes through `FindingClassifier` (imported from `contracts/standins/findingClassifier.ts`);
  - write `findingsReportExercised` into each run log and approved-run entry. Until then the field is false and no real-bill release is possible (R-17).
- **CI Pipeline stage:**
  - the release workflow with the section 1.1 additions, including the full stage 6 run, the three hashes and the `contentVersion`;
  - durable storage of release records and conformance entries (R-15 Major, see Q8);
  - `.github/CODEOWNERS` and the `main` rule (public repository or paid plan only);
  - the `store-acceptance` workflow;
  - the post-deploy probe.
- **Environment Provisioning, once hosting is chosen:**
  - the real store client using `store/tls.ts`;
  - the conformance suite against the staging store;
  - the acceptance checklist;
  - region and encryption checks;
  - alert routing.
- **Sign-off corrections** (cicd-pipeline section 8):
  - NFR1.1 (20,000-line target);
  - NFR16.1;
  - NFR17.2;
  - NFR18.3;
  - NFR Design section 14;
  - NFR Design section 1 and its store requirement (1 MB to 256 KB, R-12);
  - the Next.js version in `tech-stack-decisions.md` (16.4.6);
  - TS-9's "page-size report", which Next.js 16 does not print (replaced by Steps 22 and 23).
- **Pre-launch security test** (stage 11, NFR7.9) and the residency decision (NFR9.1): release-gate items, not code here.

## Assumptions & Open Questions

Each question gives the recommended option. The plan is built on that option unless you choose otherwise at the approval.

- **Q1. Event names.**
  - **A. (Recommended)** Keep the section 9 names exactly, such as `report-build-completed`. They are the names the alert rules and the design use, and the closed list accepts them.
  - **B.** Rename them to the dotted style of the existing events, such as `report.build.completed`, which matches the code but departs from every design reference.
- **Q2. Audience in the stand-in `/report` handler.**
  - **A. (Recommended)** Pass `patientDeceased: false`. family-ui and session-privacy own the real source, and the bereaved variants are covered by facade tests (S7).
  - **B.** Read it from the session-privacy stand-in's declaration.
- **Q3. TLS helper.**
  - **A. (Recommended)** Give findings-report its own `store/tls.ts` and widen the ESLint `node:tls` rule to allow it. The released bill-analysis unit stays untouched.
  - **B.** Move bill-analysis's `net/tls.ts` into contracts and have both units use it, which changes a released unit.
- **Q4. Stages 7 and 8 on pull requests.**
  - **A. (Recommended)** Add the report-only wording-approval step and the rules-change summary step to `checks.yml` now. They are free, the script exists, and neither blocks merge.
  - **B.** Leave both to the CI Pipeline stage. cicd-pipeline section 7 does not name them explicitly.
- **Q5. Wording folder path.**
  - **A. (Recommended)** `units/findings-report/wording/`, beside the code that types it.
  - **B.** `text/family/` beside the skeleton catalogue.
- **Q6. Founder ID.** `founder.json` ships with the placeholder `0`, which the release check refuses. The founder must supply their numeric GitHub account ID through a pull request they approve. [assumption: the founder has their own GitHub account with read access]
- **Q7. Review stops.**
  - **A. (Recommended)** Stop after Step 18 and after Step 28, with one commit at the end, as in the accuracy-runner precedent.
  - **B.** Stop after every Bolt (15 to 21).
- **Q8. Release-record storage (Infra R-15, Major, open).** This plan makes the script fail closed but cannot decide where records live. Options for the CI Pipeline stage:
  - **A. (Recommended)** A committed `release/records/<tag>.json` changed through a pull request and listed as a protected path. It is durable and free, and the founder reviews it like wording.
  - **B.** The tag annotation or the GitHub release body.

  The founder also checks the three hashes against the tag's contents, not only against the record.
- **Q9. Repository plan and visibility** are unknown. On a private repository on GitHub Free, required checks are shown but do not block merge, and CODEOWNERS enforcement needs a paid plan. No free option enforces it on a private repository. The free fallbacks are a public repository, or the release check alone.
- **Design-versus-code conflicts found** (each handled as stated):
  - `GrievanceTimeline.step` is free text in contracts and rules-access, and the rules-access fixture names insurer steps. That conflicts with the six step keys and with BR6.4 (no insurer). The fixture and schema change in Step 19.
  - `LetterType` has three values in code (`itemised-bill-request`, `query`, `grievance`) and five in the design. This is a breaking change (CN-19).
  - `FindingsReport.checkWording` returns `problems: string[]` in code and `WordingProblem[]` in the design.
  - The stub `ReportContent` is used by about twenty files: skeleton screens, PDF, OpenAPI, contract tests and journey tests. All are updated in Steps 19 to 22.
  - bill-analysis has neither `reportDetails` nor `CheckResult.lineShares`. Both are added here (Step 11). The `lineShares` change touches digest-listed check files, so any real-bill release needs a new approved accuracy run.
  - The logger has one `count` field and no `purpose`, `letterType` or revision fields, which the section 9 events need. These are added in Step 4.
  - Re-registering `checkId` would replace bill-analysis's value check, so this unit does not register it.
  - cicd-pipeline section 1.1 labels the digest modules "grouping (BR2), classing (BR3), routing (BR4.3), money (BR6)". `rules.md` numbers them BR2 grouping, BR3 money, BR4.3 classing and BR6 routing. The paths in Step 25 follow `rules.md`.
  - TS-9 refers to a page-size report that Next.js 16 does not produce. Steps 22 and 23 measure the size instead.
  - NFR Design section 1 says 1 MB chunks. R-12 settles 256 KB, and the design is corrected at the sign-off.
  - `accuracy/approved-runs.json` does not exist, so `findingsReportExercised` has no file to live in yet. The reader in Step 25 treats a missing field as false.
- The case-processing stand-in runs a single `full` run. The first-look path is tested in the unit tests only, until case-processing (U5) is built. [assumption]
- The performance tests on CI runners use a fake store with a configured delay. Real store timings come from staging once hosting is chosen.
