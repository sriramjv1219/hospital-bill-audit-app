# Delivery Pipeline and Hosting Needs — findings-report (U6)

This document describes how findings-report is built, tested and released. findings-report is a library. It runs inside the worker (builds), the app server (reads, marks and letters) and, for `checkWording` only, the family's browser. It has no image and no runtime of its own. Contract Design D-CD11 asks for its store, speed and alert needs to be covered like a service unit's.

Hosting is not decided (OQ2), so section 6 records what findings-report needs from the chosen host as requirements, not as named services. This document adds to the existing automatic checks (`.github/workflows/checks.yml`) and to the release workflow designed for bill-analysis. It replaces neither.

Updated on 2026-12-11 after the review in `reviews/review-03.md`. Release records are now kept as assets of each tag's GitHub Release, and store conformance entries are committed under `release/store-acceptance/` (the founder's answer of 2026-12-11, section 1.1). A missing or mismatched record fails closed.

**Review labels.** A bare "R-nn" in this document means a finding of `reviews/review-01.md` in this folder. Findings from other reviews name their source: "review-03 R-nn" for `reviews/review-03.md` in this folder, "NFR Design review-02 R-nn" for `nfr-design/reviews/review-02.md`, and "Functional Design R-nn" for that stage's reviews.

## Sources

- What has to be built, tested and protected:
  - `construction/findings-report/nfr-design/security-design.md` (sections 1 to 16);
  - `construction/findings-report/nfr-design/logical-components.md` (components, trust boundaries, failure domains, shared resources, the notes for Infrastructure Design and for Code Generation and the CI Pipeline).
- Requirement IDs and their verification: `construction/findings-report/nfr-requirements/security-requirements.md`.
- Where findings-report runs: `inception/domain-design/components.md` and `inception/units-generation/unit-of-work.md` (U6).
- Operations under test: `construction/findings-report/functional-design/functional-spec.md` (W1 to W8, section 13 error cases, section 15 change notes).
- Interfaces C1, C11 and C13, the time limits and the change rules: `inception/contract-design/contract-summary.md`.
- The existing release workflow, check-logic digest, approved accuracy runs and release record: `construction/bill-analysis/infrastructure-design/cicd-pipeline.md` (sections 1.1 and 1.2).
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q3 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.
- Review findings settled here: `reviews/review-01.md` in this folder (R-01 to R-14) and `reviews/review-03.md` in this folder (review-03 R-01 to R-06), with the founder's answer of 2026-12-11 on where release records live.
- The FindingClassifier interface and its binding: change note CN-22 in `inception/contract-design/contract-summary.md`.

## 1. Stages and gates

