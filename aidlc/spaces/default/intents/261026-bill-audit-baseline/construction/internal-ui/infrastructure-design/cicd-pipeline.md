# Delivery Pipeline — internal-ui (U11)

This document covers how internal-ui is built, tested, released and rolled back. The unit ships inside the app: same build, same tag, same deployment and same rollback. It has no image, no store, no migration and no secret of its own. Hosting is not decided (OQ2), so the deployment steps are requirements on the pipeline, not named services.

It adds to the automatic checks in `.github/workflows/checks.yml` and follows the rules-access pipeline (`construction/rules-access/infrastructure-design/cicd-pipeline.md`) for the release gate, the two deployment paths and the post-deploy checks. It replaces neither.

## Sources

- What has to be built and protected: `construction/internal-ui/nfr-design/` (security design sections 2, 3, 10, 14 and 15; performance design sections 6 to 9; logical components), and `infrastructure-specification.md` and `monitoring-design.md` in this folder.
- Requirement IDs and how each is verified: `construction/internal-ui/nfr-requirements/` (all files).
- Pages and workflows under test: `construction/internal-ui/functional-design/functional-spec.md` (section 3 screen inventory, W1 to W23, scenarios in section 11).
- The existing jobs and set-up: `.github/workflows/checks.yml` (the `checks` job, 30-minute limit, runs `npm run test:e2e`), `playwright.config.ts` (one `next build` + `next start` server in the skeleton profile, the local fake identity provider, `workers: 1`, `phone` and `desktop` projects), `package.json` (`@axe-core/playwright` and `fast-check` already installed).
- Team practice on merges, releases, accepted findings and checks: `aidlc/spaces/default/memory/team.md`.
- Answers Q1 to Q3 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.

## 1. Stages and gates

| # | Stage | Runs when | Gate | Requirements |
|---|---|---|---|---|
| 1 | Existing checks: dependency audit and signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, OpenAPI check, Playwright, client-import guard, Gitleaks, CodeQL | Every pull request and every push to `main` | Required checks; block merge | NFR7.10, NFR20.1, team practice |
| 2 | internal-ui code tests in Jest (section 2, "Code tests") | Every pull request, inside the stage 1 Jest step | Required; blocks merge | NFR1.3 to NFR1.7, NFR7.1, NFR7.2, NFR7.4 to NFR7.8, NFR8.1 to NFR8.3, NFR13.1, NFR15.1, NFR16.1, NFR17.1, NFR20.1 |
| 3 | Lint and architecture checks (section 2, "Lint"): the unit's ESLint blocks, the `contracts/shared/**` block (R-15), the fixture tests of each block, the `use cache` search, the logic-digest path test (R-12) | Every pull request, inside the stage 1 lint and Jest steps | Required; blocks merge | NFR7.7, NFR7.9, NFR7.10, NFR8.1, NFR11.3, NFR21.1 |
| 4 | internal-ui browser checks in Playwright (section 2, "Browser checks"): the per-merge policy check, the page-budget check, the 320 px and 200% text checks, axe-core, the storage canary, the prefetch and console checks, and each page's happy-path and "No access" tests | Every pull request, inside the stage 1 end-to-end step, on the one existing server (Q3 A) | Required; blocks merge | NFR7.3, NFR7.9, NFR8.1, NFR11.1, NFR11.2, NFR11.3, NFR12.1, NFR20.1 |
| 5 | Speed measurements of performance design section 9, in a new `internal-ui-performance` job beside `findings-report-performance` and `test-set-quality-performance` (section 2, "Speed job") | On pull requests that change internal-ui paths and nightly on `main`; first run in Build and Test | A miss blocks only a release tag (section 3), because CI runners are not the final host | NFR1.1 to NFR1.7 |
| 5b | The hourly header check, in its own workflow file `.github/workflows/internal-ui-header-check.yml` (monitoring design) | Hourly, once an environment address is set; also on demand and in every post-deploy check | A failed run notifies the builder; it blocks nothing by itself, and the release gate reads its latest staging result (section 3) | NFR7.3, NFR8.1 |
| 6 | Release workflow (production only): the rules-access release-gate checks plus the additions of section 3, then the tag | Started by hand from `main` when the founder wants a production release | Creates the tag only when every check passes | NFR7.3, NFR7.11, NFR9.1 |
| 7a | Staging deployment, with the app | Automatically on every merge into `main`, once hosting is decided | Deploys the merged commit after stages 1 to 4 passed on it, then the post-deploy checks (section 5) | NFR7.3, NFR8.1, team practice |
| 7b | Production deployment, with the app | After stage 6 created a tag, and only once the founder approves the protected production environment | Deploys only a tag with a passed release record that has already run in staging, then the post-deploy checks | NFR7.3, NFR8.1, team practice |
| 8 | Pre-launch third-party security test, the same as rules-access stage 9; its scope adds the internal-page items of security design section 14 | Once, before the first production release that handles real bills | The founder does not approve that release until high and critical findings are fixed or accepted with a written reason that expires within 90 days | NFR7.11 |
| 9 | Manual keyboard pass over every internal page | Before launch, by hand with a checklist | Recorded with the release; a failure blocks the first production release | NFR12.1 |

