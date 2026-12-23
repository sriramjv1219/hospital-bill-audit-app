# Performance Design — internal-ui (U11)

This design says how the internal tools' pages meet their speed, device, accessibility and localisation targets (`construction/internal-ui/nfr-requirements/performance-requirements.md`, NFR1.1 to NFR17.1) and the technology requirements NFR11.3, NFR20.1 and NFR21.1 (`tech-stack-decisions.md`). The work behind each page is done by the C2 API in rules-access and test-set-quality, whose targets (reads within 1 s, writes within 2 s, at the 95th percentile) apply. The design here keeps the browser side within the remaining budget. Two staff at most use these pages, desktop first.

## Sources

- The requirements: `construction/internal-ui/nfr-requirements/performance-requirements.md` and `tech-stack-decisions.md`.
- The design: `construction/internal-ui/functional-design/functional-spec.md` (W1 to W23), `rules.md` (BR5.3, BR6.1 to BR6.7) and `frontend-components.md`.
- The contracts: `inception/contract-design/contract-summary.md` (keyset paging of 200 rows; 4 MiB chunks, D-CD16; 120 calls a minute per staff session, CN-15).
- The answers and the R-01 test: `nfr-design-questions.md` in this folder (Q3 A for the CSV check, Q4 A for the label form).
- The Next.js 16.4.6 guides: `content-security-policy.md` (per-request rendering for nonces), `08-caching.md`.
- Project rules: no user data in a shared cache, a prebuilt page or prefetched output (`team.md`); Tailwind and shadcn/ui with the native element when a part pushes a page over budget (`project.md`).

## 1. Latency budget per page (NFR1.1, NFR1.2)

| Step | Budget | Running total | How it is kept |
|---|---|---|---|
| Proxy: nonce and policy | 5 ms | 5 ms | 16 random bytes and one string join; no I/O |
| Page guard: `resolveStaffSession` and the role check | 250 ms | 255 ms | One session read through rules-access, which also touches the idle clock; the role check is in memory |
| Server render of the frame (shell, heading, controls or "Loading") | 150 ms | 405 ms | No data is fetched on the server for the frame; the page draws its skeleton |
| Transfer and hydration of the frame | 350 ms | 755 ms | 300 KB budget (section 6); system fonts only |
| **Frame shown** | | **within 1 s** (NFR1.1), 245 ms margin | |
| First data call, sent at hydration | 1,000 ms | 1,755 ms | The API's own read target, including its session touch |
| Draw the first 200 rows | 100 ms | 1,855 ms | Plain table rows, no per-row effects |
| **Data shown** | | **within 2 s** (NFR1.2), 145 ms margin | |

The table is a planning budget. Adding up per-step 95th percentiles overstates the 95th percentile of the whole, so the table is on the safe side. NFR1.1 and NFR1.2 are passed or failed only by the Build and Test measurement (section 9), not by this table. If the guard's session read is slower than 250 ms on the chosen host, Infrastructure Design revisits it.

**Rendering.** Every internal page renders per request with no prebuilt part (security design section 2). The test of 2026-12-22 showed this costs nothing for these pages: they hold staff data and could never be prebuilt. There is no server-side or browser-side cache of API answers. `useApiData` keeps the current answer in page memory for as long as the page is open, and a "Reload" button asks again.

**Paging.**
- Every list reads one keyset page of at most 200 rows, and "Load more" appends the next one.
- A change of 2,000 edits shows 200 edits at a time (CN-IU4).
- The labelling queue and the test-bill list are single filtered calls (CN-IU7).
- No page loops over many calls to build a view.

## 2. The CSV check (NFR1.3; Q3 A)

