# document-intake (U3)

Receives a family's files in chunks, cuts them into one-page parts in the isolated renderer, keeps
the records the checks need, and deletes every original once it has been read. It is the only unit
that ever holds an original file. Design: `aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/document-intake/`.

Synthetic, script-generated files only, in every environment and every test. No real bill, including
a redacted one, is ever placed in this repository, a fixture, CI, a developer machine or any
environment.

## Build state

Groups 1 to 3 of the code generation plan are built. Group 1 (Bolt 27): the bill stage, real
uploads and limits, the stores, the renderer permits and the renderer's intake modes. Group 2
(Bolt 28): document types, resumable uploads and CN-DI1. Group 3 (Bolt 29): protected PDFs,
reading results, page order, re-uploads and the page prompts.

| Part                                                                                   | Folder       |
| -------------------------------------------------------------------------------------- | ------------ |
| Configuration, the credential refusal and the C8 wiring switch                         | `config.ts`  |
| Pure data model: states, limits, formats, answers by state, placement, title words     | `model/`     |
| Pure type rules (BR6.1 to BR6.7): suggestion, correction scope, titles, Keep, confirm  | `model/`     |
| Record store port, in-memory store, PostgreSQL store, permits, arrivals and rate count | `store/`     |
| Byte store port, keys, in-memory byte store, S3 adapter                                | `files/`     |
| Renderer permits, the intake renderer client and its three transports                  | `render/`    |
| Bill stage, announce, chunks, completion, removal, listing, session deletion, service  | `uploads/`   |
| The family's type correction by scope, and Keep (W6, W7 step 3)                        | `types/`     |
| Protected PDFs: the password attempt by state (W5)                                     | `uploads/`   |
| Pages for reading, page images, reading results, skip (W8, W9, W12)                    | `reading/`   |
| The bill model's inputs and results for case-processing (W11; CN-DI1)                  | `reading/`   |
| The page prompts of the checklist, first form (W13; BR7.5)                             | `checklist/` |
| `releaseOriginal`, first form (no beta hand-over yet)                                  | `deletion/`  |
| Closed-list log lines and the burst label                                              | `telemetry/` |
| The dev and E2E profile `createDocumentIntake` (the unit's composition point)          | `index.ts`   |

Every C8 operation is built. The not-a-hospital-document flag, the refinement from printed titles
and the page order run once every page of a document has a reading result (`recordReadResults`).
The duplicate-page and summary-bill prompts, the checklist items, the beta hand-over, session
deletion that waits for writes under way, and the clean-up job come with Group 4.

The password route (`POST /api/uploads/{fileId}/password`) reads the raw request bytes and takes the
password's bytes out of them before anything is decoded (`contracts/server/routes/passwordBody.ts`),
so the password never becomes a string. It goes only to the renderer's standard input after the
4-byte length, and every buffer that held it is overwritten when the call ends. A wrong password
counts only in `wrongPasswordCount`, never as a split attempt; the fifth refuses the file with
PASSWORD_ATTEMPTS_USED and deletes its bytes.

CN-DI1 changed the reader's layout rule (`reader/src/layout.ts`: `printedTitle` on page 1 and
`contentFound`) and bill-analysis's builder, so the check-logic digest moved from
`12162b7223e788560bac2d0cc96e7aa56cbe76806a09089c389a8df6c78e5736` to
`84463d0d0b0e9579162ef34cb1e94933edf26b6c4358bd986fee86fd293888bf`. An accuracy run on the
Labelled Test Set must pass before this change goes live (NFR16.1); none has been run.

## The unit is the container's C8 since Step 50