## 2. Job changes

### Code tests (stage 2)

All in the existing Jest step (`npx jest --coverage`) under `tests/unit/internal-ui/` and the owning units' test folders, with synthetic data only. Each component and hook has its happy path and at least two error or edge cases (NFR20.1). The new tests are:

- **The proxy matcher test.** It runs `config.matcher` through Next's own `path-to-regexp` against every route in `INTERNAL_PAGE_ROLES`, plus `/internal`, `/internal/`, `/internal/x`, `/internal/api/x` and a family path (security design section 2).
- **Role tables.** Test (a) compares each C2 handler's `internalBoundaryRoles(handler)` with the operation's `x-roles` (CN-IU9). Test (b) checks each page's role row against the union of the `x-roles` of the operations in its `INTERNAL_PAGE_OPERATIONS` row. Each page's render test uses a recording `ApiClient` (security design section 3).
- **`ApiClient`.** Timeouts; read-only retries; the two 401s in both directions; the 60 s pause on 429; refusal of an absolute URL (security design section 4).
- **The rest of the browser modules.**
  - `stepUpStore`: the allowlist and the 15-minute expiry.
  - CSV reader: fast-check properties, plus the 4 MiB and 2,001-row limits.
  - `rowToEdit` and `problemsToCells`: the R-10 mappings.
  - The download: formula prefixing.
  - `useLabelDraft`: each refusal, and the 60 KiB leaving save.
  - `ChunkedUploader`: resends and the 110-call margin, on a fake clock.
  - The export poller: polls only while building and visible.
  - The Markdown renderer.
- **Work in other units (CN-IU2 to CN-IU9, the app shell).** These tests live in the owning unit's folder:
  - test-set-quality: `toLabelEnvelope`'s round trip and the draft route's states;
  - rules-access: the `list` filter and `internalBoundaryRoles`;
  - contracts: the `DRAFT_STALE` and `DRAFT_TOO_LARGE` registry entries and catalogue text.
- **The browser-safe contracts files (Q1 A, R-15 and R-16).**
  - Each new file under `contracts/shared/` is imported in a jsdom environment with no `server-only` stub.
  - `ids.StaffId` and the shared `StaffId` accept and refuse the same values.
  - The rupee tests also run against `contracts/shared/format/`.
  - New IST tests cover a time across midnight UTC and a month end.
- **The text catalogue and wording.** The catalogue test and the wording test run over the internal entries and the support material (NFR13.1, NFR17.1).
- **The policy rules and the header check (review R-01).** `units/internal-ui/policy/policyRules.ts` and `buildInternalPolicy` are tested with fixture answers: a passing answer, and one failing answer for each rule (no header, a second non-baseline header, a script without the nonce, a repeated nonce, a cache-hit header, no `no-store`, no `noindex`). `scripts/internal-ui/header-check.ts` is tested against a local fake server that serves each fixture, including the repeat after 60 s on a fake clock.
- **The per-page check helpers (review R-02).** The account picker and the page classifier fail on a row no account meets, on a "No access" page and on a "Not found" page.

