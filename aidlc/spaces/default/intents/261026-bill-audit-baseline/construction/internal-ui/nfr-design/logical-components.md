# Logical Components — internal-ui (U11)

This file lists the internal tools' logical parts, where each NFR pattern applies, the failure domains and what each part may touch. It bridges the security and performance designs with Infrastructure Design. internal-ui runs inside the one Next.js app as pages under `/internal/`; it has no store, no worker and no process of its own.

## Sources

- `security-design.md` and `performance-design.md` in this folder.
- `construction/internal-ui/functional-design/frontend-components.md` (components and hooks) and `functional-spec.md` (W1 to W23, CN-IU1 to CN-IU7).
- `construction/internal-ui/nfr-requirements/security-requirements.md` (CN-IU8, CN-IU9) and `tech-stack-decisions.md`.
- `inception/contract-design/contract-summary.md` (the C2 API and its owners).

## 1. Component inventory

| Component | Where | Runs in | NFR patterns applied | Touches |
|---|---|---|---|---|
| `proxy.ts` | project root | Server, before each internal page | Matcher `/internal` and `/internal/((?!api/).*)`; fresh 16-byte nonce; strict policy on request and response (NFR7.3) | Request and response headers only |
| Root layout and family layout | `app/layout.tsx`, `app/(family)/layout.tsx` | Server | Root keeps only `<html>` and `<body>`; the family header and width wrapper move to the family route group (security design section 17) | Family pages only |
| Internal layout | `app/internal/layout.tsx`, `app/internal/not-found.tsx` | Server | `await connection()`, `instant = false`: per-request rendering, no prebuilt part (NFR7.3, NFR8.1); in-page "Not found" drawn under it | Reads `x-nonce` for `NonceProvider` only |
| `NonceProvider` (only if the Radix scroll lock adds a style element) | `units/internal-ui/shell/` | Browser | Calls `setNonce` from `get-nonce` once (security design section 8) | Nothing else |
| `guardPage` | `units/internal-ui/access/guardPage.ts` | Server, first in each page | Deny by default; fail closed on `STORE_UNAVAILABLE` (NFR7.1) | `resolveStaffSession` (CN-IU1) |
| `INTERNAL_PAGE_ROLES`, `INTERNAL_PAGE_OPERATIONS` | `units/internal-ui/access/` | Both | One chain of role lists, tested against `x-roles` (NFR7.2) | Data only |
| `InternalShell`, `InternalLink` | `units/internal-ui/shell/` | Both | Shell from the page's own guard result (R-08); required prefetch choice (NFR8.1) | Nothing else |
| `ApiClient` | `units/internal-ui/api/` | Browser | Same-origin keys only, timeouts, read-only retries (NFR7.4) | `/internal/api/` |
| `useApiData` | `units/internal-ui/api/` | Browser | Page-memory data, 200-row pages, no persisted cache (NFR1.2, NFR8.1) | `ApiClient` |
| `stepUpStore` | `units/internal-ui/stepup/` | Browser | Closed allowlist, 15-minute expiry (NFR7.5) | `sessionStorage`, its keys only |
| CSV importer (`readCsv`, `templateFor`, `rowToEdit`, `problemsToCells`) | `units/internal-ui/csv/` | Browser | Limits before reading; linear reader; 250-row slices (NFR1.3, NFR7.6) | Browser-safe value schemas (CN-IU6) |
| One-item edit forms | `units/internal-ui/library/` | Browser | Same schemas; flat or nested `after` by item kind (NFR7.6) | `ApiClient` |
| CSV download | `units/internal-ui/csv/` | Browser | Formula-safe cells; temporary object URL (NFR7.8) | Page memory |
| Label form and `useLabelDraft` | `units/internal-ui/labelling/` | Browser | One bill page at a time, memoised rows (NFR1.4); minute saves, create-only first save, stop on refusal (NFR1.5, NFR8.3) | `ApiClient` |
| `ChunkedUploader` | `units/internal-ui/uploads/` | Browser | One 4 MiB chunk at a time; resend only the failed chunk; 110-call margin (NFR1.7) | `ApiClient` |
| Export poller | `units/internal-ui/quality/` | Browser | Every 10 s only while building and visible (NFR1.6) | `ApiClient` |
| Chart wrapper and copied chart part | `units/internal-ui/quality/`, `components/ui/chart.tsx` | Browser | Dynamic import on two pages; text table first; no `<style>` element (NFR11.1, NFR7.7, NFR12.1) | Recharts |
| Markdown renderer | `units/internal-ui/support/` | Server | Headings, paragraphs and lists only; raw HTML dropped (NFR7.7) | The support file |
| shadcn/ui parts | `components/ui/` | Browser | Copied parts, local class helper, Radix only in the dialogs (NFR7.10, NFR11.3) | Radix dialog packages |
| Page-budget check | `tests/e2e/internal-ui/pageBudget.spec.ts` | Automatic checks | Compressed first-load JavaScript measured in the browser, 300 KB and 500 KB limits; `recharts-wrapper` only on the chart pages (NFR11.1) | The served pages |
| Per-merge policy check | `tests/e2e/internal-ui/policy.spec.ts` | Automatic checks | Every internal page: one policy header, nonce on every script, no `x-nextjs-cache`, no violation; dialogs opened (NFR7.3) | The served pages; synthetic sign-in through the fake provider |
| Lint rules and import boundary | `eslint.config.mjs` | Automatic checks | `react/no-danger`, storage globals, `no-console`, `no-restricted-imports` boundary (security design section 15) | The unit's source |
| Test harness | `tests/unit/internal-ui/`, `tests/e2e/internal-ui/` | Automatic checks | Recording `ApiClient`; storage-canary, role, matcher and accessibility checks (NFR20.1) | Synthetic data only |

