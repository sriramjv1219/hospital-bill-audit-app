# Code Summary: test-set-quality (U10)

Code Generation, Group 1 (Bolt 24, Steps 1 to 26 of the approved plan) and Group 2 (Bolt 25,
Steps 27 to 40). Method: test-after, as the plan's Testing Contract says: each layer was
implemented, then its tests were written and run. Group 3 is not built; its operations answer
`NOT_IMPLEMENTED`.

## What was built (Group 1)

- **Contracts.** New ID kinds (`UploadId`, `ContributorConsentId`, `ExportId`), the derived test-set
  `LineId`, the access-log lists moved to `vocabulary/accessLog.ts`, the test-set lists and
  `SYNTHETIC_NOTICE` in `vocabulary/testSet.ts`, seven error codes with their texts, the typed C14
  schemas and interface, the `test-set.*` log events and labels. bill-analysis gains the additive
  `parseLabelledBill` export (Q7).
- **Model and stores.** Entities, the bill state machine, coverage, residency, label line IDs,
  differences and settlements. The store port with an in-memory store and a PostgreSQL store (one
  client per role, `migrations/test-set/`), both passing one shared suite.
- **File area.** Key forms, the 95% quota check, an in-memory store with old versions, and S3 clients
  per credential. The local S3-compatible server is RustFS 1.0.7 (Apache-2.0), pinned by digest;
  its self-check passed all 12 checks, so fallback B was not needed (`infra/test-set/s3-policies/`).
- **Renderer.** `renderer/` (pdf.js 6.5.438, `@napi-rs/canvas` 1.1.1), a deterministic bundle, a
  digest-pinned image, the systemd launcher, the pool and the child and socket transports.
- **Business logic.** Registration and consents, the residency decision, the coverage report,
  chunked uploads with the content checks and page serving, the identifier check, blind labels,
  differences and reconciliation, and the health check.
- **Routes.** 13 C2 paths under `app/internal/api/` re-export `TEST_SET_ROUTES`, built with
  rules-access's `internalBoundary`, which gained a binary body and file replies (CN-50). The
  container wires the unit over in-memory stores, the child-process renderer, bill-analysis's
  strict LabelledBill check and rules-access's `authorize`.
- **CI.** The `database` job watches the test-set paths and starts the S3 server; a new
  `renderer-checks` job builds, scans and tests the renderer. New package scripts; `.gitignore`
  and `.prettierignore` cover the generated files.

## Decisions and deviations

1. **A labeller's second submission replaces their own label** until the other label exists, as
   functional design BR4.2 and BR4.5 say and as the store's `putLabel` does. Plan Step 19 says it is
   refused `SAME_PERSON`; that contradicts BR4.5, so the design rule was followed. `SAME_PERSON`
   is answered by the identifier check only. **For the founder to confirm.**
2. **Redacted pages can be viewed while a bill awaits the identifier check**, because the checker
   needs to see them (W4). BR2.4 lists page viewing among the operations that answer `NOT_FOUND`
   outside the set. **For the founder to confirm.**
3. **Step-up.** Until CN-TQ5 (Step 41) the container answers `STEP_UP_REQUIRED` to every call that
   asks for step-up, after the role check and its access-log entry (security-design section 2).
4. **E2E on the production build** registers a synthetic bill only. `next start` runs with
   `NODE_ENV=production`, where the test set-up decision is refused (NFR7.12), so the consented
   bill, page upload and labelling paths are covered by the in-process route tests instead.
5. **No route for `registerSyntheticSet`, `readLabels` or `readLabellingData`**: Step 22 lists none,
   so they are facade operations only for now.
6. **A fault inside a store transaction** (for example a throwing validator) is answered
   `STORE_UNAVAILABLE` by the store, as its design says; a fault outside one is `INTERNAL`.
7. **The identifier check needs at least one redacted page** (`VALIDATION_FAILED` otherwise), so a
   bill never enters the set with no pages.
8. **Test-only edits in built units:** the rules-access lint case for `setCheckLive` from
   test-set-quality now expects the refusal (Step 1 narrowed the allowance to `promotion/`); the
   rules-access route coverage test includes `TEST_SET_ROUTES` and `/test-set/health`; the
   contracts count tests (ID kinds, error codes, access-log lists) follow Step 3.