### Lint (stage 3)

- **The unit's lint blocks.** `eslint.config.mjs` gains the blocks of security design section 15 for `units/internal-ui/**`, `app/internal/**` (pages only) and `components/ui/**`:
  - `react/no-danger`;
  - the storage globals and properties, with the `stepUpStore` exception;
  - `no-console`;
  - the `no-restricted-imports` boundary, with the project-wide `pino` and crypto-random restrictions copied in. The boundary allows `@/contracts/shared/**` (R-16).
- **A new block for `contracts/shared/**` (R-15).** It refuses `server-only`, `@/contracts/server/**`, `@/units/**` and `@/app/**` imports.
- **Fixture tests.** A Jest test of the config lints one fixture file for each refused import and each refused global, and expects an error.
- **No `use cache`.** A search step fails if `"use cache"` appears under `units/internal-ui/` or `app/internal/` (security design section 6).
- **The logic-digest path (R-12).** A Jest test finds the file that defines `CATEGORIES` and fails if that path is not in `LOGIC_PATHS`. `contracts/shared/library/vocabulary.ts` is added there in the same pull request as the CN-IU6 move. The digest changes once. No approved accuracy run exists yet (`accuracy/approved-runs.json` is absent), so none is invalidated, and the pull request says so.

### Browser checks (stage 4; Q3 A)

These run in the existing end-to-end step (`npm run test:e2e`) on the one skeleton server, signed in through the local fake identity provider. Synthetic data only.

**Set-up.**
- **Accounts (R-13).** `SKELETON_STAFF_ACCOUNTS` gains `Synthetic E2E Admin` with the `ops` and `domain-admin` roles, beside the existing `ops` and `support` accounts.
- **Records (review R-02).** The internal-ui specs make their own records in a shared fixture, `tests/e2e/internal-ui/records.ts`, once per run, not in a global set-up, so no other spec sees set-up it did not ask for:

| Page | Record and how it is made |
|---|---|
| `/internal/rules/checks/{checkId}`, `/internal/quality/promote/{checkId}` | The first check that `GET rules/checks` lists; the declared checks are already in the skeleton profile. The fixture fails if the list is empty |
| `/internal/rules/changes/{changeId}` | A proposed change made by the `ops` account with `POST rules/changes` (one synthetic reference-item edit with a source). It stays proposed, so no approval, step-up or second account is needed |
| `/internal/test-set/bills/{testBillId}` and its `identifier-check`, `label`, `reconcile` and `withdraw` pages | A synthetic test bill made with `POST test-bills` as `ops`, with one synthetic one-page PDF uploaded through the chunk routes. The reconcile page then shows its "nothing to reconcile" state, which is its real frame |
| `/internal/quality/runs/{runId}` | A synthetic run imported with `POST accuracy-runs` as `ops`, from a fixture file under `tests/fixtures/synthetic/internal-ui/` |
| `/internal/test-set/quarantine/{testBillId}` | **Exempt, named.** A bill enters quarantine only through the beta hand-over sink, not through C2, and the end-to-end server runs with the beta off. The page is covered by its Jest render test and by the third-party test scope. The check prints the exemption list on every run. The exemption is removed in the Code Generation plan if the end-to-end set-up gains a beta-on server from the same build; otherwise it stays and is listed for the founder |

  None of these records is a quarantined bill or a beta reference code, so the existing empty-list assertions (`bolt25.spec.ts` on `GET /internal/api/quarantine`, `bolt30.spec.ts` on `GET /api/beta/reference-codes`) stay true. No existing end-to-end spec asserts an empty test-bill, change or run list.

