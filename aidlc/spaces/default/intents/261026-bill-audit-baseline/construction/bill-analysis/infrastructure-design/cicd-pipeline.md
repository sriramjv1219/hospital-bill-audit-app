# Delivery Pipeline and Hosting Needs — bill-analysis (U4)

This document describes how bill-analysis is built, tested and released. bill-analysis is a library embedded in the app, the worker and the offline runner, plus one image of its own: the reader. Contract Design D-CD11 asks for its stores and reader to be covered like a service unit's. Hosting is not decided (OQ2), so section 6 records what bill-analysis needs from the chosen host as requirements, not as named services. This document adds to the existing automatic checks (`.github/workflows/checks.yml`) and replaces none of them.

## Sources

- What has to be built and isolated: `construction/bill-analysis/nfr-design/security-design.md` (sections 1 to 14) and `logical-components.md` (components, trust boundaries, shared resources, notes for Infrastructure Design).
- Requirement IDs and their verification: `construction/bill-analysis/nfr-requirements/security-requirements.md`.
- Where bill-analysis runs: `inception/domain-design/components.md` (BillReading, BillModel, CheckEngine) and `inception/units-generation/unit-of-work.md` (worker, app, offline runner).
- Operations under test: `construction/bill-analysis/functional-design/functional-spec.md` (W1 to W8, scenarios S1 to S15).
- Time limits, the adapter (C3), `ScheduledJob` (C6) and the change rules: `inception/contract-design/contract-summary.md`.
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 and Q2 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: audit, signatures, exact versions, lint, format, type check, Jest with 80% floor, OpenAPI, Playwright, client-import guard, Gitleaks, CodeQL, accepted-findings check | Every pull request and push to `main` | Required checks; block merge | NFR20.1, NFR7.7, team practice |
| 2 | bill-analysis code tests in Jest: parsers, matching, every check family, result shape, gateway and pool with the fake reader, vault, key-usage index upkeep, log scan, deletion, reproducibility, per-tier configuration, TLS minimum against a local test server | Every pull request (part of the stage 1 Jest job) | Required check; blocks merge | NFR5.1, NFR6.1, NFR7.1 to NFR7.4, NFR7.6, NFR8.1 to NFR8.3, NFR13.1, NFR17.1, NFR19.1 |
| 3 | Architecture checks: only the gateway, store client and secret-store client open connections; only DOC-03 and age-band code open sealed values; no internal route imports bill-analysis; every metric event name is on the logger's list; no user-facing string in the unit | Every pull request | Required check; blocks merge | NFR7.1, NFR7.2, NFR7.8, NFR8.1, NFR13.1 |
| 4 | Reader image build (Q1 A): fetch the pinned reader and models, check them against the recorded checksums, build, scan with Trivy, and on `main` only sign and publish by digest | Inside the always-run `reader-checks` job when reader paths changed (section 3); every push to `main` that changes them | Part of the required `reader-checks` check; blocks merge on a checksum mismatch, a failed build or an unaccepted high or critical image finding | NFR7.5, NFR16.1 |
| 5 | Reader isolation tests: no outbound socket from the reader process, temp folder empty after each page, refusal of a changed model file, refusal of a multi-page PDF | Inside `reader-checks` when reader paths changed (Q2 A); nightly on `main` | Part of the required `reader-checks` check; blocks merge | NFR7.5, NFR7.4 |
| 6 | Reader performance tests on synthetic bills: job timing for 60-page PDF and photo bills, whole-job timing, a 10-minute load at the 830-pages-an-hour rate, reader restart, alert injection | Short form inside `reader-checks` when reader paths changed; full form (one-hour load) nightly on `main` and in the release workflow | Recorded and compared with targets; never blocks merge; blocks only a release (section 1.2) | NFR1.1, NFR1.2, NFR2.1, NFR3.1, NFR14.1, NFR18.2 |
| 7 | Release workflow: runs the release-gate checks, then creates the tag | Started by hand from `main` | Creates the tag only when every check in section 1.1 passes | NFR4.1, NFR16.1, NFR9.1 |
| 8 | Deployment | After hosting is decided; staging on merge, production on the founder's approval | Deploys only a tag with a passed release record; post-deploy probe, TLS minimum and alert routing checks against the real host | NFR3.2, NFR7.6, NFR18.2, team practice |
| 9 | Pre-launch third-party security test | Once, before the first production release that handles real bills | The founder does not approve that release until the test report lists the scope below and its high and critical findings are fixed or accepted | NFR7.9 |

### 1.1 Release-gate checks (stage 7)

- **Pinned versions (always).** The reader lock file, the published image digest (section 2) and the check-logic digest of the release commit are written into a release record kept as a build artifact of the release workflow.
- **Accuracy (only when a real-bill reader is wired).** A release whose configuration enables the `production-real` tier needs an entry in the committed list of approved accuracy runs (`accuracy/approved-runs.json`) whose reader name and version, model checksum set and check-logic digest equal the release's. A synthetic-only release (no `production-real` tier enabled) passes this check and its release record says so. Until the first accuracy run is recorded, every release is synthetic-only.
- **Region (only when a real-bill reader is wired).** The decided-region setting is present and the reader's approved-list entry allows the `production-real` tier.
- **Performance.** The latest full stage 6 results on `main` meet NFR1.1, NFR1.2, NFR2.1 and NFR14.1 (see section 1.2 for a miss).

