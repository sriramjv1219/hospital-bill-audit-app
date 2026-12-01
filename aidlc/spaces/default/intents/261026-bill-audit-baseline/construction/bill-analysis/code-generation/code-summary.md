# Code Summary — bill-analysis (U4), Group 1: reading (Bolts 2 and 3)

Group 1 of the approved plan (Steps 1 to 14) is built: one reader gateway, the isolated reader process, the session store with its key-usage index, the identifier vault and key retirement, `readPage` (W1), the reader probe, the C10 facade wired into the contracts container in place of the bill-analysis stand-in, the reader images and the `reader-checks` job. Nothing is committed, pushed or deployed. The founder reviews and commits this group before Group 2 starts (Q1 A).

## Local check results (2026-11-30, Node v24.19.0, macOS)

| Check (as `.github/workflows/checks.yml` runs it) | Result |
|---|---|
| `npm ci` | Passed |
| `npm audit --audit-level=high` | Passed: no high or critical. 24 moderate findings, all in development tooling (jest 30 and typescript-eslint via `glob` and `minimatch`); they are reported, not blocking |
| `npm audit signatures` | Passed: 714 packages with verified registry signatures, 123 with attestations |
| `npm run check:versions` | Passed: every runtime dependency is exact |
| `npm run check:findings` | Passed: 0 accepted findings |
| `npm run lint` | Passed. The new import boundaries were also checked on sample code: a process, socket or app import, or WebCrypto use, is refused outside the allowed files |
| `npm run format:check` | Passed |
| `npm run typecheck` | Passed |
| `npx jest --coverage` | Passed: 59 suites, 847 tests. Lines 95.57% overall (the floor is 80% and was not changed). `units/bill-analysis` 97.07%, `reader/src` 78.32% (`engines.ts` and `main.ts` run only inside the reader process, which the tests start as a child process) |
| `npm run openapi:check` | Passed |
| `npx playwright test` (phone and desktop) | Passed: 14 tests, including the fixture marked to fail, with the real `readPage` |
| `npm run check:client-import` | Passed |
| `node scripts/reader-lock.mjs` | Passed: 69 pinned files match |
| `npx jest -c jest.reader.config.ts tests/reader` | Skipped locally: Docker is not running on this machine. Runner smoke passed; 10 reader-image tests skipped with their message. In CI (`CI` set) a missing Docker fails them |
| Local reader trial, `npx tsx scripts/reader-trial.ts --local` | Ran for tesseract.js only, as a plain process (not isolated): 12 synthetic pages, 58.3% line accuracy, 64.2% value accuracy. The digital PDFs read at 100%; the misreads come from the photo and scan fixtures, which are drawn with the generator's own pixel font. PaddleOCR was not run (it needs Docker) |

## Files by Bolt

### Bolt 2: reader-neutral adapter, digital PDFs (US3.8)

Configuration and contracts (CN-7 to CN-10):
- Modified: `package.json`, `package-lock.json`, `tsconfig.json`, `jest.config.ts`, `eslint.config.mjs`, `.gitignore`, `.prettierignore`.
- Modified: `contracts/server/schemas/operations.ts` (CN-7), `contracts/standins/caseProcessing.ts` (passes `fileId` and `pageNumber`), `contracts/server/schemas/shapes.ts` (CN-8 `ExtractionResult`), `contracts/server/registry/sessionKeyed.ts` (CN-8 registry), `contracts/server/log/logger.ts` and `contracts/server/log/events.ts` (CN-9), `contracts/server/config/runtimeConfig.ts` (CN-10), `contracts/server/registry/standIns.ts` (six stand-ins remain), `contracts/standins/container.ts` (wires the real unit).
- Modified: `aidlc/spaces/default/intents/261026-bill-audit-baseline/inception/contract-design/contract-summary.md` (change notes CN-7 to CN-10).
- Deleted: `contracts/standins/billAnalysis.ts`, `tests/unit/contracts/standins/billAnalysis.test.ts`.
- Moved: `contracts/standins/recordedOutputAdapter.ts` to `units/bill-analysis/reading/recordedOutputAdapter.ts`, `contracts/standins/recordings.ts` to `units/bill-analysis/reading/recordings.ts`.
- Modified tests: `tests/unit/contracts/harness/operationTables.ts`, `tests/unit/contracts/model/registries.test.ts`, `tests/unit/contracts/standins/container.test.ts`.

