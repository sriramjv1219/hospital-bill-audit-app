# NFR Requirements Questions — internal-ui (U11)

internal-ui is the internal tools that the builder and the founder use: the rule library, the test set, the quality pages, admin and support. It holds no rule or test-set logic and no stored data of its own. Every fact it shows and every change it makes goes through the internal tools API (C2), which rules-access and test-set-quality already build. Its design is in `construction/internal-ui/functional-design/` (rules BR1 to BR7). This stage turns the inception non-functional requirements (NFR1 to NFR21) into measurable targets for this unit and picks its technology. The unit is tagged a ui unit, so performance, security and technology apply. Most of what it needs is already settled upstream, so only the gaps below are asked.

## Already settled (not asked again)

- Pages are rendered per request, never prerendered, never use `use cache`, and answer `Cache-Control: no-store`. Links to pages with test-set data have prefetch off (BR1.6). The site turns on `cacheComponents` and `partialPrefetching`, so every internal page must opt out of both.
- Staff sign-in, roles, the 30-minute idle and 8-hour session limits, the 10-minute step-up and the access log belong to rules-access (FR15.2, NFR7). The C2 API checks the role again and writes the access-log entries.
- Every state-changing call is same-origin JSON, so the API's Origin check passes (D-CD8). No call goes to any other host.
- Step-up kept fields: a closed allowlist in the tab's session storage, deleted on return and after 15 minutes (BR2.2). Nothing from the test set is written to browser storage (BR2.3).
- First-load budget: 300 KB on every internal page, except the dashboard and run pages, which may reach 500 KB (Q8a B, BR6.6). Charts use shadcn charts on Recharts, a free MIT-licensed library (Q8 B).
- WCAG 2.2 level AA, 44 × 44 tap targets, ₹ with lakh and crore grouping, IST times, and all text from the text catalogue (NFR12, NFR13, BR6.1 to BR6.7).
- Tests: Jest (through `next/jest`) and Playwright, with synthetic bills only, at least 80% line coverage, run before every merge (NFR20). `async` Server Components are covered by end-to-end tests.
- No real bill reaches any environment until the founder decides residency (NFR9). Hosting is not decided, and Vercel is a working assumption only.
- Next.js usage reporting is off (NFR21). Free tools are preferred in every choice; where only a paid option exists, this file says so.
- The site already sends HSTS, `nosniff`, `Referrer-Policy: no-referrer` and `frame-ancestors 'none'` on every route (`next.config.ts`).

Applied directly as requirements (one sensible resolution each, listed in the artifacts):

- Availability: the internal tools are not on the family path. They follow the API they call, with no separate target. When a store is down, the page shows "Try again" and keeps what was typed (W4).
- Browsers: the current and previous major versions of Chrome, Edge, Firefox and Safari on desktop, plus Chrome on Android, which are the Next.js defaults.
- A downloaded CSV of a list's current items escapes any cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return, so a spreadsheet does not run it as a formula.
- The browser never logs label content, page pictures, reference codes or CSV contents to the console, and the site sends no error reports from the browser to any service.

## Q1. How to handle the points carried from the Functional Design review

The Functional Design's final review left six points open (review-02.md). The design files are frozen until the Functional Design approval, so they could not be fixed there. Each has one sensible fix:

- **R-03 (Major), CSV and edit form:** an `end` edit must send no values, because rules-access refuses them on an end. Fix: on an `end` row the value, unit and provenance cells must be empty and the browser sends no `after`; for add and replace, the browser builds `after` as the four provenance fields at the top level plus the list's value under `value` and the unit under `unit`.
- **R-05 (Major), label drafts:** the design does not say what a draft save answers once the bill's labels are frozen (also when the other labeller caused the freeze), or the bill was withdrawn, left the set or is awaiting a check. Fix: the draft routes refuse with `LABELS_COMPLETE` once both labels are in, and with `NOT_FOUND` when the bill is not in the set; the page then stops saving, so a tab left open can never re-create a draft.
- **R-08 (Minor), page frame:** a shared layout cannot receive the page's sign-in result. Fix: each page draws `InternalShell` itself from its own guard result; the "No access", "Can't check your sign-in" and "Not found" pages draw it too, with no navigation when there is no session.
- **R-14 (Major), page-role test:** the reviewer found no role lists in the code. They do exist: `openapi/internal-api.json` carries `x-roles` on 51 operations, generated from `scripts/openapi/internalPaths.ts`. But nothing checks those against the roles the route handlers really enforce. Fix: add a test that each handler's roles equal its documented `x-roles`, so the chain is handlers → OpenAPI document → `INTERNAL_PAGE_ROLES`, each step tested.
- **R-15 (Minor), test-bill filter:** the test-bill list page filters by source, but the new list filters lack one. Fix: add `source` to the filters of change note CN-IU7.
- **R-16 (Minor), reference items:** the list cannot be read one list at a time. Fix: add an optional `list` filter to `GET rules/reference-items`, and offer a download of the chosen list's current items in the CSV template's layout, so replace and end rows can be prepared from it.

A. (Recommended) Settle all six here with the fixes above, recorded in this stage's files, and build them in Code Generation. Reason: each has a single clear fix, so nothing waits on a design decision, and the founder still sees them at the Functional Design approval.
B. Leave all six for the Functional Design approval and set nothing here. Reason: least work now, but Code Generation would start without rules for the end rows, the frozen drafts or the role check.
C. Reopen internal-ui's Functional Design now and run a fresh design review. Reason: the design files would be right, but it costs a review round and a step back, for six small fixes.
X. Other (please specify)

[Answer]: A

## Q2. How fast must the internal pages be?

Only two people use the internal tools, on desktop broadband. The family side has firm speed targets; the internal side has none yet. The risky parts are a list of 200 rows, a change of up to 2,000 edits, a CSV of 2,000 rows checked in the browser, and a label form for a long bill.

A. (Recommended) Set modest targets and check them once in Build and Test, with synthetic data:
   - a page shows its frame within 1 s and its data within 2 s at the 95th percentile;
   - a 2,000-row CSV is read and checked in the browser within 3 s;
   - a label form for a 60-page bill stays responsive, each keystroke drawn within 100 ms.
   Reason: these catch a real slowdown without load tests for a two-person tool.
B. No speed targets, only the first-load budget. Reason: least work, but a slow CSV check or label form would only be found by the founder.
C. Tighter targets (frame within 500 ms, data within 1 s) with a load test of 10 staff at once. Reason: more margin, but the tools will never have 10 users in this build.
X. Other (please specify)

[Answer]: A

## Q3. A Content Security Policy for the internal pages

Today the site's only script rule is `frame-ancestors 'none'`. The internal pages show test-set data and keep step-up fields in session storage, so a script injected into a page could read both. A Content Security Policy tells the browser which scripts may run. In this Next.js version a strict policy needs a fresh random value (a nonce) on every response, which forces per-request rendering; the internal pages already render per request.

A. (Recommended) A strict, nonce-based policy on every page under `/internal/`, set in `proxy.ts`: scripts only from this site with the response's nonce, no inline event handlers, no plugins, no `<base>` changes, forms and fetches only to this site, and images only from this site and `blob:` (for page pictures). Reason: the strongest protection for test-set data at no cost, because these pages are dynamic anyway; the family side can decide its own policy in its own design.
B. A site-wide policy decided later, in one go for family and internal pages. Reason: one decision for the whole site, but the internal pages, which hold real-bill labels, stay without script protection until then.
C. Report-only first: the same policy as A, but browsers only report breaks for a while before it is enforced. Reason: safer roll-out, but there is no report collector yet, and two users would notice a break at once anyway.
X. Other (please specify)

[Answer]: A

## Q4. How the CSV file is read in the browser

The CSV import reads a file of up to 4 MiB and 2,000 rows, with quoted cells that may hold commas, quotes and line breaks.

