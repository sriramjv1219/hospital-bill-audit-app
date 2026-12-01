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

# Group 3: the checks (Bolts 7 to 10)

Group 3 of the approved plan (Steps 22 to 28) is built: the check shapes and the 33 definitions, check-run storage, the runner (W5 `runChecks`, W6 `runChecksOnLabelled`), all 33 checks, and the remaining facade operations. `buildBillModel`, `applyCaseConfirmation`, `applyLineCorrection`, `runChecks`, `runChecksOnLabelled`, `viewCase`, `viewLines` and `consentedExtract` now run the real unit through the C10 facade; no operation returns `NOT_IMPLEMENTED`. The interim stand-in `units/bill-analysis/interim/skeletonModel.ts` is deleted (nothing else used it). Nothing is committed, pushed or deployed. This is the final stop of the plan.

## Local check results (2026-12-01, Node v24.19.0, macOS; rerun after the review fixes)

| Check (as `.github/workflows/checks.yml` runs it) | Result |
|---|---|
| `npm ci` | Passed (exit 0). No dependency was added or changed |
| `npm audit --audit-level=high` | Passed (exit 0): no high or critical. The same 24 moderate findings as Groups 1 and 2, all in development tooling; reported, not blocking |
| `npm audit signatures` | Passed: 714 packages with verified registry signatures, 123 with attestations |
| `npm run check:versions` | Passed: every runtime dependency is exact |
| `npm run check:findings` | Passed: 2 accepted findings, both current |
| `npm run lint` | Passed, no warnings |
| `npm run format:check` | Passed |
| `npm run typecheck` | Passed |
| `npm run openapi:check` | Passed: the OpenAPI documents match the schemas (no family-facing shape changed) |
| `npm run check:client-import` | Passed |
| `npx jest --coverage`, run three times | Passed all three: 79 suites, 1,231 tests each run, no intermittent failure. Lines 96.82% overall (floor 80%, unchanged); `units/bill-analysis` 98.10% (11,512 of 11,735 lines) |
| NFR1.2 timing | Checks: a 60-page, 2,000-line synthetic case ran all 33 checks in 81 to 91 ms, including the runner's shape check of every outcome (limit 5 s). Build: 247 to 277 ms (limit 10 s). Both tests print their time (`NFR1.2 check run: ...`, `NFR1.2 bill model build: ...`) so it can be read from the CI log; the 5 s and 10 s limits leave a very wide margin for a slower runner |
| `npx playwright test` (phone and desktop) | Passed: 14 tests, the skeleton journey unchanged |
| `node scripts/reader-lock.mjs` | Passed: 69 pinned files match. Nothing in `reader/` changed and the reader image does not copy `units/`; the `reader-checks` job will still run in CI because `units/bill-analysis/checks/**` changed |
| Gitleaks, each changed and untracked file (`git ls-files -mo --exclude-standard`, `gitleaks dir <file> --config .gitleaks.toml --no-banner`) | 51 files scanned, no finding. `.gitleaks.toml` was not changed. (A scan of the whole folder also reports 12 findings, all in the git-ignored Next.js cache `.next/`, which is never committed) |
| CodeQL | Not run locally. No file is created or opened by the new code, no text reaches HTML, and every regular expression that reads bill text is anchored or a fixed word list with no nested repetition |

## Files by Bolt

Several files serve more than one Bolt; each is listed under the Bolt that first needs it.

### Bolt 7: check runner with live, shadow and off; calculation checks (US8.3, US4.1)

Contracts (change notes CN-8, last part, and the new CN-12):
- Modified: `contracts/server/schemas/shapes.ts` (`CheckOutcome` gains `stateAtRun`, `reasonNotRun`, `missingInput`, `results`; new `CheckResult`, `LineRef`, `ReferenceUsed`, `CHECK_REASONS_NOT_RUN`, `REFERENCE_LISTS`), `contracts/types/shapes.ts`, `contracts/server/money/policy.ts` (`CheckResult.billed` and `CheckResult.expected` signed).
- Modified: `aidlc/spaces/default/intents/261026-bill-audit-baseline/inception/contract-design/contract-summary.md` (CN-12). CN-7 to CN-10 were checked against the code and are unchanged.
- Modified test: `tests/unit/contracts/model/money.test.ts` (19 money fields, seven signed).