**What "blocks merge" means here (R-09).** GitHub enforces a required check only where branch protection is available: on a public repository, or on a private repository with a paid plan (GitHub Pro or Team). On a private repository on GitHub Free, a failing check is shown on the pull request but does not stop the merge. There, the only enforced gates are the release-time checks of section 1.1, because the release workflow reruns the checks and is the only way a release tag is made. The repository's plan is an open point (Assumptions & Open Questions).

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: audit, signatures, exact versions, lint, format, type check, Jest with 80% floor, OpenAPI, Playwright, client-import guard, Gitleaks, CodeQL, accepted-findings check | Every pull request and push to `main` | Required checks. They block merge where the plan allows it, and are rerun by the release workflow | NFR20.1, team practice |
| 2 | findings-report code tests in Jest. See the list below this table | Every pull request (part of the stage 1 Jest job) | As stage 1 | NFR3.1, NFR4.1, NFR5.1, NFR6.1, NFR7.1 to NFR7.3, NFR7.7, NFR8.1 to NFR8.6, NFR12.1, NFR13.1, NFR17.1, NFR17.3, NFR20.1 |
| 3 | Architecture and build checks. See the list below this table | Every pull request | As stage 1 | NFR7.4 to NFR7.6, NFR7.8, NFR8.1, NFR13.1, NFR19.1 |
| 4 | Size checks (applied directly). See section 3.1 | Every pull request | As stage 1 | NFR11.1, NFR11.2 |
| 5 | Playwright tests. See the list below this table | Every pull request (part of the stage 1 end-to-end job, which runs against a production build: `next build` then `next start`) | As stage 1 | NFR7.4, NFR7.5, NFR7.6 |
| 6 | findings-report performance tests on synthetic bills. See the list below this table | Short form in the always-run `findings-report-performance` job when findings-report paths changed (section 3); full form nightly on `main` and inside the release workflow | Recorded and compared with targets; never blocks merge; the release workflow's own full run blocks a release (section 1.2) | NFR1.1, NFR1.2, NFR2.1, NFR11.3, NFR14.1, NFR18.2, NFR18.3 |
| 7 | Wording approval check (Q1 A). See section 2 | Every pull request that touches the protected paths (report only); the release workflow (blocking) | Reports on pull requests; refuses a release tag | NFR17.2 |
| 8 | Rules-change report (Q3 A). The pull-request job summary says "rules change: an approved accuracy run is needed before a real-bill release" when any file in the check-logic digest list changed | Every pull request | Report only | NFR16.1 |
| 9 | Release workflow additions. See section 1.1 | Started by hand, from `main` only | Creates the tag only when every check passes | NFR4.1, NFR7.3, NFR9.1, NFR16.1, NFR17.2, NFR17.3 |
| 10 | Hosting acceptance and deployment. See section 4 | Once, when hosting is chosen, before any real bill; then on every deployment | The chosen store passes the conformance suite and the acceptance checklist (Q2 A). A post-deploy probe checks compression, `no-store` and caching through the real host. An alert routing check confirms each of the five alert rules reaches its recipient | NFR3.1, NFR7.1, NFR7.3, NFR7.4, NFR8.2, NFR9.1, NFR11.1, NFR18.2, NFR18.3 |
| 11 | Pre-launch third-party security test | Once, before the first production release that handles real bills | Shared with bill-analysis stage 9; this unit adds the scope in section 5 | NFR7.9 |

**Stage 2, code tests in Jest:**
- each workflow W1 to W8, with a happy path and at least two error or edge cases from functional-spec section 13;
- the attempt rules with a fake store: dead store and the 50 s deadline, two builds starting at once, a step timeout with a retry while the first build writes, a late first-look build, clean-up while a third build opens, and no left-over revision after clean-up;
- the revision tie between the two build calls (review-03 R-03, NFR Design section 10):
  - a step retry that shares the first build's check run ID, where each `buildReport` acts only on the revision its own `buildFindings` returned;
  - `buildReport` refusing, with VALIDATION_FAILED, a revision that is missing, no longer building, from another check run or for another rule library version;
  - a stopped worker's revision numbered above the current one, removed at the next open;
- no stored item over 256 KB at 2,000 and 20,000 lines and at the schema's longest descriptions, including the header. The limit is checked on each item as serialised for the store, keys and metadata included, the same measure as section 4's item-size case;
- the store conformance suite on the in-memory store (section 4);
- cross-session reads and marks, and late writes after the closed-session marker;
- the store client's TLS minimum (R-06): against a local test server, it refuses a plain connection and one offering only TLS below 1.2 (NFR7.3);
- schema refusals;
- the data inventory with the six identifiers and the canary name;
- the log scan with canaries over every failure path;
- no letter or audience in any stored document, and the extract shape;
- deletion over every registry entity, repeated;
- reproducibility, twice per scenario;
- finding ID stability and format;
- property tests: money sums, grouping stability, Top 3 order;
- the catalogue tests: wording guard over every template and the synthetic corpus, reading ease of at least 60, disclaimers, and the content-version digest;
- the wording approval script's tests with recorded GitHub API responses (section 2).

**Stage 3, architecture and build checks:**
- no internal route imports findings-report;
- findings-report's outbound calls go only to the store client and the rules-access interface;
- `checkWording` imports no server module and uses no network or storage API;
- the C1 report, first-look, mark and letter routes are dynamic, and none is marked static or cached;
- the lint rule against raw HTML in family-ui;
- no family-facing string outside the text catalogue;
- every metric event and label this unit uses is on the logger's fixed list (applied directly);
- the wording approval script imports nothing outside the protected paths (section 2).

