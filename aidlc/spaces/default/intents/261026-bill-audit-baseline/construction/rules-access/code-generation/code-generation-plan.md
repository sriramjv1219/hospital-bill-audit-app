# Code Generation Plan — rules-access (U9), Bolts 11 to 13

This plan builds the rules-access unit (first half of milestone M3): the rule library with versions and snapshots and the launch data path (Bolt 11, US8.4), staff sign-in, roles and the access log (Bolt 12, US10.2), and data-only changes with approval, self-approval and promotion (Bolt 13, US8.1, US8.2). Bolt 13 also carries the two additions you made when you reviewed Bolt 12 (2026-12-03): anonymising a deactivated staff account (NFR8.3), and refusing to start in the launch profile when `STAFF_CLIENT_ADDRESS_HEADER` is not set. It replaces the rules-access fixture snapshot that bill-analysis uses today. The work is built in three groups, one Bolt each, with a stop after each for the founder to review and commit (Q1 A). Application code goes to the repository root; nothing is deployed (hosting is not decided).

## Sources

- Unit design: `construction/rules-access/functional-design/functional-spec.md` (W1 to W11, sections 1 to 17), `rules.md` (BR1.1 to BR13.2), `entities.md`.
- Quality and security: `construction/rules-access/nfr-requirements/` (all files, NFR1 to NFR21, `tech-stack-decisions.md` TS-1 to TS-11), `construction/rules-access/nfr-design/` (all designs and `logical-components.md`).
- Pipeline and hosting needs: `construction/rules-access/infrastructure-design/` (`cicd-pipeline.md` stages 1 to 9, `infrastructure-specification.md`, `monitoring-design.md`).
- Contracts: `inception/contract-design/contract-summary.md` (C2, C13, `ScheduledJob`, time limits, change rules); the contracts code in `contracts/`.
- Unit and Bolts: `inception/units-generation/unit-of-work.md` (U9), `inception/delivery-planning/bolt-plan.md` (Bolts 11 to 13, Definition of Done).
- Requirements: `inception/requirements-analysis/requirements.md` (FR8, FR10, NFR1 to NFR21).
- Answers Q1 to Q5 in `code-generation-questions.md` in this folder.
- Your answers to the Bolt 11 and Bolt 12 choices (2026-12-03), recorded in `code-summary.md` in this folder.
- Team practice: `aidlc/spaces/default/memory/team.md` and `project.md`.

## Story traceability

| Bolt | Stories | Plan steps |
|---|---|---|
| 11 | US8.4 Rule library store, versions, snapshots; launch reference data loaded with sources | 1 to 12 |
| 12 | US10.2 Staff sign-in, roles and access log | 13 to 20 |
| 13 | US8.1 Data-only changes with source, dates, version, owner and review date; US8.2 Approval with self-approval logged; check set live only with a promotion record; US10.2 additions from the Bolt 12 review (anonymise a deactivated account, NFR8.3; launch start-up refused without the client-address header) | 21 to 28 |

Rules and requirements map to steps as follows; `traceability.json` (written after generation) names the exact file for each ID.

| IDs | Steps |
|---|---|
| BR1.1 to BR1.10, BR5.1 to BR5.11 (library, in-force rule, snapshots), NFR1.1, NFR2.1, NFR6.1, NFR14.1, NFR14.2, NFR15.1 | 3 to 10 |
| BR6.x import and launch data, NFR16.1, NFR7.7 | 9 to 12 |
| BR9.1 to BR9.9 (sign-in, step-up, sessions), BR10.x (roles and accounts), BR11.1 to BR11.6 (access log, outbox, retention), NFR7.2 to NFR7.14, NFR7.8, NFR10.1 | 13 to 20 |
| BR2.1 to BR2.5, BR3.1 to BR3.5, BR4.1 to BR4.9 (changes, approval, self-approval, promotion, pause), NFR3.4, NFR3.6, NFR4.1 | 21 to 28 |
| NFR8.3 and BR9.6 (anonymise a deactivated account), NFR7.11 rate-limit address rule in the launch profile | 21, 23, 24, 26 |
| NFR18.1 to NFR18.4 (events and probes), NFR20.1 | every group |
| Every AC of US8.4, US10.2, US8.1 and US8.2 assigned to U9 | the step of its Bolt above |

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

