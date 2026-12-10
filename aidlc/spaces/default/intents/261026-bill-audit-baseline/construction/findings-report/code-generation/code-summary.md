# Code Summary — findings-report (U6)

Built to `code-generation-plan.md` (29 steps; Step 29 is the founder's two digest decisions after the review fixes), using the test-after method in the approved Testing Contract (sha256:75ee7a36d3a8c93a16a076f64b2e68f01b209e5ceff703a4a5b7172bbc2df9d2). Only synthetic bills were used. No dependency was added, nothing was deployed and nothing was committed. Generation stops here for the founder's one commit.

- `source-manifest.json` lists the 183 source files created, changed or deleted in both groups, the review fixes and Step 29.
- `traceability.json` covers 223 upstream IDs. The traceability sensor passes.

## Status

| Group | Steps | State |
|---|---|---|
| Group 1: shapes, store, rules, wording, build and read logic | 1 to 18 | Reviewed and approved |
| Group 2: wiring, stand-in replacement, screens, pipeline checks, records | 19 to 28 | Done; review fixes R-01 to R-05 applied |
| Step 29: default categories into the rules code; vocabulary in the digest | 29 | Done; waiting for the final review and the one commit |

## What was built

### The findings-report unit (`units/findings-report/`)

- **Boundary and facade** (`boundary.ts`, `index.ts`, `facade/`)
  - The C11 `FindingsReport` facade: `buildFindings` → `{ findingIds, revision }`, `buildReport({ sessionId, checkRunId, revision, snapshot })`, `firstLook`, `reportContent`, `generateLetter`, `setMark`, `checkWording`, `consentedExtract` and `deleteSessionData`.
  - Every operation is session-scoped and checked against its strict schema. Logs go only through the contracts logger.
  - The facade depends only on `store: ReportStore` and `rulesAccess: TimelinesSource`.
- **Store** (`store/`)
  - The `ReportStore` port and its in-memory implementation.
  - Items are limited to 256 KB including keys and metadata (R-12), with chunking above that.
  - Session keys, a sweep at open (R-11, refinement 5) and a scheduler with a 5 s call limit and 3 retries.
  - A TLS 1.2-or-later options helper (`store/tls.ts`, Q3 A).
- **Build side** (`build/`, `ids/`, `publish/`)
  - Grouping (BR2), money placed on lines (BR3), classing and folding (BR4), routing and check traits (BR6) and finding wording (`FindingBuilder`).
  - The finding ID is an HMAC of the session and the group key (BR2.5). The outcomes digest gives repeatability (BR1.7).
  - `RevisionPublisher` applies the section 10 attempt rules with refinements 1 to 5, the deadline handling and the R-10 revision hand-over.
- **Report and read side** (`report/`, `content/`, `letters/`, `marks/`, `session/`)
  - The Bill Breakdown (BR5), the ranking for Top 3 and the desk summary (BR9), the checks part (BR8.7 to BR8.9), the ladder (BR13.1), the glossary at first use (BR12.8) and the `ReportContent` assembler.
  - The first-look reader (BR7) and current-revision reads (BR8.6).
  - Five fixed letter templates with bereaved variants (BR10). Letters are never stored.
  - Marks (BR11.1), the checklist and the dispute pack (BR11.2 and BR11.3).
  - Session deletion and the consented extract (BR14).
- **Wording** (`wording/`, `guard/`, `checkWording/`, `format/`, `model/catalogue.ts`)
  - The text catalogue: profiles for every check ID, guidance, glossary, tips, ladder text, disclaimers and the content version.
  - The wording guard: banned words, withholding phrases, hedges and citations (BR12.1 to BR12.5).
  - `checkWording` runs on the family's device: 685 bytes gzipped, with no server imports.
  - Formatters: rupees with lakh and crore grouping, and dates with IST.
- **Classifier** (`classifier/findingClassifier.ts`): the `FindingClassifier` implementation (CN-22, CN-IF2), bound in `contracts/standins/findingClassifier.ts`.
- **Telemetry** (`telemetry/`)
  - Log labels.
  - Five alert rules in `alerts.json`: content gap; builds failing; build slow at p90 above 4,000 ms; report or letter slow at p95 above 400 ms; first look slow at p95 above 160 ms.
  - The rule evaluator with a weekly summary.

### Changes outside the unit

- **Contracts**: `operations.ts`, `shapes.ts`, the new `reportContent.ts`, `snapshotContent.ts`, `vocabulary.ts`, `units.ts`, `types/shapes.ts`, the logger and events, and the session-keyed registry (six findings-report entities, BR14.3).
  - The container now wires the real unit.
  - `contracts/standins/findingsReport.ts` and its test were deleted, because the unit replaces the stand-in.
- **bill-analysis**: `reportDetails(sessionId)` (`views/reportDetails.ts`) and `CheckResult.lineShares` in the calculation, duplicate and price checks (CN-20, R-11).
- **rules-access**: `GrievanceTimeline.step` is now the six step keys. The launch load refuses a library that is missing any of them (R-26). The fixture was rewritten.
- **Skeleton screens** (`app/_skeleton/`)
  - The report screen and the PDF use the new `ReportContent`.
  - Every segment is rendered as text (NFR7.6).
  - The "Test report" label is gone.
  - `CONTENT_VERSION` is now `text-2026.12.2`.
- **Pipeline**: see "Pipeline checks" below.
- **OpenAPI**: `openapi/family-api.json` was regenerated by its npm script. It now has the report query parameters.

## Decisions applied

- The approved plan's options Q1 to Q9, each on its recommended choice:
  - Q1: the section 9 event names;
  - Q2: `patientDeceased: false` on the stand-in route;
  - Q3: the unit's own TLS helper;
  - Q4: the report-only steps in `checks.yml`;
  - Q5: `units/findings-report/wording/`;
  - Q6: a placeholder founder ID that the release check refuses;
  - Q7: two review stops;
  - Q8: release records are left to the CI Pipeline stage, and the script fails closed until then;
  - Q9: the repository plan and visibility stay open.
- The 2026-12-08 decisions:
  - R-10: the revision travels from `buildFindings` to `buildReport`;
  - R-11: the sweep at open;
  - R-12: 256 KB items including keys and metadata.
- The founder decisions given with Group 2:
  1. Step 3 is counted as done and `functional-spec.md` is not touched (see "Step 3 notes").
  2. The shadow-check label is "Not yet available"; the catalogue digest change is expected.
  3. The 20,000-line build is timed and recorded, failing only above the 60 s step limit. The 2,000-line target stays at 5 s p90.
  4. The founder ID stays a placeholder that the release check refuses.
  5. The check lists, the letter placeholders and the five letter wordings stay as proposed (listed under "Items for the founder").
  6. Releases with real bills need a new approved accuracy run (see "Rules digest").

## Change notes CN-19 to CN-23 (`inception/contract-design/contract-summary.md`)

- **CN-19 (C11)**: the functional-spec section 15 changes plus R-10. `buildFindings` returns `{ findingIds, revision }`, and `BuildReportInput` takes `revision`, a positive whole number. The R-10 revision field is documented here.
  - It also covers the new `FirstLook` fields (optional, R-24), `ReportContentInput`, the section 14 `ReportContent` shape (`schemaVersion` 1), the five `LetterType` values, `GeneratedLetter`, `WordingProblem` and the typed consented extract.
- **CN-20 (C10)**: bill-analysis `reportDetails` and the optional `CheckResult.lineShares`.
- **CN-21 (C13)**: `GrievanceTimeline.step` becomes the enum of six step keys.
- **CN-22**: `FindingClassifier` (CN-IF2, numbered as R-17 asks).
- **CN-23**: the logger events and labels: `fieldName`, `templateId`, `stepKey`, `runPurpose`, `letterType`, the section 9 events, three counts and `revision`.

### Step 3 notes

- Step 3 is ticked as done, on the founder's decision.
- The R-10 revision field is documented in CN-19.
- The dated "Code Generation change" note beside functional-spec section 15 was **not** written, because the approved design files are locked. `functional-spec.md` is unchanged.

## Rules digest and the accuracy-run consequence

- `scripts/lib/logic-digest.mjs` `LOGIC_PATHS` now also lists these findings-report paths. A change to any of them counts as a rules change (NFR16.1):
  - the four build folders `build/grouping`, `build/money`, `build/classing` and `build/routing` (Step 25);
  - since the review fixes (R-02): `build/screening`, `build/lineIndex.ts` and `classifier`;
  - since Step 29 (founder decision 2): `contracts/server/vocabulary/vocabulary.ts`, whose `CATEGORIES` order breaks ties between categories.
- `wording/profiles` was listed after R-02 and is no longer listed since Step 29 (founder decision 1): each check's default category now lives in `build/screening/defaultCategories.ts`, so a wording-only profile edit is not a rules change.
- The check-logic digest is now `9ec6ba5660db766faa023f08ac2fd78cd822ae44c7ac24825548f56a35eb9de2`. It was `0d6a2e6c…5180` after Step 25 and `e90d2ea3…f636` after the review fixes. It changed for four reasons:
  - the new paths;
  - the bill-analysis `lineShares` change in digest-listed check files;
  - the review fixes R-02, R-03 and R-05 in digest-listed files;
  - Step 29: the default-category table and the screening and classifier changes, the vocabulary file added, and the profiles removed.
- **Any release that handles real bills needs a new approved accuracy run** for this digest.
- `scripts/lib/approved-runs.mjs` allows real bills in production only when an approved run carries the matching `checkLogicDigest` and `findingsReportExercised: true`. Until accuracy-runner writes that field, no real-bill release is possible (R-17).
- On pull requests, `checks.yml` writes a report line: "rules change: an approved accuracy run is needed before a real-bill release".

## Pipeline checks (`.github/workflows/checks.yml`)

- The checks job gets `contents: read` and `pull-requests: read` permissions, and checks out with `fetch-depth: 0`.
- **Wording approval (report only)**: on pull requests it runs `scripts/check-wording-approval.mjs` in report mode. The step never blocks and writes to the job summary.
- **Rules change report**: reads `LOGIC_PATHS` and writes the report line on a rules change.
- The accuracy-runner path filter now includes `units/findings-report/`.
- A new `findings-report-performance` job:
  - runs only when its paths change;
  - uses the short form, and the full form nightly;
  - keeps its artifact `perf-results/findings-report.json` for 30 days.
- `perf-results/` was added to `.gitignore`.

### The wording approval script (`scripts/check-wording-approval.mjs`)

- Release mode fails closed (exit 1) when any of these is true:
  - a protected wording path changed without the founder's approving review on its merged pull request;
  - the founder ID is the placeholder;
  - the previous release record or baseline is missing (R-15);
  - the workflow, script or founder-file hash changed.
- For the first release, the range starts at the first commit and the founder ID is read from `founder.json` at the release commit (R-18).
- Report mode always exits 0.
- It uses Node built-ins only.

## Verification (Node v24.19.0)

| Check | Result |
|---|---|
| `npm run lint -- --max-warnings=0` | Pass |
| `npm run format:check` | Pass |
| `npm run typecheck` | Pass |
| Full Jest with coverage (after Step 29) | 161 suites; 2,616 passed, 1 skipped; all files 94.03% lines (floor 80%) |
| Unit-scoped coverage (after Step 29) | 97.22% lines over `units/findings-report/` (6,039 of 6,212); `build/screening` 100%, `classifier` 100%, `wording/profiles/define.ts` 100% |
| Unit-scoped coverage (after the review fixes) | 97.19% lines over `units/findings-report/` and `logic-digest.mjs` |
| Unit-scoped coverage (Step 27) | 97.06% lines; `check-wording-approval.mjs` 95.77%, `approved-runs.mjs` 100% |
| `openapi:check`, `check:client-import`, `check:logic-digest` | Pass; digest `9ec6ba56…9de2` |
| Playwright on a fresh production build (`NEXT_TELEMETRY_DISABLED=1`, after Step 29) | 38 of 38 pass |
| Performance, short form (after Step 29) | 8 of 8 pass (figures below) |
| Traceability sensor | Pass (223 IDs: 198 OK, 5 Deferred, 20 N/A) |

The one skipped test predates this unit: the rules-access FULL timing test, which runs only in its full mode.

### Performance figures (short form, store delay 2 ms, phone slowdown 6x)

These are the figures from the rerun after Step 29.

- **2,000-line build**: p90 133 ms. The target is 5 s.
- **20,000-line build**: 875 ms, storing 7.58 MB. It is recorded only and would fail only above the 60 s step limit.
- **Report payload, gzipped**:
  - 2,000 lines: 32,673 bytes;
  - 5,000 lines: 74,316 bytes;
  - 20,000 lines: 284,467 bytes, which is close to the 300 KB figure. It is recorded only, because the 300 KB limit applies to 2,000 lines.
- **Under load**: the report read p95 is 26 ms and the first look p95 is 3 ms.
- **`checkWording` on the phone profile**: 3.2 ms for 5,000 characters. The limit is 50 ms.
- **Alerts**: every rule fires on its trigger and clears afterwards.

## Review fixes (`reviews/review-01.md`, R-01 to R-05, on the founder's request)

### R-01: a read that overlaps a publish (`content/readCurrent.ts`, `session/sessionData.ts`)

- The problem: the pointer, header and chunk reads are separate store calls. A newer build can publish and delete the revision a read is following between them.
- The fix: when the header or the chunks give NOT_FOUND, `readCurrent` reads the pointer again and follows the new `current`, up to `READ_ATTEMPTS` (3) times.
- A read that is still overtaken after the third attempt gives the retryable `STORE_UNAVAILABLE` (HTTP 503). NOT_FOUND now means only that the pointer names no revision.
- `consentedExtract` therefore never turns an overlap into an empty list. It is empty only before any report.
- `reportContent`, `setMark` and `generateLetter` share this read, so they gain the same behaviour.
- Tests: `tests/unit/findings-report/read/readDuringPublish.test.ts`.
  - The header or the chunks are deleted mid-read, and the read follows revision 2.
  - The extract taken during the publish equals the extract taken after it.
  - Every attempt is overtaken: the read gives `STORE_UNAVAILABLE` after 3 pointer reads, for both the read and the extract.
  - NOT_FOUND is kept before any report.
  - 30 seeded interleavings of a publish with reads and an extract, using the existing interleaving scheduler.

### R-02: the check-logic digest gap (`scripts/lib/logic-digest.mjs`)

- `LOGIC_PATHS` gains four paths:
  - `units/findings-report/build/screening`: the new shared module holding the input check, `categoryOf` and the wording-free withholding checks (see R-05);
  - `units/findings-report/build/lineIndex.ts`;
  - `units/findings-report/classifier`;
  - `units/findings-report/wording/profiles`, which then held each check's default category (removed again in Step 29, below).
- Also found on the classify path: `FAMILY_DOCUMENTS` sets the route (BR6.5) but lived in `wording/labels.ts`. It now lives in `build/routing/checkTraits.ts`, which is already in the digest; `labels.ts` re-exports it, so its value and the content version are unchanged.
- Tests (`tests/unit/bill-analysis/build/scripts.test.ts`):
  - the digest-path test lists the new paths and files;
  - a new test follows every runtime import from the classifier through the unit and fails if any reached file is outside the digest.
- Three named files are allowed outside the digest, each with its reason: `boundary.ts` (no logic), and `format/dateTime.ts` and `wording/labels.ts` (used only for location text).
- The digest after R-02 was `e90d2ea308c1a8d150efdbb2c650f2d5ec584e2a36307c7563ebfd1c5cedf636`; Step 29 replaced it (below).
- The two points left open by R-02 (the profiles in the digest, and the vocabulary file outside it) were decided by the founder and built in Step 29.

### Step 29: the founder's two digest decisions

- **Founder decision 1: each check's default category is rules code, not wording.**
  - New `units/findings-report/build/screening/defaultCategories.ts`: `DEFAULT_CATEGORIES` (all 33 check IDs) and `defaultCategoryOf(checkId)`, which gives `undefined` for an unknown ID, inherited object keys included.
  - The `category` field was removed from all 33 entries in `wording/profiles/index.ts` and from `ProfileText` in `define.ts`. `defineProfile` fills `CheckProfile.defaultCategory` from the table and fails at load for a check the table does not list.
  - `categoryOf(f, index)` reads the table (fallback "Other"); it no longer takes a profile.
  - `screenFinding(f, index, hasProfile)` takes a yes/no instead of the profile, and its result no longer carries the profile. The build passes whether it has wording for the check; the classifier passes whether the table lists it. The classifier therefore no longer imports `wording/profiles`.
  - `wording/profiles` was removed from `LOGIC_PATHS`.
  - Test `tests/unit/findings-report/build/defaultCategories.test.ts`: a fixed table of the 33 values taken from the profiles before the move. Every check is compared with it through the table, `defaultCategoryOf` and the catalogue profile; the table's keys equal the bill-analysis check IDs; `categoryOf` with no line money gives the table value, and "Other" for an unknown check; `defineProfile` refuses an unlisted check.
  - The import-walk test now also asserts that the classifier reaches no `wording/profiles` file and does reach `defaultCategories.ts`.
- **Founder decision 2: `contracts/server/vocabulary/vocabulary.ts` is in the digest**, because the `CATEGORIES` order breaks ties in `categoryOf`. The digest-path test asserts it is listed, that it is the only `contracts/` file listed, and that no wording path is listed.
- What did not change: every category value (the test above), `CheckProfile.defaultCategory` in the catalogue schema, and so the content version (its test passes unchanged). The R-01 to R-05 fixes are as built.
- **The new digest is `9ec6ba5660db766faa023f08ac2fd78cd822ae44c7ac24825548f56a35eb9de2`.**

### R-03: the breakdown and a bill outside the case total (`report/breakdown.ts`, `build/lineIndex.ts`)

- Decision: flagged line money, both shown and withheld, is now counted only on bills in the case total, the same bills as the read lines (BR5.3).
- A finding on a checked bill outside the case total keeps its own amount in the findings part, but its line money is not in the Bill Breakdown or in the summary's reconciled total, which comes from the breakdown.
- It therefore no longer understates Explained or triggers the credit note.
- `LineIndex` gains `inCaseTotal(lineId)`, and `positiveLinesTotal()` now counts the same bills.
- The rule is applied in the three-part case (no total read, BR5.7) too, so the breakdown always describes the case total.
- Tests (`tests/unit/findings-report/report/breakdown.test.ts`, four new), using a final bill in the total and an interim bill outside it:
  - a flagged line on the interim bill leaves Explained at ₹1,000;
  - no credit note is given for money outside the total;
  - a case-total finding is still counted, and a withheld one on the interim bill is left out;
  - the three-part case.

### R-04: publisher exits (`publish/revisionPublisher.ts`)

- (a) When `buildReport` cannot read the header, it now deletes its own revision, best effort.
  - The exceptions are NOT_FOUND, where there is nothing to delete, and SESSION_INVALID, where the session deletion clears it.
  - `deleteRevision` never deletes the current revision.
  - A failed clean-up is logged with `store.call.failed`, as before.
- (b) A sweep at open that fails with anything other than SESSION_INVALID is logged with the existing `store.call.failed` event: `step: "report"`, the revision and the code only, with no bill content. The build carries on, because the next open sweeps again.
- Tests (`tests/unit/findings-report/publish/publisher.test.ts`, four new):
  - the header-read failure deletes the build's own revision and keeps the served one;
  - a failing clean-up is logged and the served revision stays;
  - a revision that does not exist gets no clean-up;
  - a failed sweep is logged with exactly `code`, `revision` and `step`, and the build still publishes.

### R-05: classifier and build share the withholding checks (`build/screening/screening.ts`)

- `screenFinding(f, index, …)` (since Step 29 it takes `hasProfile`, a yes/no) holds the wording-free withholding checks in the build's order: missing profile, no line shares on a charge, no evidence, no required reference, and an amount that is not its shares plus its unallocated difference.
- It returns the references and the category, or the refusal.
- `buildFindingsFrom` and `classify` both call it, and nothing is copied.
- `validateBuildInput` and `categoryOf` moved to the same module; `findingBuilder.ts` re-exports them.
- Checks that need the wording (a missing fact, a guard refusal) stay in the build only, because the classifier has no wording (CN-22). The CN-22 row in `contract-summary.md` now states this behaviour.
- Tests (`tests/unit/findings-report/read/lettersAndSession.test.ts`, two new):
  - on one input with a kept finding and three findings withheld for line shares, evidence and reference, the classifier scores exactly the build's kept findings and none of its withheld ones;
  - `screenFinding` refuses each case in order.
- The amount check cannot fail on a result the money step built, because shares are cut back to the amount, so it is shown on a hand-altered finding.

## Departures from the plan

1. `FindingsReportDeps` has no logger: the unit logs through the contracts logger directly.
2. The container uses a timelines adapter over rules-access.
3. Return codes:
   - `setMark` answers `NOT_FOUND` after deletion;
   - `/api/report` answers 404 before any job and 409 while the report is being prepared.
4. The literal-text end-to-end test feeds `/api/report` a synthetic markup fixture through route interception, because the hospital name is not part of `ReportContent`.
5. `firstLookReady` is still set on full runs.
6. A defect in `reportBuilder` timelines was fixed: 6 false `timeline-missing` events.
7. `CHECK_WORDING_CHUNK_MARKER` was added to `checkWording/index.ts` so the chunk can be found in the build.
8. Two Playwright checks are written but held, with an annotation, until family-ui builds `/letters/billing-query-list`:
   - the letter half of `literal-text.spec.ts`;
   - `letter-chunk.spec.ts` (gzip level 6, 15 KB budget).
9. The architecture text check uses a sentence heuristic. An internal reason inside `fail(...)` or `new Error(...)` is allowed.
10. The approval script defaults to the tag pattern `v*` and assumes a previous-record format, `{ wordingApproval: { founderGithubAccountId, hashes } }`, until Q8 is settled.
11. The alert evaluator's refusal message is "unknown event".
12. The flaky Group 1 publisher retry test was fixed: the retry's build is now marked busy on the fake clock.
13. The performance job uses a 2 ms simulated store delay.
14. In Step 28, a BR12.11 test was added to `tests/unit/findings-report/wording/catalogue.test.ts`. It checks for no advertisement or referral link, and that any web address in the catalogue is a government site. No test covered BR12.11 before.
15. In Step 29, `CheckProfile.defaultCategory` was kept in the catalogue schema and is filled from the rules table, rather than removed. This keeps the catalogue shape and the content version unchanged; the value can no longer be set from the wording.

## Deferred items and follow-ups

- **Carried as Deferred**:
  - AC3.3.2, AC3.3.3 and AC5.2.4: whole-pipeline timings, measured in Build and Test;
  - NFR7.9: the third-party security test must cover this unit's stores and the C1 report, first-look, mark and letter routes;
  - NFR9.1: no real bill reaches these stores until the founder decides data residency (OQ1).
- **family-ui (U8)**:
  - the C1 first-look, mark and letter routes, and the real report, first-look and letter screens;
  - the no-raw-HTML lint rule;
  - switching on the letter-page chunk check and settling its compression level with the host's (R-16);
  - the network-capture test for edited letters;
  - passing the real audience;
  - the US5.4 and US5.11 PDF and share behaviour;
  - the US6.3 sentence saying the product does not contact anyone (AC6.3.2). No catalogue text in this unit says it yet.
- **case-processing (U5)**:
  - call `buildFindings` only when at least 50 s of the step remain;
  - pass `revision` to `buildReport`;
  - alert on failed or timed-out build steps;
  - run a first look with purpose `first-look`.
- **session-privacy (U2)**: expose `patientDeceased` through `resolveSession`.
- **accuracy-runner**:
  - score finding classes through `FindingClassifier`;
  - write `findingsReportExercised` into run logs and approved-run entries.
- **CI Pipeline stage**:
  - the release workflow with the section 1.1 additions;
  - durable release records and conformance entries (Q8, R-15);
  - `.github/CODEOWNERS` and the `main` rule;
  - the `store-acceptance` workflow;
  - the post-deploy probe.
- **Environment Provisioning**:
  - the real store client using `store/tls.ts`;
  - the conformance suite against staging;
  - the acceptance checklist;
  - region and encryption checks;
  - alert routing.
- **Sign-off corrections** (cicd-pipeline section 8):
  - NFR1.1 (the 20,000-line target), NFR16.1, NFR17.2 and NFR18.3;
  - NFR Design sections 1 and 14 (1 MB becomes 256 KB, R-12);
  - the Next.js version in `tech-stack-decisions.md` (16.4.6);
  - TS-9's "page-size report", replaced by the Step 22 and 23 checks.

## Items for the founder

1. **Founder GitHub ID**: supply your numeric GitHub account ID for `units/findings-report/wording/founder.json`. Until then, the release check refuses (Q6).
2. **Wording approval**: approve the pull request that carries the wording folder (`units/findings-report/wording/`). Review these as proposed:
   - the check lists;
   - the letter placeholders (`[Your name]`, `[Your phone or email]`, `[Patient name]`, `[Hospital name]`, `[Bill numbers]`, in `units/findings-report/wording/labels.ts`);
   - the five letter wordings in `units/findings-report/wording/letters/templates.ts`: `itemised-bill-request`, `billing-query-list`, `implant-package-request`, `revised-bill-or-refund` and `grievance-escalation`, each with its bereaved variant.
3. **Residual risk**: record your acceptance of `process:wording-approval-admin-bypass` in `security/accepted-findings.json`, using the fields `id`, `reason`, `acceptedOn` and `expiresOn`, with a date and a reason, expiring within 90 days.
4. **Accuracy run**: any release that handles real bills needs a new approved accuracy run for digest `9ec6ba5660db766faa023f08ac2fd78cd822ae44c7ac24825548f56a35eb9de2`, because of the bill-analysis `lineShares` change, the digest-path changes, the review fixes and Step 29.
5. **Digest scope (review R-02)**: decided by you and built in Step 29. The default categories are rules code in `build/screening`, `wording/profiles` is out of the digest, and `contracts/server/vocabulary/vocabulary.ts` is in it. Nothing is left to decide.
6. **Release records (Q8)**: choose where release records are stored durably. Until then, the approval script fails closed in release mode.
7. **The one commit**: commit Groups 1 and 2, the review fixes and Step 29 together.
