# Infrastructure Design Questions — internal-ui (U11)

internal-ui is a ui unit. It has no store, no worker, no secret and no process of its own. Its pages, `proxy.ts` and the internal layout ship inside the one Next.js app, and every call goes to the C2 API of rules-access and test-set-quality, whose infrastructure is already designed. So this stage records:

- what the app's host must do for these pages: run the proxy before each internal page, never cache or prebuild them, pass the policy header through, and compress scripts;
- the additions to the automatic checks: the per-merge policy check, the page-budget check, the accessibility and layout checks, and the lint and import-boundary checks;
- the post-deploy check of each release.

Hosting and data residency are not decided (OQ1, OQ2), and nothing is deployed until they are (`team.md`). So the needs are written as rows of the hosting checklist, not as named products. Only the gaps below are asked.

## Sources

- What has to run and be protected: `construction/internal-ui/nfr-design/` (`security-design.md`, `performance-design.md`, `logical-components.md`), with the carried points in `nfr-design/reviews/review-02.md`.
- Requirements: `construction/internal-ui/nfr-requirements/` (NFR1.1 to NFR21.1 and `tech-stack-decisions.md`).
- Behaviour: `construction/internal-ui/functional-design/functional-spec.md` (W1 to W23, the screen inventory of section 3); the InternalUI component in `inception/domain-design/components.md`; the C2 routes in `inception/contract-design/contract-summary.md`.
- The infrastructure this unit relies on: `construction/rules-access/infrastructure-design/` (ingress, request limiting, the identity provider, the 4,000,000-byte request-body need) and `construction/test-set-quality/infrastructure-design/`.
- The built checks: `.github/workflows/checks.yml` (the `checks` job runs `npm run test:e2e` on one `next build` + `next start` server), `playwright.config.ts` (`SKELETON_STAFF_ACCOUNTS` holds one `ops` and one `support` account), `scripts/lib/logic-digest.mjs` (`LOGIC_PATHS`) and `scripts/lib/approved-runs.mjs` (`accuracy/approved-runs.json` does not exist yet, so no accuracy run is approved).

## Carried from earlier stages

- **NFR Design review 2 (terminal NOT-READY)** left two Major and three Minor points open (`nfr-design/reviews/review-02.md`). The NFR Design files are frozen after that review, so a fix is recorded here or in the Code Generation plan. Q1 asks which this stage settles:
  - R-12 (Major): moving the vocabulary into `contracts/shared/library/vocabulary.ts` (CN-IU6) changes the check-logic digest once, and a later edit to the moved `CATEGORIES` would no longer change it, because the new file is not in `LOGIC_PATHS`;
  - R-13 (Major): the per-merge policy and page-budget checks sign in as `ops` only, so the two `domain-admin` pages (`/internal/rules/catalogue`, `/internal/rules/labelling-settings`) answer "No access" and pass unmeasured;
  - R-14 (Minor): moving `app/_skeleton/` into `app/(family)/` breaks the `@/app/_skeleton/…` imports of four pages and three test files;
  - R-15 (Minor): `idPattern` reads the 26-kind `ID_KINDS` table, which the design does not move; and `check:client-import` does not test `contracts/shared/`;
  - R-16 (Minor): the shared ₹ and IST formatters have no browser-safe home; the only rupee formatter is inside findings-report.
- **Conditions NFR Design placed on this stage:** check the guard's 250 ms session-read budget against the chosen host (performance design section 1 and its assumption that the app, the store and the file area share one region); record the post-deploy header rule (security design section 2); and note that the internal pages need nothing new beyond the app (logical components, assumption).
- **Points for the founder at the approval step,** not changed here: the additions and wording changes listed at the end of `nfr-design/security-design.md` and `performance-design.md`; the Functional Design items OQ-IU1, OQ-IU2, OI-IU1 and its open findings; the NFR Requirements findings R-01, R-10 and R-11, which NFR Design settled.

## Already settled (not asked again)

- **Automatic checks.** Every pull request already runs `.github/workflows/checks.yml`: dependency audit and package signatures, exact versions, accepted findings, lint, format, type check, Jest with an 80% line floor, the OpenAPI check, Playwright, the client-import guard, Gitleaks and CodeQL, plus the `database`, reader, renderer, accuracy-runner and performance jobs. This unit adds to that workflow and replaces none of it.
- **Releases.** Nothing is deployed until hosting is decided. Releases are git tags on `main`, created only by the release workflow. Staging deploys on merge. Production needs the founder's approval after the checks and a post-deploy check pass, and every deployment has a written rollback plan (`team.md`).
- **Ingress, request limiting and sign-in.** The internal routes are served over TLS 1.2 or later behind the host's own request limiting where offered; the client address comes from the one forwarding header the host sets; staff sign in through the rules-access identity provider with a second factor (rules-access Infrastructure Design).
- **The nonce mechanism.** `proxy.ts` plus `await connection()` in the internal layout, proven on 2026-12-22 with `next build` + `next start`; route groups (NFR Design Q2 A) stay the fallback.
- **No telemetry.** `NEXT_TELEMETRY_DISABLED=1` in every build and on every host; no analytics and no browser error reporting (NFR21.1).

