# Hospital Bill Check

A web app that reads a hospital bill and points out what is worth asking the hospital
about. This repository currently holds the **walking skeleton** (Bolt 1): the contracts
unit, thin stand-ins for the other units, and one end-to-end path from uploading a bill
to a stub report downloaded as a PDF built on the device.

> **Never use a real bill.** No real or redacted patient bill may be placed anywhere in
> this repository, in a folder the AI coding assistant can read, or in any environment,
> until data residency and hosting are decided. Tests, fixtures, logs and screenshots use
> made-up (synthetic) bills only, from `tests/fixtures/synthetic/`.

Nothing is deployed yet: hosting is not decided.

## Requirements

- **Node.js 24.19.0**, from `.nvmrc`. Run `nvm use` in the repository root before any
  `npm` or `npx` command. The `engines` field with `engine-strict=true` refuses other
  versions.
- **Gitleaks** for the pre-commit secret scan (free, open source), for example
  `brew install gitleaks`, or see <https://github.com/gitleaks/gitleaks#installing>.
- Next.js usage reporting stays off: set `NEXT_TELEMETRY_DISABLED=1` in your shell.

## Set up

```bash
nvm use
npm ci                              # installs from the committed lockfile
npx playwright install chromium     # once per machine, for the end-to-end tests
cp .env.example .env.local          # no secrets: these are plain settings
```

`npm ci` also points git at `.githooks/` (the `prepare` script), so every commit is
scanned for secrets first. The hook blocks the commit when Gitleaks finds a secret, and
also when Gitleaks is not installed, so a commit never goes through unscanned. If a secret
is ever committed, revoke and rotate it first, then remove it from history.

## Run the skeleton

```bash
nvm use
npm run dev                         # http://localhost:3000
```

Or a production build, as the end-to-end tests run it:

```bash
APP_BUILD_PROFILE=skeleton SITE_ORIGIN=http://localhost:3000 npm run build
APP_BUILD_PROFILE=skeleton SITE_ORIGIN=http://localhost:3000 npm run start
```