Unit code: `model/checks.ts`, `checks/definitions.ts`, `checks/check.ts`, `checks/context.ts`, `checks/common.ts`, `checks/runner.ts`, `checks/registry.ts`, `checks/calc/calculation.ts`, `store/sessionQueue.ts`, `store/checkRunRepository.ts`. Modified: `store/billModelRepository.ts` (uses the shared queue), `telemetry/labels.ts` (reason list from contracts).

Tests: `tests/unit/bill-analysis/model/checks.test.ts`, `data/checkRuns.test.ts` (including the 200-try deletion race), `checks/factory.ts`, `checks/calculation.test.ts`, `checks/runner.test.ts`. Deleted: `tests/unit/bill-analysis/checks/.gitkeep`.

### Bolt 8: duplicate charges, length of stay, room rate (US4.2, US4.3, US4.4)

- Unit code: `checks/dup/duplicates.ts` (DUP-01, DUP-03, DUP-04, DUP-05, DUP-06, DUP-07), `checks/stay/stay.ts` (LOS-01, LOS-03, RM-02).
- Tests: `checks/duplicates.test.ts`, the stay part of `checks/stayAndPrices.test.ts`.

### Bolt 9: drug, consumable and implant prices (US4.5, US4.6)

- Unit code: `checks/price/prices.ts` (RX-01, RX-02, RX-03, CON-04, IMP-02), `checks/shadow/shadowChecks.ts` (CLN-01, CON-03).
- Tests: the price part of `checks/stayAndPrices.test.ts`, the shadow part of `checks/packagesAndDocuments.test.ts`.

### Bolt 10: package check, document checks; the facade (US4.7, US4.8)

- Unit code: `checks/package/packages.ts` (PKG-01 to PKG-03), `checks/document/documentChecks.ts` (DOC-01 to DOC-08), `index.ts` (every operation wired), `boundary.ts` (`notBuiltYet` removed), `README.md`. Modified: `model/billModel.ts` and `builder/lines.ts` (the printed batch on a line, for DOC-06). Deleted: `interim/skeletonModel.ts`.
- Contracts stand-ins: `contracts/standins/caseProcessing.ts` (passes the bill stage to `buildBillModel` when known; the read, model, check order is unchanged), `contracts/standins/container.ts` (accepts a test snapshot and bill stage).
- Configuration: `.env.example` (`READER_TIER`, `DECIDED_REGION` and an empty `IDENTIFIER_KEYS` placeholder).
- Tests: `checks/packagesAndDocuments.test.ts`, `checks/scenarios.test.ts`, `facade/journey.test.ts`; modified `facade/facade.test.ts`.
- Records: `source-manifest.json` and `traceability.json` in this folder, for the whole unit. The manifest lists 238 written paths (existing files only, none under `aidlc/` or `.claude/`). The trace covers 201 IDs: 197 point at the test that exercises them, 2 are deferred and 2 belong to other units (below).
- Added with the review fixes: `tests/unit/bill-analysis/checks/limitsAndUnits.test.ts`; a BR2.7 test in `tests/unit/bill-analysis/builder/pagesAndLines.test.ts`.

No synthetic fixture was added or changed. No real or redacted bill is used anywhere.

## Deviations from the plan, with reasons