**Stage 5, Playwright tests:**
- editing and checking a letter with network capture on: no request carries the edited text;
- markup and script text in bill text shown as literal characters on screen, in the PDF and in a letter;
- response headers on each report route, on the production build.

**Stage 6, performance tests on synthetic bills:**
- build timing for 2,000-line and 20,000-line bills;
- reads under the NFR14.1 busy-hour rate of builds and reads;
- payload sizes up to 20,000 lines, recorded;
- `checkWording` timing on the target phone profile;
- alert injection.

### 1.1 Release workflow additions (stage 9)

These are added to the release-gate checks of bill-analysis Infrastructure Design section 1.1. The release workflow stays the only way a release tag is made, and it refuses to run from any ref other than `main` (R-01).

- **Wording approval (Q1 A).** The check in section 2 must pass for every commit since the last release tag. Otherwise no tag is made.
- **Integrity of the gate itself (R-01).** The release record carries the SHA-256 of:
  - the release workflow file;
  - the wording approval script;
  - `founder.json`.

  The founder's production approval is given on the release record, which shows these three hashes and whether each changed since the previous release record (section 2). A changed workflow could write a false record, so the founder does not rely on the record alone. When approving, the founder computes the three SHA-256 values from the repository content at the tag and compares them with the record. Either run `git show <tag>:<path>` piped to `shasum -a 256` for each file, or download the three files from the tag's page.