9. **Naming.** The migration owner's variable constant is `TEST_SET_MIGRATION_URL_ENV`, so the
   feedback-insights credential check, which matches `MIGRATION_URL_ENV`, still holds.
10. **The usage-reporting pattern list** is the unit's own: feedback-insights has none to copy.

## Change notes applied in code

CN-39 (typed C14), CN-40 (C2 routes, Bolt 24 part), CN-42 (access-log lists), CN-47, CN-48 (log
events), CN-50 (boundary binary body and file replies), CN-51 (LabelledBill validator) and CN-52
(runner lists). They are recorded in `inception/contract-design/contract-summary.md` at Step 58.
Until then `tests/unit/contracts/openapi/openapi.test.ts` fails its C2 check, because it compares
the generated paths with the C2 list in the contract summary (see the founder items below).

## OpenAPI

`openapi/internal-api.json` is regenerated: 12 new paths (`/test-bills/coverage`,
`/test-bills/{testBillId}`, `.../uploads`, `.../uploads/{uploadId}/chunks/{n}` with an
`application/octet-stream` body, `.../uploads/{uploadId}/complete`, `.../pages/{page}`,
`.../identifier-check`, `.../differences`, `/residency-decision` GET and POST,
`/test-set/health`), and request bodies and error codes for `/test-bills` POST, `.../labels` and
`.../reconciliation`. `scripts/openapi/build.ts` gained the binary request body.
`npm run openapi:check` passes.

## Digest and accuracy run

Step 3 changed `contracts/server/vocabulary/vocabulary.ts` (the re-export of the moved access-log
lists, Q6), so the check-logic digest is now
`12162b7223e788560bac2d0cc96e7aa56cbe76806a09089c389a8df6c78e5736` (it was
`b1607eddf439f40e39aea5c05d702c0de2684ffa63fb7c5587ae2e168db7bf33`). Before this change goes
live, a new approved accuracy run is needed (NFR16.1).

## Test-to-AC table (Group 1)

| AC      | Tests                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| AC9.1.1 | `register/register.test.ts`: S3 public-post refused; consented bill with a new and an existing consent; reference-code and consent refusals |
| AC9.1.2 | `labels/labels.test.ts`: S4 identifier check by the redactor; identifier found deletes the bill and pages; S22; `uploads/uploads.test.ts`: content checks |
| AC9.1.3 | `register/register.test.ts`: S1 synthetic set with fingerprints; one synthetic bill; all or nothing                                         |
| AC9.1.4 | `tests/db/test-set-quality/roles.test.ts`, `roleMatrix.test.ts`, `s3Policies.test.ts`: separate store, roles and bucket policies; ESLint boundaries |
| AC9.1.5 | `register/register.test.ts` S1 coverage against 300; `model/coverage.test.ts`                                                               |
| AC9.1.6 | `register/register.test.ts` S2; `uploads/uploads.test.ts` REAL_BILLS_NOT_ALLOWED; residency decision tests                                  |
| AC9.2.1 | `labels/labels.test.ts`: S5 blind labels, freeze, S6 unsettled difference, full reconciliation, ALREADY_RECONCILED, S23 shared line IDs     |
| AC9.2.2 | `labels/labels.test.ts`: the labelling answer holds pages, coverage and the caller's own label only                                         |

Route-level checks for all of these are in `routes/bolt24.test.ts` and
`tests/e2e/test-set-quality/bolt24.spec.ts`; the log scan is `logs/logScan.test.ts`.

## Verification (Step 26)

- Unit-scoped coverage (`npx jest tests/unit/test-set-quality --coverage --collectCoverageFrom='units/test-set-quality/**/*.ts' --coverageThreshold='{"global":{"lines":80}}'`): 18 suites, 292 passed; lines 81.55%, no file excluded. The PostgreSQL store and the migrator are covered by the database tests, not by this figure.
- `npx jest --coverage`: 208 suites, 3,292 passed, 1 skipped, 1 failed (the OpenAPI C2 check against the contract summary, above); lines 91.64% project-wide.
- Database and S3: `npx jest --config jest.db.config.ts tests/db/test-set-quality`: 7 suites, 62 passed; `npm run test:db`: 25 suites, 206 passed, 2 skipped.
- Renderer: `npx jest -c jest.renderer.config.ts tests/renderer`: 31 passed, 8 skipped (the process
  form needs Linux with systemd; the full 60-page timing runs only with `TEST_SET_PERF_FORM=full`).
  Bundle SHA-256 `0b7e31d25ca94c4f484c5a87341094a9947ff945ac4e53867039651a07c50733`.
