# Infrastructure Specification — internal-ui (U11)

internal-ui is a ui unit. It has no store, no worker, no secret, no scheduled job and no process of its own. Its pages, `proxy.ts` and the internal layout ship inside the one Next.js app and run in that app's server processes, and every call goes to the C2 API of rules-access and test-set-quality, whose infrastructure is already designed. So this specification adds no new resource. It states what the app's host must do for the internal pages, as rows of the hosting checklist, because hosting and data residency are not decided (OQ1, OQ2) and nothing is deployed until they are (`team.md`).

## Sources

- What has to run and be protected: `construction/internal-ui/nfr-design/security-design.md` (sections 2, 4, 6, 9, 10), `performance-design.md` (sections 1, 5, 6) and `logical-components.md` (sections 3 and 4).
- Requirements: `construction/internal-ui/nfr-requirements/` (NFR1.1 to NFR21.1, `tech-stack-decisions.md`).
- Behaviour: `construction/internal-ui/functional-design/functional-spec.md` (section 3, the screen inventory); the InternalUI component in `inception/domain-design/components.md`; the C2 routes and D-CD8, D-CD16 and CN-15 in `inception/contract-design/contract-summary.md`.
- The infrastructure this unit relies on: `construction/rules-access/infrastructure-design/infrastructure-specification.md` (compute model, ingress, request limiting, identity provider, region, the request-body need) and `construction/test-set-quality/infrastructure-design/`.
- Answers Q1 to Q3 and the decisions applied directly: `infrastructure-design-questions.md` in this folder.
- The built code: `next.config.ts` (baseline headers), `playwright.config.ts`, `.github/workflows/checks.yml`, `scripts/lib/logic-digest.mjs`.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The internal pages, `proxy.ts` and `app/internal/layout.tsx` run in the app's existing Next.js server processes, beside the family pages and the C2 routes. No new process, function, container or worker | logical-components section 4: one app process; the unit holds no long-lived state and runs no background work |
| Rendering | Every `/internal/` page renders per request (`await connection()` in the internal layout, `instant = false`); nothing is prebuilt or cached on the server or at the edge. Next.js itself sets `Cache-Control: private, no-cache, no-store` on these per-request pages (seen in the 2026-12-22 test); the per-merge policy check asserts it (review R-08) | NFR7.3, NFR8.1; the 2026-12-22 test (security design section 2) |
| Networking and ingress | Served on the same site as the family pages, at `/internal/`, over TLS 1.2 or later with HSTS, behind the host's own request limiting where offered (rules-access). No extra edge gate at launch (Q2 A). Pages answer `X-Robots-Tag: noindex, nofollow` from the proxy. No `robots.txt` rule is added: a `Disallow` line would stop crawlers from fetching the page, so they would never see the `noindex` header, and it would advertise the path (review R-08; this replaces the robots rule in the Q2 summary and is listed for the founder) | Same-site cookie and Origin check (D-CD8) need one site; two staff with a second factor on every sign-in (Q2 A) |
| Egress from the browser | None beyond the site itself: `connect-src 'self'`, no analytics, no error reporting, no fonts or scripts from another host | NFR7.4, NFR21.1 |
| Storage | None. Page data lives in page memory; the only browser storage is the step-up kept fields in `sessionStorage`; drafts are kept on the server by test-set-quality | NFR8.1, NFR7.5, NFR8.3 |
| Environments | Local and automatic-check runs: the skeleton profile (`APP_BUILD_PROFILE=skeleton`) with in-memory stores, the local fake identity provider and synthetic staff accounts. Staging: the app with its own stores and identity-provider application, synthetic data only. Production: its own stores, provider application and secrets. No real bill in any environment before the founder decides residency and hosting | `team.md`; NFR9.1; rules-access Infrastructure Design |
| Region | The app runs in the one region the founder decides, with the rules-access store, so the page guard's session read keeps its 250 ms budget (performance design section 1). This is hosting row H7, and the server-time SLI of `monitoring-design.md` watches it after every deploy (review R-05) | performance design section 1; rules-access NFR1.1 assumes a 20 ms store round trip |
| Infrastructure as code | Nothing new to describe. The two host settings below (no edge caching of `/internal/`, the request-body limit) go into the app's infrastructure code once the host is chosen, checked by the automatic checks, with no console changes in production | Repeatable environments; free-tools preference |
| Resource sizing | No change to the app's tier. Two staff at most; about 35 pages; a page serves one frame and its scripts; the heaviest call is a 4 MiB chunk or change set | NFR14 is N/A for this unit (two users, no load test) |
| Releases | Ships inside the app release: same build, same tag, same rollback (`cicd-pipeline.md`) | One deployable |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| Next.js app (existing) | Compute | Runs `proxy.ts` before every request matched by `["/internal", "/internal/((?!api/).*)"]`, then renders the page per request | Must-have hosting row H1 |
| Host edge or CDN (existing, chosen with hosting) | CDN | Honours `Cache-Control: private, no-cache, no-store` on every `/internal/` answer and has no rule that caches or prerenders `/internal/`; serves `/_next/static/` scripts compressed with gzip or Brotli | Must-have rows H2 and H4 |
| Host response headers (existing) | Edge configuration | Passes the proxy's `Content-Security-Policy` through unchanged; may add at most the baseline `frame-ancestors 'none'` policy, and no other policy header | Must-have row H3; checked after every deploy (`cicd-pipeline.md` section 5) |
| Host request limits (existing, rules-access) | Load balancer / edge | Request-body limit of at least 4,259,840 bytes (4 MiB plus a 64 KiB allowance for the host's own accounting) on `/internal/api/`, so a 4 MiB upload chunk (`CHUNK_SIZE`), the draft route's `maxBodyBytes` and `MAX_CHANGE_SET_BYTES` all fit; the host's request limiting in front of the app. This supersedes the 4,000,000-byte row of the rules-access checklist, which this unit cannot edit; change note CN-IU10 asks rules-access to replace that row | Must-have row H5 (review R-04) |
| Identity provider (existing, rules-access) | External sign-in | Unchanged; sign-in and step-up are page navigations to `/internal/api/auth/…` | No new application |
| Scheduled header check (new, in the code host's CI) | Probe | A separate workflow file, `.github/workflows/internal-ui-header-check.yml`, hourly, never a cron in `checks.yml` (whose nightly schedule would start the long jobs every hour). It reads the public `/internal/sign-in` page of staging and production (`monitoring-design.md`) | Free on a public repository; see the cost row in `monitoring-design.md` (review R-01) |
| Database, cache, queue, search, object store, DNS record | Not provisioned | None needed: the unit keeps no data and every call goes to the C2 API | Cost |
| Secrets | Not provisioned | The unit uses no secret. The nonce is made per request and is not secret. The header-check workflow uses none either: the environment addresses are plain repository variables, and a failure is reported through the code host's own failed-workflow notification | security design section 8; review R-01 |

### Hosting checklist rows added by this unit (checked when hosting is chosen)

| Row | Need | Requirements |
|---|---|---|
| H1 | The host runs Next.js 16 `proxy.ts` before every matched page request, on the same server that renders the page, with the request headers the proxy sets reaching the render | NFR7.3 |
| H2 | No edge or CDN cache, prerender or "incremental" rule stores any `/internal/` answer; `private, no-cache, no-store` is honoured | NFR8.1; `team.md` (no user data in a shared cache, a prebuilt page or prefetched output) |
| H3 | The proxy's `Content-Security-Policy` response header reaches the browser unchanged; a host-added policy header is at most the baseline `frame-ancestors 'none'` | NFR7.3 (post-deploy rule, security design section 2) |
| H4 | Scripts under `/_next/static/` are served compressed (gzip or Brotli) | NFR11.1 (the budget is measured on gzip) |
| H5 | Request bodies of at least 4,259,840 bytes are accepted on `/internal/api/`, counted on the streamed body, not only on `Content-Length`; supersedes the rules-access 4,000,000-byte row (CN-IU10) | NFR1.5, NFR1.7, NFR7.6, NFR8.3 |
| H6 | Next.js usage reporting stays off on the host (`NEXT_TELEMETRY_DISABLED=1` in the host's build and run settings) | NFR21.1 |
| H7 | The app's server processes run in the same region as the rules-access session store, with a store round trip of about 20 ms, so the page guard's session read stays within 250 ms | NFR1.1 (review R-05) |

How each row is verified: H1 to H6 by the post-deploy checks of `cicd-pipeline.md` section 5; H2 on a signed-in page by the release checklist's manual step there, because no staff credential is kept in CI; H7 by the region named in the host's configuration and by the server-time SLI and slow-page alert of `monitoring-design.md`.

A host that cannot meet H1, H2 or H3 cannot serve the internal pages as designed; the fallback for H1 is the route-group layout of NFR Design Q2 A only if the per-request rendering itself is what fails, not a host that skips the proxy.

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Next.js app process | The app (case-processing and family pages, rules-access and test-set-quality routes) | internal-ui | The pages hold no long-lived state and run no background work; a failure in an internal page cannot affect a family session (logical-components section 3) |
| C2 API (`/internal/api/`) | rules-access, test-set-quality | internal-ui | Same-origin JSON through `ApiClient` keys only; every call checked again for Origin, session, role and input; 120 calls a minute per staff session (CN-15) |
| Staff session read (`resolveStaffSession`, CN-IU1) | rules-access | internal-ui (`guardPage` only) | One server-side read through `getContainer().rulesAccess`; no store access from this unit |
| Host edge, request limits and TLS | Platform | every unit | internal-ui adds rows H1 to H6 only |
| Text catalogue and the shared formatters (`text/catalogue.ts`, `contracts/shared/format/`) | contracts | internal-ui, findings-report, family pages | Browser-safe, no server import (Q1 A, R-16) |
| Synthetic staff accounts of the skeleton profile (`SKELETON_STAFF_ACCOUNTS`) | rules-access (test set-up) | internal-ui, rules-access and test-set-quality end-to-end tests | Invented names and subjects only; a new `Synthetic E2E Admin` account holds `ops` and `domain-admin` (Q1 A, R-13) |

## Corrections settled here for the Code Generation plan (Q1 A)

NFR Design is frozen after its terminal review, so its five open points are settled here. Each is applied by the Code Generation plan with the test named.

| ID | Correction | Test |
|---|---|---|
| R-12 | `contracts/shared/library/vocabulary.ts` is added to `LOGIC_PATHS` in `scripts/lib/logic-digest.mjs`, next to `contracts/server/vocabulary/vocabulary.ts`, which then only re-exports. The digest value changes once with the move. No accuracy run is approved yet (`accuracy/approved-runs.json` does not exist), so no approved run is invalidated; the pull request records the change | A unit test finds the file that defines `CATEGORIES` and fails if that path is not in `LOGIC_PATHS` |
| R-13 | `SKELETON_STAFF_ACCOUNTS` gains `{ displayName: "Synthetic E2E Admin", subject: "synthetic-e2e-admin", roles: ["ops", "domain-admin"] }`. The policy check and the page-budget check pick, per page, an account whose roles meet the page's row in `INTERNAL_PAGE_ROLES` (the sign-in page with no session; Home with `ops`; the support page with `support`). Each fails if no account meets a row, or if a page answers "No access" or "Not found". Pages with an ID in their address use the records of `cicd-pipeline.md` section 2 ("Records"); the one page that cannot have a record in the end-to-end server is a named exemption there (review R-02) | The check's own unit test feeds it a row no account meets, a page answering "No access" and a page answering "Not found", and expects all three to fail |
| R-14 | `app/_skeleton/` stays where it is. Only `app/page.tsx` and the `upload/`, `progress/` and `report/` route folders move into `app/(family)/`; their `@/app/_skeleton/…` imports stay valid and no test file changes. Security design section 17's "no family page's code changes" then holds | The family end-to-end tests run unchanged and pass |
| R-15 | `ID_KINDS`, `idPattern` and the named-part constants move wholesale into `contracts/shared/library/ids.ts`; `idSchema` and `ids` stay server-only in `contracts/server/` and are built on them, so there is one `stf_` pattern. A new ESLint block for `contracts/shared/**` refuses `server-only`, `@/contracts/server/**`, `@/units/**` and `@/app/**` imports. The claim that `check:client-import` guards `contracts/shared/` is dropped | A fixture test lints a file under `contracts/shared/` for each refused import and expects an error; a test checks `ids.StaffId` and the shared `StaffId` accept and refuse the same values |
| R-16 | A new browser-safe `contracts/shared/format/` holds `formatRupees` and the `groupIndian` it calls (both moved from `units/findings-report/format/money.ts`, which re-exports both, so findings-report's code and `tests/unit/findings-report/format/formatters.test.ts` do not change; review R-07) and a new `formatIstDateTime` (UTC plus 5 h 30 min, `dd Mon yyyy, hh:mm`). Neither uses `Intl` or a server import. The section 15 import boundary allows `@/contracts/shared/**` | The existing rupee tests also run against the shared file; new IST tests cover a time across midnight UTC and a date at a month end |

`units/findings-report/format/` is not in `LOGIC_PATHS` (only `build/money` is), so the R-16 move does not change the digest.

### Change note added here

| Note | Unit | Change |
|---|---|---|
| CN-IU10 | rules-access | Its hosting checklist's request-size row becomes "at least 4,259,840 bytes, counted on the streamed body" (row H5 here), replacing 4,000,000 bytes. A checklist change only; no code changes |

### Points for the founder at the approval step (added by review 1)

- No `robots.txt` rule for `/internal/`; `noindex` only (review R-08), instead of the robots rule in the Q2 summary.
- The header check's time to detection is about 75 minutes, delivered as the code host's failure notification, not a 5-minute page (`monitoring-design.md`, review R-01).
- The quarantine detail page is exempt from the per-page browser checks until the end-to-end server can hold a quarantined bill (`cicd-pipeline.md` section 2, review R-02).

## Assumptions & Open Questions

- The host, its edge or CDN and its request limiter are chosen with hosting (OQ2); this specification records what each must provide for the internal pages. [assumption]
- An edge access gate in front of `/internal/` (for example a free tier of an edge access product) is listed for the founder as a later option, not built (Q2 A).
- The 250 ms guard budget assumes the app and the rules-access store share a region; if hosting separates them, the Build and Test timing run decides whether the budget is revisited. [assumption]
