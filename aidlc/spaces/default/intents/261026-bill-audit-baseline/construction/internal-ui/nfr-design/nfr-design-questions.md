# NFR Design Questions — internal-ui (U11)

NFR Design turns the internal tools' requirements (`construction/internal-ui/nfr-requirements/`) into patterns and logical components. internal-ui is a ui unit, so this stage writes a performance design, a security design and a logical-components file; scalability, reliability and observability designs belong to the service units behind the internal tools API (C2). The requirements, the functional design and the tech-stack decisions already settle most of it. This file asks only what is still a real choice. It first lists the open points carried from the NFR Requirements check (`nfr-requirements/reviews/review-02.md`) and asks how to handle them, as the project rule requires.

## Already settled (not asked again)

- Pages render per request with no prebuilt part, no `use cache`, `Cache-Control: no-store`, and prefetch off on links to test-set pages (security NFR7.3, NFR8.1).
- A new `proxy.ts` sets a fresh 16-byte nonce and the strict Content Security Policy on internal pages only; the API and the family pages keep their policies (NFR7.3).
- Data is loaded in the browser with the unit's own `useApiData` and `ApiClient` over same-origin REST calls to `/internal/api/`, held in page memory only (NFR7.4, NFR8.1; tech stack "Data loading"). No Server Actions (`project.md`).
- The page guard, the role tables `INTERNAL_PAGE_ROLES` and `INTERNAL_PAGE_OPERATIONS`, change note CN-IU9 and the two role tests (NFR7.1, NFR7.2).
- The CSV parser is written in the unit, RFC 4180, single pass, with the 4 MiB and 2,000-row limits (NFR7.6; Q4 A of NFR Requirements).
- The new packages are only Recharts and the two Radix dialog packages, pinned exactly, with shadcn/ui parts copied into `components/ui/` (Q5 A of NFR Requirements).
- Speed targets are measured once in Build and Test with synthetic data (Q2 A of NFR Requirements).
- The page budget is 300 KB, and 500 KB on the dashboard and run pages (NFR11.1; Q8a B of Functional Design).
- Free tools only. Nothing in this design needs a paid service. The AWS knowledge in this stage's context is used only for its general pillars, because hosting is not decided.

## Applied directly (one sensible answer each)

- **API call retries.** A read (`GET`) that fails on the network, or answers 502 or 504, is retried once after 1 s, then shows "Try again". A write is never retried by itself. The draft save already retries on the next minute (W9), and an upload resends only the failed chunk (NFR1.7). A 503 `STORE_UNAVAILABLE` is not retried by itself; the page shows its catalogue text and "Try again".
- **The page budget check.** A script reads the build output after `next build`. It adds up each internal page's first-load JavaScript and fails over 300 KB, or over 500 KB on the two chart pages (NFR11.1). It runs in the automatic checks.
- **One theme for charts (review R-11).** The design system has one light theme and no dark theme, so the chart part keeps one set of colour variables in its container's `style` attribute. The test for policy violations runs on the dashboard and the run page in particular.
- **Problems back to fields (review R-10).** The mapping of NFR7.6 (3) is completed:
  - a flat catalogue or labelling-settings problem field (for example `standardName` or `synonyms.3`) maps to the form input of its first segment;
  - an `entry.` prefix is removed first;
  - a bare `value` maps to the CSV column `value` (the analysis-setting list) or, for other lists, names the line only.
  - The analysis-setting conversion also covers the `paise` type: it reads a rupee amount and turns it into whole paise, as W6 does for money columns.

## Open points from the NFR Requirements check

The requirement files are frozen until their approval step, so these points are settled in this design or carried on. Q1 asks how to handle them.

- **R-01 (Major), how internal pages get the nonce.** NFR7.3 says the internal layout awaits `connection()` outside any `<Suspense>` and exports `instant = false`, so the whole page is rendered per request with the nonce. The reviewer found that the Next.js 16.4.6 docs suggest a prebuilt part may still be sent first (`loading.md`; `instant.md`: such a route "still uses prerendering and streaming"). The static root layout `app/layout.tsx` sits above the internal layout. If a prebuilt part is sent, its framework scripts carry no nonce and the browser blocks them. A short test settles it:
  1. one throwaway internal page, the internal layout and `proxy.ts` are written in the working tree;
  2. `next build` and `next start` run on this machine with synthetic settings only;
  3. the served page is checked: the build marks it dynamic, every `<script>` carries the response's nonce, the nonce changes between loads, and no policy violation is reported;
  4. the throwaway files are deleted afterwards and nothing is committed.
  If the test fails, Q2 picks the replacement.
