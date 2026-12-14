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

## What was built (Group 3, Bolt 26)

- **Contracts and rules-access (Step 41).** C14 typed inputs and results for import, runs,
  promotion, dashboard and export; the Bolt 26 error codes; `CheckDeclaration.checkClass`;
  rules-access `promotionBasis`, `checkAccess`, `authorize` with `stepUp`, and `setCheckLive` with
  `expectedVersionInForce` compared inside the library lock (CN-TQ5, CN-TQ6). Migration
  `migrations/0005_test_set_access.sql` adds the access-log target types and the `download` action.
- **Migration 0004** (`migrations/test-set/0004_runs_promotions_exports.sql`): accuracy runs,
  promotion records (one pending per check), accuracy exports (insert-only, export role only), the
  archive part bit set and generation columns, and the owner's `SECURITY DEFINER` bill-lock
  function for the export role (deviation 32).
- **Model and stores.** `model/runs.ts` (runs, records, shortfalls, the newer-run rule, settlement
  of labels in submission order); every Bolt 26 store operation in the in-memory and PostgreSQL
  stores (`inMemoryBolt26.ts`, `pg/pgBolt26.ts`), passing one shared suite.
- **Import** (`import/importRun.ts`): ops only; version first, then the strict C5 schema, then the
  bills (registered, not withdrawn before the run's date), then `SERVICE_NOT_APPROVED`; once only.
  Runs list newest first with their real and since-withdrawn bills (AC9.3.2).
- **Promotion** (`promotion/promote.ts`, `promotion/settle.ts`): ops with step-up; basis 1, the
  gate with every shortfall in fixed order (`no-real-bills` first, RF2 A), the pending record, basis
  2, `setCheckLive` with a 30 s limit; `basis-changed` and `LIBRARY_CHANGED` handling; a time-out
  leaves the record pending, settled after 2 minutes on read and by the hourly
  `test-set-promotion-settle` job, which raises (d). Records keep their counts and mark their run's
  since-withdrawn bills (AC9.3.3).
- **Dashboard** (`dashboard/dashboard.ts`): no-run-yet, or the newest run's figures with previous
  value, trend and the 95% / 90% flags, runs marked for withdrawn bills, pending promotions, and the
  ratings from feedback-insights read beside the runs, "ratings unavailable" after 15 s or on any
  failure. Read afresh on every open.
- **Export** (`export/start.ts`, `builder.ts`, `claim.ts`, `parts.ts`): a start checks the
  residency decision, the selection (real, in-set, reconciled) and the exact tar size (2 GiB at
  most), one export per account; the `test-set-export-build` job (every 60 s) claims an archive,
  streams `manifest.json` and the runner's per-bill files into `exports/<id>/<generation>.tar`,
  takes over after 30 minutes without progress, fails after 3 claims (raising (j)), and commits
  ready only if every bill is still in the set under lock. Parts of 4 MiB: part 1 needs a fresh
  second factor and writes a download entry; later parts use `checkAccess`; a part is recorded only
  after a whole send (R-14); the web app deletes the file once every part is downloaded.
- **Deviation 20 fix (founder decision 1).** `labels/labels.ts` deletes an open upload's chunks by
  their keys 1..chunkCount instead of listing; `files/s3Policies.test.ts` checks every S3 call of the
  web, job, export and render code paths against `infra/test-set/s3-policies/*.json`.
- **Routes (Step 52).** Eight C2 paths re-export `TEST_SET_ROUTES`: `accuracy-runs`,
  `accuracy-runs/[runId]`, `promotions`, `promotions/[promotionId]`, `dashboard`, `exports`,
  `exports/[exportId]`, `exports/[exportId]/parts/[n]`. `openapi/internal-api.json` regenerated.
- **Founder decision 3.** With CN-TQ5 the residency decision POST and the by-code withdrawal reach
  the unit with a fresh second factor; the route tests (`routes/bolt24.test.ts`, `bolt25.test.ts`)
  now run both end to end (stale session 401, fresh session recorded or answered), and the E2E specs
  were updated (deviation 44).
- **Alerts (Steps 55, 56).** `monitoring/alerts/test-set-quality.yml` (JSON-compatible YAML) defines
  (a) to (l); `scripts/test-set-quality/check-alerts.ts` evaluates a synthetic stream and answers
  fire and clear times (also as a command); `tests/unit/test-set-quality/alerts/alerts.test.ts`.
- **Timing (Steps 57, 58).** `jest.test-set-quality-perf.config.ts`,
  `tests/perf/test-set-quality/testSetQuality.perf.test.ts` (short and full forms),
  `make-fixtures.ts --seed 2000`, `npm run test:perf:test-set-quality`, and the
  `test-set-quality-performance` job in `.github/workflows/checks.yml`. The container registers the
  five jobs.
- **Dependencies.** `tar-stream` 3.3.0 and `@types/tar-stream` 3.1.5, pinned exactly (MIT);
  `npm audit`: 0 high or critical; `npm audit signatures`: verified.

## Decisions and deviations (Group 3)

21. `tests/unit/contracts/model/errors.test.ts` counts 46 error codes (was 41): a test-only edit.
22. accuracy-runner's `NO_RULE_STORE` stub (`runner/testset/snapshot.ts`) gains refusing
    `promotionBasis` and `checkAccess`, forced by the C13 port change.
23. A second export while one is in progress is refused `ALREADY_IN_FORCE` (409); the plan names no
    code (NFR14.5).
24. `SERVICE_NOT_APPROVED` reads the run's own `serviceApproved` (BR7.4); no processor register
    exists yet.
25. An unknown field in `promotionBasis` input answers `VALIDATION_FAILED` (rules-access's strict
    operation wrapper).
26. `setCheckLive` answers `VALIDATION_FAILED` when `expectedVersionInForce` is not a library label.
27. `promotionBasis` answers `NOT_FOUND` when the check has no stored row, the run's label does not
    parse, or names a version never published.
28. Dashboard per-check figures come from the newest run by `ranAt` (BR9.1), not "the latest valid
    run" (Step 49 wording): validity would need a basis read on every open.
29. The import's file fingerprint is the SHA-256 of the parsed JSON value re-serialised; the route
    parses the body once and does not keep the raw bytes.
30. A basis 2 refusal marks the record failed with that code (`setCheckLive` was not called);
    `STORE_UNAVAILABLE`, `INTERNAL` and `SERVICE_UNAVAILABLE` from `setCheckLive` leave it pending
    (unknown outcome).
31. The rules-access route boundary passes a refusal's bounded `details` (`shortfalls`,
    `sizeBytes`, `testBillIds`) to the body: an extension recorded under CN-50.
