# Functional Specification — internal-ui (U11)

internal-ui is the internal tools that the builder and the founder use. It is the source of truth for this unit's interaction workflows and screen states. It holds no rule or test-set logic and no stored data. Every fact it shows and every change it makes goes through the internal tools API (C2), which rules-access (U9) and test-set-quality (U10) already build. The screen rules are numbered in `rules.md` (section 10 here is a summary), and the component design is in `frontend-components.md`.

## Sources

- Unit definition: `inception/units-generation/unit-of-work.md` U11; stories US8.5 and US10.4, and this unit's part of US5.10, US7.6 and US7.8 (`unit-of-work-story-map.md`, `inception/user-stories/stories.md`).
- Requirements: FR14.1 to FR14.5, FR15.1 to FR15.4, FR16.2 to FR16.12, NFR7, NFR9, NFR12, NFR13, NFR15 (`inception/requirements-analysis/requirements.md`).
- Component: InternalToolsUI (`inception/domain-design/components.md`).
- Contracts: C2 Internal tools API, C4 sign-in, C13 rules-access and C14 test-set-quality operations, change notes CN-2, CN-13 to CN-16, CN-39 to CN-50 (`inception/contract-design/contract-summary.md`).
- Screens: I1 to I4 and the described tools (`inception/refined-mockups/mockups.md`, `interaction-spec.md` §7, `accessibility-checklist.md`, `design-system-mapping.md`).
- Answers: `functional-design-questions.md` Q1 to Q8a, confirmed by the founder.
- Project rules: REST route handlers with OpenAPI and an Origin check on writes; Tailwind with shadcn/ui copied into `components/ui/`; no user data in a shared cache, prebuilt page or prefetched output (`team.md`, `project.md`).

## 1. Scope and boundaries

- **In scope.** Every C2 route gets a screen, grouped into six areas (Q1 A): Sign-in, Rule library, Test set, Quality, Admin and Support. The screen inventory is in section 3.
- **Out of scope.**
  - Rule, test-set or check logic: thresholds, provenance checks, role lists and the access log are all decided by rules-access and test-set-quality.
  - Stored data. The one browser-side store is the tab's session storage, which holds the short inputs of Q3 for one step-up round trip.
  - Family screens (family-ui, U8), and any screen that finds or opens a family's case (FR15.3).
- **Who uses it.** The builder and the founder, desktop first, with the roles `ops`, `domain-admin` and `support` (FR15.2). The layouts also work at 320 CSS px and with 200% text (AC7.8.3, AC7.8.5). A phone is therefore possible, if rare, so every control is a tap target of at least 44 × 44 CSS px, as on the family pages (AC7.8.6, BR6.7).
- **Test data.** The test-set screens are built and tested with synthetic bills only (FR16.13). The API refuses real bills until the founder's residency decision is in force (`REAL_BILLS_NOT_ALLOWED`, NFR9).

## 2. Access, navigation and the second factor

### W1 Open an internal page (BR1.1 to BR1.6)

1. A request for any internal page reaches the page's server part. The page is rendered per request: it is never prerendered, never uses `use cache`, and is answered with `Cache-Control: no-store` (BR1.6).
2. The guard runs in every page's own server part, not only in the shared layout, because a layout is not rendered again on client-side navigation. The layout only draws the shell from what the page's guard answered.
3. The guard reads the `hbc_staff` cookie and asks rules-access for the session through the new C13 read `resolveStaffSession` (section 9, CN-IU1). It answers the staff ID, the staff session ID, the display name and the roles, or `NOT_SIGNED_IN` or `STORE_UNAVAILABLE`. Like any API request, it touches the 30-minute idle clock. It writes no access-log entry, because no data is read.
4. On `NOT_SIGNED_IN`, the page answers with a redirect to `/internal/sign-in?returnTo=<this path>` (BR1.4).
5. On `STORE_UNAVAILABLE`, the page fails closed. It renders "We can't check your sign-in right now. Try again in a moment." with a "Try again" button, and shows no data. There is no redirect, so there is no sign-in loop (BR1.1).
6. The guard checks the page's role list against the session's roles, deny by default (BR1.2). Each page's role list is taken from the one shared table `INTERNAL_PAGE_ROLES`. A test keeps that table equal to the union of the C2 `x-roles` of the routes the page calls, read from the OpenAPI document (BR1.7). If no role matches, the "No access" page is rendered: it has the shell, the reason in text, and no data.
7. Otherwise the shell is rendered. It has the skip link, the area navigation and the sign-out button. The navigation lists only the areas and items the roles allow (BR1.3).
8. The page's client part loads its data from the C2 API. The API checks the role again and writes the access-log entry where the data is test-set data (FR15.2).
9. Links to pages that show test-set data are rendered with prefetch off (BR1.6, AC7.6.5).

Interpretation recorded here, for the founder to confirm at approval (Assumptions, OQ-IU1): the confirmed Q2 A says pages check "through rules-access `authorize`". `authorize` needs a staff ID that the page does not yet have, and it writes an access-log entry. A page view reads no data, so the page resolves the session with the new `resolveStaffSession` and checks the role itself, against `INTERNAL_PAGE_ROLES`. The data reads keep `authorize` and its entries inside the API.
- What this gains: the access log does not gain one row per page view.
- What it costs: the page role lists are a second copy of the API's role lists. The BR1.7 test keeps the two equal, so a page cannot show a screen whose every API call would be refused, or hide one the API allows.

### W2 Sign in, sign out and session end

1. `/internal/sign-in` (I1) shows the h1, one button "Continue with passkey or code" to `/internal/api/auth/sign-in?returnTo=<path>`, and the line "Every access to personal data is logged."
2. When the callback fails, the page shows the generic text "We couldn't sign you in. Check your details and try again." It never says which part failed. If only part of the method was used, it shows "This account needs the second step to sign in." (AC10.2.4). There is no cognitive test (WCAG 3.3.8).
3. A `returnTo` that is not an internal page path is ignored, and the home page `/internal` is used. rules-access checks it again on the callback.
4. "Sign out" posts to `/internal/api/auth/sign-out`. On 204 the browser follows the provider's end-session `Link` when there is one, otherwise it opens `/internal/sign-in`.
5. Any API answer `NOT_SIGNED_IN` is handled the same on every screen: "Your session has ended. Sign in again to continue.", with a button to sign-in that returns to the same page. Inputs typed on that page are not kept, except a label draft, which is already on the server (W9).