Unit code (`units/bill-analysis/`): `index.ts`, `boundary.ts`, `interim/skeletonModel.ts`, `model/reading.ts`, `model/settings.ts`, `model/approvedReader.ts`, `parse/scripts.ts`, `parse/fingerprint.ts`, `reading/approved-readers.json`, `reading/approvedReaders.ts`, `reading/tiers.ts`, `reading/pageChecks.ts`, `reading/gateway.ts`, `reading/channel.ts`, `reading/pool.ts`, `reading/readPage.ts`, `reading/recordedOutputAdapter.ts`, `reading/recordings.ts`, `store/billAnalysisStore.ts`, `store/inMemoryStore.ts`, `vault/secretStore.ts`, `vault/keyRing.ts`, `vault/identifierVault.ts`, `vault/open.ts`, `jobs/keyRetirement.ts`, `jobs/keyRetirementMain.ts`, `telemetry/events.ts`, `telemetry/labels.ts`, `telemetry/alerts.json`, `telemetry/alertEvaluator.ts`, `net/tls.ts`, `checks/checkIds.ts`, `probe/readerProbe.ts`, and `.gitkeep` in `builder/`, `corrections/`, `views/`, `fixtures/`.

Reader program: `reader/package.json`, `reader/package-lock.json`, `reader/reader-image.lock.json`, `reader/Dockerfile`, `reader/src/main.ts`, `channel.ts`, `errors.ts`, `layout.ts`, `pdfText.ts`, `pageKind.ts`, `reader.ts`, `selfCheck.ts`, `tempDir.ts`, `engines.ts`, `engines.types.ts`.

Scripts and CI: `scripts/synthetic-bills/` (`generate.ts`, `bills.ts`, `layout.ts`, `render.ts`, `pdf.ts`, `png.ts`, `raster.ts`, `font.ts`, `canaries.ts`), `scripts/reader-lock.mjs`, `scripts/lib/reader-lock.mjs`, `scripts/check-trivy.mjs`, `scripts/lib/trivy-results.mjs`, `scripts/check-logic-digest.mjs`, `scripts/lib/logic-digest.mjs`. Modified: `scripts/lib/accepted-findings.mjs` (comment on the `trivy:` ID scheme) and `.github/workflows/checks.yml` (the `reader-checks` job, the nightly `schedule`, and `if: github.event_name != 'schedule'` on the three existing jobs).

Generated synthetic fixtures (all invented values), from `npx tsx scripts/synthetic-bills/generate.ts`:
- `tests/fixtures/synthetic/bill-analysis/pages/`: `final-bill-p1.pdf`, `final-bill-p2.pdf`, `final-bill-two-pages.pdf`, `discharge-summary.pdf`, `payment-receipt.pdf`, `package-estimate.pdf`, `final-bill-devanagari.pdf`, `instruction-like.pdf`, `canary-bill.pdf`.
- `tests/fixtures/synthetic/bill-analysis/recordings.json`, `manifest.json`, and `answer-keys/*.json` for every page.
- `units/bill-analysis/probe/pages/probe-pdf.pdf`, and `units/bill-analysis/probe/probe-recordings.json`.

Tests: `jest.reader.config.ts`, `tests/reader/docker.ts`, `tests/reader/runner-smoke.test.ts`, `tests/unit/bill-analysis/runner-smoke.test.ts`, `helpers.ts`, `deps.ts`, `model/*.test.ts` (3), `data/*.test.ts` (8, with `data/records.ts` and `data/fakes/fakeReader.mjs`), `reading/fixtures.test.ts`, `readerModules.test.ts`, `readerProcess.test.ts` (with `readerProcess.helpers.ts`), `readPage.test.ts`, `probe.test.ts`, `logScan.test.ts`, `pages.ts`, `facade/facade.test.ts`, `build/scripts.test.ts`, and `.gitkeep` in `builder/` and `checks/`.

