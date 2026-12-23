# Performance Requirements — internal-ui (U11)

These are the speed, device, accessibility and localisation targets for the internal tools: the pages under `/internal/` that the builder and the founder use. Each target names a metric, a percentile, a load and a way to measure it. The server work behind each page (the C2 API) belongs to rules-access and test-set-quality, whose own targets apply; the targets here are what a staff member sees in the browser.

The unit is an internal tool for two people, desktop first. No target here is on a family's path.

## Sources

- Inception requirements NFR1, NFR11, NFR12, NFR13: `inception/requirements-analysis/requirements.md`.
- The workflows W1 to W23 and the rules BR1 to BR7: `construction/internal-ui/functional-design/functional-spec.md`, `rules.md` and `frontend-components.md`.
- The API targets this unit relies on: rules-access and test-set-quality NFR Requirements (reads within 1 s, writes within 2 s, at the 95th percentile), and the contract limits in `inception/contract-design/contract-summary.md` (4 MiB chunks, D-CD16; 120 internal calls a minute per staff session, CN-15).
- The first-load budget: `project.md` Tech Stack, and the answers Q8 B and Q8a B in `construction/internal-ui/functional-design/functional-design-questions.md`.
- Answers Q1 A and Q2 A and the decisions applied directly: `nfr-requirements-questions.md` in this folder.

## How the targets are measured