### Applied directly as design decisions

Each of these has one sensible resolution. They are listed in the artifacts.

- **Compute.** The pages, `proxy.ts` and the internal layout run in the app's existing server processes. No new compute, store, queue, cache, CDN rule, secret or scheduled job is added for this unit.
- **No caching of internal pages anywhere.** The host's CDN or edge cache must not store any `/internal/` answer: it honours `Cache-Control: private, no-cache, no-store` and has no rule that overrides it for `/internal/`. This becomes a must-have row of the hosting checklist (NFR8.1, `team.md`).
- **The proxy on the host.** The host must run `proxy.ts` before every matched page request and pass its `Content-Security-Policy` response header through unchanged. A host that adds a policy header may add only the baseline `frame-ancestors 'none'` one (security design section 2). A must-have hosting row.
- **Compression.** The host serves `/_next/static/` scripts compressed with gzip or Brotli. The page budget is measured on `next start`'s gzip, which is the larger of the two, so a host with Brotli only passes more easily.
- **Not indexed.** Every `/internal/` page answers `X-Robots-Tag: noindex, nofollow` from the proxy, and a new `app/robots.ts` (none exists today) disallows `/internal/`. This keeps the sign-in page out of search results; it is not a security control.
- **Region and the guard budget.** The app runs in the same region as the rules-access store (rules-access Infrastructure Design). The guard's 250 ms budget then holds with the store's 20 ms round trip; the Build and Test timing run confirms it on the test environment.
- **Request body size.** The 4 MiB change-set and draft bodies need the host's request-body limit of at least 4,194,304 bytes on `/internal/api/`. rules-access already lists 4,000,000 bytes; that row is raised to 4,194,304 bytes so the draft route's `maxBodyBytes` and `MAX_CHANGE_SET_BYTES` both fit.
- **Environments.** Local and automatic-check runs use the skeleton profile with in-memory stores, the local fake identity provider and synthetic staff accounts only. Staging and production use their own identity-provider applications and stores (rules-access). No real bill reaches any environment before the founder decides residency and hosting (NFR9.1).
- **Data for the per-page checks.** Pages with an ID in their address are measured against one synthetic record each (a check, a reference item, a change, a test bill, a quarantined bill and a run), created through the C2 API in a Playwright global set-up before the checks run. Synthetic data only.
- **Speed tests.** The timing measurements of performance design section 9 run in Build and Test against a test environment with synthetic data. They do not run on every pull request.

## Q1. Which carried NFR Design points this stage settles

All five sit in design files that are now frozen.