**Choosing an account per page (R-13).** Both per-page checks pick, for each page in `INTERNAL_PAGE_ROLES`, an account whose roles meet that page's row:
- the sign-in page is loaded with no session;
- Home is loaded as `ops`;
- the support page is loaded as `support`;
- the two domain-admin pages are loaded as the admin account.

A check fails if no account meets a row, or if a page answers "No access" or "Not found" (except the named exemption). A missing record therefore fails the check instead of passing on a near-empty "Not found" page. The check's own unit test proves all three failures.

**Which project runs which spec.** Each project's `testMatch` or `testIgnore` chooses its specs, so no spec runs twice by accident:

| Spec | Project | What it checks |
|---|---|---|
| `tests/e2e/internal-ui/policy.spec.ts` | desktop | Every page, through the shared `policyRules` module: one `Content-Security-Policy` header equal to the expected one apart from the nonce; no `x-nextjs-cache` header; `Cache-Control` containing `no-store` (set by Next.js on per-request pages); `X-Robots-Tag: noindex, nofollow` (review R-08); every script carries the nonce, which decodes to 16 bytes and changes on a second load; no `securitypolicyviolation` event. One client-side move between linked pages. Every dialog opened. The parser-inserted script under the same policy (through `page.route`) does not run. An inline handler is blocked with `script-src-attr` (NFR7.3, security design section 2) |
| `tests/e2e/internal-ui/pageBudget.spec.ts` | desktop | Every page, from a cold start in a fresh context until the network has been idle for 500 ms: the compressed script bytes (`encodedBodySize`) are at most 300 KB, or 500 KB on the dashboard and the run page. `recharts-wrapper` is found on those two pages and nowhere else. A failure names the page, its total and its five largest scripts (NFR11.1, NFR11.3) |
| `tests/e2e/internal-ui/layout.spec.ts` | phone | Every page at 320 CSS px wide and at 200% text: nothing scrolls sideways except table regions; tap targets are at least 44 × 44 CSS px (NFR11.2) |
| `tests/e2e/internal-ui/a11y.spec.ts` | desktop | axe-core (`@axe-core/playwright`, already installed) on every page and every open dialog, with WCAG 2.2 AA rules (NFR12.1) |
| `tests/e2e/internal-ui/privacy.spec.ts` | desktop | After each workflow, every storage area is listed and holds no synthetic canary string. No prefetch request is made when a test-set link is shown. Console output holds no canary (NFR7.9, NFR8.1) |
| `tests/e2e/internal-ui/<area>.spec.ts` | desktop | Each page's happy path and its "No access" case, plus the `async` server parts that Jest cannot render (NFR20.1) |

**When to split the job (review R-03).** The trigger is the whole `checks` job, because its 30-minute limit covers every step (install, renderer build, lint, type check, Jest with coverage, the Playwright install and the end-to-end step), not the end-to-end step alone.
- A first step records the job's start time. A last step, run with `if: always()`, writes the job's elapsed time and the end-to-end step's time into the job summary and adds a `::warning::` annotation when the job took more than 22 minutes. The warning shows on the pull request and on the commit.
- The builder reads the warnings when merging each Bolt. When two runs in a row on `main` carry the warning, the internal-ui specs move to their own job in the same workflow, in the next pull request, with the same build commands and accounts, as a required check.
- The 30-minute limit stays the hard stop meanwhile.

### Speed job (stage 5; review R-09)