How this plan applies it: in every group, each layer is implemented first, then its tests are written and run, and the next layer starts only when they pass. For this unit the "data model" layer is the zod shapes, the library and account entities and the SQL migrations; the "repository" layer is the PostgreSQL store, roles and the append-only log; the "business logic" layer is in-force resolution, snapshots, changes, approval, promotion, sign-in and roles; the "API" layer is the C13 facade and the internal REST route handlers (C2). There is no frontend layer: the internal screens belong to internal-ui (U11). Volume: 10 to 15 tests per component, unit plus database integration (real PostgreSQL, Q2 A) plus end to end through the routes with the fake provider, with security and performance tests where the NFRs ask for them.

## Ground rules for every step

- Run `nvm use` before any `npm` or `npx` command (Node v24.19.0). Read the relevant guide in `node_modules/next/dist/docs/` before changing any Next.js file (route handlers, cookies, proxy).
- Synthetic data only. Library items, accounts, identities and launch sample files are invented; sample files carry the source text "SYNTHETIC - NOT REAL DATA" (Q5 A). No real or redacted bill, no real price list presented as real.
- New runtime dependencies at exact versions; development tools may keep caret ranges. All free and open source: `openid-client`, `pg` (and its types), `lru-cache` only if a small in-unit cache is not enough; `fast-check` is already present.
- No secrets in any file. Database passwords are generated per test run; the HMAC key and provider client secret come from the secret-store interface; `.env.example` holds placeholders only.
- Never lower the 80% line-coverage floor or disable a check; report the gap instead.
- Every change to a contracts shape gets a change note in `contract-summary.md` in the same change (contracts BR4.4): CN-13 and CN-14 and the notes listed in Step 1, CN-15 for Bolt 12, and CN-16 for Bolt 13 (Step 26).
- Decisions built as recommended (Q4 A): the declaration sync is its own approval and library version (R-21); a threshold change on a live check keeps it live with a warning (R-15). Both are listed in `code-summary.md`.
- No commits, pushes or branches. After each group, generation stops and the code summary lists the files per Bolt for the founder to commit (Q1 A).

## Target layout

```
units/rules-access/             server-only (every module starts with `import "server-only"`)
  index.ts                      createRulesAccess(deps): the C13 facade
  model/                        zod shapes: library entities, changes, accounts, sessions, log entries
  library/                      in-force resolution, snapshot build and label, canonical JSON, pin cache
  changes/                      propose, approve (library lock, one transaction), withdraw, stale rules,
                                self-approval, switch now, setCheckLive and pause, declaration sync
  import/                       launch and large-file import: parsing, validation, change-set building
  auth/                         OIDC flow (openid-client), step-up, cookie, session store, roles, accounts
  accesslog/                    append-only log, outbox, audit relay, retention job, rate limiting
  store/                        RulesAccessStore interface; PostgreSQL implementation; in-memory fake
                                for unit tests where the database is not the point
  telemetry/                    event names, value validators, alert rules, health probe
  routes/                       internal REST route handlers (C2) with Origin checks and role matrix
migrations/                     numbered forward-only SQL files and the checksum table
scripts/rules-access/           builder's commands: first-account, large-import, large-approval,
                                declaration-sync, pause, test database start/stop
tests/
  unit/rules-access/            Jest unit and in-process integration tests
  db/rules-access/              Jest database tests (throwaway Docker PostgreSQL)
  fixtures/synthetic/rules-access/  synthetic sample launch files, fake OIDC provider
```

## Steps

### Group 1 — the library, snapshots and launch data (Bolt 11). Stop for review and commit after Step 12.