### Bolt 3: photos, scans, discharge summary, reader trial (US3.10, US3.11, OQ8)

- Reader: `reader/trial/paddle/Dockerfile`, `reader/trial/paddle/reader.py` (trial only, Q2 A). The OCR path (`reader/src/ocr.ts`) and the skew-tolerant row grouping in `reader/src/layout.ts`.
- Scripts: `scripts/reader-trial.ts`, `scripts/lib/reader-run.ts`, `scripts/lib/reader-accuracy.ts`, `scripts/synthetic-bills/performance.ts`.
- Generated fixtures: `tests/fixtures/synthetic/bill-analysis/pages/photo-final-bill-p1.png`, `photo-pharmacy-bill.png`, `photo-discharge-summary.png`, `photo-low-quality.png`, `scan-interim-bill.pdf`, and `units/bill-analysis/probe/pages/probe-photo.png`, with their recordings and answer keys.
- Tests: `tests/reader/image.ts`, `tests/reader/isolation.test.ts`, `tests/reader/performance.test.ts`, `tests/unit/bill-analysis/reading/photos.test.ts`, `tests/unit/bill-analysis/build/trial.test.ts`.

## Pinned values looked up at generation (2026-11-30)

- Base images: `node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df` (reader build stage only, never shipped); `gcr.io/distroless/nodejs24-debian13:nonroot@sha256:675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121` (final reader image); `python:3.12.14-slim-bookworm@sha256:392307d22300de8b5986851a12d9176dfc0fc073e65bf6523ebd7dcbeb23564e` (trial image, Docker Hub).
- Trivy action: `aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25` (v0.36.0, 2026-04-22, a GitHub-verified commit), running Trivy `v0.76.2`.
- PaddleOCR wheels (PyPI SHA-256): paddleocr 3.7.0, paddlex 3.7.2, paddlepaddle 3.3.1 (cp312, manylinux x86_64). Model archives downloaded once to hash them: PP-OCRv5_mobile_det, en_PP-OCRv5_mobile_rec, SLANet_plus.
- npm runtime versions, exact: tesseract.js 7.0.0, @tesseract.js-data/eng 1.0.0, pdfjs-dist 6.5.438, @napi-rs/canvas 1.1.1 (the last released at least two weeks before this run). fast-check ^4.10.2 for development (lockfile 4.10.2).
- The 69 engine and model files the reader verifies at start-up are listed with their SHA-256 in `reader/reader-image.lock.json`.

## Flagged, skipped or not looked up

- Docker is not running on this machine, so the reader image was not built, Trivy did not scan it, and `tests/reader` isolation and performance tests did not run. `reader/Dockerfile` and `reader/trial/paddle/Dockerfile` are therefore untested.
- `publishedDigest` in the reader lock is `null`: publishing waits for the CI Pipeline stage (Q3 A).
- The trial image's transitive Python dependencies are not hash-pinned. Only the three top-level wheels and the model archives are checked. This is recorded in the lock file.
- Native `@napi-rs/canvas` binaries differ by platform, so they are pinned by version and lockfile integrity, not in the reader's start-up checksum list.
- The probe page recordings are the generator's expected readings. They match the recorded-output adapter, so for a self-hosted reader they must be re-recorded from that reader in the reader test environment before the probe runs against it (security-design.md, Assumptions).
- pdf.js 6 no longer offers the `isEvalSupported` option, so it is not set.
- `npm run job:key-retirement` refuses to run (exit 2) by design until a shared store and a secret store that can delete keys are chosen with hosting. The job logic is built and tested.

## Deviations from the plan, with reasons

