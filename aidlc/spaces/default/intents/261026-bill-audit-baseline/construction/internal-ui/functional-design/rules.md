# Screen Rules — internal-ui (U11)

internal-ui holds no business logic: thresholds, provenance checks, role lists and the access log belong to rules-access (U9) and test-set-quality (U10). The rules below are the screen rules this unit itself must keep. They are numbered so that `traceability.json` can point at them, and `functional-spec.md` names them in its workflows. The YAML block is the source of truth.

```yaml
rules:
  - id: BR1.1
    statement: Every internal page resolves the staff session in its own server part before it renders anything, and fails closed.
    category: authorization
    applies_to: every page under /internal/ except /internal/sign-in (the guard runs in each page, not only in the shared layout)
    trigger: a request for the page, including client-side navigation
    logic: IF the hbc_staff cookie does not resolve through rules-access resolveStaffSession (NOT_SIGNED_IN) THEN answer a redirect to sign-in; IF it answers STORE_UNAVAILABLE THEN render the fail-closed page with no data and "Try again", with no redirect; no page content is rendered first
    violation: the page answers a redirect or the fail-closed page and shows no data
    source: FR15.2, NFR7, unit-of-work U11
  - id: BR1.2
    statement: Each page has a fixed role list and is denied by default.
    category: authorization
    applies_to: every page under /internal/
    trigger: a resolved session
    logic: IF none of the session's roles is in the page's role list THEN render the No access page with the shell and no data
    violation: No access page
    source: FR15.2
  - id: BR1.3
    statement: The navigation lists only the areas and items the session's roles allow.
    category: authorization
    applies_to: the internal shell
    trigger: every render of the shell
    logic: IF a page's role list shares no role with the session THEN its link is left out of the navigation
    violation: the link is not shown
    source: FR15.2
  - id: BR1.4
    statement: A missing or ended session sends the person to sign-in and back to the same page.
    category: policy
    applies_to: every page and every API answer NOT_SIGNED_IN
    trigger: no session, or NOT_SIGNED_IN from the API
    logic: IF there is no session THEN go to /internal/sign-in with returnTo set to the current internal path; a returnTo that is not an internal page path is replaced by /internal
    violation: redirect to sign-in
    source: US10.2, C2 auth routes
  - id: BR1.5
    statement: No internal page or route can find or open a family's case.
    category: constraint
    applies_to: every page under app/internal/ and every route under app/internal/api/
    trigger: every merge (route-inventory test)
    logic: IF any page or route takes a family session ID, file ID, case or job ID, or a free-text search over family data THEN the route-inventory test fails
    violation: the merge is blocked
    source: FR15.3, AC10.4.2
  - id: BR1.6
    statement: Internal pages are rendered per request, never cached and never prefetched with data.
    category: constraint
    applies_to: every page under /internal/
    trigger: build and every response
    logic: IF a page is prerendered, uses use cache, or answers without Cache-Control no-store THEN the build-output test fails; links to pages that show test-set data have prefetch off
    violation: the merge is blocked
    source: team.md, AC7.6.1, AC7.6.2, AC7.6.4, AC7.6.5
  - id: BR1.7
    statement: The page role lists are held in one table and kept equal to the API's role lists by a test.
    category: constraint
    applies_to: INTERNAL_PAGE_ROLES and every page under /internal/
    trigger: every merge
    logic: IF a page's role list in INTERNAL_PAGE_ROLES differs from the union of the C2 x-roles of the routes it calls, as read from the OpenAPI document, THEN the page-roles test fails
    violation: the merge is blocked
    source: FR15.2, Q2 A (OQ-IU1)
  - id: BR2.1
    statement: An action refused with STEP_UP_REQUIRED offers the step-up and returns to the same page.
    category: policy
    applies_to: every ops action that needs a recent second factor
    trigger: API answer 401 STEP_UP_REQUIRED
    logic: IF the API answers STEP_UP_REQUIRED THEN show "This needs a fresh second factor." with "Confirm it's you", which goes to /internal/api/auth/step-up with returnTo set to the current page
    violation: none; the action is not done until pressed again
    source: NFR7.5, CN-15, Q3 A
  - id: BR2.2
    statement: Only the fields of a closed per-action allowlist are kept across the step-up round trip, in the tab's session storage, and deleted on return.
    category: constraint
    applies_to: the step-up round trip
    trigger: pressing "Confirm it's you"
    logic: IF the action is the check switch THEN keep state and reason; IF it is approving a change THEN keep selfApprovalReason; every other step-up action keeps nothing; kept fields are stored under the page's key with the time, put back and deleted at once on return, and deleted unused after 15 minutes
    violation: a field not on the allowlist is never written
    source: Q3 A
  - id: BR2.3
    statement: Nothing from the test set is written to browser storage.
    category: constraint
    applies_to: every page
    trigger: any browser storage write
    logic: IF the value is a page picture, label, label draft, reference code, consent field, run file or CSV content THEN it is never written to session storage, local storage or IndexedDB
    violation: a test fails
    source: FR16.8, Q3 A, Q4 A
  - id: BR3.1
    statement: A check is switched to shadow or off with a typed reason of 1 to 300 characters.
    category: validation
    applies_to: the check page, ops only
    trigger: pressing Shadow or Off
    logic: IF the reason is empty or over 300 characters THEN "Switch now" is disabled with the reason in text
    violation: the switch is not sent
    source: US8.5, AC8.5.1, CN-16
  - id: BR3.2
    statement: Live is never a switch; it leads to the promotion page.
    category: policy
    applies_to: the check page
    trigger: the person wants the check live
    logic: IF the wanted state is live THEN show the link "Make live through promotion" to /internal/quality/promote/{checkId}; a PROMOTION_REQUIRED refusal shows the same link
    violation: the state route is not called with live
    source: AC8.5.2, ADR-006
  - id: BR3.3
    statement: Approve is disabled while who, what, why or source is missing.
    category: validation
    applies_to: the change page
    trigger: rendering a pending change
    logic: IF any of proposer, edits, why or source is missing THEN Approve is disabled with a line naming the missing field
    violation: approval is not sent
    source: AC8.2.3, NFR15
  - id: BR3.4
    statement: A self-approval needs a typed reason and says it is logged as one.
    category: validation
    applies_to: the change page
    trigger: the viewer is the proposer
    logic: IF the viewer proposed the change THEN show "You made this change. Approving it yourself is logged as a self-approval." and require a reason of 1 to 300 characters
    violation: Approve stays disabled
    source: AC8.2.4, D-US18
  - id: BR3.5
    statement: A bulk import of reference items is a CSV from the list's template, checked and converted in the browser, sent as one change set, with refusals by line.
    category: validation
    applies_to: the reference-items page (catalogue entries and labelling settings are edited one at a time)
    trigger: choosing a CSV file
    logic: IF the file is over 4 MiB, has more than 2,000 data rows, a header not matching the list's template (itemKey, operation, beforeRevision, endOn, the list's value fields from the contracts value schema of CN-IU6, unit where the list needs one, source, effectiveFrom, owner, reviewDate), a row with the wrong number of cells, a cell that does not convert to its field type (whole number, decimal, rupees to whole paise, DD/MM/YYYY date, enum, list split on ;), or two rows naming the same item THEN refuse it before sending, naming the line and column; a 422 answer lists each problem by CSV line = position + 2 and field, and when 100 problems are listed the page says only the first 100 are shown
    violation: nothing is proposed
    source: Q5 A, CN-16
  - id: BR3.6
    statement: The approval page shows every edit as before and after, with no re-run panel until the re-run interface exists.
    category: policy
    applies_to: the change page
    trigger: rendering a change
    logic: IF a change is shown THEN it is read with GET rules/changes/{changeId} (CN-IU4) and each edit shows its target, operation, the value and provenance it replaces (or new item) and the proposed value and provenance, 200 edits at a time; the re-run panel appears only once the contracts interface of OI-IU1 answers re-run results, and the re-run gate itself is enforced by rules-access in approveChange
    violation: none
    source: Q6 A, I2, Refined Mockups Q2 A
  - id: BR4.1
    statement: The labelling screen never shows machine output or the other person's label.
    category: constraint
    applies_to: the labelling page
    trigger: rendering a bill to label
    logic: IF a value is reading output, a finding or the other labeller's label THEN it has no place on the page; the page shows only the redacted pages, the coverage labels, the viewer's own label or draft and whether the other person has submitted (yes or no); no field is pre-filled from any machine reading
    violation: a test fails
    source: FR16.7, AC9.2.1, AC9.2.2
  - id: BR4.2
    statement: A label draft is saved on the server once a minute while there are unsaved changes, and when the page is left if it is small enough, with a revision check.
    category: policy
    applies_to: the labelling page
    trigger: unsaved changes for one minute, or leaving the page
    logic: IF the form has unsaved changes THEN PUT the whole form, with the revision last read, to label-draft; on leaving, send a keepalive save only when the body is under 60 KiB, else rely on the last minute's save; the draft is checked against the loose draft shape and refused over 2 MiB (DRAFT_TOO_LARGE); a save over a newer draft is refused (DRAFT_STALE) and saving stops until reload; a failed save shows "Draft not saved" and is retried at the next minute; the form starts from the draft, else the viewer's own label, else empty; LABELS_COMPLETE shows the reconciliation link and stops saving
    violation: the form stays as typed
    source: Q4 A, CN-IU3
  - id: BR4.3
    statement: A draft is deleted when the labels are submitted, when both labels are in, when the bill is withdrawn, on "Discard draft", and 30 days after its last save.
    category: constraint
    applies_to: label drafts
    trigger: submit, freeze, withdrawal, discard, the 30-day sweep
    logic: IF labels are submitted, both labels are in, the bill is withdrawn or leaves the set, the author discards the draft, or the draft was last saved 30 days ago THEN the draft is deleted by test-set-quality (CN-IU3)
    violation: none
    source: Q4 A, FR16.9
  - id: BR4.4
    statement: An identifier check by the redactor is refused, and the refusal is shown plainly.
    category: authorization
    applies_to: the identifier-check page
    trigger: answer SAME_PERSON
    logic: IF the API answers SAME_PERSON THEN show "Someone other than the person who redacted this bill must check it."
    violation: the check is not recorded
    source: FR16.4, BR2.3 of U10
  - id: BR4.5
    statement: A withdrawal lists what will be deleted and asks for confirmation before it is sent.
    category: policy
    applies_to: the withdraw page and withdraw by reference code
    trigger: pressing Withdraw and delete
    logic: IF the person presses Withdraw and delete THEN show the list (pages and any quarantined original, both labels, the reconciliation record, the answer-key link; left out of future runs; backups expire 30 days after the request) and ask to confirm
    violation: nothing is sent without confirmation
    source: I4, FR16.9, ADR-009
  - id: BR5.1
    statement: Make live is enabled only when the run shows at least 10 bills with the error, 30 without, and the precision target, with each row's result in text.
    category: calculation
    applies_to: the promote page
    trigger: rendering a run for a check
    logic: IF present >= 10 AND absent >= 30 AND precision >= target (90% Likely error, 75% Worth asking) THEN enable Make live; ELSE each failing row shows ✗ and its shortfall, and the disabled reason is in text; the API's PROMOTION_GATE_FAILED decides in the end
    violation: Make live stays disabled
    source: FR16.12, AC10.1.3, AC10.1.4, I3
  - id: BR5.2
    statement: Before the first run, every dashboard panel says "No test run yet", and a figure that is not measured says so.
    category: policy
    applies_to: the dashboard and run pages
    trigger: no imported run, or a figure absent from the answer
    logic: IF the dashboard answers no run THEN each of the four panels shows "No test run yet"; IF the missed-issue rate (or a check's figure) is absent THEN show "Not measured yet: no test bill has a known error." and never draw it as zero
    violation: none
    source: US10.3, FR15.4
  - id: BR5.3
    statement: Every chart is accessible through a text table, and colour is never the only carrier of meaning.
    category: constraint
    applies_to: dashboard and run pages
    trigger: rendering a chart
    logic: IF a chart is shown THEN its SVG is aria-hidden, a table with the same figures and a caption follows it under a heading that names the chart, readable by screen readers and reachable by keyboard; tooltips open on keyboard focus as well as hover; no animation under prefers-reduced-motion; each series has a label or pattern besides its colour
    violation: an accessibility test fails
    source: NFR12, AC7.8.1, AC7.8.8, Q8 B
  - id: BR6.1
    statement: No screen text is written in a component; all of it comes from the text catalogue.
    category: constraint
    applies_to: every internal page and component
    trigger: every merge
    logic: IF a component holds a user-facing string literal THEN the text-catalogue test fails
    violation: the merge is blocked
    source: NFR13
  - id: BR6.2
    statement: An API refusal shows the catalogue text for its code, never the server's reason.
    category: policy
    applies_to: every action and load
    trigger: a refusal answer
    logic: IF the API refuses THEN show the catalogue entry for the code, list problems by field or row where given, announce it, and move focus to the error summary
    violation: none
    source: CN-2, WCAG 3.3.1
  - id: BR6.3
    statement: Every internal page meets WCAG 2.2 level AA.
    category: constraint
    applies_to: every internal page
    trigger: every merge (automated checks) and before launch (manual pass)
    logic: IF an automated check finds a level A or AA failure, or focus is hidden, or the first stop is not "Skip to content", or text at 200% is cut off THEN the check fails
    violation: the merge is blocked
    source: NFR12, AC7.8.1, AC7.8.3, AC7.8.4, AC7.8.5, AC7.8.7, AC7.8.8
  - id: BR6.4
    statement: No internal screen text uses the forbidden wording or carries an advertisement or referral link.
    category: constraint
    applies_to: the internal text catalogue entries and the support material
    trigger: every merge (wording test)
    logic: IF any entry contains "fraud", "scam", "cheating", "illegal" or their forms, or "do not pay", "refuse to pay", "withhold payment", or an advertisement or referral link THEN the wording test fails
    violation: the merge is blocked
    source: AC5.10.1, AC5.10.4, AC5.10.5
  - id: BR6.5
    statement: Amounts use ₹ with lakh and crore grouping, and times use IST.
    category: constraint
    applies_to: every amount and time shown
    trigger: rendering
    logic: IF an amount or time is shown THEN it is formatted with the shared formatters (₹, en-IN grouping, Asia/Kolkata)
    violation: a test fails
    source: NFR13
  - id: BR6.6
    statement: Every internal page stays within the 300 KB first-load budget, except the dashboard and run pages, which stay within 500 KB.
    category: constraint
    applies_to: every page under /internal/
    trigger: every build (bundle-size check)
    logic: IF a page other than /internal/quality/dashboard and /internal/quality/runs/{runId} goes over 300 KB first load, OR either of those two goes over 500 KB, THEN the check fails
    violation: the merge is blocked
    source: project.md Tech Stack, Q8a B
  - id: BR6.7
    statement: Every control on the internal pages is a tap target of at least 44 × 44 CSS px.
    category: constraint
    applies_to: every button, link and form control under /internal/
    trigger: every merge (accessibility checks)
    logic: IF a control's target is smaller than 44 × 44 CSS px at a 320 CSS px width THEN the check fails; inline links inside running text are exempt, as WCAG 2.5.8 allows
    violation: the merge is blocked
    source: AC7.8.6, NFR12
  - id: BR7.1
    statement: The support material explains what is collected, how long it is kept and that cases cannot be looked up, and the founder reviews it.
    category: policy
    applies_to: units/internal-ui/support/support-material.md and /internal/support
    trigger: before launch, and on every change to the file
    logic: IF the file changes THEN it is reviewed in the pull request; it is rendered as headings, paragraphs and lists only, with no raw HTML
    violation: launch waits for the review
    source: FR15.3, AC10.4.1, Q7 A
  - id: BR7.2
    statement: The route-inventory test runs on every merge.
    category: constraint
    applies_to: app/internal/
    trigger: every merge
    logic: IF the inventory finds a page or route that breaks BR1.5 THEN fail
    violation: the merge is blocked
    source: AC10.4.2, Q7 A
```