- [x] **Step 1: Project structure and production configuration skeleton.**
  - Create the target layout's folders. Add `openid-client` and `pg` (with types) at exact versions; `npm audit --audit-level=high` and `npm audit signatures` stay clean.
  - `tsconfig.json` includes `units/rules-access/**`; ESLint restricted imports: rules-access imports neither bill-analysis nor test-set-quality; only test-set-quality may import `setCheckLive`; only `store/` imports `pg`; only `auth/` imports `openid-client`; every metric event name is on the logger's list (NFR4.1, NFR18.4).
  - Jest `collectCoverageFrom` adds `units/rules-access/**`; the 80% global threshold is unchanged. A separate Jest config `jest.db.config.ts` runs `tests/db/` (not part of the default run, run by the database job).
  - Contracts additions and change notes in `contract-summary.md`: CN-13 (reshaped C13 operations, new typed answers `STEP_UP_REQUIRED` and `LIBRARY_BUSY`, `pinSnapshot` returning `{ snapshot, usedFallback }`, `authorize`, the staff-account operations), CN-14 (C2 route changes and the health route), the shared vocabulary, `CatalogueContent`, `ReferenceItems` with optional `grievanceTimelines`, check and analysis-setting declarations, ID kinds `StaffSessionId` (`sts_`) and `AccessLogId` (`alg_`), and the access-log action and target lists. bill-analysis imports the moved vocabulary and shapes from contracts with no change in meaning.
- [x] **Step 2: Test runner readiness and the throwaway database (Q2 A).**
  - Verify Jest and Playwright run with a smoke test in `tests/unit/rules-access/runner-smoke.test.ts`; record the exact commands in `unit-test-instructions.md`.
  - `scripts/rules-access/test-db.mjs` (`npm run test:db:up` and `test:db:down`): starts a throwaway PostgreSQL in Docker, same major version as the checks (pinned by digest when the image is chosen), random password, non-default port, removed on stop; the database tests skip with a clear message when Docker is absent locally and fail when Docker is absent in CI.
  - Synthetic sample launch files under `tests/fixtures/synthetic/rules-access/`: one small file each for NPPA ceilings, device caps, IRDAI Lists II to IV and grievance timelines, all labelled "SYNTHETIC - NOT REAL DATA" in their source field.
- [x] **Step 3: Data model layer — library shapes and migrations (implement).**
  - `model/`: strict zod shapes for `CheckDefinition`, `ReferenceItem`, `CatalogueEntry`, `LabellingSettings`, `RuleChange` (change set with edits, source, owner, review date, why), `LibraryVersion` (number, effective day, label `<number>.<yyyy-mm-dd>`, chain hash), and the published snapshot shapes.
  - `migrations/0001` to `00NN`: the library tables (revisions immutable and insert-only), versions, changes, the in-force index (item key, start day, revision), the closed-record trigger and insert-only rules, the checksum table, and the five roles with grants (app, worker, retention, set-up, migration owner). Migrations create structure only and seed no library, check or account row.
- [x] **Step 4: Data model layer (tests).** Each shape refuses unknown fields at every level; label shape accepts `14.2026-04-01` and refuses other forms; every migration applies in order to an empty database; a changed applied file is refused; role-permission test (database job): no role but retention can delete a log row, no role can update a closed change or a library revision, the app role cannot create tables; migrations seed no rows.
- [x] **Step 5: Repository / data access layer — the library store (implement).**
  - `store/`: the `RulesAccessStore` interface (read revisions in force at a day, versions, changes, accounts, sessions, log, outbox, counters) and the PostgreSQL implementation with timeouts (statement 5 s, lock 30 s, idle-in-transaction 120 s) and a session-level library lock (30 s wait, then `LIBRARY_BUSY`; 90 s transaction limit). One typed `Result` per call; no raw database error leaves the unit.
  - An in-memory implementation behind the same interface for unit tests that do not test the database.
- [x] **Step 6: Repository / data access layer (tests).** Database tests: insert-only revisions; unique keys on version number, change ID and account subject; two simultaneous writers wait on the library lock and the second sees `LIBRARY_BUSY` after 30 s; index used for in-force lookup (plan check); closed rows cannot change; store-down gives `STORE_UNAVAILABLE`; same contract tests run against the in-memory store.
- [x] **Step 7: Business logic layer — in-force resolution and snapshots (implement).**
  - `library/`: in-force rule = latest `effectiveFrom` at or before the day, tie broken by higher revision, ended revisions excluded (BR1.x); snapshot build from in-force rows with the canonical JSON serialiser so the same label gives the same bytes (BR5.x); the label `<number>.<yyyy-mm-dd>`; `snapshotAt` and `grievanceTimelines` at a label.
  - Pin cache in the worker: LRU of at most 8 labels and 256 MB, warm-up of the latest snapshot at start, a one-hour fallback to the last pinned snapshot when the store is down, `pinSnapshot` returning `{ snapshot, usedFallback }`, and the `snapshotFile` export for the offline runner.