## 2. Work built in other units

| Note | Owning unit | Component changed |
|---|---|---|
| CN-IU2, CN-IU3, CN-IU7 | test-set-quality | Labelling read in envelope shape; label-draft operations and routes; test-bill list filters |
| CN-IU4, CN-IU5, CN-IU8 | rules-access | One-change read; catalogue and labelling reads; the `list` filter on reference items |
| CN-IU6 | contracts and rules-access | The browser-safe `contracts/shared/library/` module and the re-exports in the old files (security design section 16) |
| CN-IU3 (contracts part) | contracts | `DRAFT_STALE` and `DRAFT_TOO_LARGE` in the error registry and the text catalogue; OpenAPI regenerated |
| App shell | the app | Family pages moved into `app/(family)/` with no address change (security design section 17) |
| CN-IU9 | rules-access | The read-only role list on handlers built by `internalBoundary()` |
| CN-IU1 | rules-access | `resolveStaffSession` for the page guard |

None adds a unit dependency. internal-ui depends on contracts and calls rules-access and test-set-quality only through the C2 API, plus the one server-side session read of CN-IU1.

## 3. Failure domains and blast radius

| Failure | What the staff member sees | Blast radius |
|---|---|---|
| Session store unavailable | "Can't check your sign-in" on every page, with no data (fail closed) | Internal pages only; family pages are not affected |
| C2 API read fails | "Try again" on that panel, form kept as typed | One panel |
| C2 API write fails | The refusal's catalogue text, form kept; never retried by itself | One action |
| Draft save fails | "Draft not saved" with "Try again"; the next minute retries | One label page; at most one minute of typing |
| Upload chunk fails | That chunk is resent up to three times, then "Try again" | One page file |
| A later Next.js version breaks per-request nonces | The per-merge policy check fails before release | Caught in the automatic checks; fallback is Q2 A |

The internal pages share the app process with the family pages. They hold no long-lived state and run no background work, so a failure in an internal page cannot affect a family session. Rate limits and the access log are enforced by the API, not by these pages.

## 4. Shared resources

- **The Next.js app process**, which is shared with the family pages. Capacity and health belong to Infrastructure Design and Observability Setup (traceability NFR18).
- **The C2 API**, with its 120-calls-a-minute limit per staff session.
- **The text catalogue and the ₹ and IST formatters** in contracts.

## Assumptions & Open Questions

- Infrastructure Design needs nothing new for this unit beyond the app itself: the proxy and the pages deploy with the app, and no secret is used in the browser. [assumption]
