# Code Summary — contracts (U1), walking skeleton (Bolt 1)

All 17 plan steps are built in the working tree. The skeleton runs end to end. A family member starts a session, gives consent and the declarations, and uploads a synthetic bill in 4 MiB chunks. The stand-ins read the bill, release the original and delete it. The stub report then appears, labelled as a test report, and downloads as a PDF built on the device. Nothing was committed, pushed or branched (Q3). The files below are grouped by slice so the founder can commit them as three pull requests. The full list of changed paths is in `source-manifest.json` in this folder.

## Files by slice

### Slice 1a — repository and checks (Steps 1 to 4)

- Configuration (modified): `package.json`, `package-lock.json`, `next.config.ts`, `eslint.config.mjs`, `tsconfig.json`, `.gitignore`.
- Configuration (created): `.npmrc`, `.prettierrc.json`, `.prettierignore`, `jest.config.ts`, `playwright.config.ts`, `tests/mocks/empty.js`.
- Secret scan: `.githooks/pre-commit`, `.gitleaks.toml`, `scripts/install-git-hooks.mjs`.
- Check scripts: `scripts/check-exact-versions.mjs`, `scripts/check-accepted-findings.mjs`, `scripts/check-codeql-sarif.mjs` and their logic in `scripts/lib/{exact-versions,accepted-findings,codeql-sarif}.mjs`; `security/accepted-findings.json` (empty).
- Automatic checks: `.github/workflows/checks.yml` (checks job plus a separate CodeQL job).
- Tests: `tests/unit/contracts/runner-smoke.test.ts`, `tests/e2e/skeleton/runner-smoke.spec.ts`, `tests/unit/contracts/checks/{check-exact-versions,check-accepted-findings,check-codeql-sarif}.test.ts`, `tests/unit/contracts/checks/helpers.ts`.

### Slice 1b — contracts and stand-ins (Steps 5 to 10)

- Client-safe types: `contracts/types/{index,ids,errors,shapes}.ts`, `contracts/types/interfaces/{units,c6}.ts`.
- Server pieces (each starts with `import "server-only"`):
  - `contracts/server/schemas/{primitives,shapes,requests,operations,parse}.ts`
  - `contracts/server/errors/{registry,result}.ts`
  - `contracts/server/ids/{kinds,newId}.ts`
  - `contracts/server/money/{roundPaise,policy}.ts`
  - `contracts/server/versioning/readVersioned.ts`
  - `contracts/server/registry/{sessionKeyed,standIns,wiring}.ts`
  - `contracts/server/store/{keyedStore,tempFileStore}.ts`
  - `contracts/server/guard/lateWriteGuard.ts`
  - `contracts/server/retry/{policies,withRetry}.ts`
  - `contracts/server/jobs/scheduledJobs.ts`
  - `contracts/server/log/{logger,events,alerts}.ts`
  - `contracts/server/config/{runtimeConfig,processSingleton}.ts`
- Stand-ins: `contracts/standins/{sessionPrivacy,documentIntake,billAnalysis,recordedOutputAdapter,recordings,caseProcessing,findingsReport,feedbackInsights,stubSnapshot,operation,container}.ts`.
- Synthetic fixtures: `tests/fixtures/synthetic/skeleton-bill.pdf`, `skeleton-bill-fail.pdf`.
- Tests:
  - `tests/unit/contracts/model/` (8 files, including the type-level `types.typecheck.ts`)
  - `tests/unit/contracts/infra/` (7 files)
  - `tests/unit/contracts/standins/` (10 files, including the failure paths, cross-session lookups and the log scan)
  - `tests/unit/contracts/harness/` (the reusable shape suite plus its builders, log capture and operation tables)
- `.gitkeep` placeholders in the target-layout folders.

### Slice 1c — end to end (Steps 11 to 15)

- Text: `text/catalogue.ts`.
- Route layer: `contracts/server/routes/{boundary,cookie,chunkBody,origin,errorResponse}.ts`; `contracts/standins/familyApi.ts`, the one route table that both the route files and the OpenAPI generator read.
- 27 route files under `app/api/`, one `route.ts` per C1 path: `session`, `session/finish`, `session/keep-alive`, `session/status`, `consent`, `declaration`, `storage-consent`, `case`, `case/bill-stage`, `uploads`, `uploads/[fileId]`, `uploads/[fileId]/complete`, `uploads/[fileId]/password`, `uploads/[fileId]/type`, `checklist`, `processing`, `processing/retry`, `progress`, `lines`, `lines/[lineId]`, `first-look`, `report`, `findings/[findingId]/mark`, `findings/[findingId]/rating`, `letters/[letterType]`, `plan`, `insurance-interest`.
- OpenAPI: `scripts/generate-openapi.ts`, `scripts/openapi/{build,internalPaths}.ts`, `scripts/lib/server-only-{hook,resolve}.mjs`, `openapi/family-api.json`, `openapi/internal-api.json` (`openapi/.gitkeep` deleted).
- Screens:
  - `app/page.tsx` (replaced), `app/upload/page.tsx`, `app/progress/page.tsx`, `app/report/page.tsx`
  - `app/_skeleton/{api,forms,upload,progress,pdf}.ts`
  - `app/_skeleton/screens/{ErrorList,StartScreen,UploadScreen,ProgressScreen,ReportScreen}.tsx`
  - `app/layout.tsx` and `app/globals.css` modified (design tokens, system fonts)