32. The export role locks bills through the owner's `SECURITY DEFINER` function
    `ts_export_lock_bills`, because `FOR SHARE` otherwise needs UPDATE on the table.
33. The failing-migration fixture moved to `0005_fails_halfway.sql`, with a copy of 0004 beside it.
34. `@types/tar-stream` 3.1.5 is installed but redundant: tar-stream 3.3.0 ships its own types.
    **For the founder:** it can be removed.
35. `files/s3/s3ObjectStore.ts` (Group 1 file): `put` aborts the request when its source stream
    fails and answers `STORE_UNAVAILABLE`, instead of an unhandled error after about 60 s.
36. Export access-log entries use action `export`, target type `export`, target ID the bill
    (plan Step 50); BR11.3 says target type `test-bill`. **For the founder to confirm.**
37. The export start checks access with `checkAccess` first, so a refusal writes no entry; a role
    denial is still written through `authorize` (BR11.2).
38. In the two race cases where the build takes its locks first (between the archive lock and the
    bill check, between the check and the update), the build reaches `ready` and its AccuracyExport
    row stays (the table is insert-only); the withdrawal then closes the archive, which is never
    downloadable, and its file is gone after the next sweep. The plan says "no AccuracyExport row" in
    every case. **For the founder to confirm.**
39. The paused withdrawal of the race test is an admin bill update held uncommitted (2 s, 7 s, and
    past the export role's 10 s lock limit).
40. Part 1 writes a download entry on every request, including a repeat after an aborted send.
41. The route path parameter is `{runId}` as the plan names it (it carries an `arn_` ID); `promote`
    answers 201 for every record state (applied, pending, failed).
42. The test harness's `FakeAccess` was reshaped (`steppedUp`, `basisFor`, `live`, `entries`,
    `checkCalls`) for step-up and the basis reads.
