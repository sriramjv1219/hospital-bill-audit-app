# Security Design — internal-ui (U11)

This design says how the internal tools' pages meet their security and privacy requirements (`construction/internal-ui/nfr-requirements/security-requirements.md`, NFR7.1 to NFR16.1). internal-ui holds no store, no credential and no secret. Sign-in, roles, step-up, the access log and the stores belong to rules-access and test-set-quality, which check every call again. This unit protects the browser side: which page draws for whom, what may run in a page, what the browser keeps, and how input and output are handled. It also designs the small changes this unit builds in other units (change notes CN-IU2, CN-IU3 and CN-IU6 to CN-IU9).

## Sources

- The requirements: `construction/internal-ui/nfr-requirements/security-requirements.md` (NFR7.1 to NFR7.11, NFR8.1 to NFR8.3, NFR9.1, NFR15.1, NFR16.1), `tech-stack-decisions.md` and their review `nfr-requirements/reviews/review-02.md` (R-01, R-10, R-11 open).
- The design: `construction/internal-ui/functional-design/functional-spec.md` (W1 to W23; CN-IU1 to CN-IU7), `rules.md` (BR1 to BR7) and `frontend-components.md`.
- The contracts: `inception/contract-design/contract-summary.md` (C2 REST routes, D-CD8 Origin check, D-CD16 chunks, CN-15 call limit).
- The answers and the R-01 test result: `nfr-design-questions.md` in this folder (Q1 A to Q4 A; the test run on 2026-12-22).
- The built code this design relies on: `next.config.ts` (baseline headers, `cacheComponents`, `partialPrefetching`); `units/rules-access/routes/boundary.ts` (`internalBoundary`, the boundary's own `default-src 'none'` policy); `units/rules-access/model/values.ts` (`splitAfter`, `issuesToProblems`); `contracts/server/schemas/operations.ts` (`LabelEnvelope`); `openapi/internal-api.json` (51 operations with `x-roles`).
- The Next.js 16.4.6 guides read before this design: `content-security-policy.md`, `01-getting-started/08-caching.md`, `route-segment-config/instant.md`.
- Project rules: REST route handlers, not Server Actions; the Origin check on every state-changing call; no user data in a shared cache, a prebuilt page or prefetched output; secrets only in the platform's store; real bills never where the assistant can read them (`team.md`, `project.md`).

## 1. Layers of protection

```mermaid
flowchart LR
  B[Browser tab] -->|page request| P[proxy.ts<br/>nonce + policy]
  P --> L[app/internal/layout.tsx<br/>await connection]
  L --> G[guardPage per page<br/>session + role]
  G --> S[InternalShell + page]
  S -->|fetch same-origin JSON| A[/internal/api/ C2 boundary<br/>Origin, session, role, input/]
  A --> U[rules-access / test-set-quality]
```

Text fallback: the browser asks for a page; `proxy.ts` adds a fresh nonce and the policy; the internal layout makes the page render per request; each page's guard checks the session and the role; the page draws its shell and calls the C2 API on the same site, which checks the Origin, the session, the role and the input again before the owning unit acts.

No layer trusts the one before it. The page guard decides only what is drawn; the API decides what is done.

## 2. The nonce and per-request rendering (NFR7.3, NFR8.1; review R-01, settled by test)

**Design.**
- `proxy.ts` at the project root, with `config.matcher` set to two entries: `["/internal", "/internal/((?!api/).*)"]`. The first matches the Home page at exactly `/internal`, which the second alone does not (checked with Next's compiled `path-to-regexp`, review R-01). The API, the static files under `/_next/` and every family page are not matched. A Jest test runs the matcher through Next's own `path-to-regexp` against every route in `INTERNAL_PAGE_ROLES`, `/internal`, `/internal/`, an unknown `/internal/x`, `/internal/api/x` and a family path, and expects true, true, true, true, false and false.
- **Unknown internal addresses.** A path such as `/internal/xyz` that matches no page is matched by the proxy but served by the framework's root 404 page, which is prebuilt. Its scripts carry no nonce and are blocked, so it shows its plain "404" text with no scripts and no data. This is accepted: there is nothing on it to protect or to make work. No catch-all page is added, because one at `app/internal/[...rest]` would also catch unknown `/internal/api/…` addresses and answer them with HTML. A missing record inside a real page (for example an unknown test-bill ID) calls `notFound()`, which renders `app/internal/not-found.tsx` inside the internal layout, per request and with the nonce.
- For each matched request it makes the nonce from `crypto.getRandomValues(new Uint8Array(16))`, base64-encoded (24 characters, 128 random bits). It builds the policy of NFR7.3, sets `Content-Security-Policy` and `x-nonce` on the forwarded request headers, and sets the same `Content-Security-Policy` on the response.
- `app/internal/layout.tsx` awaits `connection()` from `next/server` before it renders anything, outside any `<Suspense>`, and exports `instant = false`. There is no `loading.tsx` anywhere between the root layout and it. The layout reads no session and makes no access decision (NFR7.1, R-08).
- Next.js reads the nonce from the request's policy header while rendering and puts it on every framework script. Pages render no `<script>` or `<style>` element of their own.

**What the test showed (2026-12-22, Next.js 16.4.6, `next build` + `next start`).**
- Both test pages were built as `ƒ` (dynamic).
- 12 of 12 scripts carried the response's nonce on each load, and the nonce changed between loads.
- The page hydrated; a client-side move to the second page worked with no violation; an inline event handler was blocked.
- The control build without `connection()` made the pages `○` (static), with 0 of 16 scripts carrying a nonce. So the layout call is load-bearing and must never be removed.
- An internal page answered exactly one policy header. The proxy's response header replaced the baseline `frame-ancestors 'none'` header from `next.config.ts`. The family page `/upload` and the API kept the baseline header.

**Effective policy per path.**

| Path | Policy the browser receives |
|---|---|
| `/internal/…` pages | The proxy's policy only (it includes `frame-ancestors 'none'`) |
| `/internal/api/…` | The baseline `frame-ancestors 'none'` and the boundary's `default-src 'none'; frame-ancestors 'none'` (or the sandboxed file policy for pictures and exports), as today |
| Family pages | The baseline `frame-ancestors 'none'`, as today |

**Guard against regressions.** A Playwright check runs on every merge in the existing end-to-end set-up, which already builds the app and serves it with `next start` (`playwright.config.ts`, `npm run build && npm run start`). It signs in a synthetic `ops` account through the local fake identity provider that the rules-access end-to-end tests already use (`tests/fixtures/synthetic/rules-access/fakeProviderServer.ts`), so every guarded page draws in full. For **every** page in `INTERNAL_PAGE_ROLES`, including the Home page at `/internal` and sign-in, it checks that:
- the response has exactly one `Content-Security-Policy` header, equal to the expected policy apart from the nonce, and no `x-nextjs-cache` header (a prebuilt page answers `x-nextjs-cache: HIT`, as the control build showed);
- every `<script>` element in the HTML carries that nonce, which decodes to 16 bytes and differs on a second load;
- no `securitypolicyviolation` event fires while the page loads.
On one pair of linked pages it also checks a client-side move: the second page draws in the same document with no violation. Because this check reads what every page actually answers, it replaces the build-output symbol check of the first draft. A prebuilt internal page fails it on its missing nonce and its cache header.

**On the real host.** "Exactly one header" holds for `next start`. A host may add or merge headers. The post-deploy check of each release therefore accepts the proxy's policy plus at most the baseline `frame-ancestors 'none'` policy, which is still safe because a browser enforces both. Any other policy header fails it. The deployment stages record this check.

If a later Next.js version breaks the per-merge check, the fallback is Q2 A, which the founder has already chosen: the internal pages get their own root layout, whose layout awaits `connection()` before it draws `<html>`. The route-group split of section 12 already puts the family pages in `app/(family)/`, so the fallback only moves the internal folder.

**Testing injected script (correction from the test).** Under `'strict-dynamic'`, a script element created by an already-trusted script is allowed by design, so it proves nothing. The "injected script is blocked" check uses two cases instead:
- a Playwright test reads the policy header of a real internal page, then answers a request through `page.route` with an HTML page that carries that same policy and a parser-inserted `<script>` without the nonce; the script must not run;
- an inline event handler set on an element of a real internal page must be blocked with a `script-src-attr` violation.

No test-only route is added to the app.

## 3. Page guard, shell and role tables (NFR7.1, NFR7.2; R-08, R-14)

- **`guardPage(pagePath)`**, a server-only function in `units/internal-ui/access/guardPage.ts`, runs first in every page's server part except sign-in:
  1. it reads the `hbc_staff` cookie with `cookies()` and calls `getContainer().rulesAccess.resolveStaffSession({ staffCookie })` (CN-IU1, a C13 read), the same container entry the C2 route boundary uses. That is the only rules-access code it reaches;
  2. it answers `NOT_SIGNED_IN` (redirect to sign-in with `returnTo`), `STORE_UNAVAILABLE` (the fail-closed page, no redirect), `ROLE_DENIED` (the "No access" page), or the staff member's display name and roles.
  The role check is a set intersection with the page's row in `INTERNAL_PAGE_ROLES`. A page with no row is refused: deny by default.
- **`InternalShell`** is drawn by each page from its own guard result. The layout draws nothing that depends on the session. The "No access", "Can't check your sign-in" and "Not found" pages draw the shell with no navigation when there is no session.
- **`INTERNAL_PAGE_ROLES`** and **`INTERNAL_PAGE_OPERATIONS`** live in `units/internal-ui/access/`. Both are frozen objects keyed by the page's route pattern. `INTERNAL_PAGE_OPERATIONS` names each operation as `"<METHOD> <path template>"`, exactly as in `openapi/internal-api.json`.
- **`ApiClient`** accepts only those keys, typed as a union generated from `scripts/openapi/internalPaths.ts`. A raw URL cannot be passed.
- **Test (a)** walks `INTERNAL_ROUTES`, `TEST_SET_ROUTES` and the support route. For each handler it reads the roles with `internalBoundaryRoles(handler)` (CN-IU9) and compares them with the operation's `x-roles`.
- **Test (b)** checks each page's role list against the union of the `x-roles` of the operations in its `INTERNAL_PAGE_OPERATIONS` row. Each page's Jest test renders the page with a recording `ApiClient`, and a call outside the row fails it.

## 4. Calls to the API (NFR7.4; D-CD8)

- `ApiClient.call(key, { params, query, body, signal })` builds the path from the key's template, always relative and under `/internal/api/`. It sends JSON with `credentials: 'same-origin'` and never sets `Origin`. The browser sets the Origin, and the API checks it on every state-changing call.
- **Timeouts.** A read is aborted after 15 s and a write after 30 s. An upload chunk is aborted after 60 s, because a 4 MiB chunk on a slow line needs it. An abort is shown as "Try again".
- **Retries (applied directly).**
  - A read that fails on the network, or answers 502 or 504, is retried once after 1 s.
  - A write is never retried by itself. The draft save waits for the next minute, and the uploader resends only the failed chunk.
  - A 503 `STORE_UNAVAILABLE` is not retried; it shows its catalogue text and "Try again".
  - **Two kinds of 401, told apart by the answer's error code.** `NOT_SIGNED_IN` shows the session-ended message of W1. `STEP_UP_REQUIRED` starts step-up (W3): the client keeps the allowed fields (section 5) and navigates to the address in the answer's `Link: <…>; rel="step-up"` header. The boundary adds that header to the 401 (`answerFailure` in `units/rules-access/routes/boundary.ts`; `STEP_UP_REQUIRED` is 401 in `contracts/server/errors/registry.ts`). A 403 is `ROLE_DENIED` or `ORIGIN_REJECTED` and shows its catalogue text. A Jest test of `ApiClient` checks that a 401 with `STEP_UP_REQUIRED` starts step-up and never shows the session-ended text, and the reverse.
  - **429 `RATE_LIMITED`.** The API sends no `Retry-After` header (none exists in the contracts). On 429 the client shows the catalogue text ("Too many requests. Wait a minute and try again."), sends nothing more from that tab for 60 s, then allows "Try again". This applies to reads, writes, the draft timer and polling alike. The uploader pauses for 60 s and then resumes with the chunk that was refused (performance design section 5).
- **Sign-in and step-up** are page navigations to `/internal/api/auth/…`, never calls from script (W2, W3).
- **No other host.** `connect-src 'self'` blocks it in the browser, and a unit test of `ApiClient` refuses an absolute URL.

## 5. Step-up kept fields (NFR7.5; BR2.2)

`stepUpStore` is the only module that touches `sessionStorage`. It writes one key per page, `hbc-stepup:<pagePath>`, holding `{ action, fields, savedAt }`.
- `fields` is filtered through the closed allowlist: the check switch keeps `state` and `reason`, approving a change keeps `selfApprovalReason`, and every other action keeps nothing.
- On return the page reads the key and deletes it at once. A key older than 15 minutes is deleted unused.
- Lint refuses browser storage everywhere in the unit except `stepUpStore` (section 15).

## 6. Nothing restricted in the browser (NFR8.1, NFR8.2, NFR7.9)

- **Storage.** Page data lives in React state inside `useApiData` only. There is no service worker, no Cache API use, no IndexedDB, and no local or session storage except section 5. A synthetic canary test lists every storage area after each workflow.
- **Caches.** Every internal page answers `Cache-Control: no-store`; the test showed the framework's `private, no-cache, no-store` header on the per-request pages. The API sets `no-store` itself. No `use cache` appears in the unit, and a search in the automatic checks enforces it.
- **Prefetch.** Every `Link` to a test-set page sets `prefetch={false}`, through the unit's `InternalLink`, which takes a required `prefetch` choice. A test finds no prefetch request when a test-set page link is shown.
- **URLs.** Only IDs (test-bill IDs, list keys, change IDs) go in a path or query; labels, codes and consent fields never do. Forms use `POST` bodies through `ApiClient`, never `GET` query strings.
- **Console and error reports.** The unit has no logging calls in browser code. The ESLint rule `no-console` is set to error in `units/internal-ui/` and `app/internal/` (section 15). There is no error-reporting client. An error shown to staff carries the catalogue text and the request's correlation code only.

## 7. Input handling (NFR7.6; R-03, R-10; Q3 A)

**The CSV importer** (`units/internal-ui/csv/`) has four parts:
- **`readCsv`**: an RFC 4180 reader written as a finite-state machine over characters, with no regular expression over the whole file and no backtracking. A file over 4 MiB is refused from `File.size` before reading. Rows are counted by the reader's own state machine, so a quoted cell with line breaks counts as one row, and reading stops with a refusal as soon as row 2,001 begins.
- **`templateFor(list)`**: builds the header from the browser-safe value schemas of CN-IU6.
- **`rowToEdit`**: applies the per-operation empty-cell rules and the conversions, and builds `after` in the reference-item shape (provenance at the top level, value fields under `value`, `unit` beside them). The analysis-setting list types its single `value` column from the declaration of the row's `itemKey`: whole number, decimal, text, `paise` (a rupee amount read into whole paise) or the `dayConvention` word.
- **`problemsToCells`**: maps a 422 problem's `field` to a column as follows:
  - an `entry.` prefix is removed first;
  - `value.<name>…` maps to `<name>`;
  - a bare `value` maps to `value` in the analysis-setting list, and to the line only elsewhere;
  - `targetKey` maps to `itemKey`;
  - `unit`, `beforeRevision`, `endOn`, `operation` and the provenance names map to the column of the same name;
  - `after`, or any other field, names the line only.

The check runs on the page's main thread in slices (Q3 A). A slice ends after 250 rows or after 40 ms of work, whichever comes first, so a few very long rows cannot make one long task. Between slices the browser gets a turn through `scheduler.yield()`, or `setTimeout(0)` where that is missing. A progress line reads "Checked <n> of <total> rows". A new file or leaving the page cancels the check. `worker-src 'none'` stays. A browser slows timers in a hidden tab, so a check left running in a hidden tab takes longer; it still finishes, and the speed target is measured in a visible tab.

**Before sending.** The checked rows become one change-set body. Its UTF-8 byte length is measured before it is sent. Over 4,194,304 bytes (`MAX_CHANGE_SET_BYTES` of the route boundary) it is refused in the browser with the catalogue text "This file makes a change too large to send at once. Split it into two files.", instead of a generic refusal from the API. **After a refusal.** The API lists at most 100 failing edits (`MAX_PROBLEMS`). The page shows those, mapped to lines and columns, and adds W6's line "Only the first 100 problems are shown. Fix these and import again." when there are 100.

**The one-item forms** use the same schemas.
- A catalogue entry or the labelling settings send a flat `after`: provenance and value fields side by side.
- The form maps a flat problem field (for example `standardName` or `synonyms.3`) to the input of its first segment.
- The `end` form shows only the end date.
- Labelling settings offer `replace` only.

**Everything else.** Every typed field is checked in the browser with the same zod schema the API uses, only to save a round trip. Text is trimmed and length-checked; nothing is turned into HTML.

## 8. Output handling (NFR7.7, NFR7.8; R-07, R-11)

- **React escaping.** All text is rendered through React's escaping. `dangerouslySetInnerHTML` is refused by lint in `units/internal-ui/`, `app/internal/` and `components/ui/`, with no exception.
- **The chart part.** The copy of shadcn's chart part in `components/ui/chart.tsx` sets its colour variables as CSS custom properties in the container's `style` attribute, for example `style={{ "--color-passed": "var(--chart-1)" }}`. The design system has one light theme, so one set of variables is enough. No `<style>` element is rendered, so the part needs no nonce. The policy-violation check runs on the dashboard and the run page in particular.
- **The two Radix dialogs.** A modal Radix dialog may lock page scrolling by adding a `<style>` element at run time. Its scroll-lock helper takes the nonce from the `get-nonce` package. This is the reviewer's knowledge of the package and is checked when the packages are installed in Code Generation. If the installed version does add a style element:
  - the internal layout reads `x-nonce` from the request headers with `headers()` (the layout is already per request) and passes it to a small client component, `NonceProvider`;
  - `NonceProvider` calls `setNonce(nonce)` from `get-nonce` once, before any dialog can open, and `get-nonce` is then pinned as a direct dependency;
  - the nonce is not secret and is already in the page's script tags, so passing it to client code exposes nothing new.
  The policy-violation check opens every dialog the unit uses (confirmations, approval, withdrawal, discard draft) and fails on any violation. If the nonce cannot be passed this way, those parts use the native `<dialog>` element with `showModal()` instead, as the `project.md` rule allows, and the change is shown to the founder.
- **Support material.** The Markdown renderer turns headings, paragraphs and lists into React elements and drops everything else, raw HTML included.
- **Change sources.** A change's source is a link only for an `https:` URL that `new URL()` parses. Anything else is plain text.
- **Downloads.** A CSV download prefixes `'` to any cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return. Files are built in memory as a `Blob`, offered through a temporary object URL on a download link with a generated name, and the URL is revoked straight after the click. (`img-src 'self' blob:` is there for page-picture previews before upload.) Export parts are served by the API as attachments with `no-store`.

## 9. Label drafts (NFR8.3; R-05; Q4 A)

`useLabelDraft(testBillId)` saves on a timer. In every 60 s window it holds at most one save, and only when the form has changed since the last one. Each save carries the last revision it read: `0` when no draft existed, which means create-only.
- It stops saving for good on `DRAFT_STALE`, `LABELS_COMPLETE` or `NOT_FOUND`, and shows the matching text. On `LABELS_COMPLETE` and `NOT_FOUND` it also forgets the form contents.
- The leaving save uses `fetch(…, { keepalive: true })` only under 60 KiB, measured as the UTF-8 byte length of the body.

On the server side (CN-IU3, built in test-set-quality, with its error codes in contracts):
- the draft route sets `maxBodyBytes` to 4,194,304 bytes (the boundary's change-set limit) instead of the 64 KiB default. The handler measures the draft's JSON and refuses one over 2 MiB with `DRAFT_TOO_LARGE`; a body over 4 MiB stays a `VALIDATION_FAILED` from the boundary;
- `DRAFT_STALE` (409) and `DRAFT_TOO_LARGE` (413) are added to `contracts/server/errors/registry.ts` and the text catalogue, and `openapi/internal-api.json` is regenerated with the new route and codes;
- the draft table has a unique key on (bill, labeller);
- `PUT` with revision `0` inserts and turns a unique-key conflict into `DRAFT_STALE`;
- `PUT` with revision `n` updates only where the revision is `n`;
- the record keeps `loggedForSession` for the once-per-session access-log entry;
- the freeze, a withdrawal or the bill leaving the set deletes the draft in the same transaction as that change.

The labelling read (CN-IU2) answers the viewer's own label as a `LabelEnvelope`, converted by test-set-quality, so no `lineId` reaches the browser.

## 10. Dependencies and build checks (NFR7.10, NFR21.1)

- **New packages.** Only `recharts`, `@radix-ui/react-dialog` and `@radix-ui/react-alert-dialog`. Each is pinned to an exact version and checked by `check:versions`, `npm audit` (high or critical blocks) and the package-signature check.
- **Where they load.** The chart part is imported with `next/dynamic` on the dashboard and run pages only, and the two Radix packages are imported only by `Dialog` and `AlertDialog`.
- **Server-only code.** It stays out of client bundles through `server-only` imports and `check:client-import`. The browser-safe schemas of CN-IU6 have no server import.
- **Telemetry.** `NEXT_TELEMETRY_DISABLED=1` is set in every build and on every host, and `experimental.agentFeedback` stays absent from `next.config.ts`.

## 11. Rule changes, promotion and real bills (NFR15.1, NFR16.1, NFR9.1)

These are page behaviours that mirror the server's decisions.
- The approval page disables Approve while who, what, why or source is missing, and requires a self-approval reason.
- "Make live" only calls test-set-quality's promotion, and `live` is never a switch value the check page sends.
- The pages that add real bills show `REAL_BILLS_NOT_ALLOWED` as its catalogue text.

The server checks every one of these again. The page never decides on its own.

## 12. Work this unit builds in other units

| Note | Unit | Design |
|---|---|---|
| CN-IU2 (extended) | test-set-quality | The labelling read answers `ownLabel` as a `LabelEnvelope`; a pure `toLabelEnvelope(stored)` maps each `lineId` to `{ page, line }` (page number and index plus one), with a round-trip test |
| CN-IU3 (extended) | test-set-quality; contracts | Section 9: refusals, create-only first save, `loggedForSession`, deletion in the same transaction, the route's `maxBodyBytes`; in contracts the `DRAFT_STALE` and `DRAFT_TOO_LARGE` registry entries and catalogue text; the OpenAPI document regenerated |
| CN-IU6 (corrected) | contracts, rules-access | Section 16 |
| CN-IU7 (extended) | test-set-quality | `source` filter on the test-bill list |
| CN-IU8 | rules-access | `list` filter applied in `listLatest`, `VALIDATION_FAILED` on an unknown list, its own query schema extending `libraryList` |
| CN-IU9 | rules-access | `internalBoundary()` defines a frozen, non-enumerable `INTERNAL_BOUNDARY_ROLES` property; `internalBoundaryRoles(handler)` reads it |
| App shell (review R-08) | the app's root layout | Section 17: the family header and width wrapper move to a family layout |
| ESLint config | `eslint.config.mjs` | Section 15: the unit's lint rules and import boundary |

Each is built in the same Bolt as the page that needs it, keeps the unit dependency map unchanged, and carries its own tests in the owning unit's test folder.

## 13. Threat coverage

| Threat | Design |
|---|---|
| Spoofing a staff member | rules-access sign-in with a second factor; `guardPage` on every page (section 3) |
| Tampering in transit | HSTS; same-origin JSON; the API's Origin check (section 4) |
| Repudiation | The access log and change records of the owning units; self-approval reasons (section 11) |
| Disclosure through browser storage, caches, prefetch, console or URLs | Section 6; drafts on the server only (section 9) |
| Disclosure through injected script | The nonce policy, tested on every merge (section 2); React escaping and no raw HTML (section 8) |
| Denial of service by a huge CSV | Size and row limits before reading; a linear reader; sliced checking (section 7) |
| Elevation of privilege | The two role tables and their tests, CN-IU9 (section 3); the API checks the role again |
| Formula injection | Cell prefixing (section 8) |
| Another labeller's draft or the stored line IDs | Drafts readable by their author only; envelope-shaped own label (section 9) |

## 14. Third-party security test scope (NFR7.11)

The test before launch covers these internal-page items, each with the section that designs it:
- the page guard and its fail-closed page (section 3);
- the nonce policy, including a client-side move between pages (section 2);
- the step-up kept fields (section 5);
- the CSV import and the list download (sections 7 and 8);
- the label-draft states, including two tabs and a freeze by the other labeller (section 9);
- the support-material rendering (section 8).

The tester gets synthetic staff accounts and synthetic bills only.

## 15. Lint rules and the import boundary (review R-09)

`eslint.config.mjs` gains blocks for `units/internal-ui/**`, `app/internal/**` (pages only; `app/internal/api/**` keeps its present rules) and `components/ui/**`. They use rules that no existing block sets for these files, so nothing already in force is replaced. The global `no-restricted-syntax` block (setCheckLive, groupedRatings, record-store clients) keeps applying to these files unchanged.

| Rule | Where | What it refuses |
|---|---|---|
| `react/no-danger` (from `eslint-plugin-react`, already installed through `eslint-config-next`) | all three areas | Any `dangerouslySetInnerHTML` |
| `no-restricted-globals` for `localStorage`, `sessionStorage`, `indexedDB`, `caches`; `no-restricted-properties` for the same names on `window` and `globalThis` | `units/internal-ui/**`, `app/internal/**` | Browser storage. A later block for `units/internal-ui/stepup/stepUpStore.ts` alone sets both rules again without `sessionStorage` |
| `no-console` | `units/internal-ui/**`, `app/internal/**` | Any console call |
| `no-restricted-imports` | `units/internal-ui/**`, `app/internal/**` | The unit's import boundary (below), plus the project-wide `pino` and crypto-random restrictions copied in, because this block replaces the global `no-restricted-imports` block for these files, as the other units' blocks already do |

**The import boundary.** Code in the unit may import:
- the browser-safe contracts module of section 16 and `@/contracts/types/**`;
- the unit's own files, `@/components/ui/**` and `@/text/catalogue`;
- the shared ₹ and IST formatters named in the functional design;
- `next`, `react`, `zod` and the three pinned packages.
Only the server files under `units/internal-ui/access/` may import `@/contracts/standins/container`, for `resolveStaffSession`. Nothing in the unit may import `pg`, any store, any other unit's internals, `@/app/**` or `@/contracts/server/**`, apart from that container entry and its server-only types. A Jest test of the config lints a fixture file for each refused import and each refused global, and expects an error.

## 16. CN-IU6: the browser-safe value schemas (review R-03)

Today every file the value schemas depend on starts with `import "server-only"`: `units/rules-access/model/values.ts`, `library.ts` and `common.ts`, and `contracts/server/vocabulary/vocabulary.ts`, `declarations/checkDeclarations.ts`, `schemas/primitives.ts` and `ids/kinds.ts`. So CN-IU6 moves that dependency closure, not only the schemas. The new home is `contracts/shared/library/`, with no `server-only` import. Each old file keeps its exports by re-exporting from the new one, so every existing import and test keeps working with no change in behaviour.

| New file | What moves into it | Old file, which now re-exports |
|---|---|---|
| `contracts/shared/library/vocabulary.ts` | `REFERENCE_LISTS`, `Category`, `CATALOGUE_KINDS`, `DEVICE_KINDS`, `FEE_TYPES`, `GrievanceStepKey` (zod enums only) | `contracts/server/vocabulary/vocabulary.ts` |
| `contracts/shared/library/ids.ts` | `idPattern`, `NAMED_PART_MAX` and the `staff` kind's definition, and a `StaffId` schema built from them | `contracts/server/ids/kinds.ts`, `schemas/primitives.ts` |
| `contracts/shared/library/dates.ts` | `calendarDate` | `contracts/server/schemas/primitives.ts` |
| `contracts/shared/library/analysisSettings.ts` | `ANALYSIS_SETTING_DECLARATIONS` (key, type, minimum, maximum) | `contracts/server/declarations/checkDeclarations.ts` |
| `contracts/shared/library/values.ts` | `REFERENCE_VALUES`, `referenceValueSchema`, `analysisSettingSchema`, `LISTS_WITH_UNIT`, `ReferenceKey`, `CatalogueEntryKey`, `ReferenceItemValue`, `CatalogueValue`, `LabellingValue`, `PROVENANCE_FIELDS`, `Provenance`, `splitReferenceKey` | `units/rules-access/model/values.ts`, `library.ts`, `common.ts` |

What stays server-only:
- `CHECK_DECLARATIONS` and `CheckValue`, because checks are not edited through these forms;
- `splitAfter`, `checkValue`, `issuesToProblems` and `validateEdit`;
- the money policy and the other ID kinds;
- `CatalogueEntryAsRead`, `toPublishedEntry` and the published-entry checks.
The published-entry problems (`entry.` fields) are worked out only by the server. The browser never computes them; it only maps them to inputs (section 7).

`check:client-import` and the section 15 import boundary keep `contracts/shared/` free of server imports. A test imports every new file in a jsdom environment with no `server-only` stub.

## 17. The app shell for internal pages (review R-08)

The root layout `app/layout.tsx` today draws the family skeleton header and wraps all pages in `<main class="mx-auto max-w-2xl …">`. Left as it is, every internal page would show the family header and be held to a 672 px column. So:
- the root layout keeps only `<html>`, `<body>`, the global stylesheet and the metadata;
- the header and the `<main>` wrapper move into a new family layout, `app/(family)/layout.tsx`;
- the family pages (`app/page.tsx`, `app/upload/`, `app/progress/`, `app/report/` and the private `app/_skeleton/` folder) move into `app/(family)/`;
- a route group adds no path segment, so no web address changes, and no family page's code changes. `app/api/` and `app/internal/` stay where they are;
- the internal layout of section 2 stays nested under the root layout, as in the test;
- `InternalShell` draws the internal header, navigation and a wide content area (desktop first).
The family end-to-end tests run unchanged to confirm that no family page moved its address or its look.

This is the same split the Q2 A fallback needs, so if the fallback is ever used, only the internal folder moves.

## Additions beyond the confirmed answers (listed for the founder at the approval step)

- Call timeouts of 15 s for reads, 30 s for writes and 60 s for an upload chunk (section 4).
- The "injected script" test uses a parser-inserted script under the same policy (through Playwright's `page.route`) and an inline handler, not a script created by page script (section 2, from the test result).
- The lint rules and the import boundary of section 15.
- `InternalLink` with a required `prefetch` choice (section 6).
- The proxy's second matcher entry for `/internal`, and plain 404 text with no scripts for unknown internal addresses (section 2, review R-01).
- The per-merge policy check on every internal page with a synthetic signed-in session, replacing the build-output symbol check; and the post-deploy header rule (section 2, reviews R-01, R-04, R-10).
- The 401 `STEP_UP_REQUIRED` and 429 rules of section 4 (reviews R-02, R-05).
- The CSV time-sliced check, the body-size check before sending and the 100-problem display (section 7, review R-07).
- The nonce for the Radix dialogs' scroll lock, with the native `<dialog>` as fallback (section 8, review R-10).
- CN-IU3's contracts work and the draft route's body limit (section 9, review R-11).
- CN-IU6's full list of moved files (section 16, review R-03).
- Moving the family pages into the `app/(family)/` route group, with no address change (section 17, review R-08).

## Changes to the wording of frozen requirements (listed for the founder at the approval step)

- NFR7.3 named the proxy's paths as `/internal/:path*` except `/internal/api/`. The design writes that as two matcher entries, `/internal` and `/internal/((?!api/).*)`, which match the same pages, the Home page included (section 2).
- NFR7.3's header test said "at most the baseline `frame-ancestors 'none'` policy" beside the proxy's. The test showed exactly one header, so the per-merge check expects exactly one, and the post-deploy check on the host accepts the proxy's policy plus at most the baseline one (section 2).
- NFR8.1's "the build output marks every internal page `ƒ`" is checked instead by the per-merge check reading every page's answer (nonce on every script, no `x-nextjs-cache` header), because the build output's symbols are console text, not a stable file (section 2).
- NFR11.1's "the build check reads the build report" is measured in the browser instead, because Next.js 16 no longer reports first-load sizes (performance design section 6).
- NFR7.3's "test page with an injected inline script" becomes the two cases of section 2.
- NFR7.6 (3) and (4) are completed by review R-10: flat fields, the `entry.` prefix, a bare `value`, and the `paise` type (section 7).

## Assumptions & Open Questions

- The test ran on Next.js 16.4.6. The per-merge check of section 2 is what keeps the mechanism true on any later version; a failure there sends the work to the Q2 A fallback before release. [assumption]
- The Functional Design items OQ-IU1, OQ-IU2, OI-IU1 and its open review findings stay for the Functional Design approval step and are not reopened here.