### W3 An action that needs a fresh second factor (Q3 A; BR2.1 to BR2.3)

1. The person presses an `ops` action that needs a second factor from the last 10 minutes, and the API answers `401 STEP_UP_REQUIRED`.
2. The action's panel shows "This needs a fresh second factor." and a button "Confirm it's you".
3. Pressing it writes the action's kept fields to this tab's session storage, under one key per page, with the action name and the time. The allowlist is closed: a field is kept only if it is named here for that action (BR2.2).

   | Step-up action | Fields kept |
   |---|---|
   | Switch a check (`PUT rules/checks/{checkId}/state`) | `state`, `reason` |
   | Approve a change (`POST rules/changes/{changeId}/approve`) | `selfApprovalReason` |
   | Every other step-up action: declaration sync, snapshot download, withdrawal by reference code, promotion, export and part 1, account actions, residency decision | none |

   These are the reasons of Q3 A. The rule-edit values of Q3 A need no entry, because proposing a change never asks for a step-up. Account fields and residency-decision fields are not kept: the person types them again, which is short, and the residency decision is test-set data. Never kept: page pictures, labels or drafts, reference codes, consent fields, run files, CSV contents (BR2.3).
4. The browser goes to `/internal/api/auth/step-up?returnTo=<this path>`, and the provider asks for the second factor.
5. Back on the page, the kept fields are put back into the form and deleted from session storage at once. Kept fields older than 15 minutes are deleted without being used. A line says "Confirmed. Press <action> again to finish."
6. The person presses the action again. If the API again answers `STEP_UP_REQUIRED`, for example because the provider step was cancelled, the panel returns to step 2.

### W4 Errors on every screen (BR6.2)

- An API refusal shows the text-catalogue entry for its `code`, never the server's reason (CN-2).
- These codes have fixed handling:
  - `VALIDATION_FAILED` and `MISSING_PROVENANCE` with `problems` are listed next to the field or row they name.
  - `RATE_LIMITED` adds "Wait a minute, then try again."
  - `STORE_UNAVAILABLE` and `INTERNAL` keep the form as typed and offer "Try again".
  - `ROLE_DENIED` shows "Your role can't do this."
- An error is announced to screen readers (a polite live region; an alert for a refused action) and focus moves to the error summary (WCAG 3.3.1).

## 3. Screen inventory

All pages sit under `/internal/`. The API calls are to `/internal/api/`. "Step-up" marks an action that needs a recent second factor. "(new)" marks a read added by a change note in section 9. The roles are the C2 `x-roles` of the routes each page calls, held once in `INTERNAL_PAGE_ROLES` (BR1.7). The page shows only the parts the session's roles allow.

| Area | Page | Roles | C2 calls | Sketch / source |
|---|---|---|---|---|
| Sign-in | `/internal/sign-in` | none | `auth/sign-in`, `auth/callback` | I1, US10.2 |
| Home | `/internal` | any | none (links by role) | — |
| Rule library | `/internal/rules/checks` | ops, domain-admin | `GET rules/checks` | Rule library list |
| Rule library | `/internal/rules/checks/{checkId}` | ops (switch), domain-admin (view) | `GET rules/checks`, `PUT rules/checks/{id}/state` (step-up) | Switch a check, US8.5 |
| Rule library | `/internal/rules/reference-items` | domain-admin, ops (view) | `GET rules/reference-items`, `POST rules/reference-items` | FR14.1, FR14.2 |
| Rule library | `/internal/rules/catalogue` | domain-admin | `GET rules/catalogue-entries` (new, CN-IU5), `POST rules/catalogue-entries` | FR14.5 |
| Rule library | `/internal/rules/labelling-settings` | domain-admin | `GET rules/labelling-settings` (new, CN-IU5), `PUT rules/labelling-settings` | ADR-010 |
| Rule library | `/internal/rules/changes` | ops, domain-admin | `GET rules/changes`, `POST rules/changes` | NFR15 |
| Rule library | `/internal/rules/changes/{changeId}` | ops, domain-admin | `GET rules/changes/{changeId}` (new, CN-IU4), `POST …/approve` (step-up), `POST …/withdraw` | I2, US8.2 |
| Rule library | `/internal/rules/overdue` | ops, domain-admin | `GET rules/overdue` | FR14.2 |
| Rule library | `/internal/rules/tools` | ops | `POST rules/declaration-sync` (step-up), `GET rules/snapshot-export` (step-up) | CN-16, C13 |
| Test set | `/internal/test-set/bills` | ops, domain-admin | `GET test-bills` with the filters of CN-IU7 | FR16.1 |
| Test set | `/internal/test-set/labelling` | ops, domain-admin | `GET test-bills?state=in-set&realOnly=true&ownLabel=missing` (CN-IU7) | Labelling queue, FR16.5 |
| Test set | `/internal/test-set/bills/new` | ops | `POST test-bills` | W1/W2 of test-set-quality |
| Test set | `/internal/test-set/bills/{testBillId}` | ops, domain-admin | `GET test-bills/{id}`, `GET …/pages/{page}`, uploads (ops) | FR16.4 |
| Test set | `/internal/test-set/bills/{testBillId}/identifier-check` | ops, domain-admin | `GET …/pages/{page}`, `POST …/identifier-check` | BR2.3 of U10 |
| Test set | `/internal/test-set/bills/{testBillId}/label` | ops, domain-admin | `GET …/labelling` (new, CN-IU2), `GET/PUT/DELETE …/label-draft` (new, CN-IU3), `POST …/labels`, `GET …/pages/{page}` | FR16.5, FR16.7 |
| Test set | `/internal/test-set/bills/{testBillId}/reconcile` | ops, domain-admin | `GET …/differences`, `GET …/labels` (new, CN-IU2), `POST …/reconciliation` | FR16.5 |
| Test set | `/internal/test-set/bills/{testBillId}/withdraw` | ops | `POST …/withdrawal` | I4, FR16.9 |
| Test set | `/internal/test-set/withdrawals` | ops | `POST withdrawals` (step-up) | BR6.6 of U10 |
| Test set | `/internal/test-set/quarantine` | ops | `GET quarantine` | BR2.5 of U10 |
| Test set | `/internal/test-set/quarantine/{testBillId}` | ops | `GET quarantine/{id}/pages/{page}`, `POST test-bills/{id}/uploads`, `PUT test-bills/{id}/uploads/{uploadId}/chunks/{n}`, `POST test-bills/{id}/uploads/{uploadId}/complete`, `POST quarantine/{id}/redaction` | W3 of U10 |
| Test set | `/internal/test-set/coverage` | ops, domain-admin | `GET test-bills/coverage` | FR16.1, FR16.10 |
| Quality | `/internal/quality/runs` | ops, domain-admin | `GET accuracy-runs`, `POST accuracy-runs` (ops) | FR16.12 |
| Quality | `/internal/quality/runs/{runId}` | ops, domain-admin | `GET accuracy-runs/{id}` | BR7.5 of U10 |
| Quality | `/internal/quality/promotions` | ops, domain-admin | `GET promotions`, `GET promotions/{id}` | AC9.3.3 |
| Quality | `/internal/quality/promote/{checkId}` | ops | `GET accuracy-runs`, `GET accuracy-runs/{id}`, `POST promotions` (step-up) | I3, US10.1 |
| Quality | `/internal/quality/dashboard` | ops, domain-admin | `GET dashboard` | FR15.4, US10.3 |
| Quality | `/internal/quality/exports` | ops | `POST exports` (step-up), `GET exports/{id}`, `GET exports/{id}/parts/{n}` (part 1 step-up) | CN-TQ2 |
| Admin | `/internal/admin/accounts` | ops | `GET/POST accounts`, `PUT accounts/roles`, `POST accounts/deactivate`, `…/activate`, `…/anonymise` (step-up) | BR9.4 to BR9.7 of U9 |
| Admin | `/internal/admin/access-log` | ops | `GET access-log` | BR11.6, BR11.7 of U9 |
| Admin | `/internal/admin/residency` | ops | `GET/POST residency-decision` (step-up) | NFR9 |
| Support | `/internal/support` | support, ops, domain-admin | `GET support-material` | US10.4 |
| — | "No access" and "Not found" pages | any | none | W1 |