**Check-logic digest.** A SHA-256 over the sorted list of `path` and file SHA-256 pairs for every source file of the bill-analysis parsers, bill model and checks, plus the check definitions and analysis settings. One script (`scripts/check-logic-digest.mjs`, paths listed in it, set in Code Generation) computes it. The release workflow and the offline accuracy runner both call that script, so the two digests are made the same way.

**Who adds approved runs.** After an accuracy run on the offline machine, the runner prints one entry (run ID, reader name and version, model checksum set, check-logic digest, scores). The founder adds it to `accuracy/approved-runs.json` through a normal pull request. The file holds run IDs and scores only; real bills never enter the pipeline.

**How the gate is enforced.** Releases are made only by the release workflow, which creates the tag itself after the checks pass. Where the code host's plan allows it, a tag-protection rule lets only that workflow create release tags. Where it does not, stage 8 deploys only a tag that has a passed release record, so a tag pushed by hand is never deployed. NFR4.1, NFR16.1 and NFR9.1 are enforced only through this path.

### 1.2 A stage 6 miss

CI runners are not the final host. A full stage 6 miss blocks the release workflow until the same test passes in staging, or the founder records a dated exception with a reason in the release record. Before hosting is decided nothing is deployed, so the exception route only ever covers synthetic-only releases.

## 2. The reader image (Q1 A)

- The image definition lives in the repository beside a lock file (`reader/reader-image.lock.json`). The lock file names the reader release, every model file and its SHA-256, the base image by digest, and the published image digest (`publishedDigest`).
- The build fetches only those pinned items over the network and verifies each checksum. It builds as an unprivileged user with a read-only program folder.
- Every build is scanned with Trivy (free and open source, its action pinned to a full commit identifier like every other step). An accepted image finding goes in the existing `security/accepted-findings.json` with a reason and an expiry within 90 days, and the existing accepted-findings check covers it.
- **Pull requests** never publish. A pull request that changes the image definition or lock file builds the image inside its job and runs stages 5 and 6 on that local build. A pull request that changes only the gateway, pool or check code pulls the image at `publishedDigest`, checks its signature, and tests that.
- **Pushes to `main`** that change the image definition build, scan, sign the image with the code host's keyless signing and publish it to the code host's container registry, tagged only by digest. The publish job then opens a follow-up pull request that sets `publishedDigest` to the new digest. That pull request goes through the normal checks, and the image is not used anywhere until it merges.
- Deployments and the reader test environment name the image by `publishedDigest` and check its signature before running it. The worker refuses to start a reader whose image digest is not the one configured for the release. The release record carries the digest, so a rollback can name the previous one.
- The reader's start-up self-check verifies the model checksums again and that it cannot open a socket (NFR design section 2). The image build and stage 5 both run that self-check.

## 3. The reader test environment in CI (Q2 A)