43. Alert (e) is raised by the claim job on a takeover (`attempts` over 1); the definition also reads
    the host metric `test_set_export_archive` (state, age, time since progress), which no code
    writes yet. Likewise (c), (d), (f), (g) and (l) read host metrics named after monitoring-design;
    (b) and (k) read the sweep's own `test-set.gauges` line. Wiring the metrics is for hosting.
44. **E2E on the production build.** The skeleton library holds no launch load, so a promotion is
    refused `NOT_FOUND` before its gate; the `no-real-bills` shortfall list is checked in-process
    (`routes/bolt26.test.ts`). The residency decision is never recorded on the shared server (it
    would change the export check), so `bolt24.spec.ts` checks only the role and Origin refusals;
    the by-code withdrawal now answers 404 with a fresh sign-in. A stale step-up cannot be made
    there (the sign-in refuses an `auth_time` over 5 minutes), so STEP_UP_REQUIRED stays in-process.
45. `.prettierrc.json` gains an override that formats `monitoring/alerts/*.yml` with the JSON
    parser, so Prettier keeps the file JSON-compatible.
46. The timing seed is written by `make-fixtures.ts --seed 2000` to the git-ignored
    `perf-results/test-set-quality-seed.json`; each timing test registers it into its own database
    (made in-process when the file is absent). The large exports add 25,000,000-byte pages to
    reconciled bills directly (pages 21 to 60, 40 a bill, since a bill holds at most 60), so the
    build is timed rather than the upload. "10 times the pilot volume" is 5 staff in parallel loops
    for 120 s. The full form was not run locally; it runs nightly.

## Change notes applied in code (Group 3)

CN-39 and CN-41 to CN-52 are recorded in `inception/contract-design/contract-summary.md`, each
naming its step, all additive; CN-40 is completed with the Bolt 26 routes, which are in the C2
`paths:` block (Step 52). `tests/unit/contracts/openapi/openapi.test.ts` passes.

## Digest (Group 3)

No file in the check-logic digest changed. `npm run check:logic-digest` still prints
`12162b7223e788560bac2d0cc96e7aa56cbe76806a09089c389a8df6c78e5736`.

## Test-to-AC table (Group 3)

| AC / point | Tests |
| --- | --- |
| AC9.3.2 (runs and withdrawn bills) | `import/importRun.test.ts` S8 and the runs list; `dashboard/dashboard.test.ts` runs marked |
| AC9.3.3 (promotion records) | `promotion/promote.test.ts` S13; `routes/bolt26.test.ts` end to end |
| AC9.4.x import (BR7.1 to BR7.5) | `import/importRun.test.ts`; `tests/db/test-set-quality/runsMigration.test.ts` |
| US10.1 promotion (BR8.1 to BR8.12, RF2 A, CN-TQ6) | `promotion/promote.test.ts` S9 to S12; `tests/db/test-set-quality/promotion.test.ts`; `tests/unit/rules-access/facade/promotionBasisAndAccess.test.ts`; `routes/bolt26.test.ts` |
| US10.3 dashboard (BR9.1 to BR9.5) | `dashboard/dashboard.test.ts`; `routes/bolt26.test.ts`; `tests/e2e/test-set-quality/bolt26.spec.ts` |
| Export (BR11.3, CN-TQ2, R-12 to R-14, S20 to S23) | `export/export.test.ts`; `tests/db/test-set-quality/exportClaims.test.ts`, `exportRace.test.ts`, `parts.test.ts`; `routes/bolt26.test.ts` |
| CN-TQ5 step-up (founder decision 3) | `routes/bolt24.test.ts`, `bolt25.test.ts`, `bolt26.test.ts`; `tests/e2e/test-set-quality/*.spec.ts` |
| Deviation 20 (S3 policies) | `files/s3Policies.test.ts` |
| Alerts (a) to (l) | `alerts/alerts.test.ts` |
| NFR1.x, NFR2.2 timing | `tests/perf/test-set-quality/testSetQuality.perf.test.ts` |
| Log content (NFR8.4) | `logs/logScanBolt26.test.ts` |

