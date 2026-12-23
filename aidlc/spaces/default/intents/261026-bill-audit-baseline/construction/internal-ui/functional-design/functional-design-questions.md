# Functional Design Questions — internal-ui (U11)

internal-ui is the internal tools that the builder and the founder use: sign-in, the rule library, the Labelled Test Set, quality measurement and promotion, the dashboard and the support material (`inception/units-generation/unit-of-work.md`, U11). It owns two stories, US8.5 and US10.4, and the story map also lists it for US5.10, US7.6 and US7.8 (`unit-of-work-story-map.md`). It holds no rule or test-set logic and no stored data. Everything it shows or changes goes through the internal tools API (C2), which rules-access (U9) and test-set-quality (U10) have already built (`inception/contract-design/contract-summary.md` C2, CN-14 to CN-16, CN-39 to CN-50). Four screens are sketched in Refined Mockups (I1 Sign in, I2 Approve a rule change, I3 Promote a check, I4 Withdraw a bill), and the rest are described there (`inception/refined-mockups/mockups.md`, `interaction-spec.md` §7).

Most of what this unit needs is settled upstream. Only the gaps below are asked.

## Already settled (not asked again)

- **Who uses it.** The builder and the founder, on desktop first. Their roles are `ops`, `domain-admin` and `support` (FR15.2, FR14.6).
- **Sign-in.** Sign-in goes through the provider routes `/internal/api/auth/*` (C4). A failed sign-in shows a generic error that never says which part was wrong, and there is no cognitive test (I1, WCAG 3.3.8).
- **Staff session limits.** A staff session ends after 30 minutes idle or 8 hours in all, and a recent second factor lasts 10 minutes (NFR7.5).
- **Rendering.** Every internal page is rendered per request and never cached. Answers carry `Cache-Control: no-store`, and nothing goes into a shared cache, a prebuilt page or prefetched output (U11 notes, `team.md`).
- **No case lookup.** No screen can search for or open a family's case (FR15.3, AC10.4.2).
- **Blind labelling.** The labelling screen never shows AI output or the other person's labels (FR16.7, AC9.2.1, AC9.2.2).
- **Switching a check.** A check is switched to shadow or off directly, with a typed reason of 1 to 300 characters. "Live" leads to the promotion screen and is refused on the state route (US8.5, CN-16, ADR-006).
- **Promotion.** "Make live" is enabled only when the run has at least 10 bills with the error, 30 without, and meets the precision target. Values exactly at 10, 30 and 90.0% pass. Each failing row shows its shortfall, and the disabled reason is given in text (I3, FR16.12).
- **Self-approval.** A person may approve their own change with a typed reason, and it is logged as a self-approval. Approval is refused when who, what, why or source is missing (I2, AC8.2.3, AC8.2.4).
- **Withdrawal.** Withdrawing a bill lists what is deleted. Backups expire after 30 days (I4, ADR-009).
- **API style.** Browser calls are REST route handlers described with OpenAPI, never Server Actions. Every write checks the Origin header (project rules, D-CD8).
- **Error text.** An API error shows the text-catalogue entry for its code, never the unit's own reason (CN-2).
- **Look and accessibility.**
  - Tailwind, with shadcn/ui components copied into `components/ui/`; the native element is used where a shadcn component would push a page over 300 KB first load (project rule).
  - WCAG 2.2 AA, with one h1 per screen and disabled reasons given in text (accessibility checklist, I1–I4).
  - Amounts use ₹ with lakh and crore grouping, times use IST, and no screen text is hard-coded in components (NFR13).
- **Test data.** Test-set screens are built and tested with synthetic bills only. No real bill reaches any environment until the founder's residency decision (NFR9, FR16.13).

## Q1. Which internal screens this build includes

The C2 API offers far more than the four sketched screens. Beyond the rule library, labelling, promotion and the dashboard, it also offers:
- staff accounts and the access log;
- the beta quarantine and redaction, and the identifier check;
- the coverage report and accuracy-run import;
- exports for the offline runner, the rule-snapshot download and the declaration sync;
- the residency decision.

A. (Recommended) A screen for every C2 route, grouped into six areas: Sign-in; Rule library (checks and switching, reference items, catalogue, labelling settings, changes and approval, overdue items, declaration sync, snapshot download); Test set (bills, page upload, identifier check, labelling, differences and reconciliation, withdrawal, quarantine and redaction, coverage); Quality (accuracy runs, promotion, dashboard, exports); Admin (staff accounts, access log, residency decision); Support. Reason: the builder and the founder are the only staff, and nothing else calls these routes, so every built capability can be used without a terminal.
B. Screens only for the stories and the four sketched screens. Accounts, the residency decision, exports, the snapshot download and the declaration sync run from a small command-line script. Reason: a smaller UI, but those tasks need a terminal, and the second-factor step still needs a browser.
C. Build the rule library, quality and admin areas now, and the test-set areas in a later build. Reason: a faster first build, but the test-set routes that are already built stay unusable until then.
X. Other (please specify)

[Answer]: A

## Q2. How each page checks the role and gets its data