- Playwright: `npx playwright test tests/e2e/test-set-quality`: 8 passed (phone and desktop).
- `npx tsc --noEmit`, `npx eslint .`, `npx prettier --check .`, `npm run openapi:check`,
  `npm run check:logic-digest` and the fixture check (`make-fixtures.ts --check`) pass.

## Founder review of Group 1 (2026-12-14)

- **OpenAPI C2 check.** The founder chose to record the Bolt 24 internal API paths in
  `inception/contract-design/contract-summary.md` now, instead of at Step 59, so the Group 1 commit
  passes every check. Change note CN-40 records the 10 new paths (Group 1 part). Step 59 still adds
  the paths of Bolts 25 and 26 and change notes CN-39 and CN-41 to CN-52. After the edit the full
  Jest run is green: 208 suites, 3,293 passed, 1 skipped.
- **Deviations accepted.** The founder accepted deviation 1 (a labeller who resubmits their own label
  replaces it, BR4.2 and BR4.5) and deviation 2 (pages are visible while the bill waits for the
  identifier check, W4), because the approved functional design says so.

## What was built (Group 2, Bolt 25)

- **Model.** Withdrawal, file-deletion-pending, hand-over-key and export-archive records; the
  withdrawal plan (which keys and rows go, backups expire 30 days later), the orphan and expiry
  decisions of the sweep, and the restore rules (`model/withdrawal.ts`, `model/sweep.ts`,
  `model/restore.ts`). Key parsing for the swept prefixes (`files/keys.ts`).
- **Migration 0003** (`migrations/test-set/0003_withdrawal_sink_exports.sql`): the withdrawal,
  pending-deletion, hand-over-key, archive and archive-bill tables, the render-claim columns, the
  role grants (the app role is insert-only on withdrawals and pending deletions), and a beta
  consent with no collector (deviation 11). The failing-migration fixture moved to
  `0004_fails_halfway.sql`, with a copy of 0003 beside it.
- **Stores.** Every Bolt 25 store operation in the port, the in-memory store and the PostgreSQL
  store, which pass one shared suite (`storeContractBolt25.ts`). Archives are locked `FOR UPDATE` in
  `exportId` order before the bill; the hand-over key is claimed with one
  `INSERT ... ON CONFLICT ... WHERE` (10-minute window); a render claim uses `FOR UPDATE SKIP LOCKED`.
  The file-area port gained `listObjects(prefix)` (in-memory and S3).
- **Withdrawal** (`withdrawal/`): by bill (staff, or the contributor's reference code, which must
  be the bill's consent's) and by reference code (every bill of the consent, the consent marked
  withdrawn; ops with step-up). Content is deleted at once; the fixed attributes stay; open uploads
  and archives naming the bill are closed; keys are queued and deleted in the same request.
- **Beta hand-over sink** (`sink/betaSink.ts`): test-set-quality is the default C6
  `BetaHandoverSink`. With beta off it refuses `BETA_OFF`. It checks the decision, signature, size,
  quota and (PDF) page count, then stores the original under `quarantine/`, a beta consent with a
  10-character reference code, and a bill awaiting redaction; a retry within 10 minutes answers the
  earlier IDs. **Quarantine** (`sink/quarantine.ts`): the list and page view for ops only (one
  access-log entry per page; a PDF page is drawn on demand and kept) and saving the redaction.
- **Jobs.** `test-set-quarantine-sweep` (hourly: originals at 7 days, abandoned uploads, expired
  archives, orphans after 1 hour, old rows, gauge and alert), `test-set-withdrawal-retry` (hourly:
  batches of 500, at most 20,000 a run, completion, alert after 24 hours) and `test-set-render`
  (every 60 s: 10-minute claim, 3 attempts). The container registers the three jobs.
  `contracts/server/jobs/jobDriver.ts` is the non-awaiting driver (CN-49); no process starts it
  yet. With the store closed every job does nothing.