1. **Interim bill model and checks (Step 9).** The plan says operations of later groups return `NOT_IMPLEMENTED`. But case-processing's skeleton job calls `buildBillModel` and `runChecks`, and Step 10 requires the skeleton journey to keep passing. So `buildBillModel`, `runChecks`, `viewCase` and `viewLines` run a stub in `units/bill-analysis/interim/skeletonModel.ts`, marked TODO, which Groups 2 and 3 replace. It lists lines as read and marks every check "could not run" with the note `not-built`. `applyCaseConfirmation`, `applyLineCorrection`, `runChecksOnLabelled` and `consentedExtract` return `NOT_IMPLEMENTED` after checking their input. Contracts CN-5 names `NOT_IMPLEMENTED` as a stand-in code, so this use by the real unit is temporary.
2. **Fixture rendering (Step 2).** Pages are drawn with the generator's own 5 by 7 pixel font, encoded with uncompressed PNG and PDF, and do not use `@napi-rs/canvas`. Font rasterisers and compressors differ between machines, and the committed fixtures must be byte-identical on every run, including the CI runner. `@napi-rs/canvas` is still used inside the reader, behind pdf.js, to render scanned pages for OCR. The pixel font lowers OCR accuracy on the photo fixtures, as the trial figures show.
3. **CN-8 lands in parts.** In Group 1, `ExtractionResult` (state `unreadable`, plus legibility, page-of-page, reader name and version) and the three new registry children of Case are built. `ConsistencyIssue`, `CaseView`, `LineView`, `LinesView`, `BillDocumentId` and `CheckOutcome` are additions for Groups 2 and 3. The change note says which part lands in which Bolt.
4. **CN-9 events.** Besides the plan's ten names, the closed list gains `reader.probe.left-out` (the input to the fifth alert), the pool events `reader.pool.process-replaced` and `reader.pool.unhealthy`, and four key-ring and key-retirement events. The "reader slow" alert is two rules, one for PDF and one for OCR pages, so `alerts.json` holds six rules.
5. **CN-10 composite adapter name.** The gateway over the pool is named `pdfjs-text+tesseract-js`. `isAdapterAllowed` now checks each `+`-separated part, and the logger's label pattern allows `+`.
6. **Stricter production-real gate.** An accuracy record for the exact version, dated after the residency decision, is required for paid readers too, not only self-hosted ones. The residency decision date is the field `residencyDecidedOn` in `approved-readers.json`, `null` until the founder decides.
7. **Unit test instructions not edited.** Step 2 says to record the runner commands in `unit-test-instructions.md`. The approved file already lists them exactly, so it was left unchanged (editing it would reopen the approval).
8. **Container keys.** The container generates a throwaway identifier key at start (`throwawayKeys()`), because the skeleton, the code tests and the reader-test profile handle synthetic bills only. The key ring is started synchronously so start-up can still refuse at once. `IDENTIFIER_KEYS` (`EnvSecretStore`) is available for local use, and the real secret store is chosen with hosting.
9. **Readings of restricted fields.** The six restricted values (seven field names: `patientName`, `uhid`, `ipNumber`, `phone`, `address`, `policyNumber`, `patientAge`) are sealed in `readPage`. Gender stays as printed (security-design.md section 3).

## Fixes after the first CI run (pull request 2, 2026-11-30)

- CodeQL (high, `js/file-system-race`): `tests/unit/bill-analysis/data/fakes/fakeReader.mjs` checked for its crash-once marker and then wrote it; it now creates the marker atomically (`wx`), so there is no check-then-write.
- Trivy: the reader image had 66 high and critical findings, all in parts of `node:24.19.0-bookworm-slim` the reader never uses (Debian system tools such as perl, PAM, apt and util-linux, and the npm bundled in the Node image). The founder chose to move the final image to Google's free distroless Node 24 image (Debian 13, `nonroot`), pinned by digest; the build stage keeps the Node image and is not shipped. The image has no shell, so `tests/reader/isolation.test.ts` now uses the image's own Node instead of `sh`, and a new test checks Node 24, the nonroot user (uid 65532) and the absence of a shell. This changes the reader base image named in Infrastructure Design; it is to be shown at that stage's approval with the other design changes.
- Trivy, second run: the Debian 13 distroless image still had two high findings, CVE-2026-107494 and CVE-2026-124709 in `libssl3t64`. Both are OpenSSL 3.5 QUIC denial-of-service bugs that Debian has postponed fixing in Debian 13; Debian 12's OpenSSL 3.0 is not affected. The founder chose the Debian 12 distroless image (`nodejs24-debian12:nonroot`) over accepting them.
- Trivy, third run: the distroless Debian 12 image had seven OpenSSL 3.0 findings in `libssl3` (one critical, CVE-2026-31789) that Debian has already fixed; Google's distroless Debian 12 build lags behind Debian's security updates. The founder chose to return to the current Debian 13 image and accept its two unfixed QUIC findings (CVE-2026-107494, CVE-2026-124709 in `libssl3t64`) in `security/accepted-findings.json`, each with a written reason, accepted 2026-11-30 and expiring 2027-02-28 (90 days).