No page or route takes a family session ID, a file ID, a case ID or a free-text search over family data (BR1.5, AC10.4.2).

## 4. Rule library workflows

### W5 Switch a check to shadow or off (US8.5; BR3.1, BR3.2)

1. The check's page shows its ID, title, class, current state (live, shadow or off), version, owner, review date and the date of its reference data.
2. Pressing "Shadow" or "Off" opens a panel that asks for a reason of 1 to 300 characters, with a live character count.
3. Pressing "Switch now" sends `PUT rules/checks/{checkId}/state`, which may need W3. On 200, the page shows the new state and library version: "LOS-01 is now in shadow. The next report follows it." (AC8.5.1). The change is logged by rules-access.
4. "Live" is never a switch on this page. It is a link "Make live through promotion" to `/internal/quality/promote/{checkId}` (AC8.5.2). If a request still sends `live`, the API's `PROMOTION_REQUIRED` refusal is shown with the same link.
5. A `domain-admin` sees the state and the link, but not the switch buttons, because the built state route is `ops` only.

Open point for the founder (OQ-IU2): AC8.5.1 names "a signed-in user with the domain admin role" as the one who switches a check. The built rules-access state route allows `ops` only. This design follows the built API, so AC8.5.1 is met for `ops` and not for `domain-admin`. The founder decides at approval between:
- **A (Recommended):** amend AC8.5.1 to name `ops`. Switching a check changes what every family sees at once, and `ops` is the role that also holds the step-up actions. No code change.
- **B:** allow `domain-admin` on the state route. That is a rules-access change note, and the page then shows the switch buttons to both roles.

### W6 Propose a change (FR14.1, FR14.2, FR14.5; Q5 A; BR3.5)

1. **One item.** The edit form for a reference item, catalogue entry or labelling setting shows:
   - the operation: add, replace or end, and for "end" the end date;
   - the item's value fields, from the value schema of its list or kind (CN-IU6);
   - the unit, required for the lists that need one (today `nppa-ceiling`);
   - the four provenance fields that rules-access requires in every edit: source, effective from, owner (a staff account) and review date, which must be on or after effective from;
   - the change's why and source.
   For "replace" and "end", the form sends the item's current revision as `beforeRevision`, read from the list (`GET rules/reference-items`, or the new reads of CN-IU5). Every field is required where the API requires it, and the form says which one is missing before sending (AC8.1.2).
2. **Catalogue entries and labelling settings** are edited one item at a time only. Their lists come from `GET rules/catalogue-entries` and `GET rules/labelling-settings` (CN-IU5), each with its current revision. A catalogue entry's value has nested lists, so it is not offered as CSV.
3. **Bulk, for reference items (Q5 A).** "Import a CSV file" offers one template per reference list to download, because price lists and term lists arrive as tables. The columns, in this order, are:

   | Column | Content | Conversion from text |
   |---|---|---|
   | `itemKey` | The item's key in the list | As written; letters, digits and `. _ : + -` |
   | `operation` | `add`, `replace` or `end` | One of the three words |
   | `beforeRevision` | The revision being replaced or ended | Whole number; empty for `add` |
   | `endOn` | The last day for `end` | DD/MM/YYYY to an ISO date; empty otherwise |
   | one column per value field of the list | From the list's value schema (CN-IU6), named as the field | By field type, below |
   | `unit` | Only in the template of a list that needs a unit | As written |
   | `source`, `effectiveFrom`, `owner`, `reviewDate` | Provenance | Text; dates DD/MM/YYYY to ISO; `owner` is a staff ID |

   The field types convert as follows:
   - a whole number stays a whole number;
   - a decimal uses a dot, for example `0.18`;
   - an amount in rupees, for example `1,25,000.50`, becomes whole paise, and an amount with more than two decimals is refused;
   - an enum value must be one of the listed words;
   - a list field, such as synonyms or keywords, is split on `;`.
   A cell that cannot convert is refused in the browser, naming its line and column. The target sent for each row is `<list>/<itemKey>`.
