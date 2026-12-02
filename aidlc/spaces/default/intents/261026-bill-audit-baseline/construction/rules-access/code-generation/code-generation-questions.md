# Code Generation Questions — rules-access (U9), Bolts 11 to 13

This unit carries the first half of milestone M3 of the Bolt plan (`inception/delivery-planning/bolt-plan.md`): three Bolts. Bolt 11 is the rule library store, versions, snapshots and the launch data path (US8.4). Bolt 12 is staff sign-in, roles and the access log (US10.2). Bolt 13 is data-only changes with approval, self-approval, and a check set live only with a promotion record (US8.1, US8.2). It replaces the rules-access fixture snapshot that bill-analysis uses today. Almost everything the code needs is decided in this unit's four design stages; the five questions below are the only open choices.

## Already settled (not asked again)

- Libraries and patterns: zod 4 strict schemas, the contracts allow-list logger and typed IDs, `Result` everywhere, `openid-client` for sign-in, Node's built-in crypto for hashing and random tokens, a small in-unit LRU cache and canonical JSON serialiser, fast-check property tests, ESLint restricted-imports for the dependency rules (`construction/rules-access/nfr-requirements/tech-stack-decisions.md`, TS-1 to TS-11).
- The store is a relational, PostgreSQL-compatible store with five roles (app, worker, retention, set-up, migration owner), numbered forward-only SQL migrations, a real PostgreSQL service container in the automatic checks, and separate provider applications per environment (Infrastructure Design Q1 to Q3).
- The pin cache, warm-up, store-down fallback, lock and approval limits, sign-in flow and step-up, access log with outbox and retention job, rate limiting and the builder's commands are as designed in `construction/rules-access/nfr-design/` (Q1 A to Q3 A there).
- Test-after with Jest and Playwright, Comprehensive strategy, 80% line coverage; synthetic data only (team practice).
- Nothing is deployed until hosting is decided; no real sign-in provider is chosen yet.
- No commits, pushes or branches are made by me; committing follows the team rule.

Applied directly as design decisions (one sensible resolution each, listed in the plan):
- **Where the code lives.** The unit's code is in `units/rules-access/` (server-only), next to `units/bill-analysis/`. Migrations are in `migrations/`, the builder's commands in `scripts/rules-access/`, and tests in `tests/unit/rules-access/` and `tests/db/rules-access/`. The shared vocabulary, the check and analysis-setting declarations and the published snapshot shapes move to the contracts unit, and bill-analysis imports them from there, with no change in meaning.
- **Contract change notes.** Every contract change gets a change note in `contract-summary.md` in the same change (contracts BR4.4): the reshaped C13 operations (`proposeChange` as a change set, `approveChange` with the step-up and self-approval reason, `setCheckLive` with the staff session, `pinSnapshot` returning `{ snapshot, usedFallback }`, `authorize`), the new typed answers `STEP_UP_REQUIRED` and `LIBRARY_BUSY`, the new ID kinds (`StaffSessionId`, `AccessLogId`), the `grievanceTimelines` field, the health route and the staff-account operations.
- **Database roles in tests.** Database tests create the five roles in a throwaway database and run the whole migration sequence; the role-permission test asserts the final permission matrix.
- **Edits to bill-analysis.** The only changes to bill-analysis are the imports of the moved vocabulary and shapes, and replacing the fixture snapshot with the real one in its integration test; its behaviour and tests stay as they are.
- **Run record flag.** `rulesFallback` is recorded by case-processing's stand-in once the contracts shape carries it; the real case-processing unit reads `usedFallback` when it is built.

## Q1. How the three Bolts are built and handed to you

Each Bolt is meant to merge on its own within one to two days (team practice). Building all three in one pass would give one large change to review; stopping after every Bolt gives three stops.

A. (Recommended) Build one Bolt at a time with a stop after each so you can review and commit: Bolt 11 (library, snapshots, migrations and launch data path), Bolt 12 (sign-in, roles, access log), Bolt 13 (changes, approval, promotion, builder commands). The code summary lists files per Bolt. Reason: each stop is a reviewable size, and the store and snapshot, which everything else sits on, are checked first.
B. Build all three Bolts in one pass, grouped by Bolt in the code summary. Reason: one build and one review, but a large change.
C. Build Bolts 11 and 12 together, then Bolt 13. Reason: two stops, but sign-in and the library are reviewed together.
X. Other (please specify)

[Answer]: A

## Q2. Which PostgreSQL the database tests use on your machine

The checks run a real PostgreSQL service container (Infrastructure Design Q2 A). On your machine both Docker and a PostgreSQL 18 installation are present. The tests create and drop their own throwaway databases and roles, so they must never touch data you care about.

A. (Recommended) Start a throwaway PostgreSQL in Docker with an npm script, using the same image and major version as the checks, with a random password and a port that is not 5432; the tests use only that. Reason: it matches the CI container exactly, cannot touch your installed server, and is deleted when the tests finish. It needs Docker Desktop running.
B. Use your installed PostgreSQL 18 with a separate test database and test roles. Reason: no Docker needed, but tests create roles at cluster level on your server, and the version may differ from the checks.
C. Use an in-process PostgreSQL in the test run (a WebAssembly build). Reason: nothing to start, but it cannot test the role permissions, which are the point of the database tests.
X. Other (please specify)