| Variable            | Meaning                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_BUILD_PROFILE` | `test`, `skeleton` or `launch`. Stand-ins run in `test` and `skeleton` only; `launch` refuses to start while any stand-in is wired. Required in production. |
| `SITE_ORIGIN`       | Our own site's origin, for the Origin check on every state-changing route. Required in production.                                                          |
| `SKELETON_TMP_DIR`  | Where uploaded originals wait until they are read; the system temporary folder when unset.                                                                  |

The journey: start (notice, consent, declarations), upload a synthetic bill, watch the
progress, then the stub report, labelled as a test report, with its rule and reference
versions. "Download PDF" builds the PDF in the browser and sends nothing back. "Discard
everything" or "I'm done" ends the session and deletes everything from it. The uploaded
original is deleted as soon as it has been read, also when reading fails.

## Tests

```bash
nvm use
npm test                            # all Jest tests
npx jest --coverage                 # with coverage; fails under 80% of lines
npm run test:contracts              # the contracts unit only
npm run typecheck                   # includes the type-level tests
npm run test:e2e                    # Playwright, phone-sized and desktop Chromium
```

Jest covers unit, integration (route handlers called in-process) and screen tests;
Playwright runs the skeleton journey, the failure fixture, cookie and URL checks, two
separate sessions, and the accessibility check (WCAG 2.2 AA rules). The coverage floor is
never lowered to make a run pass. The unit's test instructions are in
`aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/contracts/code-generation/unit-test-instructions.md`.

## Checks

Every pull request runs `.github/workflows/checks.yml`; each step blocks the merge when
it fails. The same checks run locally:

```bash
nvm use
npm ci
npm audit --audit-level=high        # blocks high and critical; medium is reported
npm audit signatures
npm run check:versions              # runtime dependencies use exact versions
npm run check:findings              # accepted security findings have a reason and expire within 90 days
npm run lint
npm run format:check
npm run typecheck
npx jest --coverage
npm run openapi:check               # openapi/*.json match the schemas
npm run test:e2e
npm run check:client-import         # a client component importing contracts/server fails the build
npm run test:perf:internal-ui -- --short  # internal-ui speed job (report only; misses are marked)
```

The secret scan (Gitleaks, full history) and the code security scan (GitHub CodeQL,
`security-extended`, blocking high and critical) run only in GitHub Actions. Any accepted
security finding goes in `security/accepted-findings.json` with a written reason and an
expiry at most 90 days away.

After changing a request or response schema, regenerate the API documents and commit
them with the change:

```bash
npm run openapi:generate
```

## Operations

Nothing is deployed until hosting is decided, so no monitoring product is configured yet.
What is ready for then:

- **The `/internal/` panel.** The rules-access health dashboard gains one panel, owned by the
  builder: `/internal/` page answers per hour by status class (2xx, 3xx, 4xx, 5xx) and the
  server-time 95th percentile. It is built from the request log once a host is chosen; no new
  dashboard is added.
- **The hourly header check.** `.github/workflows/internal-ui-header-check.yml` runs every hour
  (and on demand) and calls `npx tsx scripts/internal-ui/header-check.ts`. It loads the public
  `/internal/sign-in` page of staging and production twice and checks, with the same rules as the
  per-merge policy test (`units/internal-ui/policy/policyRules.ts`): one internal
  `Content-Security-Policy` header (plus the baseline `frame-ancestors 'none'` at most), the nonce
  on every script and different on each load, no cache hit (`x-nextjs-cache`, `age` or a host
  cache-status hit), `no-store` and `noindex`. A failed pair is repeated once after 60 s. It
  writes `header-check.json` (`passed`, `failed` or `not-run` per environment), kept as the
  `internal-ui-header-check` artifact for 30 days.
- **Addresses.** The check reads the repository variables `STAGING_URL` and `PRODUCTION_URL`
  (variables, not secrets: the page is public). While a variable is unset, that environment is
  `not-run` with a notice and the run passes. A failed run is reported by the code host's own
  failed-workflow notification; no webhook secret is used.
- **Schedule.** Hourly because the repository is public (checked on 2026-12-23). If it becomes
  private, change the schedule to every 6 hours (`17 */6 * * *`) to stay within the free minutes.
- **Release gate.** The release workflow (built with hosting) runs
  `npx tsx scripts/internal-ui/release-gate-header.ts header-check.json` on the latest result: only
  `passed` for staging lets a release through; `not-run` and `failed` both stop it.
- **Speed job.** `npm run test:perf:internal-ui -- --short` (pull requests that change the internal
  pages) or `--full` (nightly) measures NFR1.1 to NFR1.7 with synthetic data and keeps
  `perf-results/internal-ui-perf.json` as the `internal-ui-performance` artifact for 90 days. A
  miss is marked in the job summary, not failed.

## Hosting checklist

What the chosen host must do for the internal pages (internal-ui infrastructure specification).
Each row is checked after every staging and production deploy.

| Row     | Need                                                                                                                                                                                                  |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1      | The host runs Next.js 16 `proxy.ts` before every matched page request, on the same server that renders the page, with the request headers the proxy sets reaching the render                          |
| H2      | No edge or CDN cache, prerender or "incremental" rule stores any `/internal/` answer; `private, no-cache, no-store` is honoured                                                                       |
| H3      | The proxy's `Content-Security-Policy` header reaches the browser unchanged; a host-added policy header is at most the baseline `frame-ancestors 'none'`                                               |
| H4      | Scripts under `/_next/static/` are served compressed (gzip or Brotli)                                                                                                                                 |
| H5      | Request bodies of at least 4,259,840 bytes are accepted on `/internal/api/`, counted on the streamed body, not only on `Content-Length`                                                               |
| H6      | Next.js usage reporting stays off on the host (`NEXT_TELEMETRY_DISABLED=1` in the build and run settings)                                                                                             |
| H7      | The app's server processes run in the same region as the rules-access session store (a store round trip of about 20 ms), so the page guard's session read stays within 250 ms                         |
| CN-IU10 | rules-access's request-size row becomes 4,259,840 bytes, counted on the streamed body (row H5), replacing 4,000,000 bytes. A checklist change only: rules-access's frozen design files are not edited |

## Layout

| Path                  | What it holds                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `contracts/types/`    | Client-safe types only: results, error codes, typed IDs, shapes, unit interfaces                   |
| `contracts/server/`   | Server-only: schemas, error registry, IDs, logger, guard, retries, jobs, the REST boundary wrapper |
| `contracts/standins/` | Server-only stand-ins for the units on the skeleton path, and the C1 route table                   |
| `app/api/`            | The C1 family API route handlers, each built with the boundary wrapper                             |
| `app/_skeleton/`      | The skeleton screens and their client logic, including the PDF writer                              |
| `text/`               | The text catalogue: every user-facing sentence                                                     |
| `openapi/`            | Generated OpenAPI documents for the family API (C1) and the internal tools API (C2)                |
| `scripts/`            | Repository checks and the OpenAPI generator                                                        |
| `tests/`              | Jest tests (`tests/unit/`), Playwright tests (`tests/e2e/`), synthetic fixtures                    |
| `aidlc/`              | The workflow record: requirements, designs and decisions                                           |
