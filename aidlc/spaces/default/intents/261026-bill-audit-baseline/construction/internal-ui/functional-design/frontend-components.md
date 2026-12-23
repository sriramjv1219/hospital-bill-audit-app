# Frontend Components — internal-ui (U11)

This file gives the component hierarchy, props and state, interaction flows, form validation and API integration points for the internal tools. The workflows behind them are in `functional-spec.md`, and the screen rules in `rules.md`. Styling uses Tailwind and the shadcn/ui components copied into `components/ui/`, mapped as in `inception/refined-mockups/design-system-mapping.md`. Charts use shadcn charts on Recharts, on the dashboard and run pages only (Q8 B).

## 1. Route tree

Each page has a server part and a client part:
- **Server part:** calls `guardPage` itself, which resolves the session and checks the page's roles (W1). It reads no data. The guard is in every page, not in the layout, because a layout is not rendered again on client-side navigation (`node_modules/next/dist/docs/01-app/02-guides/authentication.md`, "Layouts and auth checks").
- **Shell:** the shared layout draws `InternalShell` only. It takes the display name and roles from the page's guard result and makes no access decision of its own.
- **Client part:** loads and changes data through C2.

```
/internal
├── sign-in                         SignInPage            (no session)
├── (tools)/layout                  InternalShell         (shell only; no access check)
│   ├── page                        HomePage
│   ├── rules/checks                CheckListPage
│   ├── rules/checks/[checkId]      CheckPage
│   ├── rules/reference-items       ReferenceItemsPage
│   ├── rules/catalogue             CataloguePage
│   ├── rules/labelling-settings    LabellingSettingsPage
│   ├── rules/changes               ChangeListPage
│   ├── rules/changes/[changeId]    ChangePage            (I2)
│   ├── rules/overdue               OverduePage
│   ├── rules/tools                 RuleToolsPage
│   ├── test-set/bills              TestBillListPage
│   ├── test-set/labelling          LabellingQueuePage
│   ├── test-set/bills/new          AddTestBillPage
│   ├── test-set/bills/[testBillId]                     TestBillPage
│   ├── test-set/bills/[testBillId]/identifier-check    IdentifierCheckPage
│   ├── test-set/bills/[testBillId]/label               LabelPage
│   ├── test-set/bills/[testBillId]/reconcile           ReconcilePage
│   ├── test-set/bills/[testBillId]/withdraw            WithdrawPage   (I4)
│   ├── test-set/withdrawals        WithdrawByCodePage
│   ├── test-set/quarantine         QuarantineListPage
│   ├── test-set/quarantine/[testBillId]  RedactionPage
│   ├── test-set/coverage           CoveragePage
│   ├── quality/runs                RunListPage
│   ├── quality/runs/[runId]        RunPage               (charts; up to 500 KB)
│   ├── quality/promotions          PromotionListPage
│   ├── quality/promote/[checkId]   PromotePage           (I3)
│   ├── quality/dashboard           DashboardPage         (charts; up to 500 KB)
│   ├── quality/exports             ExportPage
│   ├── admin/accounts              AccountsPage
│   ├── admin/access-log            AccessLogPage
│   ├── admin/residency             ResidencyPage
│   └── support                     SupportPage
├── no-access                       NoAccessPage
└── not-found                       NotFoundPage
```

- Every page uses dynamic rendering per request. None is prerendered, none uses `use cache`, and every one answers `Cache-Control: no-store` (BR1.6).
- Before code is written, Code Generation reads the relevant guides in `node_modules/next/dist/docs/` for this Next.js version (`team.md`).

## 2. Page guard and shell

### `INTERNAL_PAGE_ROLES` (module)

- One table from page path to role list, shared by `guardPage` and `AreaNav`. No page holds its own role constant.
- The page-roles test reads the OpenAPI document and checks that each page's list equals the union of the `x-roles` of the C2 routes that page calls (spec §3). A difference fails the merge (BR1.7).

### `guardPage(pagePath)` (server, called by every page)