- Tests:
  - `tests/unit/contracts/api/{boundary,cookieAndBody,catalogue,routes,uploads,coverage}.test.ts` with `helpers.ts` and `journey.ts`
  - `tests/unit/contracts/openapi/openapi.test.ts`
  - `tests/unit/contracts/screens/{logic,pdf}.test.ts`, `screens.test.tsx`
  - `tests/e2e/skeleton/{journey,accessibility}.spec.ts` with `helpers.ts`

### Across slices (Steps 16 and 17)

- `.env.example` (non-secret placeholders: `APP_BUILD_PROFILE`, `SITE_ORIGIN`, `SKELETON_TMP_DIR`).
- Client-import guard: `scripts/check-client-import-guard.mjs`, `scripts/lib/client-import-guard.mjs`, `tests/unit/contracts/checks/client-import-guard.test.ts`.
- `README.md`: how to run the skeleton, the checks and the tests; the Node version; the pre-commit hook and the Gitleaks install; and the rule that no real bill may ever be used.
- TSDoc added to exported types, interfaces and helpers in `contracts/`, naming the rules each one enforces.
- Change notes CN-1 to CN-6 entered under "Change Notes" in `inception/contract-design/contract-summary.md` (BR4.4). This file is a workflow record, not application source, so the source manifest does not list it.

## Key implementation decisions

- **One route table:** `contracts/standins/familyApi.ts` defines each route's handler and its documentation. The `app/api` files and the OpenAPI generator both read it, so the API and its OpenAPI description cannot drift apart.
- **One boundary wrapper for every route**, in this order:
  1. `Cache-Control: no-store`.
  2. The Origin check on state-changing methods.
  3. The session from the `hbc_session` cookie, then the gates.
  4. Strict input parsing.
  5. The unit call, with a thrown fault becoming `INTERNAL`.
  6. Mapping the result through the error registry to the catalogue text.

  A wrapper marker on every handler lets the coverage test prove that no route skips the wrapper.
- **Gates:** `/consent` needs only a session; `/declaration` needs consent; the upload, processing, progress, report and checklist routes need both. Only state-changing routes count as user activity, so `GET /api/progress` polling never keeps a session alive (D-CD2).
- **Routes outside the skeleton** check the session and the path parameters, never read the request body (so a password sent to one is never touched), and answer `500 INTERNAL` (BR10.6). This holds even where a stand-in operation exists (`GET /case`, `/lines`, `/first-look`), following the plan's list.
- **Removing a file:** `DELETE /uploads/{fileId}` uses `releaseOriginal`, because C8 has no separate remove operation.
- **Codes that never reach a browser:** `CANCELLED` answers `401 SESSION_INVALID`. A read or store code reaching a route means a unit broke its contract, so it answers `500 INTERNAL` and is logged as `route.unhandled-code`.
- **Request headers and the URL are read before any `try`** instead of using `unstable_rethrow`, which broke the OpenAPI script. So nothing Next.js throws to stop prerendering can be caught by the wrapper.
- **Screens** are thin client screens that read only from the `no-store` routes. Each one picks its error text from the catalogue by error code and ignores the server's message. The PDF writer is hand-written, text-only and loaded only on tap (Q2). Its chunk is 2,426 bytes, far under the 200 KB limit.
- **Further choices:**
  - JSON request bodies are capped at 64 KiB.
  - Unknown query parameters are refused.
  - The Geist fonts are replaced with system fonts, light theme only, as the design mapping specifies.