4. The browser refuses the file before sending if:
   - it is over 4 MiB;
   - it has more than 2,000 data rows (the API's limit for one change set);
   - its header does not match the template of the chosen list;
   - a row has the wrong number of cells;
   - two rows name the same item (the API refuses this too, as "two edits name the same item").
   Each refusal names the line. Otherwise the browser turns the rows into one change set and sends it with the why and source typed on the page. The file itself is not stored.
5. A 422 answer with `problems` lists each refused edit by its CSV line, its field and the catalogue text of the reason. A problem's `position` counts edits from 0, and line 1 is the header, so the line is position + 2. The API lists at most 100 problems; when there are 100, the page adds "Only the first 100 problems are shown. Fix these and import again." Nothing is proposed until the whole file is accepted (BR2.3 of U9).
6. On 202 the page shows "Change proposed. It takes effect only after approval.", any keep-live warnings, and a link to the change.

### W7 Approve or withdraw a change (I2, US8.2, NFR15; Q6 A; BR3.3, BR3.4, BR3.6)

1. The change page reads the one change with `GET rules/changes/{changeId}` (new, CN-IU4). It shows:
   - who proposed it and when (IST);
   - every edit as before → after: the target, the operation, the value and provenance of the revision being replaced (or "new item" for an add), and the value and provenance proposed, with ₹ amounts in lakh and crore grouping;
   - the why, the source (as a link when it is a URL), and the change's state (pending, approved, withdrawn).
   A change of more than 200 edits is shown 200 edits at a time, with "Load more".
2. If who, what, why or source is missing, "Approve" is disabled, with a line naming the missing field (AC8.2.3). "What" is missing when the change has no edits. rules-access already refuses, when the change is proposed, a change without edits, why or source, and an edit without its provenance, so on the server the gap cannot arise. The disabled button covers a change that reads back incomplete, and is a convenience, not the protection.
3. If the viewer proposed the change, the panel shows "You made this change. Approving it yourself is logged as a self-approval." and a required reason of 1 to 300 characters (AC8.2.4).
4. "Approve" sends `POST …/approve`, which may need W3. On 200 the page shows "Approved. Library version <label> is now in force." A 409 `NOT_APPROVED` shows that the change is already closed and reloads its state.
5. "Withdraw" is shown to the proposer and to `ops`. It sends `POST …/withdraw` after a confirmation, and on 204 the change shows as withdrawn.
6. **The test-bill re-run (Q6 A).** The approval page has no re-run panel in this build. The founder's Refined Mockups decision (Q2 A: synthetic test bills re-run before an approved change takes effect, with "Approve" disabled on unexpected changes) is carried as the open item OI-IU1 (section 9) to the units that must build it. The gate must be enforced by rules-access when it approves, not only by this page. When an interface in the contracts unit answers re-run results, the panel is added to this page; until then the page says nothing about a re-run.

### W8 Overdue items, declaration sync and the snapshot file

- The overdue list shows items whose review date has passed or whose owner is inactive, each with a link to its edit form.
- "Run the declaration sync" (`ops`, step-up) shows the counts added, retired and revived, and the new version when one was published, or "Nothing differs" when none was.
- "Download the rule snapshot" (`ops`, step-up) saves the file the API answers, named as the API names it. The browser does not keep it.

## 5. Test-set workflows

### W9 Label a real bill, with server-side drafts (Q4 A; FR16.5, FR16.7; BR4.1 to BR4.4)

1. The labelling queue (`/internal/test-set/labelling`) lists the in-set real bills (consented or beta) that the viewer has not yet labelled. It is one call: `GET test-bills?state=in-set&realOnly=true&ownLabel=missing` (CN-IU7). The server filters, and each row carries the viewer's own status (submitted or not) and whether the other person has submitted. The queue reads no per-bill data, so one queue load is one call and one access-log entry, paged 200 at a time.
2. Opening a bill calls `GET …/labelling` (new C2 read over `readLabellingData`, CN-IU2). It answers:
   - the redacted page numbers;
   - the coverage labels;
   - the viewer's own label if any;
   - whether the other person has submitted (yes or no).
   It never answers reading output, findings or the other person's label, and the page has no place where they could appear (BR4.1, AC9.2.1, AC9.2.2).
3. The page then calls `GET …/label-draft` (new, CN-IU3). The form starts from, in this order:
   - the viewer's draft, with "Draft saved <time>";
   - else the viewer's own submitted label, with "Your submitted label";
   - else empty.
4. The screen shows the page picture (`GET …/pages/{page}`) beside the label form. The form has three parts, in the API's label envelope shape:
   - the labelled bill: case dates and type, each bill document with its lines, payment receipts, and the clinical summary, package terms and implant evidence where present;
   - the page lines as written, with their cells and feature tags;
   - the issues present, one per check, naming lines by page and line position.
   The person types every value by hand. No field is pre-filled from any machine reading (FR16.7).
5. While the form has unsaved changes, the page sends `PUT …/label-draft` with the whole form once a minute. Each save also keeps the staff session alive. The draft rules are (BR4.2):
   - **What is checked.** A draft is a work in progress, so it is checked against a loose shape: the three parts of the envelope, each optional, with any field allowed to be empty. It is JSON of at most 2 MiB. A bigger draft is refused with `DRAFT_TOO_LARGE`, shown as "This draft is too big to save. Submit the labels or remove unused rows." The strict label envelope applies only at submit.
   - **Two tabs or two devices.** Each save sends the revision it last read. A save over a newer draft is refused with `DRAFT_STALE`, shown as "This draft was changed in another tab. Reload to see the latest." The page stops saving until the person reloads, so one tab never overwrites another without seeing it.
   - **On leaving the page.** The page sends a final save with `fetch(…, { keepalive: true })` only when the body is under 60 KiB, the browser's limit for such a request. A bigger draft relies on the last minute's save, so at most one minute of typing can be lost.
   - **Failure.** A failed save shows "Draft not saved" with "Try again". The form stays as typed, and the next minute's save retries.
6. "Submit labels" checks that the required parts are present, then sends `POST …/labels`. On 201 the server deletes the draft. The page shows "Labels submitted." and whether the other person has submitted. Until they do, the person may submit again, and the new label replaces the old one (BR4.5 of U10).
7. When both people have submitted, the labels are frozen. A submit then answers `LABELS_COMPLETE`, shown as "Both labels are in. Changes now go through reconciliation.", with a link to the reconcile page. The page then stops saving drafts and discards the viewer's draft.
8. Drafts are visible only to their author (the API answers only the caller's draft). A draft is deleted (BR4.3):
   - on submit;
   - when both labels are in (the freeze);
   - on withdrawal of the bill, and when it leaves the set;
   - with "Discard draft" (`DELETE …/label-draft`);
   - 30 days after its last save, by the store's sweep.
9. Leaving the page with unsaved changes asks "Leave without saving your latest changes?" The last saved draft stays on the server.
10. **Logging.** Reading a draft is logged as test-set access, like any label read. The minute saves are not logged one by one: the first save of each staff session writes one access-log entry for that bill, and later saves in the same session add none. A labelling hour therefore writes about one entry, not sixty.

### W10 Reconcile two labels (FR16.5)

1. Once both labels exist, `GET …/differences` lists each difference by kind: page-line cells, page lines in one label only, labelled-bill fields by path, and issue labels. `GET …/labels` (new C2 read over `readLabels`, CN-IU2) shows both values side by side.
2. For each difference the person picks first label, second label or a new value, and writes a reason, plus a public source where used.
3. "Save reconciliation" is disabled until every difference is settled and the overall reason is given. It sends `POST …/reconciliation`. The refusals `LABELS_INCOMPLETE` and `ALREADY_RECONCILED` are shown with their catalogue text.

### W11 Register a bill and upload its pages (FR16.2, FR16.4, FR16.6)

1. "Add a bill" (`ops`) asks for:
   - the source: consented or synthetic (beta bills arrive only through the hand-over);
   - for a consented bill, the consent: its kind, date given, reference code and collector;
   - the coverage labels from the shared lists (format, capture quality, State, hospital type, procedure, bill type, discharge summary).
   Capture quality must fit the format: digital for a PDF, good or poor for a photo. The form checks this before sending. A synthetic set is registered from the generator's manifest file.
2. `REAL_BILLS_NOT_ALLOWED` shows "Real bills can't be added until the residency decision is recorded." with a link to the residency page for `ops`.
3. **Page upload.** Each page is uploaded as one file, either a PDF or a PNG blacked out on the offline machine:
   - open the upload;
   - send 4 MiB chunks, showing progress;
   - on a dropped connection, resend the chunk that failed (a repeat must have the same length);
   - complete the upload.
   The answer's SHA-256 is shown next to the page. A refused page names the reason, for example "This page must be a one-page PDF or PNG."

### W12 Identifier check (BR2.3 of U10)

1. An awaiting-check bill shows its redacted pages one by one, with the question "Is any identifier still visible on these pages?" The identifiers are name, UHID or IP number, phone, address and policy number (FR16.4).
2. The answers are "No visible identifier" and "Identifier found". "Identifier found" asks to confirm, because the bill's pages are then deleted. The person who uploaded the redaction gets the refusal `SAME_PERSON`, shown as "Someone other than the person who redacted this bill must check it."

### W13 Withdraw a bill (I4, FR16.9; BR4.5)

1. **One bill.** The withdraw page (`ops`) lists what will be deleted: the redacted pages and any quarantined original, both labels and the reconciliation record, and the answer-key link. It also says the bill is left out of every future run, and that backups holding it expire 30 days after the request. The reason given by the contributor is optional text.
2. "Withdraw and delete" asks for confirmation, then sends `POST …/withdrawal`. On 202 the page shows "Bill <TS-id> was deleted. This is recorded in the access log." (AC9.3.4).
3. **By reference code.** "Withdraw by reference code" (`ops`, step-up) takes the code and "this bill" or "all bills of this consent". It shows each withdrawal with its backup expiry. The reference code is never kept in the browser (BR2.3).

### W14 Quarantine and redaction (W3 of U10)

1. The quarantine list (`ops`) shows the beta originals awaiting redaction: bill ID, arrival date and delete-by date (7 days). It never shows their content.
2. The bill page shows each original page picture (`GET quarantine/{id}/pages/{page}`). The person blacks out identifiers on the offline machine and uploads the redacted pages through the bill's own upload routes, `test-bills/{id}/uploads` (W11 step 3); there is no separate quarantine upload route. Then the person presses "Save redaction" (`POST quarantine/{id}/redaction`). The original pages are then deleted, and the bill goes to the identifier check.

### W15 Coverage report

The report shows in-set bills against the 300 to 500 target, and the counts by State, hospital type, procedure, format and capture quality, plus bill type and discharge summary (FR16.10). It is a table with simple count bars.

## 6. Quality workflows

### W16 Import an accuracy run and read runs

1. "Import a run" (`ops`) takes the runner's result file of at most 4 MiB (C5) and sends it as JSON. The refusals `SCHEMA_VERSION_UNKNOWN`, `UNLISTED_FIELD`, `RUN_BILLS_INVALID`, `ALREADY_IMPORTED` and `SERVICE_NOT_APPROVED` are shown with their catalogue text and any bounded `details`.
2. The runs list shows newest first: run date, bill counts (real, synthetic, since withdrawn) and the service.
3. A run page shows:
   - line accuracy for PDF and photo bills;
   - precision, missed-issue rate and coverage by check;
   - the bills since withdrawn, with "counts kept".
   Charts follow Q8 B (section 6, W18).

### W17 Promote a check to live (I3, US10.1, FR16.12; BR5.1)

1. The promote page shows the check (ID, title, class, current state) and the latest run that measured it. Another measured run can be chosen.
2. Three rows show "Bills where the error is present" (needs 10), "Bills where it is not" (needs 30) and "Precision" (needs 90% for Likely error, 75% for Worth asking). Each row shows ✓ or ✗ in text, and each ✗ shows its shortfall, for example "9 (needs 10)". Values exactly at 10, 30 and the target pass. A run with since-withdrawn bills shows "<n> bills since withdrawn (counts kept)".
3. "Make live" is enabled only when all three rows pass. When it is disabled, the reason is shown in text (AC10.1.3, AC10.1.4).
4. "Make live" (step-up) sends `POST promotions`. On 201 the page shows "LOS-01 is live. Promotion record <id>." A `PROMOTION_GATE_FAILED` refusal shows its `shortfalls`. The API decides; the page's ✓ and ✗ only mirror the run's figures.
5. The promotions list shows each record, newest first, with its counts, precision, run and since-withdrawn bills. A record that is pending shows "Being settled" and is read again through `GET promotions/{id}`.

### W18 The quality dashboard (FR15.4, US10.3; Q8 B and Q8a B; BR5.2, BR5.3)

1. The dashboard shows four panels for the latest test run:
   - reading accuracy, for PDF and photo bills;
   - precision by check;
   - missed-issue rate;
   - user ratings from consented records.
2. Before the first run, each panel shows "No test run yet".
3. After a run, the missed-issue rate is absent when no check has a bill with the error. Its panel then shows "Not measured yet: no test bill has a known error." The same applies to a check's row in the precision panel. A figure that is not measured is never drawn as zero.
4. Each panel is a chart (shadcn charts on Recharts, a free library with an MIT licence). The chart rules are (BR5.3):
   - the chart's SVG is hidden from screen readers (`aria-hidden`), and its figures are given in a table under it, which is the text alternative. The table is read by screen readers and reachable by keyboard (AC7.8.1);
   - the panel has a heading that names the chart, and the table has a caption;
   - a tooltip opens on keyboard focus as well as on hover, and its content is also in the table;
   - under "reduce motion", the charts are drawn without animation (AC7.8.8);
   - colour is never the only carrier of meaning: each series also has a label or pattern.
5. The dashboard and run pages may go over the 300 KB first-load limit (Q8a B), up to a ceiling of 500 KB each, measured by the same build check as every other page. Going over 500 KB fails the check. This is a scoped exception for these two internal pages only. Every other internal page keeps the 300 KB limit (BR6.6).

### W19 Export for the offline runner (CN-TQ2)

1. "Start an export" (`ops`, step-up) shows that the export holds reconciled, in-set real bills for the offline runner. It starts the export, then reads `GET exports/{id}` every 10 seconds while the state is "building" and the page is open. Each of the seven states has its own text:

   | State | Shown |
   |---|---|
   | building | "Building the export…" |
   | ready | The part links, the size, the SHA-256 and the expiry time |
   | downloaded | "All parts were downloaded. The export is closed." |
   | withdrawn | "A bill in this export was withdrawn, so the export was closed. Start a new export." |
   | expired | "This export expired before it was downloaded. Start a new export." |
   | deleted | "This export was deleted." |
   | failed | "The export couldn't be built." with "Start a new export" |

   Only "ready" offers downloads. The page stops reading once the state is anything but "building".
2. When it is ready, each part is a download link. Part 1 needs a step-up (W3). Parts are saved by the browser as attachments and are never cached (R-14 of U10). An `EXPORT_TOO_LARGE` refusal shows its size details.
3. The export state is shown only to the account that started it. Another account gets `NOT_FOUND`, shown as "This export isn't yours or doesn't exist."

## 7. Admin and support workflows

### W20 Staff accounts (BR9.4 to BR9.7 of U9)

1. The accounts list (`ops`) shows each account's display name, roles and whether it is active. It never shows the subject or issuer.
2. The available actions are:
   - add an account (display name, issuer, subject, roles);
   - set roles;
   - deactivate;
   - activate;
   - anonymise a deactivated account.
   Each needs a step-up. Anonymising asks for confirmation and states that the name is replaced by `former-<staffId>`.
3. A refusal that would leave no active `ops` account is shown as "At least one active ops account must remain."

### W21 The access log

The access log (`ops`) lists entries newest first: when (IST), who, action, target type, target ID, outcome and channel. It is paged 200 rows at a time and has no free-text search. Opening the log is itself logged by rules-access (BR11.7 of U9).

### W22 The residency decision (NFR9)

The page (`ops`) shows whether a decision is in force and its record. "Record the decision" (step-up) takes the founder's decision fields as the API defines them. An `ALREADY_IN_FORCE` refusal shows the decision in force.

### W23 Support material (US10.4; Q7 A; BR7.1, BR7.2)

1. The support material is one Markdown file kept in the repository, `units/internal-ui/support/support-material.md`. It is written in this unit from the privacy notice and the retention rules. It explains:
   - what is collected: the anonymous session, the uploaded documents, which are deleted once read, and the de-identified findings kept with consent;
   - how long each is kept: originals until read or session end, consented records for 3 months, test-set data for the life of the set;
   - that a family's case cannot be looked up, because cases are not linked to people;
   - what support can and cannot do.
2. `GET /internal/api/support-material` (C2, built by this unit with the internal boundary, roles `support`, `ops`, `domain-admin`) answers the Markdown text. `/internal/support` renders it as headings, paragraphs and lists only, with no raw HTML.
3. The founder reviews the text before launch (AC10.4.1).
4. A route-inventory test lists every page under `app/internal/` and every route under `app/internal/api/`, with their path parameters and query fields. It fails if any of them takes a family session ID, a file ID, a case or job ID, or a free-text search over family data (AC10.4.2). It runs on every merge.

## 8. Screen state machines

### Page data states

```mermaid
stateDiagram-v2
  [*] --> Guarding
  Guarding --> SignInRedirect: no session
  Guarding --> NoAccess: no role matches
  Guarding --> GuardFailed: session store down
  GuardFailed --> Guarding: Try again
  Guarding --> Loading: role matches
  Loading --> Ready: data answered
  Loading --> Empty: no rows
  Loading --> Failed: refusal or store down
  Failed --> Loading: Try again
  Ready --> Loading: reload after an action
  Empty --> Loading: reload after an action
```

Text fallback: each page first guards (redirect to sign-in, "No access", or, when the session store is down, a fail-closed page with no data and "Try again"), then loads. A page that loads ends ready, empty (with its empty-state text, such as "No test run yet") or failed (with the catalogue text and "Try again"). An action that succeeds reloads the data.

### Action states

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Editing: open the action
  Editing --> Sending: press the action, inputs valid
  Sending --> Done: 2xx
  Sending --> StepUpNeeded: STEP_UP_REQUIRED
  Sending --> Refused: other refusal
  StepUpNeeded --> AwayForStepUp: Confirm it's you (allowlisted inputs kept)
  AwayForStepUp --> Editing: back on the page (inputs restored, then deleted)
  Refused --> Editing: correct and retry
  Done --> Idle
```

Text fallback: an action is idle, then edited, then sent. A success ends done. A step-up refusal goes to the provider and comes back to editing with the allowlisted inputs restored. Any other refusal returns to editing with the reason shown. While sending, the button is disabled and says "Sending…", so a double press sends once.

### Label draft states

```mermaid
stateDiagram-v2
  [*] --> NoDraft
  NoDraft --> Unsaved: first change
  Unsaved --> Saving: one minute passed, or page left and under 60 KiB
  Saving --> Saved: 2xx
  Saving --> SaveFailed: refusal or network
  Saving --> Stale: DRAFT_STALE
  Stale --> NoDraft: Reload
  SaveFailed --> Saving: next minute or Try again
  Saved --> Unsaved: further change
  Saved --> Submitted: labels submitted (draft deleted)
  Unsaved --> Submitted: labels submitted (draft deleted)
  Saved --> Frozen: LABELS_COMPLETE (draft deleted)
  Unsaved --> Frozen: LABELS_COMPLETE (draft deleted)
  Saved --> NoDraft: Discard draft
```

Text fallback: a draft starts with the first change, is saved once a minute, and on leaving when it is small enough, and shows when a save fails. A save over a newer draft from another tab stops saving until the person reloads. Submitting the labels, the freeze when both labels are in, or discarding the draft deletes it on the server.

## 9. Changes to shared shapes and needs from other units

These are recorded as change notes in Code Generation, in the same commit as every consumer (D-CD4). None changes the approved unit dependencies: internal-ui already depends on contracts, rules-access and test-set-quality.

- **CN-IU1, C13 additive read `resolveStaffSession`** (rules-access). `{ staffCookie }` answers `{ staffId, staffSessionId, displayName, roles }`, or `NOT_SIGNED_IN` / `STORE_UNAVAILABLE`. It touches the idle clock like any API request, and writes no access-log entry. It is used only by the internal page guard (W1).
- **CN-IU2, C2 additive reads** (test-set-quality):
  - `GET /test-bills/{testBillId}/labelling` over the existing `readLabellingData` (ops, domain-admin, logged);
  - `GET /test-bills/{testBillId}/labels` over the existing `readLabels`, which answers both labels only once both are submitted (ops, domain-admin, logged).
- **CN-IU3, C14 and C2 additive label drafts** (test-set-quality; Q4 A):
  - operations `saveLabelDraft`, `readLabelDraft` and `discardLabelDraft`, and the route `/test-bills/{testBillId}/label-draft` with `GET`, `PUT` and `DELETE` (ops, domain-admin, Origin check on writes, `no-store`);
  - a draft is held in the test-set store with the protection of labels, at most one per bill and labeller, and is readable only by its author; the other labeller can never read it (FR16.7);
  - a draft is checked against a loose shape (the label envelope's three parts, each optional, empty fields allowed) and is at most 2 MiB of JSON; the strict envelope applies only at `submitLabels`;
  - each draft has a revision number; `PUT` sends the revision it last read, and a save over a newer one is refused with the new code `DRAFT_STALE`; a draft over 2 MiB is refused with the new code `DRAFT_TOO_LARGE`; both codes are added to the shared error codes and the text catalogue;
  - a draft is deleted on `submitLabels`, when both labels are in (the freeze), by the bill's withdrawal, when the bill leaves the set, by `DELETE`, and by a sweep 30 days after its last save;
  - logging: `GET` is logged as test-set access; `PUT` writes one access-log entry per staff session and bill, on its first save, and none for later saves in the same session; `DELETE` is logged.
- **CN-IU4, C13 and C2 additive read of one change** (rules-access; R-01):
  - operation `readChange({ staffId, changeId, after?, limit? })` answers the change (as `listChanges` describes it: kind, state, why, source, proposer, time, edit count) and a page of at most 200 of its edits;
  - each edit answers its position, target type, target key, operation, `beforeRevision`, the value and provenance of the revision it replaces or ends (absent for an add), the proposed `after` value and provenance, and `endOn`;
  - route `GET /rules/changes/{changeId}` (ops, domain-admin, `no-store`); it is authorised through `authorize` like every C2 route, which writes its usual access-log entry. The rule library holds no personal data;
  - `NOT_FOUND` when the change does not exist.
- **CN-IU5, C13 and C2 additive reads of catalogue entries and labelling settings** (rules-access; R-02):
  - `listCatalogueEntries({ staffId, after?, limit? })`, route `GET /rules/catalogue-entries`, answers each entry's ID, current value, provenance and revision, paged 200 at a time;
  - `readLabellingSettings({ staffId })`, route `GET /rules/labelling-settings`, answers the current settings, their provenance and revision;
  - both have the roles of the matching write (domain-admin), `no-store`, and the usual `authorize` entry.
- **CN-IU6, contracts publishes the value schemas** (contracts and rules-access; R-03): the per-list value schemas of reference items (today `REFERENCE_VALUES` in `units/rules-access/model/values.ts`), the analysis-setting declarations, `LISTS_WITH_UNIT`, and the catalogue and labelling value schemas move to a contracts schema module. rules-access imports them from there, with no change in behaviour; its tests stay as they are. internal-ui reads the same schemas to build the edit forms and the CSV templates, so the browser and the server check against one definition.
- **CN-IU7, C14 and C2 additive filters on the test-bill list** (test-set-quality; R-04):
  - `ListTestBillsInput` gains optional `state` (one of the four bill states), `realOnly` (consented and beta bills only) and `ownLabel` (`missing` or `submitted`, for the caller);
  - each `TestBillSummary` gains `labelling: { ownSubmitted, otherSubmitted }`, both yes or no, for the caller; it never says who the other labeller is, and never carries label values;
  - `GET /test-bills` takes the same three as query fields; the call stays one read, logged once, as today.
- **C2 `/support-material`**, already in the contract, is built by this unit (W23). The text-catalogue entries for the new screens are added to the shared text catalogue.
- **OI-IU1, open item: the synthetic test-bill re-run before approval** (Q6 A, founder's Refined Mockups Q2 A; R-09). Before an approved change takes effect, the synthetic test bills are re-run at the proposed library version, and approval is blocked when a result changes unexpectedly. It touches three units:
  - **case-processing (U5)** runs the synthetic bills at a given library version and answers the result per bill and the differences from the published version;
  - **rules-access (U9)** answers a snapshot of the published library with one pending change applied (a new read, since `snapshotAt` rebuilds only published labels), and enforces the gate in `approveChange`: an approval is refused while the change has no re-run result, or has one with unexpected changes that nobody has accepted. The gate is on the server, so a direct `POST …/approve` cannot skip it;
  - **contracts** declares the re-run interface, implemented by case-processing, so no unit dependency changes (as with `ScheduledJob`).
  Where it lands: case-processing's Functional Design opens its questions with this item, and the rules-access part becomes a change note there. It is also listed at this stage's approval. Until then the approval page has no re-run panel (W7).

## 10. Rules summary (derived from `rules.md`)

| Group | Rules | What they cover |
|---|---|---|
| BR1 Access | BR1.1 to BR1.7 | Session and role in every page's server part (fail closed), deny by default, role-filtered navigation, sign-in redirect, no case lookup, per-request rendering and no prefetch, one page-role table checked against the API |
| BR2 Second factor | BR2.1 to BR2.3 | Step-up prompt, the closed allowlist of kept inputs, nothing from the test set in the browser |
| BR3 Rule library | BR3.1 to BR3.6 | Switch reason, live only by promotion, approval disabled on missing provenance, self-approval reason, CSV import for reference lists, before-and-after view |
| BR4 Test set | BR4.1 to BR4.5 | Blind labelling, draft saves and limits, draft deletion, identifier-check refusal, withdrawal confirmation |
| BR5 Quality | BR5.1 to BR5.3 | Promotion rows and boundaries, "No test run yet" and "Not measured yet", accessible charts with text figures |
| BR6 Text and accessibility | BR6.1 to BR6.7 | Text catalogue, error text by code, WCAG 2.2 AA, wording guard, ₹ and IST, first-load budget with the 500 KB chart ceiling, 44 × 44 tap targets |
| BR7 Support | BR7.1, BR7.2 | Support material content and review, route-inventory test |

## 11. Business scenarios (synthetic data)

| # | Scenario | Expected |
|---|---|---|
| S1 | A domain admin opens `/internal/rules/checks/LOS-01` | The state and the promotion link are shown, with no switch buttons |
| S2 | Ops switches RX-02 to off, with the reason "NPPA list being updated", and no step-up in the last 10 minutes | Step-up prompt; after the second factor the reason is back in the field; pressing again switches; the next report treats RX-02 as off |
| S3 | A support user opens `/internal/test-set/bills` | "No access"; no data is loaded; the navigation shows Support only |
| S4 | No session, open `/internal/quality/dashboard` | Redirect to sign-in with `returnTo`; after sign-in, back on the dashboard |
| S5 | A CSV of 2,001 price rows | Refused in the browser, naming the row limit; nothing sent |
| S6 | A CSV of 120 data rows where data row 37 has no review date | 422 with a problem at position 36; line 38 (position + 2) is listed with "Review date is required"; nothing proposed |
| S7 | The builder approves their own change | The self-approval reason is required; approval is logged as a self-approval |
| S8 | A labeller types for 40 minutes without submitting, then the laptop sleeps | The draft was saved each minute; on return, after sign-in, the form opens from the last draft |
| S9 | Labeller B opens a bill labelled by A | The page says that the other person has submitted (yes), but shows none of A's values |
| S10 | Promote with 10 bills with the error, 30 without and 90.0% precision on a Likely error check | All three rows pass; "Make live" is enabled |
| S11 | Promote with 9 bills with the error | That row shows "✗ 9 (needs 10)"; "Make live" is disabled with the reason in text |
| S12 | A page fetch of a test-bill page | The page link is not prefetched; the response is `no-store`; one access-log entry per page picture |
| S13 | The route-inventory test, with a new page that takes `?sessionId=` | The test fails on the merge |
| S14 | The dashboard before any run | Four panels each say "No test run yet" |
| S15 | The same bill's label page open in two tabs; tab 1 saves, then tab 2 saves | Tab 2 gets `DRAFT_STALE`, shows "This draft was changed in another tab. Reload to see the latest." and stops saving |
| S16 | Labeller A resubmits after B has submitted | `LABELS_COMPLETE`; the page links to reconciliation and A's draft is discarded |
| S17 | The session store is down when ops opens `/internal/rules/changes` | The fail-closed page with "Try again"; no redirect and no data |
| S18 | A CSV price row with `1,25,000.505` in `ceilingPaisePerUnit` | Refused in the browser, naming the line and column; nothing sent |
| S19 | An export whose bill is withdrawn while it is ready | The export page shows the withdrawn text and no part links |
| S20 | A change of 350 edits opened for approval | The first 200 edits with before → after; "Load more" shows the other 150 |

## 12. Error handling and recovery

- **Network drop while sending.** The action returns to editing with "We couldn't reach the server. Try again." A chunk upload retries the failed chunk. A label draft retries at the next minute.
- **Session ended mid-work.** W2 step 5. A label draft is not lost, because it is on the server.
- **Store unavailable.** The page keeps what was typed and offers "Try again". The health of the stores is not shown on the screens; it is monitored through `/health` and `/test-set/health`.
- **Two people editing.** The API decides; for example, approving a change that is already closed gives `NOT_APPROVED`. The page reloads and shows the current state.
- **Slow lists.** Lists are paged at 200 rows by the API (keyset). The page shows "Load more", never all rows at once.

## Assumptions & Open Questions

- [assumption] The redacted pages of a quarantined beta bill are uploaded through the bill's page-upload routes, `test-bills/{id}/uploads`, before "Save redaction" (W14). Code Generation confirms this against test-set-quality's `completeRedaction` input and adjusts the screen if the routes differ.
- [assumption] The label form's labelled-bill part follows bill-analysis's `LabelledBill` shape, read from the contracts schema at build time. The form is generated from that schema's fields, so it never invents fields.
- [assumption] The CSV template columns come from the per-list value schemas that CN-IU6 moves to contracts, not from `changeSetBodyFor(targetType)`, whose `after` is a free record. Only reference lists are imported as CSV; catalogue entries and labelling settings are edited one at a time (W6).
- OQ-IU1, for the founder at approval: the page guard uses the new `resolveStaffSession` and the shared `INTERNAL_PAGE_ROLES` table instead of calling `authorize` on each page view, which Q2 A named (W1). Recommended: accept, because a page view reads no data and `authorize` would add one access-log row per page view; the BR1.7 test keeps the page roles equal to the API's.
- OQ-IU2, for the founder at approval: AC8.5.1 names the domain admin as the one who switches a check, but the built route allows `ops` only (W5). Recommended: A, amend AC8.5.1 to name `ops`.
- OI-IU1 (Q6 A): the synthetic test-bill re-run before approval needs case-processing, rules-access and contracts, with the gate enforced in `approveChange` (section 9). It is carried to case-processing's Functional Design and listed at this stage's approval.
- Q8a B relaxes the 300 KB first-load rule for the dashboard and run pages only, up to a 500 KB ceiling. The project rule stays as written for every other page.
- The internal pages are desktop first, but every control is at least 44 × 44 CSS px, so a phone works when one is used (BR6.7).
- The support material's retention figures follow the current rules (3 months, 7 days, 30 days). If NFR Requirements or a later decision changes them, the file changes in the same commit.