- [x] **Step 8: Business logic layer (tests).** In-force tie, end-dated and not-yet-effective cases; property tests (fast-check) that a snapshot rebuilt from the same inputs is byte-identical and that adding a later revision never changes an earlier label's bytes (NFR6.1); label round trip; cache bound by count and bytes, eviction, warm-up; fallback used for under an hour and refused after, with `usedFallback` set; snapshot parses with bill-analysis's reader (cross-check test importing only the contracts schema).
- [x] **Step 9: API layer — facade and launch import (implement).**
  - `index.ts`: `createRulesAccess` with `pinSnapshot`, `snapshotAt`, `grievanceTimelines`, `exportSnapshotFile`, `loadSnapshotFile` and the list operations of this group; the contracts container wires the real unit instead of the rules-access stand-in, and the case-processing stand-in records `rulesFallback` from `usedFallback`.
  - `import/`: the import path for the launch files (NPPA ceilings, device caps, IRDAI Lists II to IV, grievance timelines): parse, validate (source, owner, effective dates, review date), build a change set; files over the request limit are loaded by the builder-machine command in Step 12. Nothing is applied by import alone: it creates a proposal that needs approval in Bolt 13; for Bolt 11 tests a set-up command applies the sample files directly to a throwaway database.
- [x] **Step 10: API layer (tests).** The contracts shape suite run against every implemented rules-access operation; import validation: each missing or malformed field refused with its code, files over the limit refused, duplicates in one file refused; sample files import and produce a snapshot that bill-analysis's integration test reads (replacing its fixture snapshot in that one test); structured events carry only allow-listed fields.
- [x] **Step 11: Environment and build configuration — database job.** `.github/workflows/checks.yml` gains the always-run, required `database` job: a PostgreSQL service container with the pinned image, apply all migrations from empty, run `tests/db/`, skip its steps inside when no rules-access, migration or shared database code changed; `permissions: contents: read` only; a nightly schedule on `main`. Timing and memory tests on a synthetic library of launch size and of the 100,000-entry limit (NFR1.1, NFR14.2), recorded.
- [x] **Step 12: Group 1 checks and summary.** Builder-machine commands `large-import` and the sample loader in `scripts/rules-access/`; then run the whole local check set as the workflow does (`npm ci`, audit, signatures, exact versions, accepted findings, lint, format, type check, Jest with coverage at or above 80% of lines, OpenAPI check, Playwright, client-import guard) plus `tests/db`; record results and the files of Bolt 11 in `code-summary.md`. **Stop for the founder's review and commit.**

### Group 2 — staff sign-in, roles and the access log (Bolt 12). Stop for review and commit after Step 20.

- [x] **Step 13: Data model layer — accounts, sessions and log shapes (implement).** Strict shapes for `StaffAccount`, `StaffSession` (token hash only), `AccessLogEntry` (action, target type, outcome, channel, staff ID; no free text), outbox rows, rate-limit counters; migrations for these tables, the append-only log rules, the outbox, the retention function owned by a role without login, and the grants of the five roles.
- [x] **Step 14: Data model layer (tests).** Shape strictness; log rows cannot be updated or deleted by any role but retention's one delete; the retention function deletes only rows older than 180 days; closed sessions cannot be reopened; migrations still apply from empty with the earlier ones.
- [x] **Step 15: Repository / data access layer — accounts, sessions, log, counters (implement).** Store operations for accounts and roles (ops, domain-admin, support), sessions by token hash, log append with outbox row in one transaction, the audit relay's read and mark-sent, and the rate-limit counter (one indexed row per window).
- [x] **Step 16: Repository / data access layer (tests).** Database tests: log append and outbox in one transaction (a fault between them leaves neither); relay marks sent and is idempotent; counters per window; session lookup by hash; account subject unique.
- [x] **Step 17: Business logic layer — sign-in, step-up, roles and the access log (implement).**
  - `auth/`: the real OpenID Connect flow with `openid-client` (Q3 A): PKCE S256, state and nonce, signature and issuer checks, `amr` showing a second factor, `auth_time` within the limit, `prompt=login` and `max_age` for step-up, step-up bound to the session, session cookie `hbc_staff` (SameSite Lax, HTTP-only, secure outside local development) with an HMAC-signed value holding a random token whose hash is stored; session length and idle limit as set in the NFR requirements; sign-out; `requireRole` and `authorize` (role check plus log entry).
  - `accesslog/`: append for every authorised or denied access, `STORE_UNAVAILABLE` treated as a refusal, the audit relay (every 10 seconds) and the daily retention job, both registered through the contracts `ScheduledJob` interface; rate limiting by client address with the store counter (including the cap of 100 refused-sign-in entries a day per address for unknown accounts).
  - `scripts/rules-access/first-account`: the first-account and recovery command on the builder's machine, as a named ops account through the set-up role.
