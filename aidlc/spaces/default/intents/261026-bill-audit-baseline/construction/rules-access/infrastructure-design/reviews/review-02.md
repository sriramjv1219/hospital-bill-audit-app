## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T10:06:43Z
**Iteration:** 2

### Findings

Paths below are relative to `aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/rules-access/infrastructure-design/`.

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | cicd-pipeline.md > sections 3, 4, 8; infrastructure-specification.md > Library store, Secret store | A fifth role, the migration owner, applies migrations in the deployment step; the set-up role has no structural right; the credential sits in the host's own secret store; the database job asserts the final permission matrix; the change is listed for the approver. Two leftovers are in R-08 and R-09. | None for this finding. | Resolved |
| R-02 | Minor | cicd-pipeline.md > sections 2, 3 and 5 | Migrations seed no rows, and a post-deploy check that no declared check lacks a stored row now exists. The check cannot pass on a fresh environment (R-10). | None for this finding. | Resolved |
| R-03 | Minor | infrastructure-specification.md > Library store, hosting checklist | PostgreSQL 15 or later pinned by digest in CI, statement, lock and idle timeouts, session-level advisory lock with a direct or session-pooled connection, and a login-less retention role are stated in both places. | None. | Resolved |
| R-04 | Minor | cicd-pipeline.md > stage 4, section 2 | The database job always runs and skips inside, release and deploy are one workflow, and the release record is in the release notes. | None. | Resolved |
| R-05 | Minor | monitoring-design.md > Metrics; cicd-pipeline.md > section 5 | The health route touches the store with no session and the sign-in start route is checked at deploy time. The change from the requirements' probe wording is R-11. | None for this finding. | Resolved |
| R-06 | Minor | monitoring-design.md > SLIs / SLOs, Alerts; cicd-pipeline.md > stage 6 | The processing-path SLO is 99.7%, an availability-burn alert exists, the drill is timed against 4 hours and uses the production backup once real. Remaining detail is in R-12. | None for this finding. | Resolved |
| R-07 | Minor | infrastructure-specification.md > Infrastructure Services, hosting checklist; cicd-pipeline.md > section 8 | The logging and alerting rows carry terms, no-training and region, and section 8 lists the migration owner, the refused-sign-in cap and the health route. | None. | Resolved |
| R-08 | Minor | cicd-pipeline.md > sections 2, 3 and 4 | The deployment step is part of the one release workflow that runs on the code host, yet section 4 says the code host's CI never holds the migration owner's credential. The text does not say where the migration step executes: if on the CI runner, CI reads the credential (for example through a short-lived federated token); if as a host-side release command, the workflow only triggers it. The protected-environment approval for production also depends on the code host's plan (required reviewers are not available on every free private-repository plan). | State where the migration step runs and how the credential reaches it, and what replaces the approval gate if the plan lacks protected environments. | New |
| R-09 | Minor | infrastructure-specification.md > Infrastructure Services (Secret store); cicd-pipeline.md > section 4 | The secret store row lists a set-up credential among the per-role credentials it holds, while its notes and section 4 say the set-up credential lives only on the builder's machine. | Remove the set-up credential from the secret store row or say that only a staging one is kept there. | New |
| R-10 | Minor | cicd-pipeline.md > section 5 step 4; functional-design rules.md > BR4.2, BR5.4, BR5.5 | The post-deploy checks ("no declared check lacks a stored row", "a pin returns a snapshot") cannot pass on a fresh environment: BR4.2 never syncs on an empty library, and a pin returns `NOT_FOUND` until the launch load and the labelling settings exist. The first deployment of staging and of production would fail its own gate. | Say what the first deployment checks instead (for example the launch load on staging, and the checks starting once a library version exists). | New |
| R-11 | Minor | monitoring-design.md > Metrics, SLIs / SLOs; nfr-requirements NFR3.2, NFR18.1 | NFR3.2 measures internal-tools availability with a probe of the sign-in start route and one read route every minute; the design probes only a health route every minute and checks the sign-in start route at deploy time, and the requirements text is unchanged. The SLO for internal tools is 99%, equal to the floor, which contradicts the closing sentence that SLOs sit above the floors. | Amend the requirements wording or flag the change, and fix the closing sentence. | New |
| R-12 | Minor | cicd-pipeline.md > stage 6 | "Restore a backup into a clean store, then recreate roles, grants and triggers by applying the migrations" is unclear: a full database restore already contains the schema and the migrations table, so the migrations would be skipped or fail, while a data-only restore needs the schema first. | State the order (apply migrations to the clean store, then restore data only, or restore the full backup and verify the matrix) and test it. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| traceability.json parse and ID check (python: parse; upstream_ids against nfr-design/traceability.json; one coverage entry each) | PASS: valid JSON; 34 upstream ids, a subset of the 46 NFR design ids; 34 coverage entries, one each, none extra. | Structure is sound. |
| Numbers across files (five roles, 180-day audit and 30-day logs, 10 s relay, 15 min outbox alert, 512 MB worker, 4,000,000 bytes, 2,000-edit web approval, RPO 24 h and RTO 4 h, 5-minute delivery, SLO 99.7% and 99%) | PASS | Wording issue in R-11. |
| Q1 to Q3 honoured | PASS | None. |
| Changes flagged for the approver (section 8) | PASS: migration owner, refused-sign-in cap and health route are listed. | The probe wording change (R-11) is not. |

### Summary

All seven earlier findings are resolved: the migration owner is defined, the database settings and pipeline gating are stated, and vendor terms and changes are listed. Five new Minor findings remain (where migrations run, the set-up credential's home, first-deployment checks, the probe and SLO wording, and the restore order), none blocking, so with zero Critical and zero Major the verdict is READY.