- **Input:** the page's path; its roles come from `INTERNAL_PAGE_ROLES`.
- **Steps:**
  1. Read the `hbc_staff` cookie.
  2. Call C13 `resolveStaffSession` (CN-IU1).
  3. If the answer is `NOT_SIGNED_IN`, redirect to `/internal/sign-in?returnTo=<path>`.
  4. If the answer is `STORE_UNAVAILABLE`, render `GuardFailedPage`: no data, "We can't check your sign-in right now. Try again in a moment." and "Try again". No redirect.
  5. If no role matches, render `NoAccessPage`.
  6. Otherwise answer `{ staffId, displayName, roles }` to the page, which passes the name and roles to the shell.
- **Rules:** BR1.1, BR1.2, BR1.4, BR1.7.

### `InternalShell` (server, then client)

- **Props:** `{ displayName, roles, currentPath }`.
- **Parts:**
  - the `SkipLink` "Skip to content", which is the first stop;
  - a header with the product name and the signed-in name;
  - `AreaNav`, with only the allowed items (BR1.3);
  - the `SignOutButton`;
  - `<main id="content">`.
- **Behaviour:**
  - The header is not sticky over content, so focus is never hidden (AC7.8.4).
  - Links to pages with test-set data set `prefetch={false}` (BR1.6).

## 3. Shared components

| Component | Purpose | Key props | State | Rules |
|---|---|---|---|---|
| `ApiClient` (module) | Typed calls to C2: same-origin `fetch`, `credentials: 'same-origin'`, JSON in and out; maps refusals to `{ code, problems?, details? }` | path, method, body | — | BR6.2 |
| `useApiData(path)` | Loads data for a page; states `loading`, `ready`, `empty`, `failed`; `reload()` | path, `isEmpty` | data, state, error | spec §8 |
| `ActionPanel` | Wraps one change: fields, a submit button, the result, and step-up handling | `action` (name, method, path, `allowlist`), `fields`, `onDone` | `idle`, `editing`, `sending`, `stepUpNeeded`, `refused`, `done` | BR2.1, BR2.2 |
| `StepUpPrompt` | "This needs a fresh second factor." and "Confirm it's you" | `actionName`, `keptFields` | — | BR2.1 |
| `stepUpStore` (module) | Writes and reads the allowlisted fields in `sessionStorage` under `stepup:<path>`; deletes on read; drops entries over 15 minutes old. The allowlist is a closed constant in this module: check switch `[state, reason]`, approve `[selfApprovalReason]`, every other action `[]`. Any other key is refused | — | — | BR2.2, BR2.3 |
| `ErrorSummary` | The refusal's catalogue text and problems as links to fields or rows; `role="alert"`; takes focus | `error` | — | BR6.2 |
| `DataTable` | Paged table: column headers, row headers where meaningful, "Load more" by cursor, horizontal scroll inside its own area | `columns`, `rows`, `nextCursor` | page cursor | AC7.8.5 |
| `StateBadge` | live, shadow, off; test-bill states; promotion states; always text, never colour alone | `state` | — | BR5.3, BR6.3 |
| `ReasonField` | Labelled textarea with a live count, 1 to 300 characters | `label`, `max` | value | BR3.1, BR3.4 |
| `ConfirmDialog` | shadcn Dialog: focus moves in, Esc closes, focus returns to the trigger | `title`, `body`, `confirmLabel` | open | BR4.5 |
| `ChunkedUploader` | One file in 4 MiB chunks: open, put chunks, retry a failed chunk, complete; shows progress and the SHA-256 | `testBillId`, `accept` (PDF, PNG) | progress, chunk index, result | W11 |
| `PagePicture` | One redacted or quarantined page from the C2 page route as an `img` with alt text "Page <n> of <total>"; no download link; zoom and keyboard paging | `src`, `page`, `total` | zoom | BR1.6, W12, W14 |
| `CsvImport` | Reference lists only. Template download per list, file pick, browser checks, text-to-typed conversion per field (spec W6), conversion to a change set, refused rows by line and column | `list`, `valueSchema` (from contracts, CN-IU6) | parsed rows, problems | BR3.5 |
| `ProblemsList` | API `problems` listed by CSV line (position + 2) or field, with catalogue text; adds the "first 100" line when 100 are listed | `problems`, `lineOffset` (2 for CSV) | — | BR3.5, BR6.2 |
| `ThresholdRow` | Promotion row: label, value, "needs …", ✓ or ✗ in text, shortfall | `label`, `value`, `needed` | — | BR5.1 |
| `ChartPanel` | A heading naming the chart; the chart (shadcn charts on Recharts, loaded on the dashboard and run pages only) with its SVG `aria-hidden`, tooltips on focus and hover, and no animation under reduce motion; then `FiguresTable` with a caption and the same figures. "No test run yet" when there is no run; "Not measured yet" for an absent figure, never drawn as zero | `title`, `series`, `empty`, `notMeasured` | — | BR5.2, BR5.3, BR6.6 |
| `Money`, `DateTime` | ₹ with en-IN grouping; IST date and time | `paise` / `iso` | — | BR6.5 |
| `Text` (module) | Looks up every screen string by key in the shared text catalogue | key, values | — | BR6.1 |
| `MarkdownView` | Renders the support material as headings, paragraphs and lists only; no raw HTML | `markdown` | — | BR7.1 |

