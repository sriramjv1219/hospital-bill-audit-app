# Code Generation Plan — bill-analysis (U4), Bolts 2 to 10

This plan builds the bill-analysis unit (milestone M2): reading pages through one reader-neutral gateway and an isolated reader process, building the bill model, and running the 33 checks. It replaces the bill-analysis stand-in from Bolt 1, and every other stand-in keeps working. The work is built in three groups with a stop after each for the founder to review and commit (Q1 A). Application code goes to the repository root; nothing is deployed (hosting is not decided).

## Sources

- Unit design: `construction/bill-analysis/functional-design/functional-spec.md` (W1 to W8, check specifications, scenarios S1 to S15, change notes in section 16), `rules.md` (BR1.1 to BR16.4), `entities.md` (29 entities, `AnalysisSettings`, `CheckDefinitionInCode`).
- Quality and security: `construction/bill-analysis/nfr-requirements/security-requirements.md` (30 IDs), `tech-stack-decisions.md` (TS-1 to TS-8), `construction/bill-analysis/nfr-design/security-design.md` (sections 1 to 14), `logical-components.md`.
- Pipeline and hosting needs: `construction/bill-analysis/infrastructure-design/cicd-pipeline.md` (stages 2 to 6, key retirement, key-usage index, change note CN-IF1).
- Contracts: `inception/contract-design/contract-summary.md` (C3, C6, C10, time limits, change rules); the contracts code in `contracts/`.
- Unit and Bolts: `inception/units-generation/unit-of-work.md` (U4), `inception/delivery-planning/bolt-plan.md` (M2, Bolts 2 to 10, Definition of Done).
- Requirements: `inception/requirements-analysis/requirements.md` (FR2 to FR4, FR8, NFR1 to NFR20).
- Answers Q1 to Q4 in `code-generation-questions.md` in this folder.
- Team practice: `aidlc/spaces/default/memory/team.md` and `project.md`.

## Story traceability

| Bolt | Stories | Plan steps |
|---|---|---|
| 2 | US3.8 Read digital PDFs into lines with confidence | 3 to 10, 13 |
| 3 | US3.10 Read photos and scans; US3.11 Read the discharge summary; reader trial (OQ8) | 5, 7, 9, 11, 12, 13 |
| 4 | US3.6 Unread lines listed and excluded; US3.12 Lines mapped to a catalogue entry and one of 21 categories | 15 to 20 |
| 5 | US3.1 Case details pre-filled and confirmable; US3.4 Low-confidence fields held until confirmed | 15 to 20 |
| 6 | US3.5 Line fixes recorded; US3.7 Cross-document mismatches flagged | 15 to 20 |
| 7 | US8.3 Check runner with live, shadow and off; US4.1 Calculation checks | 23 to 26 |
| 8 | US4.2 Duplicate charges; US4.3 Length of stay; US4.4 Room rate | 23 to 26 |
| 9 | US4.5 Drug prices; US4.6 Consumable and implant prices | 23 to 26 |
| 10 | US4.7 Package check; US4.8 Document checks DOC-01 to DOC-08 | 23 to 26 |

Rules and requirements map to steps as follows; `traceability.json` (written after generation) names the exact file for each ID.

| IDs | Steps |
|---|---|
| BR1.1 to BR1.7, NFR7.1, NFR7.4, NFR7.5, NFR9.1, NFR16.1, NFR19.1 | 3 to 10 |
| NFR7.2, NFR7.3, NFR8.2, NFR8.3 (page readings), key retirement (CN-IF1) | 5, 6 |
| NFR8.1, NFR18.1, NFR18.2, NFR3.1, NFR3.2 | 5, 6, 9, 10, 12 |
| NFR1.1, NFR14.1, NFR2.1 (read part), NFR7.6 | 11, 12 |
| BR2.1 to BR2.7, BR3.1 to BR3.12, BR4.1 to BR4.10, BR5.1 to BR5.8, BR16.1, BR16.3, BR16.4, NFR13.1, NFR8.3 (model and views) | 15 to 20 |
| BR6.1 to BR6.14, BR7.1 to BR15.2, BR16.2, NFR4.2, NFR5.1, NFR6.1, NFR17.1, NFR1.2 | 23 to 26 |
| NFR20.1 | every test step |
| Every AC of US3.1 to US3.12, US4.1 to US4.8 and US8.3 assigned to U4 | the step of its Bolt above |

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

