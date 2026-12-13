# Code Summary: test-set-quality (U10)

Code Generation, Group 1 (Bolt 24, Steps 1 to 26 of the approved plan). Method: test-after, as the
plan's Testing Contract says: each layer was implemented, then its tests were written and run.
Groups 2 and 3 are not built; their operations answer `NOT_IMPLEMENTED`.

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