- **Job.** `internal-ui-performance` in `checks.yml`, following `test-set-quality-performance`: a path filter on `units/internal-ui/`, `app/internal/`, `components/ui/`, `proxy.ts`, `tests/perf/internal-ui/` and the lockfile; the short form on pull requests that change them; the full form nightly on `main`.
- **Server and data.** `next build` then `next start` in the skeleton profile with the fake identity provider, and the synthetic data of performance design section 9 seeded through the C2 API by `tests/perf/internal-ui/seed.ts`: 2,000 test bills, a 2,000-item reference list, a 2,000-edit change, a 60-page bill with 1,500 lines, a 2,000-row 4 MiB CSV and a 250-long-row CSV, a 2 MiB draft, a 25 MB page file, and an export in the building state.
- **Measures.** Playwright with Chromium, `tests/perf/internal-ui/*.perf.ts`, 20 runs per figure, the 95th percentile:
  - NFR1.1 and NFR1.2: navigation and resource timing;
  - NFR1.3: `performance.now()` and a long-task observer;
  - NFR1.4: interaction-to-next-paint per keystroke;
  - NFR1.5 and NFR1.7: request timing for the draft save and the 25 MB upload;
  - NFR1.6: the poll interval on a fake clock.
- **Results.** The job writes `internal-ui-perf.json` (each figure, its target, pass or fail, the commit) and uploads it as a build artifact named `internal-ui-performance`, kept 90 days. The job passes on a miss and marks it in its summary, because CI runners are not the final host.

The family end-to-end tests run unchanged. They prove that the move of `app/page.tsx` and the `upload/`, `progress/` and `report/` folders into `app/(family)/` changed no address and no look. `app/_skeleton/` stays where it is (R-14).

## 3. Release-gate additions (stage 6)

- **Staging header check.** The latest run of the header-check workflow against staging, after the commit being released was deployed there, passed (monitoring design).
- **Speed.** The release workflow reads `internal-ui-perf.json` from the `internal-ui-performance` artifact of the latest nightly run on `main` at or after the released commit. Every figure must meet NFR1.1 to NFR1.7. A missing or expired artifact counts as a miss. On a miss the release waits until the same measurement passes in staging, or until the founder records a dated exception with a reason in the release record.
- **Hosting rows.** The release record names the host's settings for rows H1 to H6 of the infrastructure specification. Each row was checked once when hosting was chosen and is checked again by the post-deploy checks.
- **Security test scope.** For the first release that handles real bills, the third-party report lists the internal-page items of security design section 14 (stage 8).
- **No real bills.** The no-real-bills rule of rules-access's release gate covers these pages unchanged (NFR9.1).

## 4. Secrets in CI and at run time

- This unit adds no secret. The header-check workflow reads only the public sign-in page; the environment addresses are plain repository variables, and failures reach the builder through the code host's own failed-workflow notification.
- In CI, the fake identity provider runs on `127.0.0.1` with the synthetic client ID `synthetic-internal-tools` and no client secret. The synthetic staff accounts are invented names and subjects.
- On the hosts, the identity provider's client secret and the cookie keys belong to rules-access and stay in the platform's secret store.
- The nonce is made per request and is not a secret.
- Gitleaks runs locally before each commit and in CI as for every change.

## 5. Deployment and post-deploy checks

The internal pages deploy with the app on the two paths of rules-access (section 5 there).
- **Staging.** The merged commit deploys on every merge into `main`, once hosting is decided.
- **Production.** The release tag deploys after the founder approves the protected environment.

After the rules-access post-deploy checks, these are added:

- **H1 and H3, the policy.** The header check passes on `/internal/sign-in`: one policy header, or the proxy's policy plus at most the baseline `frame-ancestors 'none'`; the nonce on every script; a different nonce on a second load (monitoring design).
- **H2, no caching.** Two loads of `/internal/sign-in` a few seconds apart carry different nonces. Neither carries a cache-hit header. `Cache-Control` contains `no-store`. This automated check sees the public sign-in page only, because no staff credential is kept in CI (review R-05).
- **H4, compression.** A script under `/_next/static/` is answered with `Content-Encoding: gzip` or `br`.
- **H5, request bodies (review R-04).** A synthetic `PUT /internal/api/test-bills/{testBillId}/uploads/{uploadId}/chunks/1` with a 4,259,840-byte body, no session and our Origin, gets the app's own JSON refusal (401 `NOT_SIGNED_IN`, with a correlation code), not the host's size refusal. The app refuses it before reading the body, so this proves only that the host admits the request by its `Content-Length`. The streamed-body part of H5 is covered by the manual step below.
- **H6, telemetry.** `NEXT_TELEMETRY_DISABLED=1` is read back from the deployed configuration.
- **Not indexed.** `/internal/sign-in` carries `X-Robots-Tag: noindex, nofollow`. No `robots.txt` rule names `/internal/` (review R-08).
- **Family pages unchanged.** `/upload` still answers with its baseline `frame-ancestors 'none'` policy.
- **H7, region.** The release record names the region of the app and of the rules-access store, and they match. The server-time SLI then watches the guard's session read (monitoring design).
- **Manual signed-in step in staging, before each production release (reviews R-04, R-05).** The builder signs in to staging with their own staff account and second factor and opens one test-set page. In the browser's network panel they confirm `Cache-Control` contains `no-store`, there is no cache-hit header, and the policy header matches. Then they upload one synthetic 25 MB page file to a synthetic test bill, which sends full 4 MiB chunks through the host. Both results go in the release record. This is manual because CI holds no staff credential.

