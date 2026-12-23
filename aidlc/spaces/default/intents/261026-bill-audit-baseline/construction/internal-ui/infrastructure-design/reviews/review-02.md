## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-22T18:50:25Z
**Iteration:** 2

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/monitoring-design.md > Alerts, "The external header check"; cicd-pipeline.md > section 4; infrastructure-specification.md > Secrets row | Repaired. The check now runs in its own workflow file with its own hourly schedule (the nightly cron in checks.yml, line 14, is untouched), uses the code host's failed-workflow notification so no secret is needed, states the real detection time (about 75 minutes) and lists it as a founder point, shows the cost arithmetic (1,440 minutes) with a public-repository basis and a stated fallback, and has unit tests per rule plus a fire drill in staging. The remaining small gaps are in R-10 and R-12 | None for R-01 | Resolved |
| R-02 | Major | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/cicd-pipeline.md > section 2 "Records" and "Choosing an account per page" | Repaired. Each ID page has a record made by a shared fixture through C2 routes that exist under app/internal/api (test-bills, uploads, chunks, accuracy-runs, rules/checks, rules/changes). The checks fail on "No access" and "Not found", the check's own test proves the three failures, and the quarantine page is a named exemption printed on every run and listed for the founder | None | Resolved |
| R-03 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/cicd-pipeline.md > "When to split the job" | The trigger is now the whole checks job (22-minute warning, two runs in a row). The Assumptions section still says "20-minute split rule" (see R-11) | None for R-03 | Resolved |
| R-04 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/infrastructure-specification.md > row H5; cicd-pipeline.md > section 5 | H5 states its limit honestly: the automated check proves only the Content-Length admission, and the streamed part is a manual 25 MB upload step | None | Resolved |
| R-05 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/infrastructure-specification.md > rows H2, H7; cicd-pipeline.md > section 5 | H7 region row added and verified by the release record and the server-time SLI; the signed-in no-store check is a manual staging step because CI holds no staff credential | None | Resolved |
| R-06 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/monitoring-design.md > Metrics (session store unavailable row) | Fail-closed answers 200 and is explained as caught by rules-access's probe and store alerts | None | Resolved |
| R-07 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/infrastructure-specification.md > corrections table R-16 | groupIndian is moved with formatRupees and re-exported. Checked in code: units/findings-report/format/money.ts exports both, and formatters.test.ts imports both from that path, so the re-export keeps the test unchanged | None | Resolved |
| R-08 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/infrastructure-specification.md > networking row; cicd-pipeline.md > policy.spec.ts row | Cache-Control and X-Robots-Tag are asserted in policy.spec; the robots Disallow is dropped with a sound reason and listed for the founder | None | Resolved |
| R-09 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/cicd-pipeline.md > "Speed job", section 3 | internal-ui-performance job defined beside the two existing performance jobs, with paths, data, 20-run p95 and a 90-day artifact; the release gate reads it and treats a missing artifact as a miss | None | Resolved |
| R-10 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/monitoring-design.md > "Where it runs" (unset variable is skipped with a notice); cicd-pipeline.md > section 3 "Staging header check" | A skipped step leaves the workflow green. If STAGING_URL or PRODUCTION_URL is deleted or mistyped after launch, the hourly check silently stops, and the release gate ("latest run passed") can read a skipped run as a pass | In the Code Generation plan, make the release gate and the post-deploy check require a non-skipped result (for example a step output "checked=true"), and fail the post-deploy run if its address is unset | New |
| R-11 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/cicd-pipeline.md > Assumptions & Open Questions (third-to-last bullet) | It refers to a "20-minute split rule" while section 2 sets a 22-minute warning | Change the assumption text to 22 minutes | New |
| R-12 | Minor | aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/internal-ui/infrastructure-design/monitoring-design.md > Cost row | The estimate rounds each run to one minute, but the run needs checkout, Node set-up and npm ci before tsx can run the script, so a run is likely 1.5 to 2 minutes. Free on a public repository, so no cost today; the private-repository fallback figure is understated. Visibility could not be checked from here (no remote query available); the design already says Code Generation confirms it | Re-state the fallback with a measured run time after the first run; confirm repository visibility at Code Generation | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| traceability.json parse | PASS (stage, unit, upstream_ids, coverage present) | Sensor shape fine |
| checks.yml read | schedule at line 14 (nightly) drives reader, accuracy-runner, database, performance jobs | Confirms the separate workflow file is required and is what the design chose |
| playwright.config.ts read | Two projects (phone, desktop), workers 1, one server, SKELETON_STAFF_ACCOUNTS with ops and support only, no testMatch today | Matches the design's claims; testMatch/testIgnore are added in Code Generation |
| units/findings-report/format/money.ts and formatters.test.ts | formatRupees and groupIndian both exported and imported from the old path | Re-export plan holds |
| accuracy/approved-runs.json | Absent (directory missing) | R-12 digest claim holds |
| app/internal/api routes | Test-bill, upload-chunk, accuracy-run, rules check and change routes exist | Record fixtures are buildable |

### Summary

Both Majors from iteration 1 are repaired with evidence in the files and the code, and the seven Minors are resolved. Three new Minor points (skipped-run pass, a stale 20-minute figure, an optimistic run-time estimate) go to Code Generation; none blocks. Verdict READY.