- **R-10 and R-11 (Minor)** are applied as listed above.

The items carried from the Functional Design check (R-03, R-05, R-08, R-14, R-15 and R-16, the open questions OQ-IU1 and OQ-IU2, and the open item OI-IU1) stay for the Functional Design approval step, as `security-requirements.md` records. They are not reopened here.

## Q1. How to handle the open points from the NFR Requirements check

A. (Recommended) Run the short test for R-01 now, before the design is written, and apply R-10 and R-11 as listed above. If the test fails, use the replacement chosen in Q2. Reason: the test takes a few minutes, touches nothing that stays, and turns the one open Major into a fact before Code Generation builds on it.
B. Skip the test and design the Q2 replacement straight away. Reason: no test now, but the Q2 replacement costs more than the current mechanism, and the test may show it is not needed.
C. Carry R-01 to the approval step and design on NFR7.3 as written. Reason: no change now, but if the mechanism fails, every internal page breaks in Code Generation.
X. Other (please specify)

[Answer]: A

## Q2. If the R-01 test fails, how should internal pages get the nonce?

A. (Recommended) Give the internal pages their own root layout. The family pages move into a route group, `app/(family)/`, and the internal pages into `app/(internal)/internal/`, so no web address changes. The internal root layout awaits `connection()` before it draws `<html>`, so nothing above it can be prebuilt. Reason: it keeps the strict nonce policy of Q3 A; it moves family page files but changes none of them; moving between a family page and an internal page becomes a full page load, which staff do rarely.
B. Use the experimental Subresource Integrity policy in the Next.js guide (`experimental.sri`), which allows script files by their hash instead of a nonce. Reason: no file moves, but it is marked experimental in this Next.js version, and inline framework scripts still need checking.
C. Allow inline scripts on internal pages only (`script-src 'self' 'unsafe-inline'`, no nonce). Reason: simplest, but it drops most of the protection against injected script that Q3 A chose.
X. Other (please specify)

[Answer]: A

## Q3. How should the CSV check keep the page responsive (NFR1.3: no task over 200 ms)?

A. (Recommended) Check on the page's main thread in slices of about 250 rows, giving the browser a turn between slices (`scheduler.yield()` where the browser has it, otherwise a zero-delay timer), with a progress line. Reason: no policy change (`worker-src 'none'` stays), one code path that Jest can test directly, and 2,000 rows fit within the 3 s target.
B. Check in a Web Worker. Reason: the page never waits on the check, but it needs `worker-src 'self'`, a separate worker bundle, and message passing that is harder to test.
X. Other (please specify)

[Answer]: A

## Q4. How should the label form stay fast for a 60-page bill with 1,500 lines (NFR1.4: each keystroke drawn within 100 ms)?

A. (Recommended) Show the page lines one bill page at a time, beside that page's picture, with page tabs. Each line row redraws only when its own values change. The labelled bill and the issues parts stay as one form each. Reason: it matches how a person labels (one page picture at a time), keeps about 25 lines on screen, and needs no extra code for long lists.
B. Show all lines in one long list, drawing only the rows in view (own windowing code). Reason: one scrolling list, but windowing code is harder to make accessible and to test.
C. Show all 1,500 lines at once, with each row redrawing only when its own values change. Reason: simplest, but the 100 ms target is at risk on a slower machine.
X. Other (please specify)

[Answer]: A

## Result of the R-01 test (run 2026-12-22, Q1 A)

Run on the builder's machine with Next.js 16.4.6 and Node v24.19.0, `next build` then `next start`, synthetic settings only (`APP_BUILD_PROFILE=skeleton`, `NEXT_TELEMETRY_DISABLED=1`). Throwaway files: `proxy.ts`, `app/internal/layout.tsx` (awaits `connection()`, `instant = false`), two pages under `/internal/spike-nonce` with a client component and a link between them. All were deleted afterwards; nothing was committed.

