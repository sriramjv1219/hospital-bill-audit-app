# Code Summary: internal-ui (U11)

Code Generation for the whole unit, in four groups of the approved plan (D3):

- Group 1 (Bolt 40, Steps 1 to 19), commit `8a5c844` (#18);
- Group 2 (Bolt 40, Steps 20 to 30), commit `b65e081` (#19);
- Group 3 (Bolt 41, Steps 31 to 40), commit `7a01004` (#20);
- Group 4 (Bolt 41, Steps 41 to 54), on `feat/bolt-41-internal-ui-quality`; the founder accepted all 17 choices (G4-1 to G4-17) on 2026-12-23, with the recommended option each time.

Method: test-after, as the plan's Testing Contract says, with the Comprehensive strategy (10 to 15 tests per component). Each layer was implemented first, then its tests were written and run. Every record, file and figure in the tests is synthetic. No real bill was used anywhere, and no bill data goes into a shared cache, a prebuilt page or prefetched output.

## What was built

### Group 1 (Bolt 40): foundations

- **Contracts and shared code.** `contracts/shared/` (ID kinds and patterns, `formatRupees`, `groupIndian`, `formatIstDateTime`), the C2 operation union generated from OpenAPI, the support-material route (`text/support-material.md`), the family and internal app split (`app/(family)/`, `app/internal/`).
- **Policy and proxy.** `proxy.ts` with the per-request nonce and policy (`units/internal-ui/policy/buildInternalPolicy.ts`) and the shared page rules (`policyRules.ts`), the internal layout with `connection()`.
- **Access.** `INTERNAL_PAGE_ROLES`, `INTERNAL_PAGE_OPERATIONS`, `guardPage` and `GuardedPage` (fail closed, deny by default), the sign-in page and the CN-IU11 callback answer.
- **Shell and parts.** `InternalShell`, `AreaNav`, `SkipLink`, `SignOutButton`, `InternalLink` (a required prefetch choice), `ApiClient` (timeouts, read retry, the two 401 kinds, the 429 pause), `useApiData`, `usePagedRows`, the step-up store, and the shared parts (`ActionPanel`, `StepUpPrompt`, `ErrorSummary`, `DataTable`, `StateBadge`, `ReasonField`, `ConfirmDialog`, `Money`, `DateTime`, `Text`).
- **End-to-end harness.** The synthetic accounts (ops, support, ops plus domain-admin), the page picker and classifier, the record makers, and `policy.spec.ts`, `privacy.spec.ts`, `a11y.spec.ts`.

### Group 2 (Bolt 40, US8.5): rule library and promotion

- The check list and check page (shadow or off with a reason, live only through promotion), reference items, catalogue entries, labelling settings, changes and the change page (before and after, approve, self-approval reason, withdraw), overdue reviews and library tools.
- The CSV importer (size and row limits, single-pass reader, per-row checks, problems by line and column) and the formula-safe CSV download.
- The run list, promotions list and promote page (the 10 / 30 / precision gate).
- CN-IU12 (`checkClass` on check rows and the other rules-access additions); the catch-all Not found page.

### Group 3 (Bolt 41): test set

- The test-bill list, add page, bill page, identifier check, redaction, labelling queue, label page (blind labelling, minute draft saves, the leaving save, revision check), reconciliation, withdrawal and withdrawals, quarantine list and detail, and the coverage report.
- The chunked uploader and page pictures. CN-IU13 (browser-safe test-set lists).

### Group 4 (Bolt 41, US10.4): quality, admin, support and the checks

- **Step 41, charts.** `recharts` 3.11.3 pinned exactly (MIT; its new dependencies are MIT, ISC or BSD-3-Clause). `components/ui/chart.tsx` (shadcn's chart part, copied: colour variables in the container's `style` attribute, no `<style>` element). `units/internal-ui/quality/ChartPanel.tsx` loads `FigureChart.tsx` through `next/dynamic` (`ssr: false`); the drawing is `aria-hidden`, a focusable box drives the tooltip with the arrow keys, and every chart has its figures in a text table. Under reduce motion the charts are drawn without animation (`useReducedMotion.ts`).
- **Step 42, run page and dashboard.** `quality/runs/[runId]/page.tsx` and `quality/dashboard/page.tsx` with `panels.ts` (reading, precision, missed issues, ratings; "No test run yet" and "Not measured yet").
- **Step 43, exports.** `quality/exports/page.tsx`, `exports.ts` (seven state texts, bill-ID check), the poller `useExportState.ts` (every 10 s only while building and visible), part downloads as bytes through `ApiClient` with part 1's step-up.
- **Step 44, admin.** `admin/accounts` (add, roles, deactivate, activate, anonymise with a confirm), `admin/access-log` (newest first, no search box), `admin/residency` (one decision, step-up, native date field).
- **Step 45, support.** `support/page.tsx`, `MarkdownView.tsx` (headings, paragraphs, lists and bold only; raw HTML dropped; links only for `https:`), and `tests/unit/internal-ui/routeInventory.test.ts` (S13).
- **Step 46.** `tests/unit/internal-ui/linksAndDownloads.test.tsx`: every change source is a link only for a parsed `https:` URL, and every download goes through the shared formula-safe builder.
- **Step 47.** `PAGES_NOT_BUILT` is empty and a test fails if it is not. The policy, privacy and accessibility specs run on every page; the quarantine detail page is the one printed exemption.
- **Step 48.** `pageBudget.spec.ts` (300 KB, 500 KB on the two chart pages, `recharts-wrapper` only there) and `layout.spec.ts` (320 CSS px, 200% text, 44 × 44 targets). The layout check found that the shell kept a side-by-side navigation on phones and that list links were 38 px tall; the shell now stacks below the `md` width, the main area wraps long words, fact lists stack on narrow screens, selects never exceed their column, and list links use `LIST_LINK` (44 px).
- **Step 49.** `pageCases(area)` gives each page an allowed-content case and a No access case with no data read, in each area spec (`rules`, `testset`, `quality`, `admin`, `support`, `shell`).
- **Step 50.** `checks.yml`: the `checks` job records its start time and writes the job and end-to-end times to the summary, with a `::warning::` over 22 minutes. The new `internal-ui-performance` job (path filter; short form on pull requests, full form nightly) runs `tests/perf/internal-ui/run.ts`, which writes `perf-results/internal-ui-perf.json` (artifact `internal-ui-performance`, 90 days); a miss is marked, not failed.
- **Step 51.** `.github/workflows/internal-ui-header-check.yml` (hourly at minute 17 and on demand; `STAGING_URL` and `PRODUCTION_URL` repository variables), `scripts/internal-ui/header-check.ts` and `scripts/internal-ui/release-gate-header.ts`. The repository is public (HTTP 200 on 2026-12-23), so the schedule is hourly.
- **Step 52.** `README.md`: the Operations section (the `/internal/` panel, the header check, the release gate, the speed job) and the Hosting checklist (H1 to H7 and CN-IU10, 4,259,840 bytes).
- **Step 53.** This summary, `traceability.json` and `source-manifest.json`.
- **The prerender warning.** "encountered the unstable value `new Date()` while prerendering" came from `guardPage`: after `await cookies()`, `resolveStaffSession` read the clock during Next's runtime prefetch stage, and a page renders beside its layout, so the layout's `connection()` did not cover it. `guardPage` now awaits `connection()` after `cookies()`. The warning no longer appears in a full end-to-end run or the build.

## Decisions and deviations

### Accepted by the founder in Groups 1 to 3 (recorded here as accepted)

- **D4 (Group 1 findings, "Apply all recommended").** The declaration sync runs through the fake provider's step-up before the check pages; test-bill pages accept a bill with no pages and say why uploads are closed; a catch-all Not found page; CN-IU11.
- **The six Group 2 choices ("Accept all six").** Promote page roles ops and domain-admin, with Make live for ops only; an unknown internal address answers 200 with Not found and `noindex`; the site-wide `instrumentation-client.ts` sets zod jitless; the e2e record maker publishes the first library version; the step-up prompt is covered by Jest only; value labels are generated from schema names.
- **The twelve Group 3 deviations ("Accept all (Recommended)").** Extra reads on the identifier-check and redaction pages; redaction asks for the coverage labels; the labelled-bill part is a JSON text area; the synthetic set is registered one bill per call; withdrawal takes the contributor code, not a reason; the withdrawals page offers all-of-consent only; the label and identifier e2e tests answer the bill's reads with `page.route`; no one-page synthetic bill in `records.ts`; the PDF upload is covered by Jest only; a `.gitignore` exception for the test-set coverage page; `ApiClient` `keepalive`; confirm dialogs.
- **A later item.** The structured labelled-bill form (replacing the JSON text area) is a later item, not built here.
- **The bolt26 relaxation.** The bolt26 e2e accepts 404 or 422.
- **REASON_MAX 300.** The check-state reason is 1 to 300 characters.
- **Contract change notes.** CN-IU11 (the callback's 303 to the sign-in page), CN-IU12 (rules-access additions for the check and promote pages), CN-IU13 (browser-safe test-set lists), all additive with no new unit dependency.
- **`openapi.test.ts`.** Accepts 303 instead of 500 for the callback (CN-IU11).
- **e2e with `page.route`.** The tests that need a consented bill with pages answer the bill's reads with `page.route`, because no residency decision can be in force on the end-to-end server.
- **The uploader.** Covered by Jest only, for the same reason.
- **The quarantine detail exemption.** `/internal/test-set/quarantine/{testBillId}` is the one page exempt from the per-page browser checks (no quarantined bill can exist on the end-to-end server).

### Group 4 deviations and choices (accepted by the founder)

Each item gives the choice made and the recommended answer, marked "(Recommended)", with a one-line reason. The founder answered "Accept all (Recommended)" on 2026-12-23, so option A holds for every item. G4-6, G4-10, G4-13 and G4-17 go to the architecture review.

| # | Deviation or choice | Options |
|---|---|---|
| G4-1 | Exports: the page's only operations are the three export calls, so bill IDs are typed one per line rather than picked from a list | A. Accept (Recommended): no list call is allowed on this page, and the browser checks each ID. B. Add the test-bill list read to the page's operations |
| G4-2 | A step-up leaves the page and loses the open export, so the page shows the export ID and has an "Open an export" form by ID | A. Accept (Recommended): no ID goes into the address or browser storage (BR2.3, NFR8.2). B. Keep the ID in the step-up allowlist |
| G4-3 | Parts are downloaded as bytes through `ApiClient` (new `binary` option) and saved from a Blob, not as plain links, so part 1's step-up can be shown | A. Accept (Recommended): a plain link cannot handle `STEP_UP_REQUIRED`. B. Plain links, with step-up taken before the first part |
| G4-4 | `ALREADY_IN_FORCE` on exports would have shown the residency text, so `ActionPanel` and `ErrorSummary` take page-specific refusal text | A. Accept (Recommended): the same code means different things on different routes. B. One text per code everywhere |
| G4-5 | The last-ops and anonymised refusals arrive as plain `VALIDATION_FAILED`; the accounts page states the rule beside the action | A. Accept (Recommended): no contract change. B. Add named codes to rules-access (a contract change) |
| G4-6 | Residency: a staff decision can be recorded on the end-to-end server (this corrects my Group 3 statement; only the test-setup origin is refused). It is not recorded in e2e, because it would change server-wide state that other specs rely on (`REAL_BILLS_NOT_ALLOWED`) | A. Accept (Recommended): the page's browser checks and refusals are tested, and the record path is Jest-tested. B. Record one in a separate server run |
| G4-7 | S14 in e2e answers `GET /dashboard` with `page.route` (no run yet cannot be guaranteed on a shared server); S19 (poll only while building) is Jest and the speed job, both with the export read answered by the test | A. Accept (Recommended): no export can be started without a residency decision. B. A separate empty server for S14 |
| G4-8 | Dashboard ratings are shown by check (the hospital and city keys are not shown); with no run yet all four panels say "No test run yet" | A. Accept (Recommended): the functional spec's panel is by check. B. Add the hospital and city breakdowns |
| G4-9 | The route inventory has one exemption, the OIDC callback (its `code` and `state` query fields come from the provider) | A. Accept (Recommended): they are not family IDs or free text. B. No exemption (the test cannot pass) |
| G4-10 | Speed job: NFR1.5 (2 MiB draft save) and NFR1.7 (25 MB upload) are written as "not measured" with the reason, because both need a consented bill; NFR1.4 and NFR1.6 run the real page with the bill's or export's reads answered by `page.route`; the 4 MiB CSV is fully checked and then answers "too large to send at once", because a 4 MiB file of valid rows makes a body over the 4 MiB route limit | A. Accept (Recommended): measures what can be measured honestly; the release gate counts "not measured" as a miss until staging measures it. B. Seed a residency decision on a separate perf server |
| G4-11 | The support material lives at `text/support-material.md` (plan Q5) rather than the functional spec's path | A. Accept (Recommended): one reviewed file next to the catalogue. B. Move it |
| G4-12 | The chart's text table follows the chart in the DOM; it is drawn first on screen because the chart chunk loads lazily | A. Accept (Recommended): the table is always there, and the chart adds to it. B. Put the table first |
| G4-13 | The layout check (Step 48) changed Group 1 to 3 parts: the shell stacks below `md`, main wraps long words (`wrap-anywhere`, reset inside tables), fact lists stack on narrow screens, selects are capped at their column, list links are 44 px (`LIST_LINK`) | A. Accept (Recommended): needed for AC7.8.5 and AC7.8.6 on every page. B. Exempt pages instead |
| G4-14 | The header check also fails on `age` and a host cache-status hit (`cache-status`, `x-cache`, `x-vercel-cache`, `cf-cache-status`), as the monitoring design lists; this is `noHostCacheHit` in the script, so the per-merge policy spec is unchanged | A. Accept (Recommended): the extra headers only exist on a host. B. Move the rule into `policyRules.ts` |
| G4-15 | No wording test over the internal catalogue or the support material existed, though the plan (Steps 17, 45, Q5) names one; `tests/unit/internal-ui/text/internalWording.test.ts` adds it with findings-report's `checkWording` | A. Accept (Recommended): closes US5.10's part for this unit (AC5.10.1, AC5.10.4, AC5.10.5). B. Leave it out |
| G4-16 | The header-check result is kept as the `internal-ui-header-check` artifact for 30 days; `release-gate-header.ts` takes the downloaded file's path, for the release workflow built with hosting | A. Accept (Recommended): the gate needs only the latest run. B. A longer retention |
| G4-17 | Architecture review item: `readCsv` reads the whole file in one call before the sliced row checks, where performance design section 2 describes a sliced reader. The longest task measured 126 to 163 ms on 4 MiB (target 200 ms), so it passes today | A. Leave it and watch the speed job (Recommended): it meets NFR1.3 with margin locally. B. Slice the reader now (a Group 2 file) |


## Open points for the founder (carried)

- **Functional Design.** OQ-IU1, OQ-IU2 (AC8.5.1 names the domain admin; the built state route allows ops only; recommended: amend AC8.5.1 to name ops), OI-IU1 (the re-run panel of BR3.6 waits for it) and the open FD findings.
- **NFR Requirements.** R-01, R-10, R-11 (settled in NFR Design).
- **NFR Design.** The additions and wording changes listed at the end of `security-design.md` and `performance-design.md`.
- **Infrastructure Design.** `noindex` only, with no `robots.txt` rule; the header check's detection time of about 75 minutes through the code host's notification; the quarantine detail page exempt from the per-page browser checks; CN-IU10 (rules-access's request-size row becomes 4,259,840 bytes counted on the streamed body; listed in `README.md`, because rules-access's design files are frozen).
- **Stage validity.** contract-design and delivery-planning have drifted.
- **Support material wording.** `text/support-material.md` needs the founder's review (BR7.1).
- **Pre-existing gap.** `exportRace.test.ts` needs `npm run test:s3:up` locally.

## Checks (Group 4 working tree)

All run on 2026-12-23 with Node v24.19.0 and `NEXT_TELEMETRY_DISABLED=1`.

| Check | Result |
|---|---|
| Lint, format check, type check | Pass, pass, pass |
| Jest with coverage | 346 suites, 5,506 passed, 1 skipped; lines 93.77% overall; internal-ui (units, app pages, scripts, chart part) 99.27% of lines (11,756 of 11,842) |
| Playwright end-to-end (`npm run test:e2e`) | 351 passed, 0 failed (235 of them internal-ui); no "unstable value `new Date()`" line in the server log |
| `openapi:check`, `check:client-import` | Pass, pass |
| `check:logic-digest` | `1b976e2e2e54ade1f9c75d0fd07b71c091e14aa9c1793ceba81c05c0f7b476ca` (unchanged) |
| `check:findings`, `check:versions` | 3 accepted findings, all current; every runtime dependency exact |
| `npm audit --audit-level=high` | Exit 0: no high or critical; 25 moderate (unchanged from Group 3) |
| `npm audit signatures` | 842 verified registry signatures, 195 verified attestations |
| Database tests (`test:db:up`, `test:s3:up`, `test:s3:intake`, as CI) | 37 suites, 295 passed, 2 skipped; document-intake 10 suites, 58 passed; then torn down |
| `internal-ui-performance` short form | Every measured figure passes (frame 33.4 ms, data 74.1 ms, CSV 110.2 ms with a longest task of 143 ms, 2,001 rows refused in 9.9 ms, label form 108.7 ms, keystroke 32 ms, 0 wrong export reads); NFR1.5 and NFR1.7 not measured (G4-10) |
| Header-check unit tests | `headerCheck.test.ts` 21 passed, `releaseGateHeader.test.ts` 6 passed |
| Traceability sensor | Pass, 0 findings |
| Gitleaks over the Group 4 files | No leaks |
| Repository visibility | Public (HTTP 200), so the header check is hourly |
| Code security scan (CodeQL, on the PR) | First run blocked on one high finding, `js/incomplete-multi-character-sanitization` in `support/MarkdownView.tsx` `dropHtml`: one pass could leave a new tag behind (`<<b>script>`). Fixed by one combined pattern removed repeatedly until nothing changes, with tests that no tag, comment or end tag is left. The output was always React text, so nothing could run |


## Records

- `traceability.json` covers 23 acceptance criteria, 33 rule IDs and 32 NFRs: 83 OK and 5 N/A. The traceability sensor passes with no findings.
- `source-manifest.json` lists 364 files written by the unit across the four groups.