## 4. Screens

### Rule library

- **`CheckListPage`**
  - A `DataTable` with these columns: check ID, title, class, state (`StateBadge`), version, owner, review date and reference-data date.
  - Each row links to `CheckPage`.
- **`CheckPage`**
  - The check's facts.
  - For `ops`: a "Shadow" and an "Off" `ActionPanel` (`PUT rules/checks/{id}/state`), each with a `ReasonField`, allowlist `[state, reason]` (BR3.1).
  - For every role: the link "Make live through promotion" (BR3.2).
- **`ReferenceItemsPage`**
  - The list from `GET rules/reference-items`, each item with its current revision.
  - A one-item edit form generated from the list's value schema (CN-IU6): operation, value fields, unit where needed, and the four provenance fields (source, effective from, owner, review date).
  - A `CsvImport` for the chosen list.
- **`CataloguePage`, `LabellingSettingsPage`**
  - The list from `GET rules/catalogue-entries`, or the current settings from `GET rules/labelling-settings` (CN-IU5), each with its revision.
  - A one-item edit form generated from the catalogue or labelling value schema (CN-IU6), with the four provenance fields. No CSV import.
- On all three pages, a why-and-source `ActionPanel` posts the change set. Proposing needs no step-up, so its allowlist is empty.
- **`ChangeListPage`**
  - Pending and past changes, with who, what (the edit count and first targets), why, source and state.
- **`ChangePage`** (I2)
  - Reads the change with `GET rules/changes/{changeId}` (CN-IU4).
  - An edits table showing target, operation, and before → after with provenance, 200 edits at a time with "Load more".
  - The provenance check, which disables Approve and names the missing field (BR3.3).
  - The self-approval note and a `ReasonField` when the viewer is the proposer (BR3.4).
  - An Approve `ActionPanel` (step-up, allowlist `[selfApprovalReason]`).
  - A Withdraw `ConfirmDialog`.
  - No re-run panel until OI-IU1 (BR3.6).
- **`OverduePage`**
  - A table with links to the edit forms.
- **`RuleToolsPage`**
  - A declaration sync `ActionPanel` (step-up), with the counts as the result.
  - A snapshot download button (step-up). It fetches the file and hands it to the browser as an attachment.

### Test set

- **`TestBillListPage`**
  - Bills with source, state and coverage labels, but no content.
  - Filters by state and source, sent to the server as query fields (CN-IU7).
- **`LabellingQueuePage`**
  - One call: `GET test-bills?state=in-set&realOnly=true&ownLabel=missing` (CN-IU7).
  - Each row: bill ID, coverage labels, "Other label in: yes or no", and a link to `LabelPage`. No per-bill read until a bill is opened.
- **`AddTestBillPage`**
  - The source choice.
  - Consent fields for a consented bill; none of them is on a step-up allowlist (BR2.3).
  - Coverage labels from the shared lists, with the format and capture-quality fit checked in the form.
  - A synthetic-manifest file input.
- **`TestBillPage`**
  - Facts, state and page list.
  - A `ChunkedUploader` for `ops`.
  - Links to identifier check, label, reconcile and withdraw, as the state and role allow.
- **`IdentifierCheckPage`**
  - A `PagePicture` per page.
  - Two answers, with a `ConfirmDialog` on "Identifier found".
  - The `SAME_PERSON` text (BR4.4).