The unit must check the role before every route. Two ways to get data exist: the C2 REST API, which already checks roles, writes the access log and checks the Origin; or the in-process interfaces C13 and C14.

A. (Recommended) Before rendering anything, each page's server part checks the staff session and the route's roles through rules-access `authorize` (C13). A page the person may not use answers "not signed in" or "no access" and shows no data. The navigation lists only the areas the person's roles allow. All data reads and every change then go from the browser through the C2 REST API. Reason: roles, access logging and the Origin check stay in one place, the API that is already built and tested; the pages hold no logic.
B. As A, but each page's server part reads its data in-process through C13 and C14 and renders it; only changes go through REST. Reason: a faster first view, but every read would have to repeat the API's role lists and access-log entries in the pages.
C. Pages are static shells; only the API's "not signed in" and "no access" answers decide what the person sees. Reason: simplest, but a static shell is a prebuilt page, and the unit's "role check before every route" would be left to the API alone.
X. Other (please specify)

[Answer]: A

## Q3. What happens when an action needs a fresh second factor

Many `ops` actions need a second factor from the last 10 minutes, and the API answers `STEP_UP_REQUIRED` otherwise: switching a check, approving a change, the declaration sync, the snapshot download, accounts, the residency decision, withdrawals, promotions and exports. The step-up goes to the identity provider and back, which reloads the page.

A. (Recommended) On `STEP_UP_REQUIRED` the screen says "This needs a fresh second factor" and offers a button to the step-up, which returns to the same screen. The action's short typed inputs are kept in this browser tab's session storage across that one round trip and cleared on return; the person then presses the action again. The inputs kept are reasons and rule-edit values, which are reference data. Nothing from the test set is kept, including bill content, labels and reference codes. Reason: nothing typed is lost, and no bill data is written to the browser.
B. Every such action asks for the step-up first, before the form opens, whether or not the last one is still fresh. Reason: no lost input, but one sign-in prompt per action even within the 10 minutes.
C. On `STEP_UP_REQUIRED`, send the person to the step-up and let them type the action's inputs again. Reason: simplest, and nothing is kept, but typed reasons are lost.
X. Other (please specify)

[Answer]: A

## Q4. How a long labelling session is protected

Labelling one real bill can take a long time, and the C2 API stores labels only when they are submitted (`POST /test-bills/{testBillId}/labels`). A staff session ends after 30 minutes idle. Typing in the browser does not reach the server, so a long labelling session can expire, and the work is lost on submit or when the tab closes.

A. (Recommended) Add server-side drafts to test-set-quality, as an additive C14 and C2 change built in an internal-ui Bolt:
- The labelling screen saves the person's draft every minute while they type. Saving also keeps the staff session alive.
- A draft is held in the test-set store with the same protection as labels, is visible only to its author, and is deleted when the labels are submitted or the bill is withdrawn.
- The other labeller can never see it (FR16.7).

Reason: work survives a closed tab or an ended session, and nothing is written to the browser.
B. Keep the draft only in the open page, warn before leaving or signing out, and warn after 25 minutes without a save that the session will end. No built unit changes. Reason: no contract change, but closing the tab or an expired session loses the work.
C. Keep the draft in the browser's local storage. Reason: survives a closed tab, but labels of a real bill would then sit on the device, against the rule that bill data stays only in the test-set store.
X. Other (please specify)

[Answer]: A

## Q5. How reference data is edited in bulk

The C2 change-set routes take 1 to 2,000 edits per change, and refuse a bad change set with a list of `problems` by position. Reference lists such as NPPA ceiling prices change as whole lists, while day-to-day fixes touch one item.

A. (Recommended) A one-item edit form for day-to-day fixes, plus a bulk import of a CSV file with fixed columns, one row per edit, with a template to download. The browser checks the file, sends it as one change set of up to 2,000 edits, and shows each refused row by its line number from `problems`. Reason: lists arrive as tables, a CSV opens in any spreadsheet for free, and refusals point at the exact row.
B. The bulk import takes a JSON file in the API's own change-set shape. Reason: no conversion, but hand-editing JSON is error-prone.
C. One-item edits only. Reason: simplest, but a list of hundreds of prices takes hundreds of edits.
X. Other (please specify)

[Answer]: A

## Q6. The test-bill re-run before a rule change is approved

At Refined Mockups (Q2 A) the founder chose this safeguard: before an approved rule change takes effect, the synthetic test bills are re-run automatically, and "Approve" stays disabled if any expected finding changes unexpectedly (I2). No unit has built it. rules-access approves changes without a re-run, no C2 route returns re-run results, and running checks belongs to case-processing, not to this screen.

A. (Recommended) Build the approval screen now without the re-run panel. It shows every edit's before and after, the self-approval note, and any missing who, what, why or source. Carry the re-run to case-processing's Functional Design, the unit that runs checks, as a named open item. There it would be offered to the approval screen through an interface in the contracts unit, so internal-ui's unit dependencies stay as approved. The panel is added to the screen when that lands. Reason: keeps the founder's decision without putting check logic in the screens or changing the unit map.
B. Drop the safeguard and record self-approval as an accepted risk, describing approval as "a recorded, deliberate change with an audit trail" (Refined Mockups Q2 B). Reason: no extra work, but it reverses an earlier decision.
X. Other (please specify)