- [x] **Step 18: Business logic layer (tests).** A test-only fake OpenID Connect provider (`tests/fixtures/synthetic/rules-access/fakeProvider`) issues signed tokens and bad ones: wrong signature, wrong issuer, expired, wrong nonce, missing `amr` second factor, stale `auth_time`, replayed code, a callback state mismatch. Each bad one is refused with the right code; step-up on one session does not step up another; role matrix over every route and operation (denied and allowed, each logged); log write failure refuses the action; relay catches up after a pause; retention deletes only the old rows and logs its run; rate limit and the 100-a-day cap; log scan: canary strings (tokens, subjects, names) never appear in logs or metrics (NFR7.8, NFR18.4).
- [x] **Step 19: API layer — sign-in routes and the role matrix (implement and test).** Internal REST route handlers (C2): sign-in start and callback, sign-out, health, accounts operations, `readAccessLog`; every state-changing route checks the Origin header against our own site on top of the same-site cookie (Contract Design D-CD8); a signed-out request is refused. Tests in process and through Playwright with the fake provider: a signed-out request refused, a sign-in with second factor allowed, an access logged, a cross-site POST refused (Bolt 12 demo).
- [x] **Step 20: Group 2 checks and summary.** As Step 12, recording the files of Bolt 12 and the first-account command's instructions. **Stop for the founder's review and commit.**

### Group 3 — changes, approval and promotion (Bolt 13). Final stop after Step 28.

- [x] **Step 21: Data model layer — change, promotion and anonymised-account shapes (implement and test).** Strict shapes for change sets (up to 2,000 edits on the web), `ChangeState` (proposed, approved, withdrawn, stale, refused), `CheckState` (live, shadow, off), `Promotion` reference (`prm_` ID, ops staff ID, step-up marker), the declaration shapes. `StaffAccount` gains an anonymised marker (time and acting staff ID) that makes it not reactivatable; the access-log `account-deactivated` entry gains the fixed `anonymised` marker (no free text). Migration `0004` adds the change, promotion and check-state tables and the account's anonymised column; it seeds no row. Tests: unknown fields refused; every state transition table checked, including illegal ones; an anonymised account shape cannot be active; migrations still apply from empty with the earlier ones.
- [x] **Step 22: Repository / data access layer — changes and promotions (implement and test).** Store operations for changes, the approval transaction (all edits applied as new revisions and one library version in one transaction, closed afterwards), and check state with promotion record. Database tests: all-or-nothing approval; a 90-second transaction limit; stale change when an item changed since proposal; closed change cannot be altered.
- [x] **Step 23: Business logic layer — propose, approve, withdraw, switch now (implement).** `changes/`: `proposeChange` (change set with source, owner, review date and why), `approveChange` with step-up and the self-approval reason (self-approval allowed with a logged typed reason), `withdrawChange`, "switch now" (check to shadow or off in one action, logged), stale detection, and the web limit of 2,000 edits with the builder-machine `large-approval` command above it.
- [x] **Step 24: Business logic layer — promotion, pause, the declaration sync, anonymising and the launch start-up check (implement).** `setCheckLive` takes the promotion record ID and the ops staff session with step-up; refuses without them; threshold change on a live check keeps it live with a warning (R-15); the pause command (shadow or off only, never live); the declaration sync as the builder's deployment step: adds shadow rows for new declared checks and retirements for removed ones as its own approval and library version (R-21); `listChecks`, `listChanges`, `listItems`, `listOverdue`.
  - `anonymiseAccount` (NFR8.3, security design section 10): ops role and step-up only; refuses an active or already-anonymised account; in one transaction replaces the display name and identity subject with the unique placeholder `former-` plus the staff ID, ends the account's sessions, sets the anonymised marker and writes the `account-deactivated` entry marked `anonymised`; the staff ID and every change record stay. `activateAccount` then refuses that account with `VALIDATION_FAILED`, and the last-ops rule still holds.
  - Launch start-up check: in the launch profile the app refuses to start when `STAFF_CLIENT_ADDRESS_HEADER` is not set, so the shared fallback rate-limit bucket can never apply on the live site (your answer to Bolt 12 choice 1). The skeleton, test and local profiles keep the current fallback.