- **`LabelPage`**
  - A two-column layout: `PagePicture` on the left and `LabelForm` on the right. It stacks on narrow screens.
  - **`LabelForm`**
    - The three parts of the label envelope: the labelled bill, the page lines (cells and feature tags) and the issue labels (check plus line positions).
    - Generated from the contracts `LabelEnvelope` schema.
    - Has no field fed from machine output (BR4.1).
  - **`DraftStatus`**
    - States: "Draft saved <time>", "Saving…", "Draft not saved" with "Try again", "Changed in another tab" with "Reload", "Too big to save".
    - Driven by `useLabelDraft`.
  - **`useLabelDraft(testBillId)`**
    - Loads the draft with its revision; the form starts from the draft, else the viewer's own label from `GET …/labelling`, else empty.
    - Tracks unsaved changes.
    - Saves with `PUT …/label-draft`, sending the last revision read, every 60 seconds while there are unsaved changes.
    - On `pagehide`, saves with `fetch(…, { keepalive: true })` only when the body is under 60 KiB; otherwise it relies on the last minute's save.
    - On `DRAFT_STALE`, stops saving until reload. On `DRAFT_TOO_LARGE`, shows "Too big to save".
    - Exposes `discard()`.
    - Writes nothing to browser storage (BR4.2, BR2.3).
  - **Submit**
    - `POST …/labels`. On 201 the draft is gone, deleted on the server (BR4.3).
    - On `LABELS_COMPLETE`: "Both labels are in. Changes now go through reconciliation." with a link to `ReconcilePage`; saving stops and the draft is discarded.
  - **Leave guard**
    - A `beforeunload` prompt only while there are unsaved changes.
- **`ReconcilePage`**
  - The differences list, with both values side by side.
  - Per difference: first label, second label or new value, with a reason and an optional public source.
  - Save is disabled until every difference is settled.
- **`WithdrawPage`** (I4)
  - The deletion list and the optional contributor reason.
  - A `ConfirmDialog`, then `POST …/withdrawal` (BR4.5).
- **`WithdrawByCodePage`**
  - The code, and the choice "this bill" or "all bills of this consent".
  - A step-up `ActionPanel` with an empty allowlist: the code is never kept (BR2.3).
- **`QuarantineListPage`, `RedactionPage`**
  - The list shows dates only.
  - `RedactionPage` shows a `PagePicture` per original page (`GET quarantine/{id}/pages/{page}`), a `ChunkedUploader` for the redacted pages on the bill's own `test-bills/{id}/uploads` routes, and "Save redaction" (`POST quarantine/{id}/redaction`) with a `ConfirmDialog`.
- **`CoveragePage`**
  - Tables per breakdown with plain count bars and the target 300 to 500.

### Quality

- **`RunListPage`**
  - A runs table.
  - An import `ActionPanel` with a file input of at most 4 MiB, JSON.
- **`RunPage`**
  - A `ChartPanel` per figure group: line accuracy for PDF and photo bills, and precision and missed-issue rate by check.
  - A since-withdrawn list.
- **`PromotionListPage`**
  - A records table.
  - Pending records are read again through `GET promotions/{id}`.
- **`PromotePage`** (I3)
  - A run picker and three `ThresholdRow`s.
  - "Make live" is enabled only when all three pass; otherwise the disabled reason is in text (BR5.1).
  - A step-up `ActionPanel` with an empty allowlist.
  - Shows the `PROMOTION_GATE_FAILED` shortfalls.
- **`DashboardPage`**
  - Four `ChartPanel`s, each with "No test run yet" before the first run, and "Not measured yet" for an absent missed-issue rate or check figure (BR5.2, BR5.3).
- **`ExportPage`**
  - Start (step-up), then the state read every 10 seconds while it is "building" and the page is visible.
  - A `StateBadge` and text for each of the seven export states (spec W19); part links only when "ready".
  - Part 1 needs a step-up.

### Admin and support

- **`AccountsPage`**
  - An accounts table without subject or issuer.
  - An add-account form. Its step-up allowlist is empty, so after a step-up every field is typed again.
  - Roles, deactivate, activate and anonymise, each a step-up `ActionPanel` with an empty allowlist; anonymise also has a `ConfirmDialog`.