1. **No bill text in results, and bounded facts.** `entities.md` says a CAL-02 finding "names the section"; a section heading is printed bill text, so it is never put in a result (NFR17.1). The section is named by its position (`facts.sectionIndex`, `facts.subtotalPage`) and by the lines it holds; findings-report can show those lines. `resultKey` is the check code and a SHA-256 of the line or document keys, because line keys include the printed bill number. Fact values are restricted by the shape to numbers, dates, instants and keys, and a list-valued fact holds at most its first 40 items (each at most 40 characters) with a count beside it where the whole number matters (`missingPageCount`, `lines`), so no fact can pass the 2,000-character limit whatever the bill holds. `ReferenceUsed.version` is `as-printed` (a version label cannot hold a space) where `entities.md` says "as printed".
2. **Two signed money fields (CN-12).** A balance due can be a refund, so `CheckResult.billed` and `CheckResult.expected` are signed in the money policy; `difference` is the absolute difference and `affectedAmount` stays non-negative.
3. **A partly checked check.** When one part of a check could not run (for example one section holding an unread line) and nothing else was found, the outcome is "could not run" with that part's reason, not "no finding", so a gap is never reported as clean. A finding elsewhere in the check still makes it a finding. Results needing a value still to confirm wait only when that value would change the result (BR6.5): a low value that agrees, or that matches nothing, does not hold the check.
4. **Nothing to judge.** Following BR13.3's `no-package`, a check whose subject is absent from the case records "no finding" with a note rather than "could not run": DUP-06 (`no-pharmacy-bill`, `pharmacy-bill-carried-in`), DUP-07 (`no-interim-bill`), RX-01, RX-03, CON-04, IMP-02, DOC-05, DOC-06 (`no-lines`), RX-02 (`no-scheduled-formulation`), DOC-07 (`signatures-not-checked`), DOC-08 (`no-payments`).
5. **Pages that could not be read (S8).** The checks also read the session's page states: CAL-02 and CAL-03 record `page-unreadable` for a bill with a failed or unreadable page, and a check needing a bill records `page-unreadable` instead of `missing-document` when the session has no readable bill but a page failed. DOC-02 reads the printed page-of-page markers; a failed page still has a result and is not "missing".
6. **Decisions the rules leave open, taken conservatively:** DUP checks and LOS-03 do not judge undated lines (DOC-01 reports them); RX-02 compares a line billed per one unit only with a ceiling set per that same unit (tablet, capsule, vial, ml or ampoule, after normalising), a pack only when its size is known, and any other unit, or none, could not run (`units-not-comparable`; never guessed); IMP-02 compares a line printed without a unit rate as its total against the limit times its quantity, and could not run (`missing-data`) without either; RX-03 groups by how a line is billed, so a strip is never compared with a tablet; CAL-06 counts receipts of unknown kind as credits and ignores receipts dated after the bill date; CAL-07 needs a printed net or gross total (a total derived from the balance itself is circular); LOS-01, PKG-03 and CON-03 value extra days at the lowest daily rate billed; DUP-03's window counts both days, like the stay; DUP-05 never counts package, tax, discount or administrative lines as itemised services.
7. **The batch on a line.** DOC-06 needs to know whether a drug line prints its batch, which the Group 2 model kept only for implants. `BillLine` gains an optional `batch`, set from the line's batch cell (an additive field of the stored model).
8. **The in-process journey.** The skeleton keeps pinning the stub snapshot `stand-in-0`, which names no check this unit holds, so its runs give no outcomes and the Playwright journey is unchanged. The journey test for every live check (`facade/journey.test.ts`) runs the same case-processing path in-process with the fixture snapshot through a new container override, rather than through the HTTP route handlers, whose process-wide container pins the stub.
9. **CAL-03 uses one basis for every amount field.** When neither line basis matches the printed total, `expected`, `difference` and `affectedAmount` all come from the basis closest to it (BR6.10: the absolute difference), because R-12 lets either basis be the bill's own; `facts.basis` names it (`lines-gross` or `lines-net`) and both differences stay in the facts.
10. **DUP-07 needs a named carry-forward line, and grades a partial listing Worth asking.** A carry-forward line must be within the calculation tolerance of the interim total and name that interim bill (its number) or carry-forward wording (interim, previous or running bill, carried or brought forward, b/f, c/f); an amount alone is not enough. Carried forward twice, or carried forward with every interim line listed again: Likely error (High). Carried forward with only some interim lines listed again: Worth asking (Medium), affected amount the lines found, because BR8.3 does not settle a partial listing and a high-confidence Likely error would overstate it.
11. **The runner checks every outcome's shape.** A check whose outcome or results do not match the stored shapes records "could not run - internal error", logged with its check ID only, so one odd bill can never fail the whole run when it is stored (BR6.13). This covers `runChecksOnLabelled` too.
12. **The findings-report stand-in** still builds its stub report from the snapshot, as before; it accepts the new outcome fields because they are optional in `CheckOutcome`.
13. **Unit test instructions not edited**, as in Groups 1 and 2. The tests follow its folder layout; the check tests are grouped by family pairs (`stayAndPrices`, `packagesAndDocuments`) rather than one file per family.