- **Where release records live (review-03 R-01; founder's answer of 2026-12-11: GitHub Release asset).**
  - Each release record is a JSON file, `release-record.json`. The release workflow attaches it as an asset of the GitHub Release it creates for the tag. Build artifacts expire (7 and 30 days in `checks.yml`, 90 at most), but release assets do not.
  - The release workflow is the only writer. In one run it creates the tag, the GitHub Release and the asset. It also writes the asset's SHA-256 into the release notes, so a replaced asset shows as a mismatch. Its token needs `contents: write` for this; the pull-request jobs keep `contents: read`.
  - The previous record is read by tag. The release workflow finds the latest earlier release tag on `main`, downloads that release's `release-record.json`, and checks it against the hash in that release's notes.
  - Store conformance entries live in the repository, under `release/store-acceptance/`, one JSON file per acceptance run, committed through a pull request (section 4). The release workflow reads them as they are at the release commit, and copies the entry it used into the new release record, so each record is complete on its own.
  - **Fails closed.** No tag is made when any of these holds:
    - after the first release, the previous record is missing or unreadable, or does not match the hash in its release notes;
    - for a release that enables the `production-real` tier, no entry under `release/store-acceptance/` matches the release's store kind, store version and store configuration digest;
    - for such a release, the matching entry names a run that is not a successful `store-acceptance` run from `main`. The release workflow checks this from the run's record on GitHub (`actions: read`).
  - **A lost record.** If an earlier record is lost or damaged, the founder sets a new baseline in the same way as for the first release (section 2). The new record says so, with the date and the founder's reason. That release cannot enable `production-real` until the founder has approved that baseline.
- **Check-logic digest (Q3 A, R-04).**
  - `scripts/check-logic-digest.mjs` also covers findings-report's grouping (BR2), classing (BR3), routing (BR4.3) and money (BR6) modules. The digest lists source files only, not tests or fixtures. The paths are set in Code Generation inside `scripts/lib/logic-digest.mjs`.
  - Each approved accuracy run entry gains a field `findingsReportExercised`. accuracy-runner owns it and writes it into its run entries (section 7). This unit's release check only reads it, through `scripts/lib/approved-runs.mjs`. It is true only when the run scored finding classes through findings-report's own grouping and classing.
  - A release that enables the `production-real` tier needs an approved run whose digest equals the release's and whose `findingsReportExercised` is true.
  - So after any change to those modules, a real-bill release waits for a new approved run that measured them. A synthetic-only release is not affected.
- **Conformance run (Q2 A, R-03).** A release that enables the `production-real` tier needs a conformance entry under `release/store-acceptance/` at the release commit (section 4). Its store kind, store version and store configuration digest must equal the release's store configuration, and it must name a successful `store-acceptance` run from `main`. The release workflow copies that entry into the new release record. Otherwise no tag is made ("Where release records live" above).
- **Region (R-07).** A release that enables the `production-real` tier needs the decided-region setting, and the session store configuration must name that region.
- **Content version.** The release record also carries the text catalogue's `contentVersion` and its content digest (NFR17.3).
- **Performance (R-11).** The release workflow runs the full stage 6 itself on the release commit. It does not reuse an earlier run. Those results must meet:
  - NFR1.1: 2,000 lines in 5 s and 20,000 lines in 30 s, at the 90th percentile;
  - NFR1.2, NFR2.1 and NFR11.3.

  A miss is handled as in section 1.2.

### 1.2 A stage 6 miss

The same rule as bill-analysis section 1.2: CI runners are not the final host. A miss in the release workflow's full stage 6 blocks the release until the same test passes in staging, or the founder records a dated exception with a reason in the release record. Before hosting is decided nothing is deployed, so an exception only ever covers a synthetic-only release.

## 2. Founder wording approval (Q1 A)

**Protected paths:**
- the family-facing wording folder of the text catalogue (exact path set in Code Generation);
- the founder account file inside it (`founder.json`, holding the founder's numeric GitHub account ID, which is not a secret);
- the wording approval script (`scripts/check-wording-approval.mjs`). It is self-contained and imports only Node's built-in modules, so no helper outside the protected paths can change its result (stage 3 checks this);
- the release workflow file;
- `.github/CODEOWNERS`.

**The rule (R-02).** A commit C on `main` that adds, changes, deletes or renames a file whose old or new path is protected passes only when all of these hold:
1. A pull request P lists C, through GitHub's commit-to-pull-request lookup.
2. P is merged.
3. P's base branch is `main`.
4. P's merge commit is C.
5. Among P's reviews from the founder's numeric account ID (read from `founder.json`, section "Reading from the last release" below), the latest is APPROVED, not dismissed.
6. That review's commit is P's head commit at merge, so an approval given before later pushes does not count.

A protected commit with no such pull request fails, for example a direct push or a merge from another branch. Renames and moves are found with `git diff --name-status -M` between the commit and its parent, and both paths of a rename are checked.

**How the check runs.**
1. It lists every commit between the last release tag and the release commit that touches a protected path.
2. It applies the rule to each of them.

The workflow token needs only `contents: read` and `pull-requests: read`. Pull-request reviews are available on every GitHub plan. The script's Jest tests (stage 2) use recorded API responses for each failure case:
- an open or unmerged pull request;
- another base branch;
- a merge commit that does not match;
- a dismissed approval;
- a later "changes requested";
- an approval on an earlier head commit;
- an approval from another account;
- a direct push;
- a rename out of the folder.

**Reading from the last release.** The check reads `founder.json` as it was at the last release tag, not as changed in the release itself. So changing the founder's ID needs the founder's approval under the previous ID.

**The first release (R-01, review-03 R-06 c).** With no earlier tag, there is no baseline and no previous record. In that case:
- the check reads `founder.json` as it is at the release commit;
- it lists every protected commit from the repository's first commit;
- the merged pull request that creates `founder.json` is the first approved commit. It must meet rule conditions 1 to 6, approved by the account that file names;
- protected commits before that pull request cannot meet the rule, because no founder ID existed yet. They are listed in the first release record as "before founder approval", and the founder's approval of the first release covers them as a baseline;
- protected commits after that pull request must each pass the rule.

The first release record also shows the founder's numeric ID, the script hash and the workflow hash. The founder checks them against the repository at the tag (section 1.1) and confirms them when giving the first production approval. Later releases compare against that record, read from the previous tag's GitHub Release (section 1.1).

**On pull requests.** The same script runs in report-only mode and writes "founder approval missing" in the job summary. The builder sees it before merging.

**On a public repository**, the merge itself is also blocked, at no cost:
- `.github/CODEOWNERS` names the founder's account as owner of the protected paths;
- the `main` rule of NFR Design section 14 is set: pull requests only, code-owner approval required, stale approvals dismissed, last push approved by someone else, no bypass for administrators.

On a private repository on GitHub Free neither is available. Only a paid plan would add them (GitHub Pro for a personal account, or Team for an organisation), and the release check still applies either way.

**Why no family is affected.** Staging deploys from `main` but only ever holds synthetic bills. Production and every real-bill environment deploy only release tags. Unapproved wording can sit on `main`, but it cannot reach a family through a release made by this workflow.

**Residual risk (R-01).** On a private repository on GitHub Free, the builder is the repository's administrator. They could edit the release workflow on `main` to skip the check, or tag by hand. GitHub cannot stop this without a paid plan or a public repository. Detection rests with the founder:
- every release record shows whether the workflow, script or founder file changed since the previous record. Records are kept as GitHub Release assets and do not expire (section 1.1);
- production deploys only tags with a release record;
- the founder gives each production approval on that record, after checking the three hashes against the repository at the tag;
- a missing or mismatched record stops the release (section 1.1).

A change the founder did not approve is visible at that point. This is detection by a person, not prevention. The risk is accepted for a one-builder team and recorded with a reason and an expiry within 90 days, as team practice requires. It goes in `security/accepted-findings.json` if its format can hold a process risk (checked in Code Generation), otherwise in the release record. It is reviewed when a second person gets write access.

## 3. The performance job (stage 6)

- **Always-run job.** `findings-report-performance` runs on every pull request, following the pattern of `reader-checks`. Its first step works out the changed paths. When no findings-report path, catalogue path or the performance test itself changed, it reports success with the note "no findings-report paths changed" and stops. So a required check is never left waiting.
- **Separate test configuration.** The timing and load tests use their own Jest configuration, so the stage 1 suite stays fast. They use a fake store with a configurable delay that stands in for the store's response time. They use synthetic bills from the fixture generator at 2,000 and 20,000 lines.
- **Bounded on pull requests.** On a pull request, the job runs the single-bill timings and a 10-minute load at the NFR14.1 busy-hour rate (about 170 builds and 1,100 reads an hour, compressed in time). The one-hour load runs nightly on `main` and in the release workflow.
- **Recorded, not blocking.** Results are kept as a build artifact (build times by line count, read and letter times, first-look times, payload sizes, revision stored sizes) and compared with NFR1.1, NFR1.2, NFR2.1 and NFR11.3. Only the release workflow's own run gates a release (section 1.1). After hosting is decided, the same tests also run in staging against the real store.
- **Alert injection.** The five alerts of NFR Design section 13 are kept as rule definitions in the repository, written against the metric event names. The job feeds them synthetic event streams through a local rule evaluator and checks each alert fires and clears when it should:
  - one of each content-gap event;
  - three build failures in an hour;
  - slow builds with at least 20 samples, counting only bills of 2,000 lines or fewer;
  - slow reads and letters, and a slow first look, with at least 100 samples each.

  Where alerts are sent is set with hosting and checked in stage 10.

### 3.1 Size checks (stage 4, R-05)

- **Report payload.** A Jest test builds the report content for the 2,000-line synthetic bill, serialises it as the `/report` route does and gzips it with Node's `zlib`. It fails above 300 KB. Sizes up to 20,000 lines are recorded by stage 6.
- **Letter-page chunk (review-03 R-06 a).** NFR11.2 limits what `checkWording` itself adds, not the whole letter page, so the check measures a difference:
  1. It makes two production builds of the app: the normal one, and one where a test-only build alias replaces the `checkWording` import with an empty stub.
  2. On each, a Playwright check opens the report page and then the letter page, and records every script response each page loads.
  3. It gzips each body with Node's `zlib` at level 6, the default and a typical server setting, and adds up the scripts loaded only by the letter page.
  4. The difference between the two totals is `checkWording`'s contribution. It must be at most 15 KB.

  The full letter-page total is recorded too, for family-ui. The check reads what the browser actually loads, so it does not depend on `next build`'s printed output.
- **When it switches on.** The letter page belongs to family-ui (U8), which is not built yet. Until it exists, the Playwright check reports "letter page not built yet" and passes. family-ui's Code Generation turns it on with the letter page, and its plan lists this.

## 4. The store conformance suite and hosting acceptance (Q2 A)

**What the suite tests (R-13).** The suite targets findings-report's own store interface, `ReportStore` in `logical-components.md`. Its module path is set in Code Generation. The suite is given a factory and runs against any implementation. It covers:
- opening a revision by compare-and-set: two concurrent opens get different numbers, and the first open creates the pointer only when none exists;
- writes made conditional on `latestStarted` and on the marker: an overtaken build cannot write a chunk or a header;
- the conditional publish together with the first look in one atomic operation: refused when overtaken, when the marker exists, or when the current revision is not older;
- marker refusal on every write;
- cross-session isolation: a read, write or delete under one session ID never reaches another session's documents;
- items at the largest serialised size, 256 KB including keys and metadata, written and read back unchanged (R-12, R-14);
- listing and deleting every document carrying a session ID;
- a race of two builds over many runs, where only the later can publish. The in-memory store takes an injectable scheduler that yields between each read and write step. So the race test interleaves the two builds' steps instead of running each to completion in one go.

**Where it runs:**
- **every pull request**, against the in-memory store, in stage 2;
- **at hosting acceptance**, against the chosen store in staging, with synthetic data only, before any real bill. A store that fails any test is not used for session data. Either another store is chosen, or the gap is closed and the suite passes;
- **after every change** to the store client or its configuration, in staging, in the same way.

**How acceptance runs (R-03).**
1. The founder or builder starts a manual workflow (`store-acceptance`) from `main`. It is the only job that holds a store credential: the staging store's credential, kept in the code host's secret store. That credential reaches only the staging store, never production.
2. Before any test, the suite refuses to run unless the store configuration it was given is tagged as staging.
3. It uses only session IDs with a fixed synthetic prefix, generated fresh for each run, and deletes them at the end.
4. The workflow produces a conformance entry as a JSON file: store kind and version, store configuration digest, date, run ID, result, and the acceptance checklist results below. It shows the entry and its SHA-256 in the job summary. The workflow cannot add to a release record that does not exist yet, and it holds no write access to the repository.
5. The builder commits the entry as `release/store-acceptance/<run ID>.json` through a pull request. It is reviewed like any change.
6. The release workflow reads the entry at the release commit, checks its run on GitHub, and copies it into the release record (section 1.1). A missing, mismatched or unverifiable entry stops a `production-real` release.

**Acceptance checklist beyond the suite (R-06).** Before any real bill, the hosting acceptance also checks:
- that the chosen store encrypts at rest, shown by its configuration or the provider's setting;
- that a plain or older-than-TLS-1.2 connection to it is refused;
- that it sits in the decided region.

The results are recorded in the same conformance entry (step 4 above).

**Reuse.** bill-analysis's marker-conditional write can reuse the suite's marker and deletion tests. Whether it does is decided in bill-analysis's next change, not here.

## 5. Secrets, security testing and rollback

**Secrets.**
- The pull-request, nightly and release jobs hold no store credential. The code and performance tests use the in-memory or fake store.
- The wording approval check uses only the workflow's own read-only token.
- Only the manual `store-acceptance` workflow holds a credential, and only the staging store's (section 4).
- At run time, store credentials come only from the platform's secret store (NFR7.3).

**Pre-launch security test scope (stage 11, NFR7.9).** This unit's stores and the conditional-write guarantees, the C1 report, first-look, mark and letter routes with their `no-store` headers, and the on-device check's isolation from the network.

**Rollback.**
- **Library code.** findings-report ships inside the app and worker release, so it rolls back with them by redeploying the previous release tag.
- **Stored data.** Revisions, the pointer, the first look and the marks carry `schemaVersion`. The previous release reads them and refuses only unknown versions (contracts BR4.1). A release that introduces a new stored version is rolled forward instead: the release notes say so, and the written rollback plan (`team.md`) names it.
- **Wording.** A wording rollback is a revert through a pull request. Like any wording change, it needs the founder's approval under section 2.

## 6. What findings-report needs from the chosen host (D-CD11)

| Need | Requirement on hosting (OQ2) | Why | Requirements |
|---|---|---|---|
| Session store: atomic operation | In one atomic operation: a compare-and-set on the pointer document, the closed-session marker check, and a write to one or two other documents of the same session (a transaction, a conditional multi-document write or a per-session lock). Proven by the conformance suite (section 4) | Opening, writing and publishing revisions safely | NFR3.1, NFR7.1, NFR8.2 |
| Session store: item size | Items of at least 256 KB, counted as the serialised item including keys and metadata (R-12, R-14). Each chunk item is kept at most 256 KB in total, so its payload is a little under that. As in NFR Design section 1 (review-03 R-04), that gives about 2 chunks for a 2,000-line bill, about 16 for a typical 20,000-line bill, and up to about 180 at the schema's longest descriptions. A store with a per-request or per-batch item limit must allow 180 chunk items plus the header in one revision | Large bills | NFR1.1, NFR7.2 |
| Session store: protection | Encryption at rest, TLS 1.2 or later, listing and deleting by session ID, the same marker-conditional writes as bill-analysis | Scoping, deletion and late writes | NFR7.1, NFR7.3, NFR8.2 |
| Session store: speed | Single-document reads and writes fast enough for a first look within 200 ms and report content within 500 ms at the 95th percentile, reading the pointer, the header, its chunks and the marks | Read targets | NFR1.2, NFR2.1 |
| App server responses | Report, first-look and letter responses compressed with gzip or Brotli, with `Cache-Control: no-store` kept end to end. No CDN or proxy caches them | Payload and privacy | NFR7.4, NFR11.1 |
| Worker | Builds share the worker. The 60 s "build findings and report" step holds the 50 s build deadline. Well under one core at the busy hour | Speed and capacity | NFR1.1, NFR14.1 |
| Logs and metrics | Collects standard-output JSON lines, counts events by name, computes percentiles over 1-hour windows with sample floors, evaluates the five alert rules from the repository, and produces the weekly timing summary | Monitoring | NFR8.1, NFR18.1 to NFR18.3 |
| Secret store | Holds the store credentials, read by the app and worker identities only; a separate staging credential for the acceptance workflow | Credentials | NFR7.3 |
| Region | The store and processing sit in the location the founder decides. No real bill data before that decision | Residency | NFR9.1 |

Hosting is checked against this table when it is chosen. Stage 10's post-deploy probe sends a synthetic session's report request through the real host. It checks that the response arrives compressed with `no-store`, and that a second request is not served from a cache.

## 7. Who builds what (R-12)

| Item | Built in | Notes |
|---|---|---|
| Stage 2 and 3 tests, the size checks, the store conformance suite, the in-memory store's scheduler, the alert rule definitions, the performance job, the wording approval script and its tests, `founder.json`, the digest path list, and the release check's reading of `findingsReportExercised` (`scripts/lib/approved-runs.mjs`) | This unit's Code Generation | Added to `checks.yml` there |
| The `accuracy-runner` job's path filter in `checks.yml` gains `units/findings-report/` (R-04) | This unit's Code Generation | So a rules change also runs the accuracy-runner container test |
| The release workflow with the additions of section 1.1 | The CI Pipeline stage | Until it exists, no real-bill or production release can be made, because only release tags with a release record are deployed |
| The release record as a GitHub Release asset with its hash in the release notes, reading the previous record by tag, the `release/store-acceptance/` folder, the run check, and the fail-closed rules (review-03 R-01) | The CI Pipeline stage | Section 1.1 "Where release records live" and section 4 steps 4 to 6 |
| `.github/CODEOWNERS` and the `main` rule | The CI Pipeline stage | Only on a public repository or a paid plan (section 2) |
| The `store-acceptance` workflow and the post-deploy probe | The CI Pipeline stage; run in Environment Provisioning once hosting is chosen | Nothing is deployed before hosting is decided |
| The letter-page chunk check turned on | family-ui's Code Generation | Section 3.1 |
| The accuracy runner scoring finding classes through findings-report, and writing `findingsReportExercised` into its run entries | accuracy-runner's next change, through the `FindingClassifier` interface (CN-22, section 8). accuracy-runner owns the field | Until then the field is missing or false, and no real-bill release is possible |

## 8. Carried points and change notes

| Point | Handled by |
|---|---|
| NFR Design review-02 R-10: buildReport tied to its revision only by checkRunId | Settled in NFR Design section 10 (founder's decision R-10 A of 2026-12-08; change note CN-19). `buildFindings` returns the revision number it opened, and `buildReport` acts only on that revision. Code Generation implements it; the stage 2 tests cover it, including a retry that shares the first build's check run (review-03 R-03) |
| NFR Design review-02 R-11: sweep at open | Settled in NFR Design section 10 (R-11 A of 2026-12-08). Opening revision n sweeps every revision below n except the current one. Code Generation implements it; stage 2 tests the stopped worker's revision above the current one |
| NFR Design review-02 R-12: chunk size | Settled in NFR Design sections 1 and 10 and its store requirement (R-12 A of 2026-12-08): items of at most 256 KB including keys and metadata. Applied here in section 6 and tested in stage 2 and section 4 |
| Corrections at the sign-off (review-01 R-10) | Still open in the requirement files only: NFR1.1 (the 20,000-line target); NFR16.1 (verification by the check-logic digest gate with `findingsReportExercised`, section 1.1); NFR17.2 (verification by the release check of section 2); NFR18.3 (the thresholds of NFR Design section 13); NFR Design section 14 (the branch rule only on a public repository or paid plan, with the release check as the gate on every plan); the Next.js version in `tech-stack-decisions.md` (16.4.6) |
| Functional Design R-08, R-11, R-15, R-19, R-24 to R-27 | This unit's Code Generation plan, as recorded in `security-requirements.md` |
| Needs on case-processing (U5) | Call `buildFindings` only when at least 50 s of the step remain. Pass the revision number from `buildFindings` to `buildReport` (NFR Design review-02 R-10). Alert on failed or timed-out build steps |
| Change note CN-IF2: finding classification for the accuracy runner (R-04, review-03 R-06 b) | Numbered CN-22 in the contract change-note list (`inception/contract-design/contract-summary.md`). Following `project.md`, the accuracy runner does not import findings-report. The interface `FindingClassifier` is declared in the contracts unit (`contracts/types/interfaces/units.ts`): outcomes, bill details and snapshot in, grouped findings with class and route out. findings-report implements it. It is bound at the contracts composition point, `bindFindingClassifier` in `contracts/standins/`, wired by `contracts/standins/container.ts`, and the accuracy runner receives it from there. Both units already depend on contracts, so the approved unit dependency map is unchanged. accuracy-runner owns `findingsReportExercised` and sets it in its next change (section 7) |

## Assumptions & Open Questions

- The founder has a GitHub account of their own, separate from the builder's, with read access to the repository. GitHub does not let a pull request's author approve it (`security-design.md`, Assumptions). [assumption]
- The repository's visibility and GitHub plan were not checked. On a private repository on GitHub Free, branch protection is not available, so the required checks in stage 1 and in bill-analysis's pipeline are shown but do not stop a merge. Releases still go only through the release workflow, which reruns the checks. The founder may want to confirm the plan at the next sign-off.
- GitHub's commit-to-pull-request lookup is assumed to find the merged pull request for a squash-merged commit, as it does today. Rule conditions 2 to 4 in section 2 reject any other pull request it returns. [assumption]
- The founder's production approval is assumed to be given on the release record, however the chosen host implements it. On a private repository on GitHub Free, deployment environments with required reviewers are not available, so this is a recorded step, not a GitHub gate. [assumption]
- GitHub Release assets are assumed to stay available as long as the release exists, with no expiry. Deleting a release or its asset is possible for the repository's administrator; the release workflow then fails closed and the founder sets a new baseline (section 1.1). [assumption]
- A `store-acceptance` run's record on GitHub (its workflow, branch and result) is assumed to stay readable after its logs expire, so the release workflow can check the run named in a conformance entry. If it cannot, the entry is unverifiable and a `production-real` release stops until a new acceptance run is made. [assumption]
- The performance tests on CI runners use a fake store with a configured delay. Real store timings come from staging once hosting is chosen.
- The exact paths of the wording folder, the store interface module and the digest's findings-report modules are set in Code Generation.
