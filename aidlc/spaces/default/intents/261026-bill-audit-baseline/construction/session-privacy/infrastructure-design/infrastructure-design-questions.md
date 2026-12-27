# Infrastructure Design Questions — session-privacy (U2)

session-privacy is a service unit. It owns the session store (the `session_privacy` schema, the per-owner schemas other units use through `GuardedSessionStore`), the session routes in the app, and the idle sweep that runs in case-processing's long-lived worker. So this stage records:

- what the session server must provide: its place, its whole-server copy settings, its roles and connection limits;
- what the app host and the worker host must provide for this unit (work after the answer, a shell for the operator commands);
- the additions to the automatic checks for the store rules, the two-process tests and the configuration check;
- the alerts and dashboard on the shared logging and alerting service.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So the needs are written as rows of the hosting checklist, not as named products. Only the gaps below are asked.

## Sources

- What has to run and be protected: `construction/session-privacy/nfr-design/` (security, performance, scalability, reliability and observability designs, `logical-components.md` section 5 "For Infrastructure Design"), with the carried points in `nfr-design/reviews/review-02.md`.
- Requirements: `construction/session-privacy/nfr-requirements/`.
- Behaviour: `construction/session-privacy/functional-design/functional-spec.md`; the SessionPrivacy component in `inception/domain-design/components.md`; C1, C6, C7 and the time-limit table in `inception/contract-design/contract-summary.md`.
- The patterns this unit follows: `construction/case-processing/infrastructure-design/` (the shared no-backup server, the worker host rows, the `database` job step) and `construction/feedback-insights/infrastructure-design/infrastructure-specification.md` (its expectations of the session store).

## Carried from earlier stages

- **NFR Design review 2 (READY)** left four Minor points open. The NFR Design files are frozen, so a fix is recorded here or in the Code Generation plan. Q1 asks which this stage settles:
  - R-14: the alert de-duplication paragraph names `alert.session-privacy.deletion-pending` where it means `alert.owner-delete-failed`;
  - R-15: a Discard waiting on another runner is not told that a session row already deleted means deletion is confirmed, so it could answer "not deleted";
  - R-16: the `next_attempt_at` filter could stop a Discard claiming a session nobody holds, and its value after a failed cancel or a sixth owner attempt is not defined;
  - R-17: the design says a pooler in transaction mode works, but it also uses named prepared statements, which many such poolers do not support.
- **Open items NFR Design left to this stage:** whether the app host runs work after the answer (`after()`); which copy settings only the product's console shows (checked by hand); how other owners clean up after a store loss (R-11, in the restore drill).
- **Points for the founder at the approval step,** not changed here: the founder items carried from Functional Design, NFR Requirements and NFR Design (security-design "Founder items carried forward").

## Already settled (not asked again)