- **Restore** (`restore/restore.ts`, `scripts/test-set-quality/restore.ts`,
  `npm run test-set-quality:restore`): steps 2 to 6 of the checklist; refuses to run unless
  `TEST_SET_STORE_CLOSED=1`; prints counts only. Synthetic stores only (README).
- **Routes.** Five C2 paths re-export `TEST_SET_ROUTES`: `test-bills/{testBillId}/withdrawal`
  (POST 202), `withdrawals` (POST, step-up), `quarantine` (GET), `quarantine/{testBillId}/pages/{page}`
  (GET, file reply) and `quarantine/{testBillId}/redaction` (POST). `openapi/internal-api.json` is
  regenerated and the four new paths are in the C2 block of the contract summary, with CN-40
  extended (founder decision 1).
- **Contracts (additive).** Log events, alert events, steps and count fields for withdrawal, the
  sink, the jobs and the gauges; C14 `WithdrawByReferenceCodeInput`, `CompleteRedactionInput`,
  `WithdrawalAnswer`, `QuarantinedBill` and four operations; `WithdrawInput.referenceCode`; C6
  `acceptBetaOriginal` answers `{ testBillId, referenceCode }`.
- **Coverage margin (founder decision 3).** Mocked-`pg` unit tests for the PostgreSQL store and the
  migrator (`store/pgStore.mock.test.ts`, `store/migrate.mock.test.ts`), as feedback-insights did.
- **Orphan sweep (founder decision 4).** A page object left behind when a fault outside the
  transaction hits `completeUpload` has no row, so the sweep removes it once it is an hour old
  (`jobs/jobs.test.ts`, `tests/db/test-set-quality/sweep.test.ts`).

## Decisions and deviations (Group 2)

11. **A beta consent has no collector.** No staff member collects it (the contributor hands the
    bill over in the app), so `ts_consent.collected_by` is nullable with a check that it is null
    exactly for beta consents, and `ConsentRecord.collectedBy` is optional. entities.md lists it as
    required. **For the founder to confirm.**
12. **A beta bill is stored with placeholder coverage** (labels `unknown`; format and quality from
    the file), because the sink is told nothing else; the redaction POST carries the real coverage.
    **For the founder to confirm.**
13. **Field names.** The plan's `withdrawnAt` / `backupExpiresAt` are used (entities.md says
    `requestedAt` / `backupsExpireBy`); the consent's reference code is not stored on the withdrawal.
14. **Withdrawal completion is the job's.** The web app is insert-only on withdrawals and pending
    deletions, so it never marks a withdrawal complete or removes a pending row: the next hourly
    retry does. The answer is `{ withdrawalId, testBillId, backupExpiresAt }`, with no completion.
15. **Access-log entries of a by-code withdrawal:** one with no target before the code is looked up,
    then one per bill (order not fixed), all before any change. The code is in none of them.
16. **The beta reference code** is drawn from `newOpaqueName` filtered to 10 letters and digits, so
    no contracts change was needed. The original is put from the in-memory bytes (same SHA-256)
    rather than copied server-side from the temporary object, which is deleted in a `finally`.
17. **Not built here:** marking past accuracy runs and promotion records for a withdrawn bill
    (BR7.2, AC9.3.2, AC9.3.3) belongs to Group 3, and the render-failing alert is not in Step 34.
18. **E2E on the production build** (Step 38): beta is off in every profile and the test set-up
    decision is refused in production, so no beta hand-over is possible there, and a by-code
    withdrawal answers `STEP_UP_REQUIRED` until CN-TQ5. The spec checks the quarantine list (ops
    only, not prerendered), a quarantine page answer's `no-store`, a withdrawal of a synthetic bill
    answering `backupExpiresAt`, and the by-code step-up refusal. The beta walk-through, the page's
    `Content-Security-Policy: sandbox` and the redaction are covered in-process in
    `routes/bolt25.test.ts`, which hands the original over through a second facade, with beta on,
    over the container's own store and file area.