## Fixes after the review

| Finding | What changed | Test that proves it |
|---|---|---|
| R-01 | RX-02 compares a single billed unit only with a ceiling set per the same unit (`canonicalUnit`), else could not run with `units-not-comparable` (`ceiling-unit`) | `checks/limitsAndUnits.test.ts`: vial against a tablet ceiling, ml against a vial ceiling, vial against a vial ceiling, `each` |
| R-02 | List-valued facts are capped at 40 items with counts (`listFact`; DOC-02, RM-02, RX-03, CAL-06, DUP-03); `runAllChecks` checks each outcome against the stored shapes and turns a mismatch into internal error for that check only | `checks/limitsAndUnits.test.ts`: an 800-page total and 250 bed lines, each through `runChecks` with the run stored and all 33 outcomes kept; a planted oversized fact makes only CAL-01 internal error |
| R-03 | DUP-07 needs a carry-forward line that names the interim bill or says it is brought forward; a partial listing is Worth asking (Medium) | `checks/limitsAndUnits.test.ts`: plain lines equal to the total give nothing; number and `b/f` wording count; a partial listing; `checks/duplicates.test.ts` and S5 unchanged |
| R-04 | DUP-03 slides its window from every line, so every pair inside it is examined | `checks/limitsAndUnits.test.ts`: days 1, 3 and 5 with a 3-day window give 1 and 3, and 3 and 5 |
| R-05 | IMP-02 compares a line total against the limit times its quantity when there is no unit rate, else could not run with `missing-data` | `checks/limitsAndUnits.test.ts`: two stents at and above twice the limit; no rate and no quantity |
| R-06 | CAL-03 takes `expected`, `difference` and `affectedAmount` from the basis closest to the printed total | `checks/calculation.test.ts`: CAL-03 grand total, the line-basis finding |
| R-07 | Trace targets now point at the tests that exercise each ID (check IDs at `tests/unit/bill-analysis/checks/`); test titles name the IDs they prove; a test for BR2.7 was added; AC3.5.5 and AC8.3.4 are marked as belonging to other units; the written-path count is corrected | `traceability.json`; `builder/pagesAndLines.test.ts` (BR2.7); `checks/runner.test.ts` (AC4.1.8, a CAL check set to shadow) |

## Flagged, skipped or not looked up

- Deferred in `traceability.json`: NFR2.1 (whole-job timing with case-processing, Build and Test stage) and NFR7.9 (the third-party security test before launch). Marked as other units' work: AC3.5.5 (the change notice, findings-report and family-ui) and AC8.3.4 (new checks saved as shadow, rules-access); this unit's part of AC3.5.4 is the stable result key.
- NFR4.2 (no check shown before its precision target) is met here only by reading states from the snapshot and never setting one; the promotion record belongs to test-set-quality.
- The NFR1.2 times were measured on this machine; the CI log will show the runner's times.
- CodeQL and the reader image tests were not run locally (Docker is not running).
- The open items of Groups 1 and 2 still stand: `BillModelRepository` (and now `CheckRunRepository` and the shared `SessionQueue`) protect one process only; the store chosen with hosting must give the same guarantee across processes.
- No dependency was added; nothing is unpinned.