## Rules summary

| ID | Rule | Category |
|---|---|---|
| BR1.1 | Session resolved in every page's server part, fail closed | authorization |
| BR1.2 | Fixed role list per page, deny by default | authorization |
| BR1.3 | Navigation shows only allowed areas | authorization |
| BR1.4 | No session leads to sign-in and back | policy |
| BR1.5 | No page or route can find a family's case | constraint |
| BR1.6 | Rendered per request, no-store, no data prefetch | constraint |
| BR1.7 | One page-role table, tested against the API's roles | constraint |
| BR2.1 | STEP_UP_REQUIRED offers the step-up and returns | policy |
| BR2.2 | Closed per-action allowlist kept for one round trip | constraint |
| BR2.3 | Nothing from the test set in browser storage | constraint |
| BR3.1 | Shadow or off needs a 1 to 300 character reason | validation |
| BR3.2 | Live only through promotion | policy |
| BR3.3 | Approve disabled on missing who, what, why or source | validation |
| BR3.4 | Self-approval needs a reason | validation |
| BR3.5 | CSV import for reference lists, typed conversion, refusals by line | validation |
| BR3.6 | Before and after from the one-change read; re-run panel only once OI-IU1 lands | policy |
| BR4.1 | Blind labelling, no machine pre-fill | constraint |
| BR4.2 | Draft saves, size limit, revision check and keepalive limit | policy |
| BR4.3 | Draft deleted on submit, freeze, withdrawal, discard and after 30 days | constraint |
| BR4.4 | Identifier check by the redactor refused plainly | authorization |
| BR4.5 | Withdrawal lists deletions and asks to confirm | policy |
| BR5.1 | Make live only when 10 / 30 / precision pass | calculation |
| BR5.2 | "No test run yet" and "Not measured yet" | policy |
| BR5.3 | Accessible charts with a text table | constraint |
| BR6.1 | All screen text from the catalogue | constraint |
| BR6.2 | Refusals show catalogue text by code | policy |
| BR6.3 | WCAG 2.2 AA | constraint |
| BR6.4 | Wording guard on internal text | constraint |
| BR6.5 | ₹ grouping and IST | constraint |
| BR6.6 | 300 KB first load; dashboard and run pages up to 500 KB | constraint |
| BR6.7 | 44 × 44 tap targets | constraint |
| BR7.1 | Support material content and founder review | policy |
| BR7.2 | Route-inventory test on every merge | constraint |