# Group 2: the bill model (Bolts 4 to 6)

Group 2 of the approved plan (Steps 15 to 21) is built: the bill-model shapes and value parsers, the fixture rule snapshot, bill-model storage, `buildBillModel` (W2), case confirmation (W3), line corrections (W4), and the views and consented extract (W7). As the plan says, these are wired into the C10 facade at Step 26 (Group 3); until then the facade still runs the interim stand-in (`units/bill-analysis/interim/skeletonModel.ts`), so the skeleton journey is unchanged, and the new modules are tested directly. Nothing is committed, pushed or deployed. The founder reviews and commits this group before Group 3 starts (Q1 A).

## Local check results (2026-12-01, Node v24.19.0, macOS)

| Check (as `.github/workflows/checks.yml` runs it) | Result |
|---|---|
| `npm ci` | Passed. No dependency was added or changed; `package.json` and `package-lock.json` are untouched |
| `npm audit --audit-level=high` | Passed (exit 0): no high or critical. The same 24 moderate findings as Group 1, all in development tooling; reported, not blocking |
| `npm audit signatures` | Passed: 714 packages with verified registry signatures, 123 with attestations |
| `npm run check:versions` | Passed: every runtime dependency is exact |
| `npm run check:findings` | Passed: 2 accepted findings, both current (the Trivy findings from Group 1) |
| `npm run lint` | Passed, no warnings |
| `npm run format:check` | Passed |
| `npm run typecheck` | Passed |
| `npm run openapi:check` | Passed, after regenerating `openapi/family-api.json` for the CN-8 view fields |
| `npm run check:client-import` | Passed |
| `npx jest --coverage`, run three times | Passed all three: 69 suites, 1,087 tests each run, no intermittent failure. Lines 96.74% overall (floor 80%, unchanged); `units/bill-analysis` 98.54% (7,964 of 8,082 lines) |
| NFR1.2 timing (Jest, `builder/buildBillModel.test.ts`) | A 60-page, 2,000-line synthetic bill built in 247 to 282 ms on this machine (limit 10 s); to be recorded again on the CI runner |
| `npx playwright test` (phone and desktop) | Passed: 14 tests, the skeleton journey unchanged |
| `npx jest -c jest.reader.config.ts tests/reader` | Not run: Group 2 changes nothing in the reader, `units/bill-analysis/reading/` or `tests/reader/`. Note that `units/bill-analysis/checks/document/doc03.ts` is under `checks/**`, so the `reader-checks` job will run in CI |
| CodeQL | Not run locally. Regular expressions that read bill text were written or rewritten so none can backtrack polynomially (trailing marks are stripped with string operations, date-time splitting is done by hand), and every value parser refuses text longer than 64 characters |

## Files by Bolt

Several files serve more than one Bolt; each is listed under the Bolt that first needs it.

### Bolt 4: unread lines listed and excluded; lines mapped to a catalogue entry and one of 21 categories (US3.6, US3.12)

Contracts (change notes CN-8 and the new CN-11):
- Modified: `contracts/types/ids.ts`, `contracts/server/ids/kinds.ts`, `contracts/server/schemas/primitives.ts` (ID kind `BillDocumentId`, prefix `bdc_`); `contracts/server/money/policy.ts` (`BillTotals.roundOff` signed, CN-11); `contracts/server/schemas/shapes.ts` and `contracts/types/shapes.ts` (optional fields on `LineView`, `CaseView` and `ConsistencyIssue`; the `AgeBand` shape); `openapi/family-api.json` (regenerated).
- Modified: `aidlc/spaces/default/intents/261026-bill-audit-baseline/inception/contract-design/contract-summary.md` (change note CN-11, which also records which CN-8 parts landed here).
- Modified tests: `tests/unit/contracts/model/primitives.test.ts` (19 ID kinds), `tests/unit/contracts/model/money.test.ts` (17 money fields, five signed).

