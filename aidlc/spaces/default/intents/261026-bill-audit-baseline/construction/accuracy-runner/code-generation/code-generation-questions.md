# Code Generation Questions — accuracy-runner (U12), Bolt 14

This unit is Bolt 14, the second half of milestone M3 of the Bolt plan (`inception/delivery-planning/bolt-plan.md`). It is the offline runner that measures line-reading accuracy and finding precision on synthetic bills and writes the strict result file (C5). Its demo is accuracy figures per check. Almost everything the code needs is decided in this unit's three design stages. The four questions below are the only open choices.

## Already settled (not asked again)

- Two parts: a launcher on the Mac (`npm run accuracy:run`) and a runner inside a container with no network, a read-only root and three writable places (`/out`, `/reader-tmp`, `/dev/shm`). Docker's defaults otherwise: no memory, CPU or process limits (NFR Design section 1, Q3 B, Q3a A).
- Only bills proven synthetic run: every file of a bill is regenerated from `generator-inputs.json` and compared byte for byte. This build has no real-bill path at all (NFR7.2, NFR9.1).
- Scoring: one-to-one line matching on the cell set, with empty cells dropped; finding precision on the LabelledBill through `runChecksOnLabelled`; the admitted-bill table; the empty-case values (NFR Design section 4).
- Result file, write order, fingerprint, run log, detailed report in `local-only/`, pruning and exit codes 0, 2 and 1 (NFR Design sections 5 and 6, Infrastructure Design monitoring).
- The image: `accuracy-runner/Dockerfile` in three stages on the reader image's pinned bases, the runner and generator bundled with esbuild, the reader unbundled; a path-filtered `accuracy-runner` job in the automatic checks, with a Trivy scan and the container test (Infrastructure Design Q1 A, Q2 A).
- Test-after with Jest and Playwright, Comprehensive strategy, 80% line coverage, synthetic data only (team practice).
- No commits, pushes or branches are made by me. Committing follows the team rule.

Applied directly as design decisions (one sensible resolution each, listed in the plan):
- **A line "read correctly".** AC9.4.5 says a line's description matches "after normalisation". The approved NFR4.1 is stricter: every cell must match exactly. The code follows NFR4.1. That can only make the figure lower, never higher, so it is on the safe side.
- **Checks below target (AC9.4.4).** The runner does not change any check's state. The launcher's summary lists each check whose precision is below its class target (90% "Likely error", 75% "Worth asking", the class taken from the loaded snapshot) as "stays in shadow". The binding decision stays with test-set-quality's promotion step (U10), because a check goes live only with a promotion record.
- **Release record link (AC9.4.2) and real-bill refusal (AC9.4.7).** These belong to release preparation and to the later real-bill change. This build covers them only as far as the design does: the run log records the commit, versions, model checksum set and check-logic digest, so a release record can link a run, and no real bill can run at all.
- **Size of the synthetic set.** The generator makes a set of any size from a seed. The Jest tests use small fixed sets. In this build I run a set of 40 bills with the real reader in Docker once, so the demo shows real figures per check. The full 500-bill timing run (NFR4.5) is yours to run overnight with the same command, and its timing goes in the run log.
- **Planted errors.** The generator plants each issue that bill-analysis's checks look for, spread so that a 500-bill set has at least 10 bills with each issue and at least 30 without (FR16.12).

## Q1. The review points carried from the design stages

Three design stages left small points open, and the project rule is to ask how to handle them first: R-11 from NFR Design (the threat table's elevation-of-privilege row names two of the three writable places), R-10 from Infrastructure Design (add `tsconfig.json` to the job's path filter), R-11 from Infrastructure Design (copy only named folders into the image, add a `.dockerignore`, and name where the generator version comes from), and the additions Infrastructure Design listed for this stage (four run-log fields, the widened `testMatch` in `jest.reader.config.ts`, esbuild as an exact dev dependency).