[Answer]: A

## Q3. How much of staff sign-in is built before a provider is chosen

Bolt 12 says "provider per NFR Requirements; local stand-in until chosen". The design is OpenID Connect with an enforced second factor, and the real provider is chosen with hosting.

A. (Recommended) Build the real sign-in flow with `openid-client` and all its checks (PKCE, signature, nonce, `amr`, `auth_time`, step-up bound to the session), and test it against a small fake OpenID Connect provider written for the tests and local use (a test-only server that issues signed tokens, including bad ones). The real provider is then only configuration. Reason: every security check is proved now, and nothing is thrown away when the provider is chosen.
B. Build only a local sign-in with a fixed test identity now, and the real flow later. Reason: less work now, but the checks of NFR7.2 and NFR7.14 would be untested until hosting, and a fixed identity must never reach production.
C. Build neither until the provider is chosen. Reason: nothing to throw away, but Bolt 12's demo (a signed-out request refused) could not run.
X. Other (please specify)

[Answer]: A

## Q4. How the two open design points and the flagged changes are treated while building

The Functional Design stage for all units is approved together later, and two points from this unit's review are still waiting for you: R-21 (a declaration sync inside an approval versus its own version) and R-15 (whether a threshold change on a live check drops it back to shadow). The NFR stages also flagged changes (the fallback, step-up, pause command, fifth role and others). Building must take a position on each now.

A. (Recommended) Build to the current design with these resolutions: the declaration sync is its own approval and its own library version (my recommendation for R-21); a threshold change on a live check keeps it live with a warning (the current rule, R-15); every flagged change is built as designed. All are listed in the code summary and raised at the approval step, where a change of mind is a small, isolated edit. Reason: the unit can be built and tested now, and the two points are cheap to change.
B. Wait for the Functional Design approval of all units before building. Reason: nothing built on an unapproved point, but this unit's build waits for every other unit's design stages.
C. Build only the parts not touched by any open or flagged point first (store, snapshots, accounts), and the rest after the approval. Reason: less rework risk, but it splits Bolts 12 and 13 awkwardly.
X. Other (please specify)

[Answer]: A

## Q5. How the launch reference data is produced in this build

US8.4 asks for NPPA ceiling prices, device caps, IRDAI Lists II to IV and grievance timelines to be loaded with their source and version. These are public documents, but converting them correctly (and checking each item's source, dates and owner) is careful work, and a wrong price would put wrong findings in front of families.

A. (Recommended) Build the import path and the validation now, and ship only small, clearly marked synthetic sample files (invented values, labelled "SYNTHETIC - NOT REAL DATA" in their source field) used by tests and local demos. You prepare the real files from the public sources and load them through the same import before launch; their preparation is not part of this build. Reason: the import and its checks are proved with no risk of a made-up price being mistaken for a real one, and each real item's source is confirmed by its owner.
B. Fetch and convert the real public lists in this build. Reason: the library would be launch-ready sooner, but it needs large, error-prone conversion and I cannot confirm each source, and an error would be a wrong price in production.
C. Do both: the sample files now, and a first conversion of one small list (for example the grievance timelines) as a worked example for you to check. Reason: shows the real process on a small list, with a modest amount of extra work.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The exact Docker image and PostgreSQL major version are pinned when the migration step is written (Infrastructure Design says "the same major version as the store, pinned by digest").
- The real launch data and the real identity provider are outside this build (Q3, Q5).

## Summary of answers

Answers used for the rules-access code plan:

- Q1, building the Bolts: one at a time (11, 12, 13), stopping after each for your review and commit (A).
- Q2, test database: a throwaway PostgreSQL in Docker with the same major version as the checks, a random password and a non-default port (A).
- Q3, sign-in before a provider is chosen: the real flow with all its checks, tested against a test-only fake provider; the real provider is configuration (A).
- Q4, open points: built to the recommended resolutions: the declaration sync is its own approval and version (R-21), a threshold change on a live check keeps it live with a warning (R-15), flagged changes built as designed and listed in the code summary (A).
- Q5, launch data: the import path and validation, with small synthetic sample files marked "SYNTHETIC - NOT REAL DATA"; you prepare the real files (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

## Plan Approval

Approve this exact plan (`code-generation-plan.md`, including its Testing Contract) and the unit test instructions (`unit-test-instructions.md`) for the rules-access unit?

[Approval Fingerprint]: sha256:v3:8f6a63839f0c8a5ef51c849ce5fa1f1bbc6b26e2bf8fb34288045c895e55452b
[Planned Source]: 7239cce9e7b2a44b9f4375288f28521b8497049e049291108326659b0b6c02c1

- Approve Plan
- Request Changes

[Answer]: Approve Plan
