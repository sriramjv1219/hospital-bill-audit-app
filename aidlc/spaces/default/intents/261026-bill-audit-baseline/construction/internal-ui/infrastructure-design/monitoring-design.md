# Monitoring Design — internal-ui (U11)

internal-ui sends nothing from the browser: no analytics, no error reports, no timing beacons (NFR7.9, NFR21.1). So its monitoring is entirely on the server side and outside the app:

- the calls its pages make are counted by the C2 API metrics and alerts of rules-access and test-set-quality, which already exist;
- the `/internal/` page answers themselves (the frame, including 5xx answers) are counted by the app-wide request metrics that Observability Setup (stage 4.4) defines, with `/internal/` pages listed there as a component (NFR Requirements traceability, NFR18);
- one addition belongs to this unit: an outside check that the policy header and the nonce still reach the browser on the real host.

Hosting is not decided (OQ2), so the logging, probe and alerting products are those chosen for rules-access; free tiers are preferred.

## Sources

- `construction/internal-ui/nfr-design/security-design.md` section 2 (the per-merge check and the post-deploy header rule) and `logical-components.md` section 3 (failure domains).
- `construction/internal-ui/nfr-requirements/traceability.json` (NFR3, NFR10, NFR14, NFR18 and NFR19 are N/A for this unit, with reasons).
- `construction/rules-access/infrastructure-design/monitoring-design.md` and `infrastructure-specification.md` (logging service, external probe, alerting, the dashboard).
- `infrastructure-specification.md` in this folder (hosting rows H1 to H6).

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `/internal/` page answers by status class, per route pattern (not the raw path) | The host's request log, through the app-wide request metrics of Observability Setup | 5xx share under 1% over 30 days | A page that throws while rendering shows here; staff have no other signal |
| `/internal/` page server time, 95th percentile, per route pattern | The host's request log | 500 ms | The frame's server part (proxy, guard, render) has a 405 ms budget (performance design section 1), and the guard's session read depends on hosting row H7; the browser part is measured only in Build and Test |
| Session store unavailable (the guard's fail-closed page) | Not counted by this unit. The "Can't check your sign-in" page is drawn by the page itself and answers 200, because an App Router page cannot set a 503 status; so it is not in the 5xx share and not in rules-access's route metrics (review R-06) | — | The outage itself is caught by rules-access: its external probe of the health route and its store-availability alerts fire on the same store failure, because every C2 call fails with `STORE_UNAVAILABLE` too |
| C2 call errors, rate-limit refusals (`RATE_LIMITED`) and step-up starts | Already counted: rules-access and test-set-quality API metrics | As those units set | The pages' own actions; not double-counted here |
| Header check result (one policy header, nonce on every script, no cache hit) | The external header check below | Any failure | The only production signal that the nonce protection is still on (NFR7.3, NFR8.1) |

No new application log event, metric event or label is added by this unit, so the logger's fixed list is unchanged.

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Internal page policy broken | One run of the header check fails (the run already loads the page twice and repeats a failed pair once after 60 s, so a single slow answer does not alert): no policy header, a second policy header other than the baseline `frame-ancestors 'none'`, a script without the nonce, the same nonce on two loads, a cache-hit header (`x-nextjs-cache`, `age`, or the host's own cache-status header showing a hit), no `no-store`, or no `noindex` | High importance, but delivered as a notification, not a 5-minute page: time to detection is up to about 75 minutes (hourly schedule, which the code host may start late) | The code host's own failed-workflow notification (email and its mobile app) to the builder, which needs no secret. Routing it to rules-access's alerting service later would need a webhook secret, recorded then as a deliberate exception (review R-01) |
| Internal pages failing | 5xx share of `/internal/` page answers over 5% in one hour, with at least 10 answers in that hour | Ticket (next working day) | The builder's ticket list |
| Internal pages slow | 95th percentile server time of `/internal/` pages over 1 s for one hour, with at least 10 answers | Ticket | The builder's ticket list |

The minimum answer counts keep two staff from paging themselves with one bad request. Alerts carry the route pattern and the status only, no staff ID or record ID.

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Share of `/internal/` page answers that are not 5xx | 99% | 30 days, rolling |
| Share of `/internal/` page answers with server time under 500 ms | 95% | 30 days, rolling |
| Share of header-check runs that pass | 100% (any failed run alerts) | Per run, hourly |

The internal tools have no availability target of their own: they follow the availability of the C2 API they call (NFR Requirements, NFR3 N/A). The 1 s frame and 2 s data targets (NFR1.1, NFR1.2) are browser figures and are passed or failed by the Build and Test measurement only, because the pages send no timing from the browser.

## Logs & Tracing

- **Browser.** Nothing. `no-console` is an error in the unit, and there is no error-reporting client (NFR7.9).
- **Server.** The host's request log records method, route pattern, status and duration for `/internal/` pages, as for every route, under the app-wide settings of Observability Setup. Query strings are not logged; the pages put only IDs in addresses (NFR8.2). The proxy and the guard write no log of their own.
- **Correlation.** An error shown to staff carries the C2 answer's correlation code, which leads to the owning unit's log entry. There is no separate tracing for the pages.
- **Retention.** As the app-wide request log (30 days, rules-access logging service).

## The external header check

| Item | Setting |
|---|---|
| What it calls | `GET /internal/sign-in` (no session; the page draws with the nonce) twice, a few seconds apart, from outside the host |
| What it checks | Exactly one `Content-Security-Policy` header equal to the expected policy apart from the nonce, or that plus the baseline `frame-ancestors 'none'` one; every `<script>` carries the nonce; the nonce decodes to 16 bytes and differs between the two loads; no cache-hit header; `Cache-Control` contains `no-store`; `X-Robots-Tag: noindex, nofollow` present |
| One set of rules | The pass and fail rules live in one module, `units/internal-ui/policy/policyRules.ts`, used by both this check and `tests/e2e/internal-ui/policy.spec.ts`. The expected policy comes from `buildInternalPolicy(nonce)`, the same pure function `proxy.ts` calls, so there is no copied policy string to drift. The check itself is `scripts/internal-ui/header-check.ts`, run with `tsx`, and has its own unit test (`cicd-pipeline.md` section 2) |
| How often | Hourly in staging and production, and as part of every post-deploy check (`cicd-pipeline.md` section 5) |
| Where it runs | A separate workflow file, `.github/workflows/internal-ui-header-check.yml`, with its own `schedule` (hourly) and `workflow_dispatch`. It is never a second cron in `checks.yml`, whose `schedule` trigger also starts the reader, accuracy-runner, database and performance jobs. It reads the environment addresses from repository variables (`STAGING_URL`, `PRODUCTION_URL`); while a variable is unset, that environment's step is skipped with a notice, so nothing runs before hosting is decided. The rules-access probe service is not used for this, because a simple probe cannot check nonces across two loads |
| Cost | About 1,440 runner minutes a month (two environments, 24 runs a day, each rounded up to one minute). On a public repository the code host's standard runners are free with no minute limit. The repository runs CodeQL code scanning, which the code host offers free only on public repositories, so it is taken to be public today; Code Generation confirms it. If the repository becomes private, those minutes would take most of the 2,000 free minutes a month that the pull-request checks also use, so the schedule then drops to every 6 hours (about 240 minutes a month) and the time to detection to about 6 hours; there is no free way to keep the hourly check on a private repository beyond that allowance |
| Credentials | None: the sign-in page is public and holds no data, and the failure notice is the code host's own |

The check reads only the public sign-in page, so it cannot see a signed-in page. The per-merge policy check covers every page with a synthetic session before release (security design section 2); the hourly check covers the one thing that can change after release without a code change: the host's own header and cache settings.

## Dashboards

The rules-access health dashboard gains one panel, owned by the builder: `/internal/` page answers per hour by status class and the server-time 95th percentile. The header-check results are the run history of its workflow on the code host. No new dashboard.

## Post-deploy checks that touch monitoring

After each staging and production deploy (`cicd-pipeline.md` section 5): the header check passes; one `/internal/` page answer appears in the request log with its route pattern; the "Internal page policy broken" alert is shown to fire in staging once before launch by pointing the check at the family page `/upload`, which has no nonce policy (no test-only route is added to the app).

## Assumptions & Open Questions

- The logging service chosen with hosting can group request-log entries by route pattern; if it can only see raw paths, the route pattern is added by the app's request logging, which Observability Setup owns. [assumption]
- Observability Setup (stage 4.4) defines the app-wide request metrics; this file names only the `/internal/` slice of them.