- **Separate runner job.** The `reader-checks` job on the CI runner starts the reader image with network mode "none", next to a test copy of the worker's reader pool. It uses only the synthetic bills in the fixture manifest. No paid reader is called in CI.
- **Always reports.** `reader-checks` runs on every pull request and is a required check. Its first step works out the changed paths inside the job. When no reader path changed (the image definition or lock file, the reader gateway or pool, or any check's code), it reports success with the note "no reader paths changed" and stops. So a required check is never left waiting, and stages 4 to 6 still block a pull request that does touch those paths.
- **Bounded on pull requests.** On a pull request, stage 6 runs the 10-minute load at the 830-pages-an-hour rate and the single-bill timings. The one-hour load runs nightly on `main` and in the release workflow.
- **Blocking vs recorded.** Isolation tests (stage 5) are pass or fail. Performance results (stage 6) are recorded as a build artifact (job read times, per-page percentiles, throughput) and compared with NFR1.1, NFR1.2, NFR2.1 and NFR14.1; a miss blocks only a release (section 1.2). After hosting is decided, the same tests also run in staging.
- **Alert injection.** The four alerts of NFR design section 12 are kept as rule definitions in the repository, written against the metric event names. Stage 6 feeds synthetic event streams to a local rule evaluator and checks that each alert fires and clears when it should. Where alerts are sent is set with hosting and checked in stage 8.

## 4. Secrets in CI and at run time

- CI holds no identifier key and no paid-reader credential. Code tests use a throwaway key generated inside the test run, and the reader tests use no key.
- Image signing uses the code host's short-lived identity token, so no long-lived signing key is stored.
- At run time, keys and any reader credential come only from the platform's secret store (NFR7.7).
- **Key retirement runs as its own process.** It has its own entry point and its own runtime identity, and it is the only identity with delete permission on identifier keys. The host's scheduler starts it every 10 minutes (section 6). It does not run inside the worker, so the process that reads bill content never holds the right to delete keys. It is not a new `ScheduledJob` registration on case-processing's worker, so the contracts' list of implementers is unchanged.
- The app and worker processes only read keys. Their vault reloads the key set every 10 minutes and never destroys a key. This replaces the "Destroying keys" step of NFR design section 3, where each process destroyed keys at its reload (change note CN-IF1, section 7).
- The retirement process destroys a retired key only when the key-usage index (section 6) has no entry for that key ID.

## 5. Rollback

- **Library code.** bill-analysis ships inside the app and worker release, so it rolls back with them by redeploying the previous release tag.
- **Reader image.** It rolls back by pointing the configuration at the previous image digest from the previous release record. That digest's accuracy run, if it handled real bills, is still on the approved list.
- **Stored data.** Data written by a newer release stays readable after a rollback, because every stored shape carries `schemaVersion` and readers refuse only unknown versions (contracts BR4.1). A release that introduces a new stored version is rolled forward instead: the release notes say so, and the written rollback plan (`team.md`) names it.
- **Bad release.** A reader release that fails the post-deploy probe check is rolled back before traffic moves to it.

## 6. What bill-analysis needs from the chosen host (D-CD11)

| Need | Requirement on hosting (OQ2) | Why | Requirements |
|---|---|---|---|
| Worker compute | A long-running worker that can run the reader image as a separate container or process, with a CPU and memory limit per reader process. Two workers at the busy hour, scaled on queue age | Warm pool and page budgets | NFR1.1, NFR14.1 |
| Network denial | Container network mode "none", or an operating-system firewall rule for the reader's user | No outbound path from the reader | NFR7.5 |
| Temp storage | A memory-backed private temporary folder for the reader | No disk residue | NFR7.5, NFR8.2 |
| Session store | Encryption at rest, TLS 1.2 or later, and a write that is atomically conditional on a closed-session marker. A per-key usage index, queryable by key ID, kept in the same conditional writes (see below) | Deletion across processes; safe key retirement | NFR7.3, NFR7.6, NFR8.2, NFR7.2 |
| Secret store | Holds identifier keys and any reader credential. Read access for the app and worker identities; delete access only for the key-retirement identity | Key handling | NFR7.2, NFR7.7 |
| Scheduled task | Runs the key-retirement process every 10 minutes under its own runtime identity, separate from the worker | Only one identity can delete keys | NFR7.2 |
| Logs and metrics | Collects standard-output JSON lines, counts events by name, and evaluates the four alert rules from the repository | Monitoring | NFR8.1, NFR18.1, NFR18.2 |
| Region | Processing in the location the founder decides | Residency | NFR9.1 |
| Supervisor | Restarts a worker or reader pool that reports unhealthy within 60 seconds | Availability | NFR3.1, NFR3.2 |

**Key-usage index upkeep.** Each entry is one member of a set: key ID, session ID and page-reading ID. It is not a counter, so writing it twice changes nothing. Writing a page reading adds its entry. Replacing a page reading (a re-read) removes the old entry and adds the new one in the same conditional write. The deletion sweep removes a session's entries in the same delete as its page readings. A key is unused only when its key ID has no entry. Stage 2 tests write, replace, sweep and a repeated write.

Hosting is checked against this table when it is chosen. A host that cannot meet the session-store row needs a different store, because deletion cannot be proved without it.

## 7. Carried review points and change notes

| Point | Handled by |
|---|---|
| NFR design R-04: multi-page PDF refusal | Stage 5 isolation test; refusal designed in the reader |
| NFR design R-09: key retirement across processes | Separate key-retirement process and identity (section 4), key-usage index and its upkeep (section 6) |
| NFR design R-10: logger counts and event list | Stage 3 event-list check; the separate line and unmatched-line counts go into the Code Generation plan |
| NFR design R-07 and R-11; Functional Design R-12 to R-15; NFR requirements R-10 to R-12 | This unit's Code Generation plan, where the remaining open review points are listed and fixed before code is written |
| CN-IF1: NFR design section 3 "Destroying keys" | Superseded by section 4: processes reload keys only, and only the key-retirement process destroys a key. Listed in the Code Generation plan and at the NFR design approval gate |

**Pre-launch security test scope (stage 9, NFR7.9).** The reader image and its network denial, the pool channel, the identifier vault and the key-retirement process with their key handling, and the session store with its key-usage index.

## Assumptions & Open Questions

- The code host's container registry and keyless signing are assumed available on the current code host. If not, an equivalent registry with signature checks is chosen with hosting. [assumption]
- CI runners are assumed able to run a container with network mode "none". Hosted Linux runners normally can. [assumption]
- Tag protection depends on the code host and its plan. Where it is not available, the stage 8 release-record check is the enforcement (section 1.1). [assumption]
- The publish job is assumed allowed to open a pull request with the workflow's own token. If not, the builder opens the `publishedDigest` pull request by hand from the published digest in the job log. [assumption]
- The approved-runs list starts empty, so every release is synthetic-only until the first accuracy run is recorded after the residency decision.