Unit code (`units/bill-analysis/`): `model/billModel.ts`, `model/snapshotContent.ts`, `parse/amounts.ts`, `parse/dates.ts`, `parse/quantities.ts`, `parse/normalise.ts`, `parse/values.ts`, `fixtures/snapshot.ts`, `store/billModelRepository.ts`, `builder/pages.ts`, `builder/documents.ts`, `builder/lines.ts`, `builder/matching.ts`, `builder/lineState.ts`, `builder/catalogueCache.ts`, `builder/supporting.ts`, `builder/primary.ts`, `builder/totals.ts`, `builder/buildBillModel.ts`. Deleted: the `.gitkeep` files in `builder/`, `corrections/`, `views/` and `fixtures/`.

Tests: `tests/unit/bill-analysis/model/valueParsers.test.ts`, `model/billModel.test.ts`, `data/billModelStore.test.ts`, `data/models.ts`, `builder/scenario.ts` (the synthetic-session helper), `builder/pagesAndLines.test.ts`, `builder/matching.test.ts`, `builder/caseAndTotals.test.ts`, `builder/scenarioVariants.test.ts`, `builder/buildBillModel.test.ts`.

### Bolt 5: case details pre-filled and confirmable; low-confidence fields held until confirmed (US3.1, US3.4)

- Unit code: `builder/caseDetails.ts`, `builder/ageBand.ts` (one of the two modules allowed to open a sealed value), `builder/reapply.ts`, `corrections/applyCaseConfirmation.ts`, and `viewCase` in `views/views.ts`.
- Tests: the W3 part of `tests/unit/bill-analysis/builder/corrections.test.ts`, the case-detail part of `caseAndTotals.test.ts`, and the `viewCase` part of `views.test.ts`.

### Bolt 6: line fixes recorded; cross-document mismatches flagged (US3.5, US3.7)

- Unit code: `corrections/applyLineCorrection.ts`, `builder/consistency.ts`, `checks/document/doc03.ts` (the identity comparison only, the other module allowed to open a sealed value), and `viewLines` and `consentedExtract` in `views/views.ts`.
- Tests: the W4 part of `corrections.test.ts`, `views.test.ts` (including the NFR8.3 data inventory), and the consistency part of `buildBillModel.test.ts`.

No synthetic fixture was added or changed; the tests use the Group 1 generated pages and synthetic readings built in memory by `builder/scenario.ts`. No real or redacted bill is used anywhere.

## Deviations from the plan, with reasons