- **Before reading.** The size check runs on `File.size` at once. The row limit is checked by the reader itself as it counts rows, so a quoted cell with line breaks is one row. A file with too many rows is refused as soon as row 2,001 begins, well within 1 s.
- **Reading and checking.** The single-pass reader of security design section 7 runs on the main thread in slices. Each row is checked against its zod schema as it is read. A slice ends after 250 rows or after 40 ms of work, whichever comes first. The reader keeps its state between slices and can stop inside a row, so even a file with a few very long rows never makes a task near the 200 ms limit. After each slice the loop yields through `scheduler.yield()`, or `setTimeout(0)` where that is missing. Build and Test measures the longest task with a long-task observer, on the 2,000-row, 4 MiB synthetic file and on a synthetic file of 250 very long rows.
- **Time.** A 2,000-row, 4 MiB file finishes within 3 s with a progress line. In a hidden tab the browser slows timers, so the check finishes later; the target applies to a visible tab.
- **Sending.** The checked rows become one change-set body, whose byte length is checked against the 4 MiB route limit before sending (security design section 7). It is sent once. The 422 answer lists at most 100 problems; they are mapped back to lines and columns in one pass, with the note that only the first 100 are shown.

## 3. The label form (NFR1.4; Q4 A)

- **Layout.** The page lines part shows one bill page at a time, beside that page's picture, with page tabs ("Page 3 of 60"). About 25 rows are on screen. The labelled-bill part and the issues part stay one form each.
- **State.** The form state is held per part, and page lines per page, in a reducer. A keystroke updates one row's object only, and each row component is memoised on its own row, so typing redraws one row.
- **Draft saves.** They build the whole envelope from that state off the keystroke path, in a scheduled task. JSON is stringified once per save. A 2 MiB draft takes a few tens of milliseconds and never runs during a keystroke handler.
- **Pictures.** Page pictures load only for the shown page and its neighbours. Each is an `<img>` from `GET …/pages/{page}` with `loading="lazy"`, `no-store` and no prefetch.
- **Target.** With 1,500 lines over 60 pages, opening the page draws the form from its draft within 2 s, and each keystroke within 100 ms at the 95th percentile, measured as interaction-to-next-paint in Build and Test.

## 4. Draft saves and the leaving save (NFR1.5)