[Answer]: A

## Q7. Where the support material lives

US10.4 asks for support material explaining what is collected, how long it is kept and that cases cannot be looked up (AC10.4.1, a review), with no internal route able to search for a case (AC10.4.2). C2 already names a `/support-material` route, which is not built yet.

A. (Recommended) A Markdown file kept in the repository, written in this unit from the privacy notice and retention rules, served by the C2 `/support-material` route and shown on an internal Support page; the founder reviews it (AC10.4.1). A route-inventory test lists every internal page and API route, and fails if any takes a family session, file or case identifier, or offers a search over family data (AC10.4.2). Reason: one versioned source that is reviewed in a pull request, and the "no case lookup" rule is checked on every merge.
B. A document kept outside the app, such as a shared file, with the route linking to it. Reason: easy to edit, but not versioned with the code, and the founder's review is not tied to a release.
X. Other (please specify)

[Answer]: A

## Q8. How the dashboard and run figures are drawn

The dashboard shows reading accuracy, precision by check, missed-issue rate and user ratings (FR15.4, US10.3), and "No test run yet" before the first run.

A. (Recommended) Tables with simple bars drawn in plain HTML and CSS, with no chart library. Each bar also states its value in text. Reason: keeps each page well under the 300 KB first-load limit, screen readers read the tables by default, and it costs nothing.
B. A chart library, such as shadcn charts on Recharts. Reason: nicer charts, but it adds about 100 KB or more to the page and needs a table fallback for screen readers.
X. Other (please specify)

[Answer]: B

## Q8a. Follow-up to Q8: charts and the 300 KB first-load limit

You chose a chart library for the dashboard and run figures (Q8 B). The project rule says that when a shadcn component would push a page over 300 KB first load, the native element is used instead. A chart library such as Recharts (free, MIT licence) adds about 100 KB or more, and charts need a text alternative for screen readers (WCAG 2.2 AA).

A. (Recommended) Use shadcn charts on Recharts only on the dashboard and run pages, loaded after the page's first view so they do not count toward first load. Each chart has a data table beside it for screen readers and keyboard users. If a page still goes over 300 KB, that page uses the table alone. Reason: you get the charts, the 300 KB rule holds, and the figures stay readable without the chart.
B. Use the chart library and accept that the dashboard and run pages may go over 300 KB, since only two staff use them. Reason: simplest, but it relaxes a project rule for these pages.
X. Other (please specify)

[Answer]: B

## Consolidated Summary Confirmation

- Q1 A: a screen for every C2 route, grouped into six areas:
  - Sign-in;
  - Rule library: checks and switching, reference items, catalogue, labelling settings, changes and approval, overdue items, declaration sync, snapshot download;
  - Test set: bills, page upload, identifier check, labelling, differences and reconciliation, withdrawal, quarantine and redaction, coverage;
  - Quality: accuracy runs, promotion, dashboard, exports;
  - Admin: staff accounts, access log, residency decision;
  - Support.
- Q2 A: each page's server part checks the staff session and the route's roles through rules-access `authorize` (C13) before rendering anything. A page the person may not use shows no data. The navigation lists only the areas the person's roles allow. All reads and changes go from the browser through the C2 REST API.
- Q3 A: on `STEP_UP_REQUIRED`, the screen offers a button to the step-up, which returns to the same screen. The action's short typed inputs (reasons and rule-edit values) are kept in this tab's session storage for that one round trip and then cleared. Nothing from the test set is kept: no bill content, labels or reference codes. The person then presses the action again.
- Q4 A: server-side label drafts are added to test-set-quality as an additive C14 and C2 change, built in an internal-ui Bolt.
  - The labelling screen saves the draft every minute, which also keeps the staff session alive.
  - A draft is held in the test-set store with the same protection as labels and is visible only to its author.
  - It is deleted on submit or withdrawal, and the other labeller never sees it.
- Q5 A: a one-item edit form, plus a bulk CSV import with fixed columns and a template to download. The browser checks the file and sends it as one change set of up to 2,000 edits. Refused rows are shown by line number.
- Q6 A: the approval screen is built now without the test-bill re-run panel. It shows each edit's before and after, the self-approval note and any missing who, what, why or source. The re-run is carried to case-processing's Functional Design as a named open item, to be offered through an interface in the contracts unit, so internal-ui's unit dependencies stay as approved. The panel is added when it lands.
- Q7 A: the support material is a Markdown file in the repository, served by the C2 `/support-material` route and shown on an internal Support page, and the founder reviews it. A route-inventory test fails if any internal route takes a family session, file or case identifier, or offers a search over family data.
- Q8 B, Q8a B: the dashboard and run pages use shadcn charts on Recharts (free, MIT licence). These two pages may go over the 300 KB first-load limit, as a scoped exception for internal pages used only by the two staff. Every other page keeps the limit. Each chart still has its figures in text for screen readers (WCAG 2.2 AA).

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