1. **Not wired into the facade yet.** The plan wires `buildBillModel`, the corrections and the views into the C10 facade at Step 26 (Group 3), so the interim stand-in still answers `buildBillModel`, `runChecks`, `viewCase` and `viewLines`, and `applyCaseConfirmation`, `applyLineCorrection` and `consentedExtract` still return `NOT_IMPLEMENTED` through the facade. The new functions take the store, a `BillModelRepository`, the key ring and an optional `CatalogueCache`, which Step 26 passes in.
2. **Corrections re-applied before the totals.** W2 lists the carried-in bills and totals (step 11) before re-applying the family's work (step 12). The build re-applies line corrections first, so a corrected amount counts in the carry-in match, the unassessed amount and the case total; otherwise those would keep the misread value until the next correction. Case confirmations are applied after the date comparison, which must compare the documents as read.
3. **Bill total when only the amount payable is printed.** BR3.6 takes the printed net total, else gross minus discounts plus round-off. A pharmacy counter bill often prints only "Net Payable" (the photographed synthetic pharmacy bill does), so such a bill's total is taken as the payable plus the advances, payments and insurer-approved amount it prints, and the same total stands in for the net total in BR3.8's line basis. Without it such a bill has no total and its unread money cannot be measured.
4. **The arithmetic pre-test covers CAL-01 to CAL-03.** BR5.1 names CAL-01 to CAL-07. The line, section and grand-total comparisons are built here with R-12's gross-or-net basis; the discount, credit and balance comparisons come with CAL-04, CAL-06 and CAL-07 in Group 3, where results needing a value still to confirm wait (BR6.5).
5. **Identity comparison in `checks/document/doc03.ts`.** The Group 1 architecture test lets only `checks/document/doc03.ts` and `builder/ageBand.ts` open a sealed value, so W2 step 13's identity comparison lives in the DOC-03 module, ahead of the DOC-03 check itself (Group 3). Because it is under `checks/**`, the `reader-checks` job will run on this change in CI.
6. **Fields added beyond `entities.md`, all internal to the stored model:** `BillDocument.documentKey` (stable ID across rebuilds), `documentType`, `totalBasis` (which line sums matched, R-12) and its totals kept on it; `BillLine.descriptionConfidence`, `descriptionConfirmed` (BR2.7 judges the description) and `familyDescription` (the original text stays word for word, BR4.2); unread lines with their file, page, readable amount and section; `SectionSubtotal.position`; `ClinicalSummary.admissionTime` and `dischargeTime` (BR5.4 compares times); and on the model the family's merged case confirmation, the line corrections, the analysis settings it was built with and the last bill stage passed in. `CatalogueEntryAsRead.hospitalCodes` is a list of `{ hospital, code }`, it gains an optional `feeType`, and `irdaiList` accepts `I` so such an entry can be ignored rather than refused (BR4.8).
7. **Which bill stage a rebuild uses.** W2 step 10 says the stage passed in, or kept from the family's last confirmation. A stage passed in that differs from the one the last build was given is taken as a newer answer and wins; otherwise the family's confirmed stage stands, so a family's change is not undone by case-processing passing the original intake answer on the rebuild.
8. **Re-matching after a description fix.** The C10 `applyLineCorrection` input carries no snapshot, so the unit keeps the catalogue lookup maps of each snapshot version it has built with (`CatalogueCache`; published snapshots never change, contracts BR8.2). If the process no longer holds them (after a restart), the fix is recorded and the line is re-matched by the next rebuild, which re-applies it.
9. **Cases the rules do not name, decided conservatively:** a second final bill is kept as another bill (checked, in the case total); a row with money but no description, or a rate or quantity with no amount, is listed as unread (illegible) rather than dropped, so its money is counted under "could not be assessed"; a total row is recognised only when its whole description is a total wording (a line such as "Total knee implant" stays a line); a single package figure under "approximate", "about" or "non-binding" wording is `estimate-approximate`, otherwise `fixed` (BR3.12).
10. **Fixture snapshot.** Every catalogue entry, hospital code, keyword rule and reference value in `fixtures/snapshot.ts` is invented. It holds a state for all 33 checks (the seven shadow checks in shadow, the rest live) and the test values 1 and 3 for DUP-04 and DUP-03.
11. **Unit test instructions not edited**, as in Group 1: the approved file already names the Group 2 layer folders and commands.

## Flagged, skipped or not looked up

- The per-session queue in `BillModelRepository` keeps one process's build, confirmation and corrections from overwriting each other. The store chosen with hosting must give the same guarantee across processes (a conditional write on a revision, or a per-session lock), alongside the closed-session marker condition it already needs (security-design.md section 5).
- The NFR1.2 build time was measured on this machine only; the plan asks for it on the CI runner.
- CodeQL and the reader image tests were not run locally (see the table).
- No dependency was added; nothing is unpinned.

### Group 2 check after the build (2026-12-01)

- Re-run independently: lint, type check, format, OpenAPI, dependency audit and accepted findings all pass; the full Jest suite passed three times (1,087 tests), 96.74% of lines covered.
- The secret scan flagged one false positive: a made-up NPPA ceiling reference held in the `ceilingKey` field of `units/bill-analysis/fixtures/snapshot.ts`, because the field name from `entities.md` ends in "key". `.gitleaks.toml` now has one allow-list entry with a written reason, limited to the `generic-api-key` rule and to lines that hold only that field with a lower-case `nppa-` slug as its value. A probe confirmed that a real-looking key on another line of the same file, and the same field holding a random value, are still caught. A path-based entry was tried first and rejected, because it skips the whole file.