- **`AccessLogPage`**
  - A paged `DataTable`, newest first, with no search box (BR1.5).
- **`ResidencyPage`**
  - The decision state, and a record form (step-up) with an empty allowlist: the decision is test-set data and is typed again after a step-up.
- **`SupportPage`**
  - `MarkdownView` of `GET support-material` (BR7.1).

## 5. Form validation (in the browser, before sending)

The API stays the authority; these checks only save a round trip.

| Form | Checks |
|---|---|
| Switch | reason 1 to 300 characters |
| Self-approval | reason 1 to 300 characters |
| One-item edit | every field the list's value schema (CN-IU6) marks required; the four provenance fields; unit for a list that needs one; dates as DD/MM/YYYY shown, ISO sent; review date not before effective from; ₹ amounts as rupees with at most two decimals, sent in whole paise |
| CSV import | ≤ 4 MiB; ≤ 2,000 data rows; header equals the list's template; cell count per row; each cell converted to its field type; no two rows for the same item; each row checked against the list's value schema, with refusals by line and column |
| Add bill | source chosen; consent fields for a consented bill; capture quality fits the format |
| Page upload | PDF or PNG by its first bytes; one file per page |
| Label form | the envelope's required parts present before submit; positions within the bill's page and line counts |
| Reconcile | every difference settled; reason present; new value present when chosen |
| Withdraw by code | the 10-character code format |
| Run import | ≤ 4 MiB; parses as JSON |

Errors are shown next to the field, summarised in `ErrorSummary`, and announced (WCAG 3.3.1, 3.3.2).

## 6. API integration points

| Component | C2 call | Notes |
|---|---|---|
| `guardPage` | C13 `resolveStaffSession` (in-process, CN-IU1) | the only in-process call; no data read |
| `SignInPage` | `GET auth/sign-in?returnTo=` | link, not fetch |
| `StepUpPrompt` | `GET auth/step-up?returnTo=` | link, not fetch |
| `SignOutButton` | `POST auth/sign-out` | follows the `Link` end-session address |
| Rule library pages | `rules/*` routes in spec §3 | change sets up to 2,000 edits and 4 MiB; `GET rules/changes/{changeId}` (CN-IU4), `GET rules/catalogue-entries` and `GET rules/labelling-settings` (CN-IU5) are new; value schemas come from contracts (CN-IU6) |
| `LabellingQueuePage`, `TestBillListPage` | `GET test-bills` with `state`, `realOnly`, `ownLabel` | the filters and the `labelling` field are new (CN-IU7) |
| `LabelPage` | `GET …/labelling`, `GET/PUT/DELETE …/label-draft`, `POST …/labels`, `GET …/pages/{page}` | `…/labelling` and `…/label-draft` are new (CN-IU2, CN-IU3) |
| `ReconcilePage` | `GET …/differences`, `GET …/labels`, `POST …/reconciliation` | `GET …/labels` is new (CN-IU2) |
| Test-set pages | `test-bills/*`, `withdrawals`, `quarantine/*` | page pictures are one access-log entry each |
| Quality pages | `accuracy-runs*`, `promotions*`, `dashboard`, `exports*` | export parts are attachments |
| Admin pages | `accounts*`, `access-log`, `residency-decision` | step-up on every account change |
| `SupportPage` | `GET support-material` | built by this unit |

Every write sends JSON from the same origin, so the API's Origin check passes, and the client never sets the Origin itself. No call goes to any other host.

## 7. Accessibility and layout notes

- One h1 per page. The first field or button follows it.
- Disabled buttons say why in text next to them, not only in a tooltip.
- Focus is always visible, with at least 3:1 contrast on rings and borders, and text at 4.5:1 or more (AC7.8.7).
- With reduce motion on, progress shows state changes only (AC7.8.8).
- At 320 CSS px, nothing scrolls sideways except tables, which scroll in their own area (AC7.8.5).
- Every button, link and form control is at least 44 × 44 CSS px; inline links in running text are exempt (AC7.8.6, BR6.7).
- Desktop-first layout: content up to 1200 px wide, with the two-column label layout from 1024 px.
- `data-testid` attributes follow the `{component}-{element-role}` form for the Playwright tests.