- **The minute timer.** It sends one `PUT …/label-draft` a minute while there are unsaved changes, never two at once. A save still in flight when the next minute comes is not doubled; the timer waits.
- **Speed.** A 2 MiB draft is answered within 2 s (test-set-quality's write target).
- **The leaving save.** On `pagehide`, the page sends a final save with `keepalive: true` only when the body's UTF-8 byte length is under 60 KiB (61,440 bytes). Otherwise it relies on the last minute's save.

## 5. Uploads and polling (NFR1.6, NFR1.7)

- **Uploads.** `ChunkedUploader` sends a page file in 4 MiB chunks, one at a time.
  - A failed chunk is resent after 2 s, then 4 s, then 8 s, at most three times, and only that chunk.
  - The uploader counts its own calls in its tab and waits when 110 calls would be reached within a rolling minute, keeping a margin under the 120-call limit (CN-15). All tabs of one staff session share that limit, so another tab or the draft timer can still cause a 429. The API sends no `Retry-After` header, so on a 429 the uploader pauses 60 s and then resends the refused chunk, as every other call does (security design section 4).
  - A 25 MB page is 7 chunks and completes within 30 s on the automatic-check runner.
- **Polling.** The export page reads the export's state every 10 s only while it is "building" and `document.visibilityState` is `visible`. It stops at any other state. No other page polls.

## 6. Page weight (NFR11.1, NFR11.3)

- **Budgets.** 300 KB of first-load JavaScript per internal page; 500 KB on `/internal/quality/dashboard` and `/internal/quality/runs/{runId}`, which load Recharts.
- **What is counted.** Next.js 16 no longer reports first-load sizes, and its build manifests do not list each App Router page's chunks in a documented form (review R-04). So the budget is measured where it matters, in the browser. **First-load JavaScript** of a page is the sum of the compressed body bytes (`PerformanceResourceTiming.encodedBodySize`, as `next start` serves them with gzip) of every script resource the page loads from a cold start in a fresh browser context, until the network has been idle for 500 ms. Chunks loaded by `next/dynamic` before that point are counted, which is what puts the chart code into the two chart pages' figure. 300 KB means 300 × 1,024 compressed bytes. This reading of inception NFR11 is listed for the founder at the approval step.
- **The check.** `tests/e2e/internal-ui/pageBudget.spec.ts` runs on every merge in the existing end-to-end set-up (`next build` then `next start`), signed in as a synthetic `ops` account. For every page in `INTERNAL_PAGE_ROLES` it sums the bytes above and fails on any page over its limit, naming the page, its total and its five largest scripts.
- **Chart code only on chart pages.** For every page it also fetches the text of each loaded script and searches for `recharts-wrapper`, a class name that Recharts' own code always contains. The search must find it on the dashboard and on the run page, which is the check's own positive control: if Recharts ever stops containing the marker, the check fails there instead of passing silently. It must not find it on any other page.
- **No dependence on build-file formats.** The check reads only what the browser receives, so a change in Next.js's build output cannot make it pass silently. Pages are measured with a synthetic data set small enough that data never adds scripts.
- **What keeps the weight down.**
  - The chart part is a `next/dynamic` import, with its text table drawn first.
  - The two Radix packages are imported only by `Dialog` and `AlertDialog`.
  - The unit draws inline SVG icons and uses no icon package.
  - The local class helper replaces `clsx`, `tailwind-merge` and `class-variance-authority`.
  - System fonts only.

## 7. Narrow screens, accessibility and localisation (NFR11.2, NFR12.1, NFR13.1, NFR17.1)

- **Layout.** Built mobile-first with Tailwind: one column below 768 px. Tables scroll inside their own `overflow-x-auto` region with a visible caption. Controls have `min-h-11 min-w-11` (44 × 44 CSS px). Playwright runs every page at 320 px wide and at 200% text.
- **Accessibility.**
  - Every page has a "Skip to content" link first, one `h1`, and focus moved to the error summary on a refused form.
  - The two Radix dialogs keep focus inside and return it on close.
  - Charts are `aria-hidden`, with their text table and caption as the alternative and animation off under `prefers-reduced-motion`.
  - axe-core runs on every page and every open dialog on every merge.
- **Text.** All user-facing text comes from the shared text catalogue. Amounts and times go through the shared ₹ and IST formatters. The catalogue and wording tests run on every merge.

## 8. Tests, coverage and telemetry (NFR20.1, NFR21.1)

- **Tests.**
  - Jest through `next/jest` with Testing Library covers each component and hook: the happy path and at least two error or edge cases.
  - fast-check property tests cover the CSV reader.
  - Playwright covers each page's happy path and its "No access" case, plus the `async` server parts.
  - Synthetic data only. Line coverage stays at 80% or more on the unit's source.
- **Telemetry.** None: no analytics, no browser error reporting, Next.js usage reporting off.

## 9. Measuring (Build and Test)

- **Set-up.** One run, against a test environment with synthetic data only: 2,000 test bills, a list of 2,000 items, a change of 2,000 edits and a 60-page bill with 1,500 lines. Playwright with Chromium on the automatic-check runner, 20 runs per figure, 95th percentile reported.
- **Measures.** Navigation and resource timing for NFR1.1 and NFR1.2; `performance.now()` and a long-task observer for NFR1.3; interaction-to-next-paint per keystroke for NFR1.4; request timing for NFR1.5 and NFR1.7; a fake clock for NFR1.6.

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- The latency split of section 1, the 110-call margin and the resend delays of section 5, and the neighbour-picture loading of section 3 are design figures chosen here to meet the confirmed targets.
- The page-budget check in the browser (`tests/e2e/internal-ui/pageBudget.spec.ts`), with first-load JavaScript counted as compressed bytes and the `recharts-wrapper` marker check (section 6, review R-04). This replaces "the build check reads the build report" in NFR11.1, because Next.js 16 no longer reports first-load sizes.
- The slice end after 40 ms of work, the reader-side row count, and the hidden-tab note (section 2, review R-07).
- The 60 s pause on a 429 (section 5, review R-05).
- The rebalanced latency budget, stated as a planning figure (section 1, review R-06).

## Assumptions & Open Questions

- The app, its database and its file area are in the same region. If hosting places them apart, Infrastructure Design checks the 300 ms guard budget and the 1 s read target again. [assumption]
- `scheduler.yield()` is in current Chrome and Edge; Firefox and Safari fall back to `setTimeout(0)`, which meets the 200 ms limit with the same slices of at most 250 rows or 40 ms. [assumption]
- `recharts-wrapper` stays in Recharts' code in the pinned version. The positive control on the two chart pages fails the check if it does not. [assumption]