- **The session server** is the shared PostgreSQL-compatible server of document-intake and case-processing, with backups and point-in-time history at most 24 hours (or off), replicas that apply deletions, statement logging off and terse error logging (NFR Requirements Q2 A, NFR Design Q3 A). The `session_privacy` schema and one schema per owner (first `session_feedback_insights`), each with its own roles (NFR Design Q2 A).
- **Roles:** `session_privacy_app`, `session_privacy_worker`, `session_privacy_migrate` and the check-only login `session_privacy_check`; per owner `session_<owner>_owner` (no login), `_app` and `_worker`, with their limits (security-design).
- **The worker** is case-processing's long-lived worker; the idle sweep runs there every 60 s under the run lock; start-first deploys (case-processing Infrastructure Design Q3 A).
- **Automatic checks.** Every pull request already runs `.github/workflows/checks.yml` (dependency audit and signatures, lint, format, type check, Jest with an 80% line floor, the OpenAPI check, Playwright, Gitleaks, CodeQL and the `database` job). This unit adds to that workflow and replaces none of it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`. Staging deploys on merge. Production needs the founder's approval after the checks and a post-deploy check, and every deployment has a written rollback plan (`team.md`).
- **No telemetry.** `NEXT_TELEMETRY_DISABLED=1` in every build and on every host (NFR21).
- Free tools are preferred; a paid need is said where it arises.

### Applied directly as design decisions

- **Connection limits.** The shared server's total connection limit covers every unit's role limits with room, including session-privacy's (5 per app process, 12 per worker) and each owner's (2 per app process, 5 per worker), counted for up to three workers while a deploy overlaps. The server's size row is raised to match.
- **Schema changes.** A numbered SQL sequence `migrations/session-privacy/` with its own migrations table, applied by the same migration step as the other units under `session_privacy_migrate`. The owner-schema template is applied by each owner's own migrations.
- **Secrets.** Every credential comes from the platform's secret store at start-up; nothing in the repository or the image.
- **Operator commands.** `stuck-endings` and `continue-endings` run in a shell on the worker host, reached through the host's own console with the builder's sign-in and two-step check; they print session IDs only to that terminal (FD §11, NFR Design).
- **Environments.** Local runs and automatic checks use throwaway stores and synthetic data only. Staging and production each have their own store and credentials. No real bill reaches any environment before the founder decides residency and hosting (NFR9).
- **Logging and alerting.** The same service as the other units: the closed-list events and gauges, the alerts of observability-design paging the builder, and the weekly founder summary. If its free plan has no absence, ratio or count rules, that is the paid part, stated when it is chosen.
- **External probe.** The shared probe already starts a probe session (`POST /probe/session`) every 5 minutes; no new probe.

## Q1. Which carried NFR Design points this stage settles

A. (Recommended) Settle all four here, as stated corrections the Code Generation plan applies, each with its test:
- R-14: this stage's monitoring design names the alert correctly (`alert.owner-delete-failed` raised once per ending); the stale paragraph is listed as corrected.
- R-15: a Discard or "Start a new check" waiting on another runner that finds the session row gone answers `deletionConfirmed: true`. Test: the holder finishes during the wait.
- R-16: the `next_attempt_at` filter applies to the sweep only; a family request takes a free or expired claim regardless of it. After a failed cancel, `next_attempt_at` is now plus the next wait (1, 2, 4, 8, 16 s, then 60 s); after the sixth owner attempt, it is now plus 60 s (the next sweep run). Tests for both.
- R-17: the store adapter uses unnamed statements only (no named prepared statements), so it works behind a pooler in transaction mode; `set_config(..., true)` and `pg_advisory_xact_lock` are transaction-scoped and work there too. A check test runs the store tests through a pooler in transaction mode.

Reason: each is a small, clear correction, and settling it here keeps it from reaching code unfixed.
B. Settle R-15 and R-16 here (they change behaviour), and carry R-14 and R-17 to the Code Generation plan.
C. Settle none here; raise all four at the founder's approval.
X. Other (please specify)

[Answer]: A

## Q2. How the automatic checks test session-privacy

The store rules (conditional writes, the claim, the cascading rate count, the guarded operations, `remove_expired` rights) need a real PostgreSQL. The two-process tests (two runners on one session, a crash during an ending, a Discard waiting on a holder) need the store and take minutes at real timings.

A. (Recommended) Add a session-privacy step to the existing `database` job, run when session-privacy or contracts store paths change and on the nightly run. It runs the store tests, the role tests and the two-process tests with shortened timings set through configuration (for example a 6 s claim and a 10 s sweep interval), and the configuration check against the job's PostgreSQL, so the step stays under 5 minutes. The nightly run also runs the two-process tests at real timings. Reason: one PostgreSQL service, the pattern case-processing uses, and full timings still checked every night.
B. A new `session-privacy-store` job in the same workflow with its own PostgreSQL, running every test at real timings on every pull request. Separate and exact, but about 10 extra minutes per pull request.
C. Store tests in the `database` job only; the two-process tests in Build and Test. Fast pull requests, but a claim or discard race could reach `main`.
X. Other (please specify)

[Answer]: A

## Q3. When the copy-settings check runs against staging and production

NFR Design's configuration check logs in as `session_privacy_check` and reads the server's settings (history and log-archive retention where visible, statement and error logging, replica apply) and the role rights. Some settings are only visible in the product's console.

A. (Recommended) Run it as a blocking step of the release workflow before each staging and production deploy, using the check login from the secret store; a failure stops the deploy. The console-only settings are a short hand checklist in the release checklist, ticked before each production release. Reason: a wrong setting is caught before any session data is written, and the check needs no extra service.
B. Run it after each deploy as part of the post-deploy check, and alert on failure. The deploy goes out first, so sessions could be written under wrong settings until it is rolled back.
C. Run it by hand before each production release only. Least work, but staging is not checked and a forgotten run goes unnoticed.
X. Other (please specify)

[Answer]: A

## Q4. What if the chosen app host cannot finish work after the answer

The end routes answer within 10 s and use Next.js `after()` to let deletion attempts still running finish. If the host ends the process with the response, those attempts stop; the claim then expires (2 minutes) and the sweep continues the ending within about 3 minutes.

A. (Recommended) Make `after()` support a "preferred" row of the hosting checklist, not a must-have, and accept the fallback (the sweep continues within about 3 minutes) on a host without it; the hosting decision says which applies. Reason: deletion is still guaranteed by the sweep, and the choice of host stays open.
B. Make it a must-have: only hosts that run `after()` callbacks before a graceful stop qualify. Fastest deletion, but it narrows the hosting choice.
C. Move all work after the answer to the worker: the end route records the ending and the sweep (or a new fast job) does every attempt. Works on any host, but every family-facing end reports "being deleted" and the first attempt waits for the next run.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The session server product, app host, worker host and the logging and alerting service are chosen with hosting (OQ2). This stage records what each must provide. [assumption]
- Whether the chosen product allows every whole-server copy setting (including the replica apply) is open until hosting is chosen; the fallback is a separate instance, possibly paid (NFR Design Q3). [assumption]
- The other owners' clean-up after a store loss (R-11) is shown in the restore drill in Build and Test. [assumption]

## Summary of answers

These answers are used for the session-privacy infrastructure design. They were answered in guided mode, and each is the recommended option.

- **Q1, carried NFR Design points (A).** All four are settled here as stated corrections for the Code Generation plan, each with its test: R-14 (the monitoring design names `alert.owner-delete-failed`, raised once per ending); R-15 (a waiting Discard or "Start a new check" that finds the session row gone answers `deletionConfirmed: true`); R-16 (`next_attempt_at` filters the sweep only; after a failed cancel it is now plus the next wait of 1, 2, 4, 8, 16 s, then 60 s; after the sixth owner attempt now plus 60 s); R-17 (unnamed statements only, so a pooler in transaction mode works; a check test runs the store tests through one).
- **Q2, checks (A).** A session-privacy step in the `database` job on session-privacy or contracts store path changes and nightly: store, role and two-process tests with configuration-shortened timings and the configuration check, under 5 minutes; the nightly run adds the two-process tests at real timings.
- **Q3, copy-settings check (A).** A blocking step of the release workflow before each staging and production deploy, with the check login from the secret store; console-only settings on a hand checklist ticked before each production release.
- **Q4, `after()` (A).** A "preferred" row of the hosting checklist, not a must-have; on a host without it the claim expires and the sweep continues the ending within about 3 minutes; the hosting decision says which applies.
- **Applied directly:** the points listed under "Applied directly as design decisions" above.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