How this plan applies it: in every group, each layer is implemented first, then its tests are written and run, and the next layer starts only when they pass. For this unit the "data model" layer is the unit's zod shapes and the parsers; the "repository" layer is the store, the vault, the reader gateway and pool; the "business logic" layer is reading, the bill model and the checks; the "API" layer is the C10 facade and its wiring into the contracts container (bill-analysis has no REST routes of its own). There is no frontend layer: the screens belong to family-ui, and the existing skeleton journey is the end-to-end test. Volume: 10 to 15 tests per component, unit plus integration (the facade called through the container, and the skeleton routes in-process) plus end to end (the Playwright skeleton journey and the reader test environment), with security and performance tests where the NFRs ask for them.

## Ground rules for every step

- Run `nvm use` before any `npm` or `npx` command (Node v24.19.0). Read the relevant guide in `node_modules/next/dist/docs/` before changing any Next.js file.
- Synthetic bills only. Every bill, page image, recording and answer key is generated by the fixture script in Step 2 from invented values. No real or redacted bill anywhere.
- New runtime dependencies at exact versions; development tools may keep caret ranges. All are free and open source: `tesseract.js` and its English language data, `pdfjs-dist`, `@napi-rs/canvas` (rendering scanned PDF pages for OCR, and fixtures); `fast-check` (development).
- No secrets in any file. Identifier keys come from the secret-store interface; locally and in tests a throwaway key is generated at start, never committed. `.env.example` holds placeholders only.
- Never lower the 80% line-coverage floor or disable a check; report the gap instead.
- Every change to a contracts shape is additive and gets a change note in `contract-summary.md` in the same change (contracts BR4.4).
- No commits, pushes or branches. After each group, generation stops and the code summary lists the files per Bolt for the founder to commit (Q1 A).

## Target layout

```
units/bill-analysis/          server-only (every module starts with `import "server-only"`)
  index.ts                    createBillAnalysis(deps): the C10 facade
  model/                      zod shapes for the unit's entities, AnalysisSettings, LabelledBill
  parse/                      amounts (lakh and crore), dates (day first, IST), times, quantities,
                              script detection, text normalisation
  reading/                    gateway, approved-reader list (approved-readers.json), tiers, page
                              checks, pool, process channel, recorded-output adapter and recordings,
                              readPage (W1), fingerprints
  vault/                      IdentifierVault, key ring, secret-store interface and local stand-in
  store/                      BillAnalysisStore interface and its in-memory implementation
                              (marker-conditional writes, key-usage index)
  builder/                    duplicate pages, documents, lines, values, catalogue matching,
                              supporting records, case details, primary bill and stage, carried-in
                              bills and totals, re-applying confirmations and corrections, consistency
  corrections/                applyCaseConfirmation (W3), applyLineCorrection (W4)
  checks/                     runner (W5, W6), definitions (33), calc/, dup/, stay/, price/,
                              package/, document/, shadow/
  views/                      viewCase, viewLines, consentedExtract (W7)
  telemetry/                  event names, value validators registered with the logger, alert rules
  probe/                      ReaderProbe and the probe page recording
  jobs/keyRetirement.ts       the key-retirement entry point (its own process)
  fixtures/snapshot.ts        the fixture rule snapshot with synthetic values (until U9)
reader/                       the reader program, run as its own process
  src/                        main (length-prefixed channel), pdfText (pdf.js), ocr (tesseract.js),
                              pageCount, selfCheck (checksums, no socket), tempDir
  Dockerfile                  everyday image: Node only, tesseract.js, pdf.js
  trial/paddle/Dockerfile     trial-only image: PaddleOCR (Q2 A)
  reader-image.lock.json      pinned reader releases, model files and SHA-256, base image digests
scripts/                      synthetic-bills (fixture generator), reader-trial, check-trivy,
                              check-logic-digest
tests/
  unit/bill-analysis/         Jest unit and integration tests for this unit
  reader/                     reader test environment tests (Docker; run by the reader-checks job)
  fixtures/synthetic/bill-analysis/   generated synthetic pages, recordings, answer keys
```

## Steps

### Group 1 — reading (Bolts 2 and 3). Stop for review and commit after Step 14.