- **Where.** In Build and Test, once, against a test environment holding synthetic data only: 2,000 test bills, a reference list of 2,000 items, a change of 2,000 edits and a synthetic bill of 60 pages with 1,500 lines. Not on every merge (Q2 A).
- **How.** Playwright with Chromium on the automatic-check runner, with no CPU or network throttling. A page's times come from the browser's navigation and resource timing; an in-browser task's time comes from `performance.now()` around it. Each figure is taken over 20 runs, and the 95th percentile is reported.
- **Load.** One or two staff at a time, which is the real use. There is no load test (Q2 A).

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR1.1 | **Page frame.** Every internal page shows its frame (the shell, the heading, and either the page's controls or its "Loading" state) within 1 s of the request at the 95th percentile. This includes the page guard: the session check through `resolveStaffSession` and the role check (W1). | Timing test over every page in `INTERNAL_PAGE_ROLES`, signed in as ops. | NFR1; Q2 A |
| NFR1.2 | **Page data.** A page's data is shown within 2 s of the request at the 95th percentile. A list shows its first 200 rows; a change of 2,000 edits shows its first 200 edits (CN-IU4); the test-bill list and the labelling queue read at 2,000 bills; the coverage report and the dashboard read with 50 runs held. Lists never load more than one page of 200 rows at a time ("Load more"). | Timing test per page at the synthetic sizes above. | NFR1; Q2 A; W5 to W23 |
| NFR1.3 | **CSV check in the browser.** A CSV file of 2,000 data rows and up to 4 MiB is read, converted cell by cell and checked against the list's value schema (W6, BR3.5) within 3 s at the 95th percentile, with the page staying responsive: no single task over 200 ms blocks the page while it runs. The check of a file that is refused before parsing (over 4 MiB, or more than 2,000 data rows) answers within 1 s. | Timing test with a 2,000-row, 4 MiB synthetic price list; a long-task observer finds no task over 200 ms. | NFR1; Q2 A; Q4 A |
| NFR1.4 | **Label form.** For a 60-page synthetic bill with 1,500 page lines, opening the label page shows the form filled from its draft within 2 s, and each keystroke in any field is drawn within 100 ms at the 95th percentile. A draft save runs in the background and never blocks typing. | Timing test typing 100 characters into fields at the start, middle and end of the form; an interaction-to-next-paint measurement per keystroke. | NFR1; Q2 A; W9 |
| NFR1.5 | **Draft saves.** A draft save sends the whole form once a minute while there are unsaved changes (BR4.2). A draft of up to 2 MiB is answered within 2 s at the 95th percentile (test-set-quality's write target). On leaving the page, a final save is sent with `keepalive` only when its body is under 60 KiB (W9). | Timing test of a 2 MiB draft save; a test of the leaving save at 59 KiB and at 61 KiB. | NFR1; W9; CN-IU3 |
| NFR1.6 | **Polling.** The export page reads the export's state every 10 s only while the state is "building" and the page is visible, and stops at any other state (W19). No other internal page polls. | A test with a fake clock counts the reads in each state and with the page hidden. | NFR1; W19 |
| NFR1.7 | **Uploads.** A page file is sent in 4 MiB chunks, one at a time, with the failed chunk resent after a dropped connection (W11). A 25 MB page completes within 30 s on the automatic-check runner. The uploader stays within the 120-calls-a-minute limit per staff session (CN-15). | Upload test with a synthetic 25 MB page; a test drops the connection once and finds only the failed chunk resent. | NFR1; NFR11; W11; CN-15 |
| NFR11.1 | **First-load budget.** Every internal page loads at most 300 KB of JavaScript on first load. The dashboard (`/internal/quality/dashboard`) and the run page (`/internal/quality/runs/{runId}`) may load up to 500 KB each, because of their charts. The chart code is loaded only on those two pages. Going over either limit fails the build check (BR6.6). | The build check reads the build report and fails on any page over its limit; a test finds no chart code in any other page's bundle. | NFR11; Q8a B; BR6.6 |
| NFR11.2 | **Narrow screens.** Every internal page works at 320 CSS px wide and with text at 200%, with nothing scrolling sideways except tables, which scroll in their own area (AC7.8.3, AC7.8.5). Every control is a tap target of at least 44 × 44 CSS px, except inline links in running text (BR6.7). | Playwright checks at 320 CSS px and 200% text on every page; an automated target-size check. | NFR11; NFR12; BR6.7 |
| NFR12.1 | **Accessibility.** Every internal page meets WCAG 2.2 level AA (BR6.3): keyboard only, visible focus, "Skip to content" first, errors announced and focused, colour never the only carrier of meaning. Charts are `aria-hidden`, with a text table and caption as the alternative, tooltips on focus and hover, and no animation under reduce motion (BR5.3). | axe-core through Playwright on every page and on each open dialog, on every merge; a manual keyboard pass over every page before launch. | NFR12; BR5.3; BR6.3 |
| NFR13.1 | **Localisation.** Amounts use ₹ with lakh and crore grouping, and dates and times use IST, through the shared formatters (BR6.5). No user-facing text is written in a component; all of it comes from the text catalogue (BR6.1). | Formatter tests; the text-catalogue test on every merge. | NFR13; BR6.1; BR6.5 |
| NFR17.1 | **Wording.** No internal text-catalogue entry or line of the support material uses the forbidden wording or carries an advertisement or referral link (BR6.4). | The wording test on every merge. | NFR17; BR6.4 |

## Browsers (applied directly)

The current and previous major versions of Chrome, Edge, Firefox and Safari on desktop, and Chrome on Android, which are the Next.js defaults. The automatic checks run the end-to-end tests in Chromium; a manual pass in Firefox and Safari is part of the pre-launch check.

## Resource limits (starting values)

| Resource | Limit | Reason |
|---|---|---|
| First load per page | 300 KB; 500 KB on the dashboard and run pages | Q8a B; BR6.6 |
| List page size | 200 rows or edits | API keyset paging |
| CSV import file | 4 MiB, 2,000 data rows | Route limit `MAX_ROUTE_EDITS`; W6 |
| Label draft | 2 MiB of JSON | CN-IU3 |
| Leaving save | under 60 KiB, else none | Browser `keepalive` limit; W9 |
| Upload chunk | 4 MiB | D-CD16 |
| Export polling | every 10 s while building and visible | W19 |
| Calls per staff session | 120 a minute | CN-15 |

## Additions beyond the confirmed answers

These are not among the Q2 A figures and are shown so the founder can check them at the gate:

- NFR1.5: a draft of up to 2 MiB is saved within 2 s at the 95th percentile, and the leaving save is sent only under 60 KiB. The 2 s figure is test-set-quality's own write target; the 2 MiB and 60 KiB limits come from the Functional Design (W9, CN-IU3).
- NFR1.7: a 25 MB page uploads within 30 s on the automatic-check runner; chunks are sent one at a time, only a failed chunk is resent, and the uploader keeps within 120 calls a minute. The 4 MiB chunk and the call limit come from the contracts (D-CD16, CN-15); the 25 MB size and the 30 s figure are new here.
- NFR1.3: the 200 ms longest-task limit while the CSV is checked, so the page stays responsive.

## Deviation from the inception requirements

- **NFR11.1 against inception NFR11.** Inception NFR11 says each page loads at most 300 KB of JavaScript on first load. Here the dashboard and the run page may load up to 500 KB each, because of their charts. This follows the founder's Functional Design answer Q8a B ("allow over 300 KB" for those two pages). Every other internal page keeps 300 KB, no family page is affected, and the build check fails either page over 500 KB. The founder confirms this deviation at the gate.

## Assumptions & Open Questions

- The targets assume the app, its database and its file area are in the same region. If hosting puts them far apart, NFR Design checks NFR1.1 and NFR1.2 again. [assumption]
- A 60-page bill with 1,500 lines is taken as the largest bill to label; it is the 60-page limit of the test set with about 25 lines a page. [assumption]
- The automatic-check runner is not yet chosen (`team.md`). If it is much slower than a current laptop, Build and Test records the runner and may measure NFR1.3 and NFR1.4 on the builder's machine instead, with the same synthetic data. [assumption]
