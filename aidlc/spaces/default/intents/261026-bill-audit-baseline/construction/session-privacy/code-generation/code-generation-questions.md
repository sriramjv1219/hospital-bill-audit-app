# Code Generation Questions — session-privacy (U2)

session-privacy is a service unit. It covers:
- the session store: the `session_privacy` schema, plus the per-owner schemas that other units use through the shared `GuardedSessionStore` library;
- the nine session routes and the probe route;
- the session service and the ending runner;
- the idle sweep in case-processing's worker;
- the operator commands;
- the configuration check and the CI additions.

It replaces the stand-in `contracts/standins/sessionPrivacy.ts`.

This file asks only what the build plan cannot take from the four approved design stages. The plan itself (`code-generation-plan.md`) and the test commands (`unit-test-instructions.md`) are written after these answers. Plan Approval follows at the end of this file.

## Sources

- Designs: `construction/session-privacy/functional-design/`, `nfr-requirements/`, `nfr-design/`, `infrastructure-design/`, with their reviews.
- Carried review points: `infrastructure-design/reviews/review-01.md` (READY, R-01 to R-11), `nfr-design/reviews/review-02.md` (R-14 to R-17, settled in Infrastructure Design Q1 A), `nfr-requirements/reviews/review-02.md` (R-12 `checkChunk`, settled in NFR Design Q1 A).
- Precedent: `construction/case-processing/code-generation/` (one plan built in four groups, each ending in a founder review, commit and pull request; in-memory store in the test profiles; stand-in swapped mid-build and deleted at the end).

## Carried from earlier stages

The Infrastructure Design review passed (READY), but it left two Major and nine Minor points. The design files are frozen, so the fixes go into this plan. Q1 asks how.

- **R-01 (Major):** the blocking configuration check before the migrations also checks role rights, but those roles don't exist until the migrations run. The first deploy would fail, and a rollback could be blocked.
- **R-02 (Major):** on a host without `after()`, the ending runner's own `after()` calls throw, and the outcome-hook write before the answer has no time limit.
- **R-03 to R-11 (Minor):**
  - R-03: the CI PostgreSQL allows 100 connections, but the check expects 200.
  - R-04: owner migration logins lack `CREATEROLE`.
  - R-05: no runner is named for the staging check.
  - R-06: the nightly failure issue's title is wrong.
  - R-07: the database job's path filter is incomplete.
  - R-08: the connection headroom adds up to 203 against a limit of 200.
  - R-09: the post-deploy output could print session IDs and the cookie.
  - R-10: no production metric for expired-row removal or the connection count.
  - R-11: two statement-sampling log settings are missing.

## Already settled (not asked again)

- **Testing.**
  - Test-after, Comprehensive strategy.
  - 80% line floor; Jest through `next/jest`, Playwright for end-to-end tests, and the `database` job for the PostgreSQL tests (`team.md`).
  - Synthetic data only.
- **Store and roles.**
  - The session server, schemas, roles, limits and whole-server copy settings (Infrastructure Design Q1 to Q4, all A).
  - The configuration check blocks staging and production deploys; console-only settings go on a hand checklist (Infrastructure Design Q3 A).
  - `after()` is "preferred", with the sweep fallback (Infrastructure Design Q4 A).
- **Contract and cross-unit changes.**
  - Change notes CN-SP1 to CN-SP17.
  - The boundary's `deadlineMs`, `resolvePurpose` and `onOutcome`.
  - `checkChunk` in document-intake (NFR Design Q1 A).
  - The feedback-insights record-write change.
- **Hosting and deploys.** Nothing is deployed until hosting is decided. The release workflow itself lands in the CI Pipeline stage; this unit builds the check script and its CI step.

### Applied directly as plan decisions

- The NFR Design fixes R-14 to R-17 already settled in Infrastructure Design Q1 A. The plan builds each one with the test that design names.
- Next.js 16 guides are read before each route and `after()` step (`team.md`).

## Q1. How the plan handles the carried Infrastructure Design review points