A. (Recommended) Settle all five here, as stated corrections the Code Generation plan applies, each with its test:
- R-12: add `contracts/shared/library/vocabulary.ts` to `LOGIC_PATHS` next to the old file. The digest changes once with the move; no accuracy run is approved yet (`accuracy/approved-runs.json` does not exist), so no approved run is invalidated, and this is recorded in the change's pull request. Test: a unit test fails if any file that holds `CATEGORIES` is missing from `LOGIC_PATHS`.
- R-13: add a synthetic `Synthetic E2E Admin` account with the `ops` and `domain-admin` roles to `SKELETON_STAFF_ACCOUNTS`. For each page, both checks sign in with an account whose roles meet the page's row in `INTERNAL_PAGE_ROLES`, and fail if no account does, or if the page answers "No access". Test: the check's own unit test feeds it a page row no account meets and expects a failure.
- R-14: leave `app/_skeleton/` where it is. Only `app/page.tsx` and the `upload/`, `progress/` and `report/` route folders move into `app/(family)/`; their `@/app/_skeleton/…` imports stay valid, and no test file changes. The family end-to-end tests run unchanged to prove it.
- R-15: `ID_KINDS`, `idPattern` and the named-part constants move wholesale into `contracts/shared/library/ids.ts`; `idSchema` and `ids` stay server-only and are built on them, so there is one `stf_` pattern. A lint block for `contracts/shared/**` refuses `server-only`, `@/contracts/server/**` and every `units/**` import, with a fixture test. The `check:client-import` claim is dropped.
- R-16: a new browser-safe `contracts/shared/format/` holds `formatRupees` (moved from `units/findings-report/format/money.ts`, which re-exports it so findings-report's code and tests do not change) and a new `formatIstDateTime`. Neither uses `Intl` or a server import. Tests: the existing rupee tests run against the shared file, and new IST tests cover a date across midnight UTC.

Reason: each fix changes a check, a test account or a file move that this stage plans, so leaving them open would plan the checks against known gaps.
B. Settle R-12 and R-13 here, and carry R-14 to R-16 to the Code Generation plan. Reason: this stage settles only what touches the checks, but the file moves would be decided while code is being written.
C. Settle none here; raise all five at the founder's approval. Reason: one place for every open point, but Code Generation would start with two known holes in the per-merge checks.
X. Other (please specify)

[Answer]: A

## Q2. Whether the internal pages get an extra gate in front of the app

The internal pages and their API sit on the same site as the family pages, at `/internal/`, as Contract Design set. Today they are protected by staff sign-in with a second factor, the per-page guard, the API's own checks and the host's request limiting. An access gate at the edge would stop strangers before they reach the sign-in page at all.

A. (Recommended) No extra gate at launch. Keep the layers already designed, add `noindex` and the `robots.txt` rule above, and list an edge gate as a later option for the founder. Reason: two staff, a second factor on every sign-in and fail-closed pages already cover the risk; a gate adds a second identity service to run and a second processor of staff data, for little gain.
B. A free edge access gate in front of `/internal/` (for example Cloudflare Access, free for up to 50 users), which asks staff for a one-time code by email before the app sees the request. Reason: strangers never reach the sign-in page; but it needs the site behind that edge service, adds a processor of staff emails under its terms, and the hosting decision is then tied to it.
C. Allow `/internal/` only from listed network addresses at the host. Reason: simple where offered, but staff work from changing addresses and phones, and some hosts charge for address rules.
X. Other (please specify)

[Answer]: A

## Q3. Where the new browser checks run

The per-merge policy check, the page-budget check, the 320 px and 200% text checks and the accessibility check run on about 35 pages. Today `npm run test:e2e` runs every end-to-end test one at a time on one server in the `checks` job, which has a 30-minute limit, in a phone and a desktop project.

A. (Recommended) Add them to the existing end-to-end run in the `checks` job. The policy and page-budget checks run in the desktop project only, because neither depends on the screen size; the 320 px and 200% text checks run in the phone project. If the job's end-to-end step passes 20 minutes, the internal-ui specs move to a job of their own in the same workflow, with the same build. Reason: one build and no extra required check, with a stated point to split.
B. A new `internal-ui-browser` job with its own build and server. Reason: failures are easier to place and it runs in parallel, but it builds the app a second time and adds a required check to keep in step.
C. Run the policy and page-budget checks nightly only. Reason: faster pull requests, but a page that loses its nonce or grows over budget could sit on `main` until the next night.
X. Other (please specify)

[Answer]: A

## Assumptions & Open Questions

- The host, its CDN and its request limiter are chosen with hosting (OQ2). This stage records what each must provide for the internal pages. [assumption]
- The skeleton profile's in-memory stores accept the synthetic records of the global set-up through the C2 API, as the rules-access and test-set-quality end-to-end tests already do. [assumption]

## Summary of answers

These answers are used for the internal-ui infrastructure design. They were answered in guided mode, and each is the recommended option.

- Q1, carried NFR Design points: all five are settled here as stated corrections for the Code Generation plan, each with its test (A):
  - R-12: `contracts/shared/library/vocabulary.ts` joins `LOGIC_PATHS`; the digest changes once with the move, which invalidates no approved run because none exists yet; a test fails if the file that defines `CATEGORIES` is not in `LOGIC_PATHS`;
  - R-13: a synthetic `ops` plus `domain-admin` account joins `SKELETON_STAFF_ACCOUNTS`; both per-page checks sign in, per page, with an account whose roles meet the page's row, and fail if none does or if the page answers "No access";
  - R-14: `app/_skeleton/` stays where it is; only `app/page.tsx` and the `upload/`, `progress/` and `report/` folders move into `app/(family)/`;
  - R-15: `ID_KINDS`, `idPattern` and the named-part constants move wholesale into `contracts/shared/library/ids.ts`; `idSchema` and `ids` stay server-only on top of them; a lint block for `contracts/shared/**` refuses server imports; the `check:client-import` claim is dropped;
  - R-16: `contracts/shared/format/` holds `formatRupees` (findings-report's file re-exports it) and a new `formatIstDateTime`, with no `Intl` and no server import.
- Q2, extra gate: none at launch. The pages answer `X-Robots-Tag: noindex, nofollow`, `app/robots.ts` disallows `/internal/`, and an edge access gate is listed for the founder as a later option (A).
- Q3, browser checks: added to the existing end-to-end run in the `checks` job; the policy and page-budget checks run in the desktop project only, the 320 px and 200% text checks in the phone project; past 20 minutes for the end-to-end step, the internal-ui specs move to their own job in the same workflow (A).
- Applied directly: the points listed under "Applied directly as design decisions" above.
- From the ambiguity check, applied directly:
  - the desktop-only and phone-only specs are chosen by the Playwright project's `testMatch` or `testIgnore`, so no spec runs twice by accident;
  - the R-12 test looks for the file that defines `CATEGORIES`, not the files that only re-export it;
  - the Home page (any role) and the sign-in page (no role) are measured with the `ops` account and with no session respectively; the support page with the `support` account.

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