The contracts container (`contracts/standins/container.ts`) wires this unit's dev and E2E profile
(in-memory stores, child-process renderer) as C8. The contracts stand-in it replaced was deleted in
Step 64. The container also registers the clean-up job `document-intake-sweep` on the job runner
(Q11 A, until case-processing takes it in Bolt 31), and `instrumentation.ts` starts the contracts
job driver over that runner in the dev and E2E (`skeleton`) profile only
(`contracts/standins/devJobDriver.ts`; never in `launch`, during `next build` or under Jest), so
the sweep runs every 5 minutes there. The container asks the `SessionLiveness` stand-in (which reads
session-privacy's stand-in) whether a session has ended, and, with the closed beta on, hands
originals to test-set-quality's `acceptBetaOriginal` with consent from the `BetaConsentLookup`
stand-in.

| `DOCUMENT_INTAKE_WIRING` | C8 in the container                                                       |
| ------------------------ | ------------------------------------------------------------------------- |
| unset or `unit`          | this unit's dev and E2E profile: in-memory stores, child-process renderer |
| anything else            | refused at start-up, naming only the variable                             |

Any other value stops start-up, naming only the variable. The unit, contract and end-to-end tests
cut uploads with the built renderer bundle (`npm run renderer:build`). The recorded reader outputs of
the two skeleton fixtures are also keyed by the parts the renderer cuts from them, and the Bolt 29
demo bill has its own (`units/bill-analysis/reading/recordings.ts`;
`tests/renderer/document-intake/recordingKeys.test.ts` checks the keys). The unit's end-to-end checks
(`tests/e2e/document-intake/`) run against the skeleton's one server on port 3100; the second server
on port 3102 was folded into it in Step 64.

## Process kinds

| `DOCUMENT_INTAKE_PROCESS` | Holds                                                               | Does                                                    |
| ------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------- |
| `web` (default)           | `di_web`, the web object-store credential (no listing), probe token | the C1 upload routes, completion and the renderer calls |
| `worker`                  | `di_worker`, the worker object-store credential (listing, no put)   | the clean-up job (a later group)                        |

The migration login `di_migrate` is held by the migration command only, never by a running process.

## Profiles

- **Dev and E2E** (`createDocumentIntake()` in `index.ts`): the in-memory record store, the
  in-memory byte store, 4 in-memory renderer permits, the in-memory rate count and the
  child-process renderer. Tests may replace any part (`IntakeProfileOptions`). Synthetic data only;
  nothing leaves the process except the renderer's own child process.
- **Production**: the PostgreSQL store, permits, arrival log and rate count (`store/pg/`) and the
  S3 byte store (`files/s3/`), one client per process kind. Its composition waits for hosting; it is
  not wired yet.

## Renderer forms

The renderer (`renderer/`, bundled by `npm run renderer:build` into `renderer/dist/renderer.mjs`)
reads one request and one file on its standard input and answers on its standard output. The intake
modes are `intake-inspect` and `intake-cut`; the password, when there is one, follows the request
header on standard input and is never an argument.

| `DOCUMENT_INTAKE_RENDERER_TRANSPORT` | Form                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `child` (default)                    | a child process under `--permission`, reading only the bundle and its pinned packages, an empty environment, a 512 MiB heap (dev, CI)          |
| `container`                          | `docker run` of the renderer image: no network, read-only root, no inherited environment, a 1 GiB memory limit                                 |
| `socket`                             | the systemd launcher's intake socket (`hbc-renderer-intake.socket`, at most 4 connections, each renderer stopped after 35 s, in the slice cap) |

qpdf (Apache-2.0) and libheif (LGPL-3.0) run as WebAssembly inside the renderer. qpdf.js reads
`process.binding("constants")` while it loads, so `renderer/src/intake/qpdfLoad.ts` answers that one
name, refuses every other, and restores `process.binding` afterwards (founder decision, Step 15). Both
builds are pinned by version, integrity hash and file hash.

## Usage reporting

Next.js usage reporting stays off on every machine, build server and host: set
`NEXT_TELEMETRY_DISABLED=1` (NFR21.1). Neither store client sends usage data, and the WebAssembly
builds run inside the renderer, which has no network.

## Environment

Read only through `config.ts`. Values come from the environment, filled from the platform's secret
store; never from a file in the repository. A process refuses to start with a credential it does not
need.

| Name                                                                                         | Process             | Meaning                                                     |
| -------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------- |
| `DOCUMENT_INTAKE_PROCESS`                                                                    | both                | `web` (default) or `worker`                                 |
| `DOCUMENT_INTAKE_WEB_DATABASE_URL`                                                           | web                 | `di_web`, with `sslmode=verify-full`                        |
| `DOCUMENT_INTAKE_WORKER_DATABASE_URL`                                                        | worker              | `di_worker`, with `sslmode=verify-full`                     |
| `DOCUMENT_INTAKE_MIGRATION_DATABASE_URL`                                                     | migration step only | `di_migrate`; a running process refuses it                  |
| `DOCUMENT_INTAKE_S3_ENDPOINT`, `DOCUMENT_INTAKE_S3_REGION`, `DOCUMENT_INTAKE_BUCKET`         | both                | the intake bucket; the three come together                  |
| `DOCUMENT_INTAKE_FILE_WEB_ACCESS_KEY_ID`, `DOCUMENT_INTAKE_FILE_WEB_SECRET_ACCESS_KEY`       | web                 | put, get and delete on `intake/*`, no listing               |
| `DOCUMENT_INTAKE_FILE_WORKER_ACCESS_KEY_ID`, `DOCUMENT_INTAKE_FILE_WORKER_SECRET_ACCESS_KEY` | worker              | get, delete and listing                                     |
| `DOCUMENT_INTAKE_BUCKET_QUOTA_BYTES`                                                         | both                | the planned quota, for the 80% alert                        |
| `DOCUMENT_INTAKE_RENDERER_TRANSPORT`                                                         | both                | `child` (default), `socket` or `container`                  |
| `DOCUMENT_INTAKE_RENDERER_SOCKET`                                                            | both                | the intake launcher's socket, socket form only              |
| `DOCUMENT_INTAKE_PERMITS`                                                                    | both                | 4 by default; checked against the permit rows               |
| `DOCUMENT_INTAKE_PROBE_TOKEN`                                                                | web                 | the probe session's secret (R-06)                           |
| `DOCUMENT_INTAKE_BETA`                                                                       | both                | `1` turns the closed beta on; refused in the launch profile |
| `DOCUMENT_INTAKE_WIRING`                                                                     | both                | `unit`, the default and only value since Step 64            |

## Schema and roles

- Roles, logins and passwords: `infra/document-intake/roles.sql`, run by whoever provisions the record
  store (and by the database tests on their throwaway server). Migrations never create roles (R-05).
- Schema: `migrations/document-intake/`, applied by `npm run document-intake:migrate` with
  `DOCUMENT_INTAKE_MIGRATION_DATABASE_URL`, through the shared runner
  `contracts/server/store/migrate.ts`. Shipped files are never renumbered or edited.

## Tests

Synthetic, script-generated files only (`npm run document-intake:fixtures`). Before any `npm`
command run `nvm use`, and keep `NEXT_TELEMETRY_DISABLED=1`.

| Suite                        | Command                                                                                                                                   | Needs                                                                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| unit, business logic, routes | `npx jest tests/unit/document-intake`                                                                                                     | nothing                                                                                                                      |
| database and bucket          | `npm run test:db:up && npm run test:s3:up && npm run test:s3:intake`, then `npx jest --config jest.db.config.ts tests/db/document-intake` | Docker; stop with `npm run test:s3:intake -- down`, `npm run test:s3:down`, `npm run test:db:down`                           |
| renderer, intake modes       | `npm run renderer:build`, then `npx jest -c jest.renderer.config.ts tests/renderer/document-intake`                                       | the container form needs Docker, the launcher form Linux with systemd; each skips with its reason when missing (fails in CI) |
| end to end                   | `npm run renderer:build`, then `npx playwright test tests/e2e/document-intake`                                                            | the production build (Playwright starts the one server)                                                                      |

## Group 4: deletion, the clean-up job, the beta, the probe and alerts

- **Release and session deletion** (`deletion/release.ts`, `deletion/session.ts`): the file's bounded
  key space goes first and the records last; a release checks that nothing is left under the file
  (a listing, or a read-back where the credential cannot list). A late chunk answers SESSION_INVALID
  while a session's deletion is under way and NOT_FOUND after it.
- **The clean-up job** (`jobs/sweep.ts`): every 5 minutes; ended sessions, the 24-hour cap, stuck
  cuts, `cleanupPending` files, keys no record needs, expiry, and the health gauges.
- **The closed beta** (`deletion/beta.ts`, `deletion/codes.ts`): off by default and refused in the
  launch profile; the reference codes are kept until confirmed shown. Each try's 30 s wait is
  cleared as soon as the try ends, so it never keeps a process alive.
- **The probe** (`scripts/document-intake/probe.ts`, `npm run document-intake:probe`): needs
  `PROBE_BASE_URL` and `DOCUMENT_INTAKE_PROBE_TOKEN` from the secret store, and refuses to run
  without them. The route `POST /api/probe/session` answers NOT_FOUND without the token.
- **Alerts** (`monitoring/alerts/document-intake.yml`): rules (a) to (l), checked by
  `scripts/document-intake/check-alerts.ts` over the shared evaluator `scripts/lib/check-alerts.ts`.
- **Start-up** (`startup.ts`): `intakeStartupChecks` refuses the launch profile without a residency
  decision in force, with the test set-up decision, or with the beta on; the production wiring
  that passes the decision in is not built yet.
- **The marker test** (`tests/unit/document-intake/marker/`): runs in the Jest job with the built
  renderer bundle.
