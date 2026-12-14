# test-set-quality (U10)

The Labelled Test Set: registering test bills, their consents and the founder's residency
decision, redacted page uploads checked by a sandboxed renderer, the identifier check, blind
labelling by two staff members and reconciliation, and the coverage report. It is the C14
interface (`contracts/types/interfaces/units.ts`) and the test-set C2 routes under `/internal/api`.
Groups 1 and 2 (Bolts 24 and 25) are built: the register, uploads, labels and the renderer, then
withdrawal, the beta hand-over sink with its quarantine and redaction, the three jobs and the
restore logic. Accuracy runs, promotion, the dashboard and exports (Bolt 26) answer
`NOT_IMPLEMENTED` until their steps.

**No real data, ever.** Every file, test, fixture, log and screenshot of this unit uses made-up
(synthetic) values only, marked with `SYNTHETIC_NOTICE` (`contracts/server/vocabulary/testSet.ts`).
Real patient bills, including redacted ones, are never placed in the repository or anywhere the AI
coding assistant can read. No real bill goes to any environment until the founder has recorded the
residency decision and hosting is chosen. No password, key or connection string is ever committed.

## Layout

Every server module imports `boundary.ts` (which imports `server-only`).

| Folder or file | What it holds                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `index.ts`     | `createTestSetQuality(deps)`: the C14 facade, the health check and the test set-up hook                             |
| `run.ts`       | what every operation does around its work: the store-closed switch, strict input, `authorize`, the request log line |
| `register/`    | test bills, consents, the residency decision, listing and the coverage report                                       |
| `uploads/`     | upload sessions in 4 MiB chunks, completion with the content checks, page serving and on-demand pictures            |
| `labels/`      | the identifier check, blind labels, differences and reconciliation                                                  |
| `withdrawal/`  | withdrawal of one bill or every bill of a consent: content deleted at once, backups expire within 30 days           |
| `sink/`        | the beta hand-over sink (C6 `BetaHandoverSink`), the quarantine view of beta originals and saving a redaction       |
| `jobs/`        | the hourly quarantine sweep and withdrawal retry, and their counts; `render/renderJob.ts` is the 60 s render job    |
| `restore/`     | steps 2 to 6 of the restore checklist (`scripts/test-set-quality/restore.ts` runs them)                             |
| `health/`      | the health check: `SELECT 1` and `health/probe`, 1 s each, worked out at most every 30 s                            |
| `routes/`      | the C2 route handlers (`TEST_SET_ROUTES`), built with rules-access's `internalBoundary`                             |
| `model/`       | entities, the bill state machine, coverage, residency, label line IDs, differences and settlements                  |
| `store/`       | the store port, the in-memory store, the PostgreSQL store (`store/pg/`, one client per role) and the migrator       |
| `files/`       | the file-area port, key forms, the 95% quota check, the in-memory store and the S3 clients (`files/s3/`)            |
| `render/`      | the renderer protocol, the pool, and the two transports (`render/transports/`, the only place that opens processes) |
| `telemetry/`   | the validated log labels                                                                                            |
| `config.ts`    | every `TEST_SET_*` environment name, read once at start-up                                                          |

The unit imports only `contracts/**`; `routes/` may also import `@/units/rules-access/routes/boundary`.
`pg` only in `store/pg/` and `store/migrate.ts`; `@aws-sdk/client-s3` only in `files/s3/`. ESLint
enforces all of this (`eslint.config.mjs`).

## Environment

| Name                                                                                             | Process | Meaning                                                         |
| ------------------------------------------------------------------------------------------------ | ------- | --------------------------------------------------------------- |
| `TEST_SET_PROCESS`                                                                               | both    | `web` (default) or `worker`                                     |
| `TEST_SET_APP_DATABASE_URL`                                                                      | web     | the app role's database URL                                     |
| `TEST_SET_JOB_DATABASE_URL`, `_EXPORT_`, `_RENDER_`                                              | worker  | the worker roles' database URLs                                 |
| `TEST_SET_FILE_WEB_ACCESS_KEY_ID`, `TEST_SET_FILE_WEB_SECRET_ACCESS_KEY`                         | web     | the web file credential                                         |
| `TEST_SET_FILE_{JOB,EXPORT,RENDER}_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY`                       | worker  | the worker file credentials                                     |
| `TEST_SET_S3_ENDPOINT`, `TEST_SET_S3_REGION`, `TEST_SET_PAGES_BUCKET`, `TEST_SET_WORKING_BUCKET` | both    | the file area; the four come together                           |
| `TEST_SET_PAGES_QUOTA_BYTES`, `TEST_SET_WORKING_QUOTA_BYTES`                                     | both    | bucket quotas; new pages are refused at 95%                     |
| `TEST_SET_RENDERER_TRANSPORT`, `TEST_SET_RENDERER_SOCKET`                                        | both    | `child` (default) or `socket` with an absolute socket path      |
| `TEST_SET_STORE_CLOSED`                                                                          | both    | `1`: every route answers `STORE_UNAVAILABLE`, health `degraded` |
| `TEST_SET_MIGRATION_DATABASE_URL`                                                                | none    | the migration owner: the migration command only                 |