- **Playwright runs one test at a time** (`workers: 1`), because all sessions share one temporary folder and the tests check that it is empty after each journey.
- **Concurrent writes cannot leave an original behind.** These two fixes were made after the first build; the founder chose to fix both before completing the unit.
  - **Temp folder:** `contracts/server/store/tempFileStore.ts` creates each session's temporary folder only once, even when several first writes arrive together. A delete waits for any folder creation under way, so it cannot miss the folder.
  - **Removal and uploads:** in `contracts/standins/documentIntake.ts`, removing a file (`releaseOriginal`, also behind `DELETE /api/uploads/{fileId}`) waits for a chunk that is being written before deleting. After a removal has started, chunks are refused with `UPLOAD_OFFSET_MISMATCH` and leave no bytes on disk, and a removed file is never brought back or turned into a page.
  - **Why the removal waits instead of refusing:** the functional spec deletes the original "in every case", C8 gives `releaseOriginal` no error code, and the wait is at most the store's 5-second retry limit.
  - **Tests:** 12 new tests in `tests/unit/contracts/infra/tempFileStore.test.ts`, `tests/unit/contracts/standins/documentIntake.test.ts` and `tests/unit/contracts/api/uploads.test.ts`, one of them at route level. With each bug put back, the matching tests fail.

## Test coverage summary

| Check | Result |
|---|---|
| Jest (unit, integration, component) | Passed: 39 suites, 644 tests. Lines 97.82% (floor 80%), branches 93.18%, functions 95.98% |
| Playwright end to end | Passed: 14 of 14 (phone 7, desktop 7) |
| Accessibility (axe, WCAG 2.2 AA) | No violations on start (including its error messages), upload, progress, report and the "deleted" view |
| Type check, lint, format check | Passed |
| OpenAPI check | Passed |
| Client-import guard | Passed: the build fails on a client component importing `contracts/server`, and the fixture is removed afterwards |
| `next build` route table | All 27 `/api` routes are dynamic. The 5 page routes are static shells holding no session, file or report data |
| `npm ci` | Passed. npm warns that install scripts for @parcel/watcher, esbuild, fsevents and unrs-resolver are awaiting approval |
| `npm audit --audit-level=high` | Passed: 25 moderate findings, none high or critical |
| `npm audit signatures` | Passed: 695 verified signatures, 118 attestations |
| Exact versions, accepted findings | Passed (0 accepted findings) |
| Gitleaks | Not run: not installed on this machine |
| CodeQL | Not run: runs only in GitHub Actions |

Every rule BR1.1 to BR10.6 and every security requirement NFR5.1 to NFR21.1 of this unit, plus FR10.3, is mapped to a file in `traceability.json`.

## Deviations from the plan

1. **The unit's reason is never logged.** The plan said the reason goes "to the log only". The allow-list logger has no free-text field, so route logs carry only the code and a correlation ID, and the reason never leaves the server process. This is stricter than the plan and in line with NFR8.1.
2. **OpenAPI script command.** `server-only` is not a top-level package (Next.js handles it internally), so `tsx` could not load the server modules. The scripts now pass `--import ./scripts/lib/server-only-hook.mjs`. That hook supplies the empty module only under `--conditions=react-server`; anywhere else the guard still throws, and a test checks this.
3. **Semgrep in Step 16.** Step 16 names Semgrep for a local run, but the approved answer Q1a chose CodeQL. CodeQL runs only in GitHub Actions and was not run locally.
4. **Gitleaks** was not run locally because it is not installed. It runs in the automatic checks.

## Open issues and risks

1. **Next.js 16.4.3 advisories:** 7 moderate, fixed in 16.4.6. Two matter for this app: GHSA-vvgp-ww4w-46vf (Cache Components fallback shells) and GHSA-pc58-hwjq-p385 (self-hosted response handling). Under team practice they do not block, but an upgrade in a reviewed pull request is worth deciding on.
2. **Build notice:** `next build` sometimes stops on a notice about these advisories. A re-run goes through. If the automatic checks see the same notice, the first build there could fail.
3. **Commits are blocked until Gitleaks is installed.** The pre-commit hook blocks every commit while Gitleaks is missing, by design. The install is in `README.md`.
4. **Report time:** the report shows its preparation time in UTC. Showing it in IST is left to family-ui.
5. **One process only:** the stand-ins keep their data in memory in one Node.js process, as designed. Real stores are chosen with hosting (OQ2).
6. **Partial uploads stay until the session ends:** the read step releases only completed files. Files still being uploaded keep their partial chunks until the session ends, and if listing the pages fails, nothing is released early. The real document-intake unit should release every file after the read step.
7. **Leftover temporary folders after a restart:** the folder list is held in memory, so after a crash or restart any `hbc-*` folder under the temporary root is no longer tracked. No start-up clean-up exists, and the idle sweep is not scheduled in the skeleton. The risk is low now (synthetic bills only, nothing deployed), but the real document-intake unit needs a start-up sweep.
8. **Removing a file during completion:** this is handled by state checks, not a lock. One lock per file covering append, complete and release would be cleaner in the real document-intake unit.