A. (Recommended) Build every reviewer fix into the plan, each with its test:
- R-01: split the check into a pre-migration mode (server settings, replicas, connection limit, setting overrides) and a post-migration mode (role rights). On a rollback, the role check fails only on missing rights; extra rights from a later release don't block.
- R-02: the same start-up setting guards every `after()` call. Without `after()`, attempts are left running and not registered. The before-answer hook is capped by what is left of the route deadline, and the count is dropped on timeout. Add an end-route test in this mode with a stalled counter write.
- R-03: the shared test-database start script sets `max_connections` and the logging settings.
- R-04: the bootstrap grants the owner migration logins `CREATEROLE`, and the infrastructure code sets each login's credential.
- R-05: the merge-triggered staging deploy job runs the check for staging, with the same wording everywhere.
- R-06: the session-privacy nightly job gets its own failure issue step, and the release gate reads that job's last passing run.
- R-07: the path filter watches `contracts/` as a whole, plus the test-database script.
- R-08: the connection minimum is raised to 250, with room for bill-analysis and findings-report as owners.
- R-09: `stuck-endings` is run by hand only, with a count-only mode for automation; the cookie check asserts attributes without printing the value.
- R-10: the sweep logs per-run removed and failed counts for expired rows, with an alert threshold; the connection count is read from the server product's own view.
- R-11: add `log_min_duration_sample = -1` and `log_transaction_sample_rate = 0` to the settings and the check.

Reason: each fix is small and named by the reviewer, and building them now keeps them from reaching Build and Test unfixed.

B. Build only the Majors R-01 and R-02 now, and leave R-03 to R-11 for Build and Test and the CI Pipeline stage.

C. Build R-01, R-02 and the code-side Minors (R-04, R-08, R-09, R-10, R-11) now; leave the CI-only Minors (R-03, R-05, R-06, R-07) to the CI Pipeline stage.

X. Other (please specify)

[Answer]: A

## Q2. How the build is split

A. (Recommended) One plan, built in four groups. Each group ends with your review, your commit and a pull request:
- 1: foundations (schema, store, shared library, settings);
- 2: service, ending runner and routes;
- 3: idle sweep, operator commands and reliability;
- 4: observability, configuration check, CI and closing.

Reason: this matches case-processing, where four reviewable pull requests worked well for one builder.

B. One plan built in two larger groups, giving two pull requests.

C. One plan built in a single pass, giving one pull request.

X. Other (please specify)

[Answer]: A

## Q3. How the stand-in and test profiles are handled

A. (Recommended)
- The `test`, `skeleton` and `reader-test` profiles use an in-memory session store, and every other profile uses PostgreSQL.
- The real unit replaces the stand-in in the container in Group 2, and the stand-in is deleted in Group 4 once no test uses it.

Reason: this is the same pattern as case-processing, so unit tests stay fast while the database job covers the PostgreSQL store.

B. Replace and delete the stand-in in Group 1, and use PostgreSQL in every profile except `test`.

C. Keep the stand-in after this unit for the `skeleton` profile.

X. Other (please specify)

[Answer]: A

## Summary of answers

- Q1 A: every Infrastructure Design reviewer fix (R-01 to R-11) is built into the plan, each with its test. R-01 is built first, then R-02.
- Q2 A: one plan in four groups (foundations; service, ending runner and routes; idle sweep, operator commands and reliability; observability, configuration check, CI and closing). Each group ends with the founder's review, commit and pull request.
- Q3 A: an in-memory session store in the `test`, `skeleton` and `reader-test` profiles, and PostgreSQL elsewhere. The stand-in is replaced in Group 2 and deleted in Group 4.

Answered by the founder on 2026-12-27. The workflow allows no question receipts before the plan exists. Plan Approval below is therefore the recorded confirmation of these answers and of the plan built on them.

## Plan Approval

The build plan is in `code-generation-plan.md`: 57 steps in four groups.
- Group 1, foundations, is Steps 1 to 16.
- Group 2, service, ending runner and routes, is Steps 17 to 32.
- Group 3, idle sweep, operator commands and reliability, is Steps 33 to 42.
- Group 4, observability, configuration check, CI and closing, is Steps 43 to 57.

The test commands are in `unit-test-instructions.md`. Both files are in this folder. Approving the plan also confirms Q1 A, Q2 A and Q3 A above.

Approve this exact Code Generation plan?

[Approval Fingerprint]: sha256:v3:fc1b4238a6bfd633ef627aee57aa11485064b4568ca6f1b2da3af73cda9b1238
[Planned Source]: 793948e37476b1835434f7e549443696f7a20c543c44d8510268cd8f21611b3c

A. Approve Plan
B. Request Changes

[Answer]: Approve Plan