| Check | Result |
|---|---|
| Build output for the two pages | `ƒ` (dynamic) for both |
| Every `<script>` in the served page carries the response's nonce | Yes: 12 of 12 on each load |
| The nonce changes between loads | Yes (two loads, two nonces, each 16 bytes) |
| The page's scripts run (the client component hydrates) | Yes |
| Client-side move to the second page | Works in the same document; the second page hydrates; no violation |
| Policy violations on load and on the move | None |
| An inline event handler added to the page | Blocked (`script-src-attr`), with a console error |
| A script element created by page script | Runs, as `'strict-dynamic'` allows by design for scripts made by trusted scripts |
| `Content-Security-Policy` headers on an internal page | One: the proxy's header replaces the baseline `frame-ancestors 'none'` one, and it carries `frame-ancestors 'none'` itself |
| A family page (`/upload`) and an `/internal/api/` answer | Unchanged: the baseline header only |
| Control: the same pages with a layout that does not await `connection()` | Built as `○` (static); 0 of 16 scripts carry a nonce, so the browser would block them |

So the mechanism of NFR7.3 works in this Next.js version, and the layout's `connection()` call is what makes it work. The Q2 replacement is not needed and is kept only as the fallback if a later Next.js version changes this. Two points from the test go into the design. First, the NFR7.3 test with "an injected inline script" must use a script that arrives in the page's HTML (parser-inserted), or an inline event handler. A script created by page script is allowed under `'strict-dynamic'`, so testing with one proves nothing. Second, the header test expects exactly one policy on internal pages.

## Consolidated Summary Confirmation

Answers: Q1 A, Q2 A, Q3 A, Q4 A. No answer is vague or contradicts another, so there are no follow-up questions. The R-01 test passed, so Q2 A stays as the fallback only.

What will be written (performance design, security design and logical components for internal-ui):

- **Nonce and page rendering (R-01, Q1 A).**
  - The tested mechanism becomes the design: `proxy.ts` on internal pages only, and `app/internal/layout.tsx` awaiting `connection()` with `instant = false`.
  - The test is kept as a Playwright check on every merge.
  - The two corrections from the test go in: the inline-script test, and exactly one policy header.
  - If a later Next.js version breaks the check, the fallback is Q2 A: the internal pages get their own root layout through route groups.
- **Security design.**
  - The page guard and shell.
  - The two role tables and CN-IU9.
  - The policy and nonce flow, with no `<style>` element in the chart part.
  - Same-origin `ApiClient` with retries only on reads; the step-up store with its closed allowlist.
  - No browser storage or caches; output escaping and formula-safe downloads.
  - Draft refusals and the create-only first save; dependency checks.
  - R-10 and R-11 as applied above.
- **Performance design.**
  - Per-request rendering, with data loaded in the browser 200 rows at a time.
  - The CSV check in slices of about 250 rows with a turn for the browser between them (Q3 A).
  - The label form showing one bill page's lines at a time beside its picture, with rows that redraw only when they change (Q4 A).
  - Background draft saves and the 60 KiB leaving save.
  - Uploads one 4 MiB chunk at a time within 120 calls a minute; export polling only while building and visible.
  - Chart code loaded only on the two chart pages; the page budget check script.
- **Logical components.**
  - The unit's parts and where each NFR pattern applies: proxy, internal layout, guard, shell, `ApiClient`, `useApiData`, CSV importer, label form, draft saver, uploader, step-up store, chart wrapper, Markdown renderer and test harness.
  - The changes this unit builds in other units: CN-IU2, CN-IU3 and CN-IU6 to CN-IU9.
  - The failure domains: everything goes through the C2 API, and a page shows the fail-closed page or "Try again" when the API fails.
- **Not written for this unit.** Scalability, reliability and observability designs, which belong to the service units behind C2. The metrics line of NFR18 points to Observability Setup.

Does this all look correct before I generate the artifacts?

[Answer]: Looks correct