A. (Recommended) Build all the code-side points now: add `tsconfig.json` to the path filter, copy only named folders, add a `.dockerignore`, take the generator version from one exported constant in `scripts/synthetic-bills/`, add the four run-log fields, widen `testMatch`, and add esbuild at an exact version. Leave the R-11 wording slip in the frozen `security-design.md` to be shown at the NFR Design stage approval, because the container test already checks all three places. Reason: every point that changes behaviour is built and tested now, and the frozen design is not edited behind the review.
B. Build the code-side points and also correct the threat-table wording in `security-design.md` now. Reason: the design text is tidy at once, but it edits a document that was frozen after its review.
X. Other (please specify)

[Answer]: A

## Q2. How Bolt 14 is built and handed to you

Bolt 14 is one Bolt, but a large one: the generator extension, the scoring, the runner and the launcher, then the image, the container test and the new job in the automatic checks.

A. (Recommended) Build it in two groups with a stop after the first for your review: Group 1 is the generator extension, the scoring, the runner and the launcher with their Jest tests (no Docker needed). Group 2 is the Dockerfile, the container test, the new job, the reader trial's move to the shared scoring, and the 40-bill demo run. You commit once, after Group 2, as one Bolt. Reason: the logic that decides the figures is checked before the container work is built on it, and the Bolt still lands as one change.
B. Build it in one pass and stop once at the end. Reason: one review, but a large change to read.
C. Build it as two Bolts, 14a and 14b, each committed on its own. Reason: two smaller merges, but Group 1 alone produces no figures, so 14a has no demo.
X. Other (please specify)

[Answer]: A

## Q3. Where the per-feature figures go (AC9.4.6)

AC9.4.6 asks for line accuracy for each Indian bill feature (lakh and crore grouping, tables across pages, handwritten notes) and for drug lines, with no threshold. The agreed result file (C5) has no field for them.

A. (Recommended) Report them in the run log and the launcher's summary only, as counts and fractions per feature. The generator tags each answer-key line with its features. A feature with no lines behind it is shown as "not measured" (handwritten notes, for example, if the generator cannot draw them yet). No contract change. Reason: they have no threshold and decide no promotion, so they do not need to travel in the result file.
B. Add them to the result file as an additive field, with a contract change note. Reason: test-set-quality could show them, but it changes the agreed contract for figures that decide nothing.
X. Other (please specify)

[Answer]: A

## Q4. Where the rule snapshot for the synthetic runs comes from

The runner reads rules only from a snapshot file exported by rules-access (NFR7.7). The internal screens that export one do not exist yet (internal-ui, U11).

A. (Recommended) Add a builder command, `npm run accuracy:snapshot`, that starts the throwaway PostgreSQL in Docker, loads rules-access's synthetic sample launch files (labelled "SYNTHETIC - NOT REAL DATA") with the existing sample loader, exports the snapshot through rules-access's own `exportSnapshotFile`, and writes it beside the test set. Reason: the file comes from rules-access's real export path, so the runner's snapshot check is exercised exactly as it will be later, and no made-up price is mistaken for a real one.
B. Build the snapshot from the sample files in memory with rules-access's snapshot builder, with no database. Reason: no Docker step, but it bypasses the export path the runner will meet later.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The exact esbuild version is the current stable release, pinned exactly when the step is written.
- Whether the real reader gives byte-identical readings on two runs is unknown until the container test runs (NFR6.1).
- Open, owner the founder, due before the first real bill: the home for real bills outside the AI assistant's reach, with the data-residency decision (NFR9.1).

## Summary of answers

Answers used for the accuracy-runner code plan:

- Q1, carried review points: build every code-side point now (path filter with `tsconfig.json`, named folder copies, `.dockerignore`, generator version from one exported constant, four run-log fields, widened `testMatch`, esbuild at an exact version). The R-11 wording slip is shown at the NFR Design stage approval (A).
- Q2, building the Bolt: two groups with a review stop after Group 1 (generator, scoring, runner, launcher, Jest tests). Group 2 adds the image, the container test, the new job, the reader trial's move to the shared scoring and the 40-bill demo run. One commit after Group 2 (A).
- Q3, per-feature figures (AC9.4.6): in the run log and the launcher's summary only, with "not measured" where no lines are behind a feature. No contract change (A).
- Q4, the rule snapshot: a builder command `npm run accuracy:snapshot` that loads rules-access's synthetic sample files into the throwaway PostgreSQL and exports the snapshot through `exportSnapshotFile` (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.

