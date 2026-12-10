# Code Generation Questions — bill-analysis (U4), Bolts 2 to 10

This unit carries milestone M2 of the Bolt plan (`inception/delivery-planning/bolt-plan.md`): nine Bolts, from the reader-neutral adapter and digital PDFs (Bolt 2) to the package and document checks (Bolt 10). It replaces the bill-analysis stand-in from Bolt 1. Almost everything the code needs is decided in this unit's design stages; the four questions below are the only open choices.

## Already settled (not asked again)

- Libraries and patterns: zod 4 schemas, the contracts allow-list logger, `Result` everywhere, BigInt money arithmetic, WebCrypto AES-256-GCM for the six restricted values, fast-check property tests, pinned model checksums (`construction/bill-analysis/nfr-requirements/tech-stack-decisions.md`, TS-1 to TS-8).
- Deterministic catalogue matching with no AI after reading; low-confidence lines 0.85 for numbers and dates and 0.70 for text; ₹1.00 calculation tolerance; calendar days including both ends; 18 launch, 8 document, 5 shadow checks plus CLN-01 and CON-03 (Functional Design Q1 to Q8).
- Free self-hosted reader first, paid only if it misses NFR4; zero-retention only; identifiers encrypted in the app (NFR Requirements Q1 to Q3).
- A warm, recycled pool of six reader processes, 200 pages each; whole session documents per write (NFR Design Q1, Q2).
- Reader image built in the automatic checks from pinned, checksum-verified files; reader tests only on reader-related changes and nightly (Infrastructure Design Q1, Q2).
- Test-after with Jest and Playwright, Comprehensive strategy, 80% line coverage; synthetic bills only (team practice).
- Rule data comes from a fixture snapshot with synthetic values until rules-access (U9) is built (Functional Design section 16).
- No commits, pushes or branches are made by me; committing follows the team rule.

## Q1. How the nine Bolts are built and handed to you

Each Bolt is meant to merge on its own within one to two days (team practice). Building all nine in one pass would give one very large change to review; stopping after every Bolt gives nine stops.

A. (Recommended) Build in three groups with a stop after each, so you can review and commit: group 1 reading (Bolts 2 and 3), group 2 the bill model (Bolts 4 to 6), group 3 the checks (Bolts 7 to 10). The code summary lists files per Bolt, so each Bolt can still be its own pull request. Reason: each stop is a reviewable size, and the riskiest part (reading) is checked before anything is built on it.
B. Build all nine Bolts in one pass, grouped by Bolt in the code summary, as Bolt 1 was. Reason: one build and one review, but a very large change.
C. Build Bolt by Bolt with a stop after each of the nine. Reason: closest to one pull request per Bolt, but nine stops.
X. Other (please specify)

[Answer]: A

## Q2. Which free reader engines are built in Bolts 2 and 3

The design names two free candidates, PaddleOCR and tesseract.js, to be compared in a trial on synthetic bills in Bolt 3 (OQ8). Digital PDFs are read from their text layer with pdf.js either way.

A. (Recommended) Build the isolated reader process with tesseract.js as the working engine (JavaScript only, so the reader image needs no Python), and add PaddleOCR as a second, trial-only engine in its own image for the Bolt 3 synthetic trial. Reason: the Bolt 3 trial needs both candidates, and the everyday image stays small and Node only.
B. Build only tesseract.js now, and add PaddleOCR later only if tesseract.js misses the reading targets. Reason: less work now, but the Bolt 3 trial compares one candidate.
C. Build PaddleOCR as the working engine and tesseract.js as the trial-only one. Reason: PaddleOCR is often more accurate on printed tables, but the image needs Python.
X. Other (please specify)

[Answer]: A

## Q3. How much of the reader pipeline is added to the automatic checks now

Infrastructure Design describes the always-reporting `reader-checks` job, the nightly run, image signing and publishing, and a release workflow. Nothing is published or released until hosting is decided, and the CI Pipeline stage runs after all units.

A. (Recommended) Add now what checks a merge: the `reader-checks` job (image build and Trivy scan without publishing, isolation tests, the short performance run) and the nightly run. Leave signing, publishing, the `publishedDigest` follow-up and the release workflow to the CI Pipeline stage. Reason: every merge is still tested, and the publishing loop the last review found (R-04) is designed once, where publishing actually starts.
B. Add everything now, including publishing and the release workflow. Reason: complete, but publishing has no consumer before hosting, and R-04 must be settled now.
C. Add none of it now; run the reader tests by hand until the CI Pipeline stage. Reason: least work, but reader changes could merge untested.
X. Other (please specify)

[Answer]: A

## Q4. The open review points from this unit's design stages

The earlier reviews left points open (they passed with them). Following the project rule, they are listed here so they are not lost. Each has one proposed resolution:

| Point | Proposed resolution in this plan |
|---|---|
| Functional Design R-12: the basis of `grossTotal` | `grossTotal` is the bill's printed total before bill-level discounts. CAL-03 passes when either the sum of line gross amounts or the sum of line net amounts, plus round-off, matches it within `calculationTolerancePaise`; a finding names both differences. The unassessed amount uses the basis that matched, or gross when neither did. New scenarios S16 (line-level discount) and S17 (line-level tax), each with and without an unread line. |
| Functional Design R-13: low-confidence times | A time below its low line is never compared (no DOC-04 guidance from it) and never waits for a confirmation. |
| Functional Design R-14: bill stage absent | Interim bills beside a final bill are reference-only, and no stage mismatch is flagged. One test. |
| Functional Design R-15: which tolerance | The package price, carry-in matching and DUP-07 use `calculationTolerancePaise`. The pack limit is the per-unit ceiling with GST times the pack size, rounded once at the end. |
| NFR Requirements R-10: contracts adapter test | The contracts test that only the recorded-output adapter is wired applies to the code-test tier only. A self-hosted reader is approved for real bills only when NFR4.1 and NFR9.1 are both met. |
| NFR Requirements R-11 and R-12: trial and probe | The trial's pass conditions add "runs with no network and loads models from local files". A probe succeeds when the answer arrives within 22 s (PDF) or 45 s (photo) and matches the recorded reading of the synthetic probe page. Worker availability is owned by case-processing. |
| NFR Design R-04: multi-page PDF | The reader process counts the pages and refuses a multi-page PDF with `VALIDATION_FAILED`; tested. |
| NFR Design R-07: trace wording | The code traceability names the conditional-write, sweep and TLS code; the wording fix is noted at the NFR Design approval. |
| NFR Design R-10: logger events | Distinct event names (`bill_model.lines`, `bill_model.unmatched`); new events added to the contracts closed list; bill-analysis registers its value checks with the logger, so the contracts unit does not import this unit. |
| NFR Design R-11: probe minutes | A minute with no real success and no idle process is left out of the count, with an alert if more than 1% of a day's minutes are left out; with two workers, the reader is up in a minute when either succeeds. |
| Infrastructure Design R-09: Trivy accepted findings | Accepted image findings use the ID `trivy:<vulnerability ID>:<package>`, checked by a new results check like the CodeQL one. |
| Infrastructure Design R-10: release record | Deferred with publishing and releases to the CI Pipeline stage (Q3 A); the tag rule applies to production only. |
| Infrastructure Design R-11 and CN-IF1: key retirement | A key is retired when a newer key becomes current (secret-store metadata); the retirement process destroys it only after 24 hours retired and with an empty usage index. Its identity may read the index and delete keys. It is a separate entry point with its own tests. CN-IF1 is shown at the NFR Design approval. |
| Infrastructure Design R-04: digest loop | Deferred with publishing (Q3 A). |

A. (Recommended) Apply these resolutions in this plan, and show each one that changes design text at that stage's approval. Reason: every point gets a decision and a test now, and nothing is changed behind an approved design without you seeing it.
B. Leave them all for you to decide at the stage approvals, and build without them. Reason: nothing changes now, but the code would carry the known gaps.
X. Other (please specify)

[Answer]: A

## Summary of answers

Answers used for the bill-analysis code plan. During code generation the workflow records only the Plan Approval below, so approving the plan also confirms this summary.

- Q1, how the Bolts are built: three groups with a stop after each for your review and commit: reading (Bolts 2 and 3), the bill model (Bolts 4 to 6), the checks (Bolts 7 to 10); files listed per Bolt (A).
- Q2, reader engines: tesseract.js as the working engine in the isolated reader process, pdf.js for text layers, and PaddleOCR in its own trial-only image for the Bolt 3 synthetic trial (A).
- Q3, the reader pipeline: the always-reporting `reader-checks` job (build and Trivy scan without publishing, isolation tests, short performance run) and the nightly run now; signing, publishing, the digest follow-up and the release workflow at the CI Pipeline stage (A).
- Q4, open review points: the listed resolutions are applied in this plan, and each one that changes design text is shown at that stage's approval (A).
- Applied directly: the unit's code lives in `units/bill-analysis/` and the reader program in `reader/`, both server-only; no commits are made on your behalf.

## Plan Approval

Approve this exact plan (`code-generation-plan.md`, including its Testing Contract) and the unit test instructions (`unit-test-instructions.md`) for the bill-analysis unit?

[Approval Fingerprint]: sha256:v3:0316213b9a177b4cac60e61f6fd241316d542aa4048b44f93e2073275e6c9034
[Planned Source]: c3f9d09247efea80f0fce0a80fed9711e6b992f43d699a92ed0e7f092cf056ce

- Approve Plan
- Request Changes

[Answer]: Approve Plan