- [x] **Step 25: Business logic layer (tests).** Per operation: happy path, each refusal, and both sides of each limit (2,000 edits, 90 s). Self-approval without a reason refused, with one logged; step-up required and satisfied; a stale change refused and shown; withdraw; switch now; `setCheckLive` without a promotion record, with a wrong prefix, with a support role, with an expired step-up; pause cannot make a check live; threshold change keeps live and warns; sync adds shadow rows only and runs twice with no change; overdue list; property test that approving the same change set against the same state gives the same snapshot bytes. Anonymise: a deactivated account is anonymised and shows the placeholder, the unchanged staff ID and a log entry, and reactivation is refused (NFR8.3 acceptance); refused for an active account, a second time, a support or domain-admin role and without step-up; its sessions end. Launch start-up: refused without the header in the launch profile, allowed with it, and the other profiles unchanged. Scenario: a price fix is approved and the next pin returns it while an earlier label is unchanged (Bolt 13 demo).
- [x] **Step 26: API layer — remaining facade operations and routes (implement and test).** `proposeChange`, `approveChange`, `withdrawChange`, `setCheckLive`, the list operations, catalogue, labelling settings, reference-item and overdue routes, "switch now" route (answers 200 with the new library version; CN-14); the `anonymiseAccount` facade operation and its C2 route `POST /accounts/anonymise` (account ID in the body, Origin check, ops only, step-up), with change note CN-16 in `contract-summary.md` covering the new operation and route, the anonymised log marker and the launch-profile header rule, and the OpenAPI document regenerated; the contracts shape suite now returns no `NOT_IMPLEMENTED` for U9; test-set-quality's stand-in call sites compile against the new shapes. Tests: shape suite, role matrix, Origin check, in-process journey: propose, approve, pin, with the fake provider.
- [x] **Step 27: Environment, documentation and traceability.** TSDoc on every exported type and function naming the rule IDs it enforces; `units/rules-access/README.md` (structure, the five roles, the builder's commands, the fake provider, the throwaway database, and that no real data may ever be used); `.env.example` gains the provider and secret placeholders; the access-log and release notes for the hosting decision; change notes CN-13 and CN-14 checked in `contract-summary.md`.
- [x] **Step 28: Group 3 checks and summary.** As Step 12, recording the files of Bolt 13, then write `source-manifest.json` and `traceability.json` for the whole unit. **Final stop.**

## Design changes shown at the stage approvals (Q4 A)

These resolutions change approved design text. They are built as stated above and listed again at the matching stage's approval so the founder sees them:
- Functional Design: R-21 (declaration sync is its own approval and version), R-15 (threshold change on a live check keeps it live with a warning); the contract and design changes listed in `infrastructure-design/cicd-pipeline.md` section 7.
- NFR Requirements and NFR Design: the fallback relaxation, step-up, pause command, fifth role, refused-sign-in cap and health route listed in `infrastructure-design/cicd-pipeline.md` sections 7 and 8.

## Out of scope for this unit

- The real store product, secret store, worker host, logging and alerting services and identity provider (chosen with hosting, OQ2); the real OpenID Connect flow is built and tested against a fake provider, and the real provider is configuration (Q3 A).
- The real launch reference data: you prepare the files from public sources and load them through the same import (Q5 A).
- Deployment, image signing and the release workflow (CI Pipeline and Deployment stages); the restore drill (needs the real store).
- The internal screens (internal-ui, U11) and the promotion verification (test-set-quality, U10).