## Consolidated Summary Confirmation

Does this all look correct before I write the plan?

- Looks correct
- Request changes

[Answer]: Looks correct

## Questions raised during Group 1 (2026-12-07)

Building Steps 1 to 8 went to plan. Step 9 could not be built as written, and two points differed from the plan. The plan was revised with these answers and approved again.

### Q5. How the runner reaches bill-analysis's reading and checks

bill-analysis's public entry point cannot serve the runner. Reading a page needs its internal reader gateway and vault, the read lines go only into its store, and the approved-reader list is internal.

A. (Recommended) Add three operations to bill-analysis's C10 interface and entry point: checks on a labelled bill with no store setup, reading one page with a given reader and returning the lines, and the approved-reader lookup. Change note CN-17. Reason: all reading logic stays inside bill-analysis, and the agreed interface only grows.
B. A separate accuracy-reading interface in the contracts unit, implemented by bill-analysis, with a change note. Reason: same effect, one more interface to keep in step.
C. The runner talks to the reader program directly. Reason: simplest, but it measures the raw reader, not the code that ships.
X. Other (please specify)

[Answer]: A

### Q6. Planted issues

The generator can plant 6 of the 33 checks' issues from one bill document (CAL-01, CAL-03, CAL-07, DUP-01, LOS-01, LOS-03). The others need snapshot reference prices or a second document.

A. (Recommended) Ship Bolt 14 with these 6. List the other 27 as not measured, so they can never be promoted, and record widening the generator as a follow-up. Reason: first real figures now, the rest stay safely in shadow.
B. Widen the generator in this Bolt. Reason: every check measured, but a much larger Bolt.
X. Other (please specify)

[Answer]: A

### Q7. Do guidance results count as findings?

A. (Recommended) Yes. Every check result counts as a finding, guidance included, so DOC-06 scores precision 0. Reason: the cautious reading, so no check looks better than it is.
B. No. Leave guidance out of precision and report it separately. Reason: fairer to guidance checks, but less cautious.
X. Other (please specify)

[Answer]: A

### Q8. Where a check's class comes from (2026-12-07)

The launcher's "stays in shadow" list needs each check's class ("Likely error" 90%, "Worth asking" 75%). The rule snapshot carries no class.

A. Add a class to the snapshot's check settings. Reason: the class becomes editable rule data, but it needs a contracts and rules-access change.
B. (Recommended) bill-analysis's accuracy operations give each check's class from its own check definitions, in change note CN-17. Reason: the class comes from where the check is defined, and rules-access does not change.
X. Other (please specify)

[Answer]: B

### Q9. A refused labelled-bill file (2026-12-07)

A. (Recommended) Follow the design: the bill is `bad-file`, left out of every figure and listed in the run log. Reason: a bill whose label file is refused cannot be trusted for scoring.
B. Keep it as built: `checks-failed`, with its reading figures still counted.
X. Other (please specify)

[Answer]: A

### Q10. How the snapshot command exports the snapshot (2026-12-07)

rules-access's `exportSnapshotFile` needs a staff session signed in with a second factor. The builder's set-up path has no sign-in provider, so it can never pass that check.

A. (Recommended) Add a builder-machine export to rules-access through its command channel: ops role, access-log entry with channel `command`, like large-import and pause. Change note CN-18 on C13. Reason: it follows the existing builder commands, and the real builder will use it later.
B. Sign in through a local test sign-in provider. Reason: keeps the second factor, but needs a new development-only sign-in path.
C. Make the demo snapshot without rules-access's export. Reason: simplest, but the real export path is never exercised.
X. Other (please specify)

[Answer]: A

## Plan Approval

Approve this exact plan (`code-generation-plan.md`, including its Testing Contract) and the unit test instructions (`unit-test-instructions.md`) for the accuracy-runner unit?

[Approval Fingerprint]: sha256:v3:8755a92309718ed0ebb9173bfe1bdd86bc87bfd93512be3e82d54eadc56ca455
[Planned Source]: c3f9d09247efea80f0fce0a80fed9711e6b992f43d699a92ed0e7f092cf056ce

- Approve Plan
- Request Changes

[Answer]: Approve Plan