19. **Test-only edits in built units:** the contracts stand-in tests (`container.test.ts`,
    `caseProcessing.test.ts`) list the three new jobs, and `documentIntake.test.ts` expects the new
    sink answer.
20. **Observation (Group 1 code, unchanged):** `labels/` lists page keys with the web file
    credential when an identifier is found, and the web S3 policy has no `ListBucket`. On the S3
    store that listing would be refused; for the founder to decide at Group 3 or hosting.

## Digest (Group 2)

No file in the check-logic digest changed. `npm run check:logic-digest` still prints
`12162b7223e788560bac2d0cc96e7aa56cbe76806a09089c389a8df6c78e5736`.

## Test-to-AC table (Group 2)

| AC      | Tests                                                                                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC9.3.1 | `withdrawal/withdrawal.test.ts`: content (pages, labels, reconciliation) deleted, fixed attributes kept, uploads and archives closed; `tests/db/test-set-quality/withdrawal.test.ts`, `sweep.test.ts`; `jobs/jobs.test.ts` retry |
| AC9.3.2 | Partly: the withdrawn bill leaves the set (`withdrawal/withdrawal.test.ts`, `routes/bolt25.test.ts` state `withdrawn`); run selection is Group 3                |
| AC9.3.3 | Group 3 (promotion records); the fixed attributes a record needs are kept (`withdrawal/withdrawal.test.ts`)                                                   |
| AC9.3.4 | `withdrawal/withdrawal.test.ts`: the access-log entry (who, `write`, `withdrawal`, the bill) is written first and nothing changes when it cannot be; `routes/bolt25.test.ts` |
| AC9.5.2 | `sink/betaSink.test.ts` S14, the quarantine view and the redaction; `tests/db/test-set-quality/sink.test.ts`, `quota.test.ts`; `routes/bolt25.test.ts` walk-through |
| AC9.5.3 | `sink/betaSink.test.ts` S15 `BETA_OFF`, nothing stored; the container's beta setting is off in every profile (`tests/unit/contracts/standins/documentIntake.test.ts`) |

Also: `jobs/jobs.test.ts` (sweep, orphans, retry gauge and alert, render job, store-closed),
`jobs/jobDriver.test.ts`, `restore/restore.test.ts`, `tests/db/test-set-quality/renderClaims.test.ts`
and `restore.test.ts`, the model tests, and the log scan `logs/logScanBolt25.test.ts`.

## Verification (Step 40)

- Unit-scoped coverage (the command above): 30 suites, 468 passed; lines 95.43%, no file excluded
  (81.55% after Group 1; the mocked-`pg` tests now count the PostgreSQL store and migrator).
- `npx jest`: 220 suites, 3,469 passed, 1 skipped, 0 failed. `npx jest --coverage`: the same, lines
  93% project-wide.
- Database and S3: `npx jest --config jest.db.config.ts tests/db/test-set-quality`: 13 suites, 104
  passed; `npm run test:db`: 31 suites, 248 passed, 2 skipped.
- Renderer: `npm run test:renderer`: 31 passed, 8 skipped (unchanged).
- Playwright: `CI=1 npx playwright test tests/e2e/test-set-quality` on a fresh production build:
  18 passed (phone and desktop; 10 of them Bolt 25).
- `npx eslint .`, `npm run typecheck`, `npx prettier --check .`, `npm run openapi:check`,
  `npm run check:logic-digest` and `npm run test-set-quality:fixtures -- --check` pass. No
  dependency was added.

## Founder review of Group 2 (2026-12-14)

- Before the review the whole-repo Jest was rerun (220 suites, 3,469 passed,
  1 skipped, 0 failed), type-check, ESLint, Prettier and the logic digest (unchanged,
  `12162b72…`) before the review.
- Deviations 11 (beta consents have no collector) and 12 (beta bills start with placeholder
  coverage until redaction) are accepted as recorded.
- Deviation 20 (the web file credential lists `labels/` without an S3 ListBucket permission) is to
  be fixed in Group 3: either the listing is removed or listing is granted for that folder only,
  with a test that checks the code's S3 calls against `infra/test-set/s3-policies`.
- Group 2 is committed as one Bolt 25 commit on `feat/bolt-24-26-test-set-quality`.