For production, the founder confirms these checks before the release counts as done.

If any check fails:
- in staging, the deployment counts as failed and the previous release is redeployed there;
- in production, the rollback of section 6 starts at once.

## 6. Rollback

- **Code.** The internal pages roll back with the app, by redeploying the previous release tag. They keep no data, so nothing needs restoring.
- **Cross-unit work.** The changes this unit builds in other units roll back with the same tag:
  - test-set-quality's label-draft routes: their table follows that unit's forward-only migrations, and the previous release ignores it;
  - the contracts registry entries and the re-exports of CN-IU6 and R-16.
- **Host settings.** A bad header, cache or body-limit setting is reverted by a pull request to the app's infrastructure code. Until that lands, the header-check alert keeps firing.
- **Nonce regression.** If a release breaks the nonce on the host but not in CI, production rolls back to the previous tag. The fault is then fixed in CI first, with the Q2 A route-group layout as the fallback if per-request rendering itself fails.

## 7. Carried review points and change notes

| Item | Where it is settled |
|---|---|
| NFR Design R-12 (Major), logic digest | Section 2 "Lint"; infrastructure specification, corrections table |
| NFR Design R-13 (Major), domain-admin pages unmeasured | Section 2 "Browser checks"; infrastructure specification, corrections table |
| NFR Design R-14 (Minor), `app/_skeleton/` imports | Section 2 "Browser checks" (family tests unchanged); infrastructure specification |
| NFR Design R-15 (Minor), `ID_KINDS` and the `contracts/shared/**` guard | Section 2 "Code tests" and "Lint"; infrastructure specification |
| NFR Design R-16 (Minor), shared formatters | Section 2 "Code tests" and "Lint"; infrastructure specification |
| Review 1 of this stage (R-01 to R-09) | R-01: monitoring design, the header check, and stage 5b. R-02: section 2 "Records". R-03: section 2 "When to split the job". R-04: infrastructure specification row H5, CN-IU10 and section 5. R-05: row H7 and section 5. R-06: monitoring design, metrics. R-07: infrastructure specification, R-16 row. R-08: infrastructure specification, networking row, and `policy.spec.ts`. R-09: section 2 "Speed job" and section 3 |
| Points for the founder | Listed in `infrastructure-design-questions.md` ("Carried from earlier stages"): the NFR Design additions and wording changes, the Functional Design items OQ-IU1, OQ-IU2, OI-IU1 and its open findings, and the NFR Requirements findings settled in NFR Design |

## Assumptions & Open Questions

- The release workflow and the deployment jobs are built with hosting (rules-access cicd-pipeline). This file adds only the internal-ui checks to them. [assumption]
- About 35 pages, each loaded once per check on one server, are expected to add a few minutes to the end-to-end step. The 20-minute split rule in section 2 covers the case where they add more. [assumption]
- The skeleton profile's in-memory stores accept the global set-up's synthetic records through the C2 API, as the rules-access and test-set-quality end-to-end tests already do. [assumption]
