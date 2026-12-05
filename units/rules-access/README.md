# rules-access (U9)

The rule library, its changes and approvals, rule snapshots for every analysis, staff sign-in, roles
and the access log. It is the C13 interface (`contracts/types/interfaces/units.ts`) and the C2 routes
under `/internal/api` (`contract-summary.md`, change notes CN-13 to CN-16).

**No real data, ever.** Every file, test, fixture, log and screenshot of this unit uses invented
(synthetic) values only, marked `SYNTHETIC - NOT REAL DATA`. Real patient bills never reach this
unit. The real launch reference data is prepared by the founder from public sources outside the
repository and loaded through the same import. No password, key, token or connection string is ever
committed: they come from the platform's secret store or your own shell, for one run.

## Structure

Every module starts with `import "server-only"`.

| Folder       | What it holds                                                                                                                                                          |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`   | `createRulesAccess(deps)`: the C13 facade. Every operation checks its input with a strict schema and answers a `Result`                                                |
| `model/`     | zod shapes: library entities, changes and their states, promotions, accounts, sessions, log entries                                                                    |
| `library/`   | in-force resolution, snapshot build and label, canonical JSON, the pin cache, publishing a change                                                                      |
| `changes/`   | propose, approve (library lock, one transaction), withdraw, stale rules, self-approval, switch now, `setCheckLive` (promotion), the declaration sync, the overdue list |
| `import/`    | launch and large-file import: parsing, validation, building the change set                                                                                             |
| `auth/`      | OpenID Connect sign-in (`openid-client`), step-up, the sealed cookie, sessions, roles, accounts, anonymising                                                           |
| `accesslog/` | the append-only log, its outbox, the audit relay, the retention job, rate limiting                                                                                     |
| `store/`     | the store interfaces; the PostgreSQL implementation (the only place that imports `pg`); in-memory fakes for unit tests                                                 |
| `telemetry/` | event names, value validators, alert rules, the health probe                                                                                                           |
| `routes/`    | the C2 route handlers, built with `internalBoundary` (Origin check, session, role matrix, strict input, no caching)                                                    |
| `setup/`     | the builder's commands, called by `scripts/rules-access/*`                                                                                                             |

Only test-set-quality (U10) may import `changes/promotion` (`setCheckLive`); the lint rules enforce
this, and that rules-access imports neither bill-analysis nor test-set-quality.

## The five store roles

Created by `migrations/0001_roles.sql`; none can log in by itself. The deployment gives each login
credential from the secret store and makes it a member of exactly one role.

| Role                  | Used by                        | Rights                                                                  |
| --------------------- | ------------------------------ | ----------------------------------------------------------------------- |
| `hbc_migration_owner` | `npm run rules-access:migrate` | owns every table, trigger and function; the only role that creates them |
| `hbc_app`             | the app's internal routes      | reads and writes the library, change and access tables                  |
| `hbc_worker`          | the worker                     | reads the library (pins) and appends to the access log                  |
| `hbc_retention`       | the retention job              | owns the one retention function; no login                               |
| `hbc_setup`           | the builder's commands         | the narrow set-up writes; no structural right                           |

## The builder's commands

Each connects with the set-up role through `RULES_ACCESS_SETUP_DATABASE_URL` (migrations use
`RULES_ACCESS_MIGRATION_DATABASE_URL`). Set the variable in your own shell for the one run only.
Every command that changes the library, except `load-sample`, acts as the named staff account
(`--staff`) on the `command` channel. The account must be active and hold the role the change needs.
Its access-log entry is written before anything is stored, and when the entry cannot be written
nothing is stored (BR10.3, BR11.1, BR11.2).

| Command                                 | What it does                                                                                                                                             | Account it needs            |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `npm run rules-access:migrate`          | applies the numbered, forward-only migrations in `migrations/` and checks their checksums                                                                | none (migration owner)      |
| `npm run rules-access:first-account`    | creates the first ops account, or recovers when no active ops account is left                                                                            | none (logs `account-added`) |
| `npm run rules-access:launch-load`      | loads the launch files into an empty library: one change per file, then the labelling settings and every check's shadow row; each change is logged first | ops and domain admin        |
| `npm run rules-access:large-import`     | proposes a change set from a file too large for the web (over 2,000 edits)                                                                               | domain admin                |
| `npm run rules-access:large-approval`   | approves such a change set (the web approves up to 2,000 edits)                                                                                          | ops or domain admin         |
| `npm run rules-access:pause`            | switches a check to shadow or off at once, with a typed reason; never to live                                                                            | ops                         |
| `npm run rules-access:declaration-sync` | runs the declaration sync as its own approval and library version (R-21)                                                                                 | ops                         |
| `npm run rules-access:load-sample`      | loads the SYNTHETIC sample library                                                                                                                       | none: see below             |

**`load-sample` is for throwaway local and test databases only.** It checks no staff account and
writes **no access-log entry**, so it must never be used for real launch data; use `launch-load`. It
refuses the launch profile (and a profile it cannot read), and a library that already holds a
version.

A check becomes live only through test-set-quality's promotion, which calls `setCheckLive` with a
promotion record, from an ops session with a fresh second factor (BR4.7).

## Testing

- Unit and in-process tests: `npx jest tests/unit/rules-access` (part of the default run).
- The fake provider: `tests/fixtures/synthetic/rules-access/fakeProvider.ts` is an in-process OpenID
  Connect provider for Jest; `fakeProviderServer.ts` serves it on 127.0.0.1 for Playwright. Both
  issue invented identities only. The real provider is configuration (`STAFF_OIDC_*`), chosen with
  hosting.
- The throwaway database: `npm run test:db:up` starts PostgreSQL in Docker on a non-default port with
  a random password, `npm run test:db` runs `tests/db/rules-access`, and `npm run test:db:down`
  removes it. The database tests skip with a clear message when Docker is absent locally, and fail
  when it is absent in CI.

## Waiting for the hosting decision

These are configuration and release steps, not code, and wait until hosting is chosen (OQ2):

- **Access log**: the audit relay sends each entry to the logging service through the allow-list
  logger (`accesslog.entry`); the service, its retention and who may read it are chosen with hosting.
  The store keeps entries for the retention period and the retention job removes older ones.
- **Release**: migrations run as a deployment step under the migration owner's credential; the app,
  worker and set-up credentials come from the secret store; `STAFF_CLIENT_ADDRESS_HEADER` must be set
  to the one forwarding header the host sets, or the launch profile refuses to start; the identity
  provider must require a second factor and report it in `amr`.
- **Store and provider choices**: every store is encrypted at rest and every connection uses TLS
  (NFR7.1; AC10.2.5); backups keep at most 24 hours of loss (NFR3.3); the store, the provider and the
  backups sit in the decided region (NFR9.1); the provider is contracted on its data-processing terms
  (NFR19.1). These are checked when the products are chosen, not by code here.
- **Alerts**: the alert rules on this unit's metrics (NFR18.2) are set up in the alerting service once
  it is chosen; the events they read are listed in `telemetry/events.ts`.
- **Launch composition root**: the launch profile's start-up must build internal access from
  `readStaffAuthSettings(env, "launch", siteOrigin)` (`auth/config.ts`). That call is what refuses to
  start without `STAFF_CLIENT_ADDRESS_HEADER`, and what sets `requireClientAddress`, so the boundary
  refuses a sign-in request whose address cannot be read. Today the only caller is the stand-in
  container, which refuses the launch profile before reaching it (BR10.6), so the rule binds only
  once the launch composition root makes this call.
- **Launch checklist**: the third-party security test before launch covers this unit's routes and
  sign-in, and every high or critical finding is fixed or accepted with a written reason (NFR7.13;
  AC10.2.6).

## Changes after the Bolt 13 review (review-01 R-01 and R-02)

These are recorded here until `code-summary.md` reopens.

- **R-01, the import and launch commands now follow the command-channel rule.**
  - `ChangeService.importFile` and `ChangeService.launchLoad` (`changes/service.ts`) do this with
    `allow`, then `recordWrite` before each change is saved (a `beforeSave` hook in `proposeImport`
    and `loadLaunchData`).
  - The facade's `importFile` and `loadLaunchData` go through them. An import needs an active domain
    admin. The launch load needs an active account with ops and domain admin, on the command channel,
    and one entry per change.
  - `runLargeImport(unit, input)` and `runLaunchLoad(store, input, unit)` take a command unit, with no
    unchecked default. `scripts/rules-access/large-import.ts` passes `commandUnit` over the PostgreSQL
    access store.
  - New `scripts/rules-access/launch-load.ts` (`npm run rules-access:launch-load`) is the real launch
    load.
  - `load-sample` uses the new `runSampleLoad`. It is unchecked, writes no log entry and refuses the
    launch profile (`sampleLoadRefusal`).
  - The stale "Bolt 13 replaces the manual steps" comment in `import/launchLoad.ts` is corrected.
  - The test fixture `loadSampleLibrary` seeds the sample builder account (ops and domain admin) when
    the unit's access store is the in-memory one, and the test helper `freshUnit` seeds it too.
  - New tests: `tests/unit/rules-access/setup/importCommands.test.ts`. More cases were added in
    `tests/db/rules-access/launch.test.ts`: an inactive account, an account without the role, log
    entries before the import, and a log-write failure that stores nothing.
- **R-02, the launch rate-limit address rule fails closed.**
  - `readStaffAuthSettings` sets `requireClientAddress` in the launch profile.
  - The internal boundary then refuses a sign-in-limited request whose header is missing or over 64
    characters with `429 RATE_LIMITED`, instead of counting it in the shared `unknown` bucket. The
    other profiles are unchanged.
  - New tests in `routes/routes.test.ts` (launch with the header missing, too long and present, and
    one non-launch profile) and `auth/configAndScan.test.ts`.
  - CN-16's launch wording now states that the rule binds only when the launch composition root
    calls `readStaffAuthSettings`.