A. (Recommended) A small parser written in this unit (about 150 lines), following RFC 4180, tested with property-based tests (fast-check is already installed). Reason: no new dependency in the supply chain, and the parser does only what the template needs.
B. Papa Parse, a free MIT-licensed library, pinned to an exact version. Reason: well proven on odd files, but it adds a dependency and about 20 KB to the reference-items page.
X. Other (please specify)

[Answer]: A

## Q5. Which shadcn/ui parts may bring new packages

shadcn/ui components are copied into `components/ui/`, but some of them (Dialog, AlertDialog, Select, Tooltip) sit on Radix UI packages that would be new dependencies. `design-system-mapping.md` says to use the native element when a shadcn part pushes a page over its budget.

A. (Recommended) Use shadcn parts on Radix only where the internal pages need them (Dialog and AlertDialog for confirmations), each Radix package pinned to an exact version and loaded only on the pages that use it; use native elements (`<select>`, `<table>`, `<details>`) everywhere else. The chart tooltips come with Recharts and need no Radix package. Reason: it follows the agreed design system with the fewest new packages.
B. Native elements only on the internal pages (`<dialog>`, `<select>`), with no Radix packages. Reason: no new dependencies, but dialogs need hand-written focus handling and look different from the family pages.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers: Q1 A, Q2 A, Q3 A, Q4 A, Q5 A. No answer is vague or contradicts another, so there are no follow-up questions.

What will be written (performance, security and technology requirements for internal-ui):

- **Carried review points (Q1 A).** The six fixes are requirements here and are built in Code Generation:
  - R-03: an `end` row or edit sends no `after`; add and replace build `after` from the four provenance fields plus `value` and `unit`;
  - R-05: the draft routes refuse with `LABELS_COMPLETE` once both labels are in and with `NOT_FOUND` when the bill is not in the set, and the page stops saving;
  - R-08: each page draws `InternalShell` from its own guard result, including the "No access", "Can't check your sign-in" and "Not found" pages;
  - R-14: a test keeps each route handler's roles equal to its `x-roles` in `openapi/internal-api.json`, and the page-role test reads that document;
  - R-15: `source` joins the test-bill list filters (CN-IU7);
  - R-16: an optional `list` filter on `GET rules/reference-items`, and a download of a list's current items in the template layout.
- **Speed (Q2 A).** At the 95th percentile, with synthetic data, checked once in Build and Test:
  - page frame within 1 s, data within 2 s;
  - a 2,000-row CSV read and checked in the browser within 3 s;
  - a label form for a 60-page bill draws each keystroke within 100 ms.
  The 300 KB and 500 KB first-load budgets stay as the build check.
- **Content Security Policy (Q3 A).** A strict nonce-based policy on every page under `/internal/`, set in `proxy.ts` with a fresh nonce per response:
  - scripts only from this site with the nonce (`'strict-dynamic'`), and `'unsafe-eval'` only in development;
  - style elements with the nonce, and inline style attributes allowed, because charts set them and they cannot run script;
  - images from this site and `blob:`; fetches and form posts only to this site;
  - no plugins (`object-src 'none'`), no `<base>` changes, no framing.
  The family pages keep today's headers until their own design decides.
- **CSV reading (Q4 A).** A parser written in this unit, following RFC 4180 (quoted cells with commas, quotes and line breaks), with property-based tests; no new dependency.
- **shadcn parts (Q5 A).** Only Dialog and AlertDialog on Radix UI, each package pinned to an exact version and loaded only on the pages that use it; native elements everywhere else. The chart tooltips come with Recharts.
- **Applied directly:** no separate availability target (the tools follow the API they call); current and previous major desktop browsers plus Chrome on Android; formula-safe CSV downloads; nothing sensitive logged in the browser and no browser error reporting.
- **Technology:** Recharts and the Radix packages are added with exact versions, checked by `check:versions`, `npm audit` and the package-signature check like every other package. All are free.

Does this all look correct before I generate the artifacts?

[Answer]: Looks correct
