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