- [x] **Step 1: Project structure and production configuration skeleton.**
  - Create the target layout's folders. Add the runtime and development dependencies listed in the ground rules at exact versions; `npm audit --audit-level=high` and `npm audit signatures` must stay clean.
  - `tsconfig.json` includes `units/**` and `reader/**`; ESLint restricted imports: only `units/bill-analysis/reading/gateway.ts` and `reading/pool.ts` may import `node:child_process`, `node:net`, `node:http`, `node:https` or `reader/`; only `vault/` imports `node:crypto` WebCrypto; nothing in `units/bill-analysis` imports `app/**` (security-design section 1).
  - Jest `collectCoverageFrom` adds `units/**` and `reader/src/**`; the 80% global line threshold is unchanged.
  - Contracts change notes, added to `contract-summary.md` under Change Notes: CN-7 (`readPage` gains required `fileId` and `pageNumber`; `ReadPageInput` in `contracts/server/schemas/operations.ts` updated and the case-processing stand-in passes both from `pagesToProcess`); CN-8 (the shape additions of `functional-spec.md` section 16: `ExtractionResult`, `CheckOutcome`, `ConsistencyIssue`, `CaseView`, `LineView`, `LinesView`, registry entries BillDocument, PaymentReceipt and ImplantEvidence, ID kind `BillDocumentId` with prefix `bdc_`); CN-9 (logger: labels check ID, reason code, reader name and version; the new event names; a value-validator registration hook, so the contracts unit never imports this unit; NFR Design R-10); CN-10 (a `reader-test` build profile whose adapter allow-list is the approved-reader list for that tier; the recorded-output-only rule stays for `test` and `skeleton`; NFR Requirements R-10).