**Credential refusal.** Start-up refuses any credential the process does not hold (the web
process holds only the app role and the web file credential; the worker holds the job, export and
render ones), the migration owner's URL in any running process, and half a file credential. A
refusal names the variable, never its value.

**Store-closed switch.** `TEST_SET_STORE_CLOSED=1` is read once at start-up. Every operation then
answers `STORE_UNAVAILABLE` before reading anything, and the health route answers `degraded`.

**Residency decision.** No consented bill can be registered or uploaded until a decision is in
force (`REAL_BILLS_NOT_ALLOWED`). Recording one needs ops with a recent second factor; until
CN-TQ5 is built in rules-access the container refuses it with `STEP_UP_REQUIRED`. The test set-up
decision (`recordTestSetupDecision`) has no route and is refused when `NODE_ENV=production`.

## The renderer

PDF pages are checked and drawn in a separate process (`renderer/`, pdf.js 6.5.438 legacy build and
`@napi-rs/canvas` 1.1.1, 150 dpi, at most 4,000 pixels a side). Build the bundle with
`npm run renderer:build`; it prints the bundle's SHA-256 (`renderer-bundle.tgz` is byte-identical
from the same sources). `npm run renderer:lock` checks the pins and that the canvas is the only
native module.

| Form      | Where                                       | Isolation                                                                                                               |
| --------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| child     | developer machine, unit and E2E tests       | empty environment, Node permission model (read the bundle and its two packages only), add-ons allowed, 512 MiB heap     |
| container | `renderer/Dockerfile` (digest-pinned bases) | network none, 1 GiB memory without swap, read-only, no capabilities, at most 64 processes, unprivileged user            |
| launcher  | `renderer/launcher/` (Linux with systemd)   | socket-activated `hbc-renderer@.service` under its own user, no network, memory limit; the app talks only to the socket |

`sudo renderer/launcher/install.sh renderer-bundle.tgz [app-user]` installs the launcher and prints
the SHA-256 of the bundle and of both units; renderer-checks records them in `renderer-tested.json`.

## Commands

```bash
npm run test-set-quality:migrate      # needs TEST_SET_MIGRATION_DATABASE_URL in your shell
npm run test-set-quality:fixtures     # rewrites tests/fixtures/synthetic/test-set-quality (add --check to compare)
npm run test:s3:up / test:s3:down     # the local S3-compatible server (RustFS 1.0.7, pinned by digest)
npm run renderer:build / renderer:lock / test:renderer
npm run test-set-quality:restore -- --backup-at <ISO time> --access-log <file>   # see below
```

## Jobs

The container registers three jobs with the contracts job runner (`contracts/server/jobs`):
`test-set-quarantine-sweep` and `test-set-withdrawal-retry` every hour, `test-set-render` every
60 s. `startJobDriver(runner)` (`contracts/server/jobs/jobDriver.ts`) ticks the runner every minute;
a tick never waits for a job and a running job is never started twice. No process starts the driver
yet: the worker process that will is chosen with hosting. With the store closed every job does
nothing. Each run logs one `test-set.job` line with counts only.

| Job                         | What it does                                                                                                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-set-quarantine-sweep` | deletes beta originals past their 7 days, abandoned uploads, expired exports and orphan objects older than 1 hour; drops closed rows; raises `alert.test-set.quarantine-past-due`       |
| `test-set-withdrawal-retry` | retries queued file deletions in batches of 500 (at most 20,000 a run), completes withdrawals with nothing left to delete, raises `alert.test-set.withdrawal-incomplete` after 24 hours |
| `test-set-render`           | claims a PDF beta original (a 10-minute claim, at most 3 attempts), draws its pages into the quarantine area for the redaction view                                                     |

## Restore (synthetic stores only)

`npm run test-set-quality:restore` runs steps 2 to 6 of the restore checklist
(reliability-design section 8) after a person has restored the database and file backups (step 1).
Until hosting is chosen it is run against synthetic stores only (the local test database and the
local S3-compatible server), never against anything holding a real bill.

1. Close the store: set `TEST_SET_STORE_CLOSED=1` on every process. The command refuses to run
   without it in its own environment.
2. Give it, through the environment only, `TEST_SET_APP_DATABASE_URL`, `TEST_SET_JOB_DATABASE_URL`,
   the four `TEST_SET_S3_*` / bucket names and the job file credential
   (`TEST_SET_FILE_JOB_ACCESS_KEY_ID`, `TEST_SET_FILE_JOB_SECRET_ACCESS_KEY`).
3. Run it with the backup's time and a JSON-lines copy of the access log taken since then:

   ```bash
   TEST_SET_STORE_CLOSED=1 npm run test-set-quality:restore -- \
     --backup-at 2026-12-01T02:00:00Z --access-log ./synthetic-access-log.jsonl
   ```

   It re-applies every withdrawal and deletion event, applies the withdrawals the access-log copy
   records after the backup, deletes each bill awaiting redaction whose original is gone (a
   `lost-in-restore` deletion event), returns to `awaiting-check` every in-set real bill checked
   after the backup, and deletes every object no row names and everything under `exports/`. It prints one line of
   counts and nothing else.

4. Open the store again by hand (step 7): remove `TEST_SET_STORE_CLOSED` and restart.