## Verification (Step 59)

- Unit-scoped coverage (`npx jest tests/unit/test-set-quality --coverage --collectCoverageFrom='units/test-set-quality/**/*.ts'`):
  40 suites, 613 passed; lines 93.96%, no file excluded.
- `npx jest`: 231 suites, 3,630 passed, 1 skipped, 0 failed. `npx jest --coverage`: lines 92.82%
  project-wide.
- Database and S3 (`npm run test:db` with both containers up): 36 suites, 275 passed, 2 skipped.
- Renderer: `npm run test:renderer`: 31 passed, 8 skipped (unchanged).
- Playwright: `CI=1 npx playwright test tests/e2e/test-set-quality` on a fresh production build:
  30 passed (phone and desktop; 10 of them Bolt 26, 2 the new residency-decision check).
- Alerts: `alerts/alerts.test.ts` 20 passed; `npx tsx scripts/test-set-quality/check-alerts.ts
  --stream <synthetic stream>` answers the fire and clear times.
- Timing, short form (`npm run test-set-quality:fixtures -- --seed 2000`, then
  `TEST_SET_PERF_FORM=short npm run test:perf:test-set-quality`): 5 passed, no miss. p95: list
  page at 2,000 bills 6 ms; page open 3.4 ms; 4 MiB chunk 59 ms; 25,000,000-byte page completion
  263 ms; 200 MB export built in 1.8 s, part 28 ms; one-minute jobs ran every minute beside a
  10-minute hourly sweep with no missed-run alert. The full form was not run locally.
- `npx eslint .`, `npm run typecheck`, `npx prettier --check .`, `npm run openapi:check`,
  `npm run check:logic-digest` (unchanged) and `npm run test-set-quality:fixtures -- --check` pass.
- `git check-ignore` finds no new file ignored; `git ls-files --others --ignored --exclude-standard`
  prints nothing under the code folders.

## Sign-off corrections for the founder (Step 59)

- FD traceability AC9.4.6 should name PageLine, not LineLabel.
- The Q5 summary in `functional-design-questions.md` (line 127) is superseded by RF1 A.
- NFR scalability-design says 20 GB and 6 GB; the infrastructure specification says 19 GB and 6 GB,
  25 GB in total.
- The infrastructure assumption on the migration runner is replaced by Q5 A.

## Founder review of Group 3 (2026-12-14)

- Rechecked here before the review: whole-repo Jest 231 suites, 3,630 passed, 1 skipped, 0 failed; type-check, ESLint, Prettier and `openapi:check` pass; the logic digest is unchanged (12162b72…); all 59 plan steps are ticked and the plan diff is tick lines only; no source file is git-ignored; `npm audit` shows moderate findings only (non-blocking); the secret scan finds nothing outside git-ignored `.next/` build output.
- Deviation 38 is accepted: the AccuracyExport row stays when the build locks its bills before the withdrawal, because the table is insert-only; the archive is marked withdrawn, is never downloadable and its file is removed by the sweep.
- Deviation 36 is accepted: export access-log entries keep the target type `export` (plan Step 50). BR11.3, which says `test-bill`, is added to the design sign-off corrections.
- Deviation 34 is applied: `@types/tar-stream` is removed, because `tar-stream` ships its own types. Type-check and the export tests pass after the removal.
- Carried to Build and Test and the go-live checks: the host metrics behind alerts (c), (d), (e), (f), (g) and (l) need wiring when hosting is chosen (deviation 43); recording the residency decision is tested in-process only, not on the production build (deviation 44).
- Design sign-off corrections to record: AC9.4.6 names PageLine, not LineLabel; the Q5 summary at `functional-design-questions.md` line 127 is superseded by RF1 A; NFR scalability (20 GB and 6 GB) differs from the infrastructure specification (19 GB and 6 GB, 25 GB in total); the infrastructure migration-runner assumption is replaced by Q5 A; BR11.3 names `test-bill` where the code uses `export`.
- Group 3 is committed as one Bolt 26 commit.