- [x] **Step 2: Test runner readiness and synthetic fixtures.**
  - Verify Jest and Playwright run with a smoke test in `tests/unit/bill-analysis/runner-smoke.test.ts`; record the exact commands in `unit-test-instructions.md`.
  - `jest.reader.config.ts` for `tests/reader/` (not part of the default Jest run), with a smoke test that skips with a clear message when Docker is absent locally and fails when Docker is absent in CI.
  - `scripts/synthetic-bills/`: a deterministic generator that writes, from invented values only, digital-PDF pages (text layer), photo-like PNG pages (rendered and skewed, with noise), image-only scanned PDFs, a discharge summary, receipts, a package estimate, a page with a Devanagari line, a page with instruction-like text, a multi-page PDF, and for each page the recorded `PageReading` (keyed by the page bytes' SHA-256) and the answer key. Output goes to `tests/fixtures/synthetic/bill-analysis/`. Running it twice gives byte-identical files.
- [x] **Step 3: Data model layer — reading shapes and parsers (implement).**
  - `model/`: strict zod shapes for `ExtractionResult` (states `read`, `unreadable`, `failed`), `ReadValue`, `UnreadLine`, the sealed-value form (key ID, nonce, ciphertext) for the six restricted values, `AnalysisSettings` (defaults from `entities.md`), and the approved-reader entry (name, version, kind `self-hosted`, `paid` or `recorded`, tiers, and for `paid` the agreement reference, no-training term, zero-retention term and region).
  - `parse/scripts.ts`: Unicode script classes to find rows holding an Indian script (BR1.4, TS-5). `parse/fingerprint.ts`: SHA-256 page fingerprint over the reading's ordered values (BR1.6).
  - Page checks (`reading/pageChecks.ts`): refuse page bytes over 25,000,000 bytes or not an image or PDF by their leading bytes with `VALIDATION_FAILED` (NFR7.4).
- [x] **Step 4: Data model layer (tests).** Each shape refuses an unknown field (top level and nested), out-of-range confidence, too many rows and a wrong state; `AnalysisSettings` defaults; approved-reader entries: a `paid` entry without each required term refused; script detection on Devanagari, Tamil, Bengali and Latin rows; fingerprints stable across runs and different when one value changes; page checks at exactly 25,000,000 bytes and one more, a renamed text file, a PNG, a JPEG and a PDF.
- [x] **Step 5: Repository / data access layer (implement).**
  - `store/`: the `BillAnalysisStore` interface (page readings by session and page, the bill model by session, check runs by session and run number; security-design section 5) and its in-memory implementation built on the contracts keyed store. Every write is conditional, in one step, on the absence of the session's closed-session marker; `closeSession` writes the marker, then sweeps and confirms nothing remains. The key-usage index holds set members (key ID, session ID, page-reading ID): a write adds its member, a re-read replaces the old member in the same conditional write, the sweep removes a session's members, and `isKeyUnused(keyId)` is a lookup by key ID — the one bill-analysis exception to session-first access (Infrastructure Design section 6).
  - `vault/`: `IdentifierVault` seals the six restricted values with AES-256-GCM, a fresh 96-bit nonce, and the session ID and field name as additional data; `open` is exported only to the DOC-03 comparison and the age-band derivation (BR1.7, BR3.10). `KeyRing` loads the current key and every retired key still in use at start-up, refuses to start without a current key, and reloads every 10 minutes; it never destroys a key (CN-IF1). The `SecretStore` interface has a local implementation reading keys from the environment and an in-memory one for tests; the real one is chosen with hosting.
  - `jobs/keyRetirement.ts`: its own entry point (`npm run job:key-retirement`). A key is retired when a newer key has become current (from the secret store's metadata); it is destroyed only when it has been retired for at least 24 hours and `isKeyUnused` is true. Only this job's identity is given delete rights; the app and worker identities read only (Infrastructure Design R-11).
  - `reading/gateway.ts`: the only code that hands page bytes onward. At start-up it reads the tier (`code-tests`, `reader-test`, `production-synthetic`, `production-real`) and the wired reader, and refuses to start unless the reader's approved-list entry allows the tier with every required field; a `paid` entry also needs a decided-region setting that matches its region; `production-real` needs, for a `self-hosted` entry, an accuracy record for that exact version dated after the residency decision (NFR4.1, NFR9.1). `approved-readers.json` starts with `recorded-output` (`code-tests`) and `tesseract-js` and `pdfjs-text` (`reader-test`, `production-synthetic`), and `paddleocr` (`reader-test` only).
  - `reading/pool.ts` and `reading/channel.ts`: six long-running reader processes (configurable), one page at a time over a length-prefixed standard input and output channel; recycle after 200 pages, a crash, a malformed answer or a 120 s attempt; start the replacement first; refuse a process whose self-check reports it can open a socket; report unhealthy when no process can start (NFR3.1).
  - `reading/recordedOutputAdapter.ts`: moved from the contracts stand-ins, answering from the generated recordings by page SHA-256; never logs page content.
  - `telemetry/`: the fixed event names (`reader.page.pdf.ok`, `reader.page.pdf.failed`, `reader.page.ocr.ok`, `reader.page.ocr.failed`, `reader.probe.ok`, `reader.probe.failed`, `bill_model.build`, `bill_model.lines`, `bill_model.unmatched`, `checks.run`) and the value validators this unit registers with the logger (reader names and versions from the approved list, check IDs from the definitions, reason codes from `entities.md`). `telemetry/alerts.json` holds the four alert rules of security-design section 12 written against those event names, plus a fifth that fires when more than 1% of a day's probe minutes are left out (NFR Design R-11).
  - `units/bill-analysis/net/tls.ts`: the TLS policy every future store or paid-reader client must use: minimum TLS 1.2, plain connections refused (NFR7.6).
- [x] **Step 6: Repository / data access layer (tests).** Store: cross-session lookups give `NOT_FOUND` like a missing key; a write after the marker gets `SESSION_INVALID`, also when it started before and lands after; the sweep leaves nothing; key-usage index on write, re-read, sweep and a repeated write; `isKeyUnused` only true with no member. Vault: no clear identifier in a stored reading; a value sealed for one session or field fails to open for another; a missing current key stops start-up; reload picks up a new key; architecture test: no module outside the two allowed ones imports `open`. Key retirement: a key in use is kept; a key retired under 24 hours is kept; a retired, unused key over 24 hours is destroyed; the job never destroys the current key; it skips a run while the previous one is going. Gateway: per tier, an unlisted reader, a paid entry without its terms, a region mismatch, a missing region setting and `production-real` without an accuracy record each refuse to start. Pool with a fake reader process that crashes, hangs, answers badly or reports a socket: replaced, attempt failed, pool kept full, unhealthy when nothing starts. Telemetry: every new event and field survives the logger; a free-text reader name is dropped. Alert rules: each fires and clears on synthetic event streams in a local evaluator (NFR18.2). TLS policy: a local test server offering only TLS 1.1 is refused; TLS 1.2 passes.
- [x] **Step 7: Business logic layer — the reader program and `readPage` (implement).**
  - `reader/src/`: reads one length-prefixed request (page bytes, page number, document type) and writes one `PageReading` as JSON. Digital PDFs: text layer with `pdfjs-dist`, rows from text positions, confidence 1 for text-layer values. Images and image-only PDFs: OCR with `tesseract.js` (rendering PDF pages with `@napi-rs/canvas`), rows from word boxes, per-value confidence from the engine, legibility from the page's mean word confidence. It counts a PDF's pages and refuses more than one with `VALIDATION_FAILED` (NFR Design R-04). Self-check at start-up: every program and model file against `reader-image.lock.json` (exit on a mismatch) and an attempted outbound connection that must fail (exit if it succeeds). It uses a private temporary folder wiped after each page, writes nothing else, and writes only an exit code or an allow-listed error code to standard error.
  - `reader/trial/paddle/`: the same channel and `PageReading` output around PaddleOCR, for the trial only (Q2 A).
  - `reading/readPage.ts` (W1): validate input (including `fileId` and `pageNumber`, CN-7); refuse once deletion has started; call the adapter through the gateway; store `failed` with its code and return `READ_FAILED` (BR1.2); a reading that does not parse is a failure with `INTERNAL`; below `pageLegibilityMin` store `unreadable` with legibility and page-of-page marker only (BR1.3); move Indian-script and reader-unread rows to `unreadLines`, keeping only the amount text (BR1.4); seal the six restricted values (BR1.7); fingerprint; store `read`, replacing an earlier result for the page, and return it with its line count and legibility; emit the page event with duration and reader label.
  - `probe/readerProbe.ts`: once a minute, the minute counts as up when any real page was read successfully; otherwise an idle process reads the probe page, alternating the PDF and photo probe pages. A probe succeeds when the answer arrives within 22 s (PDF) or 45 s (photo) and matches the probe's recording exactly. A minute with no real success and no idle process is left out. With two workers, a minute is up when either worker's result is up. A paid reader is probed at most every 15 minutes (NFR3.2, NFR Requirements R-12, NFR Design R-11).
- [x] **Step 8: Business logic layer (tests).** Reader program modules in Jest on generated synthetic pages: text-layer rows, values and confidence on digital PDFs; multi-page PDF refused; self-check fails on a changed model file and on a reachable socket (simulated); temporary folder empty after each page. `readPage` with the recorded-output adapter: read, unreadable, failed (`READ_FAILED`, page `failed`), malformed reading (`INTERNAL`), Devanagari line in `unreadLines` with only its amount, instruction-like text only ever a value, re-read replaces, refusal after deletion has started, sealed identifiers, scenario S8 (one page of five fails, others read). Probe: up from a real page, probe on an idle process, left-out minutes, two workers, the paid interval. Log scan: canary strings planted in synthetic pages through every reading failure path (crash, hang, malformed answer, refusal) never appear in logs, metrics or reasons (NFR8.1).
- [x] **Step 9: API layer — the C10 facade and wiring (implement).** `units/bill-analysis/index.ts`: `createBillAnalysis({ store, vault, gateway, settings })` implementing every C10 operation; operations of later groups return `NOT_IMPLEMENTED` until their group is built. The contracts container wires the real bill-analysis instead of the stand-in (deleting `contracts/standins/billAnalysis.ts` and moving the recordings), with the recorded-output adapter under `test` and `skeleton` and the gateway's tier from configuration. `deleteSessionData` uses the store's marker and sweep; `listSessionKeyedEntities` matches the registry.
- [x] **Step 10: API layer (tests).** The contracts shape suite (`tests/unit/contracts/harness/shapeSuite.ts`) run against every bill-analysis operation; the registry drift test passes with the new entries; the facade validates inputs with the strict schemas; the Bolt 1 skeleton route tests and the Playwright skeleton journey still pass on phone and desktop with the real `readPage`, including the fixture marked to fail (original still deleted). Deletion test: a write landing after `deleteSessionData` starts gets `SESSION_INVALID` and nothing of the session remains.
- [x] **Step 11: Environment and build configuration — reader images and checks (Q3 A).**
  - `reader/Dockerfile` (Node only, unprivileged user, read-only program folder, memory-backed temporary folder) and `reader/trial/paddle/Dockerfile`; `reader-image.lock.json` with every pinned release, model file and base image digest, filled in by looking them up at generation time (a value that cannot be looked up is flagged in `code-summary.md`, never guessed).
  - `.github/workflows/checks.yml` gains the always-run, required `reader-checks` job: it works out the changed paths inside the job and reports success with "no reader paths changed" when none of the reader paths changed (`reader/**`, `units/bill-analysis/reading/**`, `units/bill-analysis/checks/**`, the lock file); otherwise it builds the image (no publishing), scans it with Trivy pinned to a full commit SHA, runs the isolation tests with network mode "none", and runs the short performance run. A `schedule` trigger runs the same job nightly on `main` with the full performance run. `permissions: contents: read` only.
  - `scripts/check-trivy.mjs`: fails on high and critical image findings unless accepted in `security/accepted-findings.json` under the ID `trivy:<vulnerability ID>:<package>` with a reason and an expiry within 90 days (Infrastructure Design R-09); the accepted-findings check accepts this ID scheme.
  - `scripts/check-logic-digest.mjs`: SHA-256 over the sorted path and file hash pairs of the parsers, bill model, checks, check definitions and analysis settings (Infrastructure Design section 1.1).
- [x] **Step 12: Reader test environment tests (run in `reader-checks`).** `tests/reader/isolation.test.ts`: no outbound socket from the reader container; temporary folder empty after each page; a changed model file refused at start; a multi-page PDF refused. `tests/reader/performance.test.ts`: job timing for 60-page PDF and photo synthetic bills against NFR1.1; a 10-minute load at 830 pages an hour (one hour in the nightly run) against NFR14.1; reader restart within 60 s (NFR3.1); alert injection through the evaluator. Results are written as a build artifact; a miss is reported, and blocks only a release (Infrastructure Design section 1.2). `scripts/reader-trial.ts` runs both candidate images on the synthetic set and writes the reader-trial table (line accuracy, value accuracy, page time per candidate, and whether each ran with no network and models from local files) for Bolt 3 (NFR Requirements R-11).
- [x] **Step 13: Business logic — discharge summary and photo reading (Bolt 3 completion).** Recordings and answer keys for photographed bills, scans and the discharge summary from Step 2 go through `readPage`; the discharge summary keeps diagnosis, procedure, dates and signature markers as values for later steps. Tests: each synthetic photo and scan reads to its recording; a skewed low-quality photo below the legibility minimum is `unreadable`.
- [x] **Step 14: Group 1 checks and summary.** Run the whole local check set as the workflow does (`npm ci`, audit, signatures, exact versions, accepted findings, lint, format, type check, Jest with coverage at or above 80% of lines, OpenAPI check, Playwright, client-import guard), plus `tests/reader` when Docker is present; record results and the files of Bolts 2 and 3 in `code-summary.md`. **Stop for the founder's review and commit.**

### Group 2 — the bill model (Bolts 4 to 6). Stop for review and commit after Step 21.

- [x] **Step 15: Data model layer — bill model shapes and value parsers (implement).**
  - `model/`: strict shapes for `Case`, `CaseField`, `BillDocument`, `BillLine`, `ValueRead`, `DrugIdentity`, `ImplantDetails`, `BillTotals`, `SectionSubtotal`, `PaymentReceipt`, `ClinicalSummary`, `DatePeriod`, `PackageTerms` (with the kind of price), `ImplantEvidence`, `LineCorrection`, `ConsistencyIssue`, `Category` (21) and `CatalogueEntryAsRead`.
  - `parse/`: amounts with lakh and crore grouping into whole paise, with BigInt intermediates (BR2.1, TS-4); ambiguous values marked, never guessed (BR2.2); day-first dates and times in IST at +05:30 (BR2.3); quantities to thousandths (BR2.4); low-confidence marks at 0.85 for numbers and dates and 0.70 for text (BR2.5); a time below its low line is never compared and never awaits confirmation (Functional Design R-13).
  - `fixtures/snapshot.ts`: the fixture rule snapshot with synthetic catalogue entries, abbreviation list, keyword rules, the 21 categories, reference lists (NPPA ceilings, device caps, GST rates, IRDAI Lists II to IV, item profile restrictions, typical consumable quantities, all invented), `AnalysisSettings`, and check states (launch checks live, shadow checks shadow), with versions recorded.
- [x] **Step 16: Data model layer (tests).** Parser corpus: lakh and crore groupings, Western grouping, ₹ and Rs prefixes, negative and bracketed credits, ambiguous decimal commas marked; day-first dates including 01/02 ambiguity rules, two-digit years, times across midnight, IST offset; quantities with three decimals; property tests (fast-check) that parsing a formatted amount returns it exactly (NFR13.1); every shape refuses unknown fields; snapshot passes its own schema.
- [x] **Step 17: Repository / data access layer — bill model storage (implement).** The bill model is stored whole per session in one conditional write (a failed rebuild leaves the previous model; security-design section 5); case confirmations and line corrections are stored with the model and re-applied by key; registry entries for BillDocument, PaymentReceipt and ImplantEvidence.
- [x] **Step 18: Repository / data access layer (tests).** Whole-model write is all or nothing (a fault mid-build keeps the previous model); write after the marker refused; cross-session `NOT_FOUND`; registry drift test with the new entries.
- [x] **Step 19: Business logic layer — `buildBillModel`, confirmations, corrections and views (implement).**
  - `builder/` following W2 steps 1 to 14: duplicate pages, exact and near (BR1.6); documents and joining by bill number or intake order (BR3.3); lines, headings, page-break merges, sections, totals rows, stable `lineKey` (BR1.5, BR4.1, BR3.2); values (BR2); catalogue matching in the fixed order code, name, keyword, unmatched, with lookup maps built once per run (BR4.3 to BR4.6, security-design section 9) and drug, consumable, implant and fee details (BR4.7 to BR4.10); supporting records (BR3.12); case details, age band and gender, identifiers left sealed in the readings (BR3.9, BR3.10, BR1.7); primary bill and bill stage, with an absent stage making interim bills beside a final bill reference-only and flagging no mismatch (BR3.4, BR3.5, Functional Design R-14); carried-in bills, case total and the unassessed amount (BR3.6, BR3.7, BR3.8) on the basis that matched the printed total (Functional Design R-12); re-applying the family's work (BR3.1, BR3.2, BR5.5 to BR5.7); consistency and the arithmetic pre-test for possible misreads (BR5.1 to BR5.4); events `bill_model.build`, `bill_model.lines`, `bill_model.unmatched`.
  - `corrections/`: `applyCaseConfirmation` (W3; BR2.6, BR3.11) and `applyLineCorrection` (W4; BR5.5 to BR5.8).
  - `views/`: `viewCase`, `viewLines`, `consentedExtract` (W7; BR16.3, BR16.4: no identifiers, age band and gender only).
- [x] **Step 20: Business logic layer (tests).** Each builder step with happy path and at least two edge cases; scenarios S2 (first part), S4, S5, S11, S13, S14 and the new S16 (line-level discount) and S17 (line-level tax), each with and without an unread line; absent bill stage; determinism (same readings and snapshot give a byte-identical model); case confirmation unchanged and changed values, gate recomputed; low-confidence time never holds the case; line correction kinds, re-matching after a description fix, category kept after a category fix, a bad value changes nothing, a line from another session is `NOT_FOUND`; views (empty field without a value, empty unread list empty); consented extract and data inventory: none of the six restricted values outside the page readings (NFR8.3); a 60-page, 2,000-line synthetic bill builds within 10 s on the CI runner (NFR1.2, recorded).
- [x] **Step 21: Group 2 checks and summary.** As Step 14, recording the files of Bolts 4 to 6. **Stop for the founder's review and commit.**

### Group 3 — the checks (Bolts 7 to 10). Final stop after Step 28.

- [x] **Step 22: Data model layer — check shapes (implement and test).** Strict shapes for `CheckRun`, `CheckOutcome` (with `stateAtRun`, `reasonNotRun`, `missingInput`, `results`), `CheckResult`, `LineRef`, `ReferenceUsed`, `CheckDefinitionInCode` and `LabelledBill`; the 33 definitions with check ID, wave, class, required inputs and reference lists. Tests: every shape refuses unknown fields; 33 unique IDs; every result shape has no free-text field (NFR17.1); every could-not-run reason is from the fixed list.
- [x] **Step 23: Repository / data access layer — check runs (implement and test).** Check runs stored per session and run number in conditional writes; outcomes sorted by check ID and results by result key. Tests: run numbers increase; write after the marker refused; cross-session `NOT_FOUND`; full deletion (W8) removes readings, the model and every run, idempotently.
- [x] **Step 24: Business logic layer — the runner and the 33 checks (implement).**
  - `checks/runner.ts` (W5 and W6): states from the snapshot only, skipping off and absent checks (BR6.1 to BR6.3); input digest and run purpose (BR6.6, BR6.11); checked bills only, with unread lines and reference-only bills excluded (BR6.7); required inputs and could-not-run reasons (BR6.4); results needing a value still to confirm wait (BR6.5); differences kept only above the tolerance (BR6.8); class, confidence, route, lines, amounts, references and facts (BR6.9, BR6.10, BR6.12); a faulting check gives "could not run — internal error" and the rest run (BR6.13); no clock, random value or outside call; `runChecksOnLabelled` reads the version first (BR6.14) and builds an in-memory model with every value confirmed.
  - Calculation checks CAL-01, CAL-02, CAL-03 (passes when the sum of line gross amounts or the sum of line net amounts, plus round-off, matches the total within `calculationTolerancePaise`; a finding names both differences; Functional Design R-12), CAL-04, CAL-06, CAL-07 (BR7.1 to BR7.6).
  - Duplicate checks DUP-01 (Likely error for once-a-day items or the same hospital code and time, otherwise Worth asking), DUP-06, DUP-07 (with `calculationTolerancePaise`), and shadow DUP-03, DUP-04, DUP-05 (BR8.1 to BR8.6), grouping lines by keys, never comparing every pair.
  - Stay and room checks LOS-01 (calendar days including both ends), LOS-03, RM-02 (BR9.1 to BR9.3, BR10.1).
  - Price checks RX-01, RX-02 (per-unit ceiling with GST times pack size, rounded once at the end; Functional Design R-15), RX-03, CON-04, IMP-02, with `priceTolerancePaise` (BR11.1 to BR12.2); no CGHS, PM-JAY or internal benchmark as a reason (BR6.12).
  - Package checks PKG-01 (fixed price Likely error, above an estimate Worth asking, with `calculationTolerancePaise`), shadow PKG-02 and PKG-03, and the four combinations of BR13.3 (BR13.1 to BR13.5).
  - Document checks DOC-01 to DOC-08 as guidance (BR14.1 to BR14.8); DOC-03 opens sealed values only for the comparison.
  - Shadow CLN-01 and CON-03, "could not run — no reference data" until the ranges are loaded (BR15.1, BR15.2).
  - Event `checks.run`, one per check ID with its reason code when it could not run.
- [x] **Step 25: Business logic layer (tests).** Per check: happy path, both sides of each tolerance (at the limit gives no finding, one paisa over does for prices), could-not-run for each missing input, and the waiting rule for values to confirm — 10 to 15 tests per check family. Scenarios S1, S2 (second run), S3, S5 (DUP-07), S6 (estimate above and inside), S7, S9, S10, S12, S15, S16, S17. Reproducibility: every scenario run twice, outcomes byte-identical (NFR6.1); property test of the arithmetic against exact rationals. Evidence shape over every check family (NFR5.1). Shadow outcomes marked; a check absent from the snapshot does not run. A planted fault in one check leaves the rest running. `runChecksOnLabelled`: unknown version refused, unknown field refused, nothing stored. Log scan over every check failure path. A 2,000-line synthetic case checks within 5 s on the CI runner (NFR1.2, recorded).
- [x] **Step 26: API layer — remaining facade operations (implement and test).** `buildBillModel`, `applyCaseConfirmation`, `applyLineCorrection`, `runChecks`, `runChecksOnLabelled`, `viewCase`, `viewLines` and `consentedExtract` wired in the facade; the case-processing stand-in passes the bill stage and keeps the read, model, check order; the stub findings-report stand-in still produces the stub report from the new outcomes. Tests: the shape suite over every operation now returns no `NOT_IMPLEMENTED`; an in-process journey through the skeleton routes with a synthetic bill gives outcomes for every live check; the Playwright skeleton journey still passes on phone and desktop.
- [x] **Step 27: Environment, documentation and traceability.** TSDoc on every exported type and function naming the rule IDs it enforces; `units/bill-analysis/README.md` (structure, tiers, the reader image, running the reader tests, the fixture generator, and that no real bill may ever be used); `.env.example` gains `READER_TIER`, `DECIDED_REGION` and the local key placeholder; change notes CN-7 to CN-10 checked in `contract-summary.md`.
- [x] **Step 28: Group 3 checks and summary.** As Step 14, recording the files of Bolts 7 to 10, then write `source-manifest.json` and `traceability.json` for the whole unit. **Final stop.**

## Design changes shown at the stage approvals (Q4 A)

These resolutions change approved design text. They are built as stated above and are listed again at the matching stage's approval so the founder sees them:
- Functional Design: R-12 (gross or net basis for CAL-03 and the unassessed amount; S16, S17), R-13 (low-confidence times), R-14 (absent bill stage), R-15 (named tolerances; pack-limit rounding).
- NFR Requirements: R-10 (contracts adapter test scoped to the code-test tier; production approval needs NFR4.1 and NFR9.1), R-11 (trial pass condition), R-12 (probe success; worker availability owned by case-processing).
- NFR Design: R-04 (multi-page PDF refused in the reader), R-07 (trace wording), R-10 (event names, closed list, validator registration), R-11 (left-out probe minutes; two workers), CN-IF1 (only the key-retirement process destroys keys).
- Infrastructure Design: R-09 (Trivy accepted-finding IDs), R-11 (key retirement details); R-04 and R-10 deferred with publishing to the CI Pipeline stage (Q3 A).

## Out of scope for this unit

- The real session store, secret store, worker host, scheduler and alert routing (chosen with hosting, OQ2); in-memory and local implementations stand behind their interfaces.
- Image signing, publishing, the `publishedDigest` follow-up and the release workflow (CI Pipeline stage, Q3 A).
- Any paid reader; real-bill accuracy runs (after the residency decision, on the offline machine).
- Real rule snapshots (rules-access, U9); the fixture snapshot holds synthetic values until then.
- Family-facing wording of results (findings-report) and the screens (family-ui).
