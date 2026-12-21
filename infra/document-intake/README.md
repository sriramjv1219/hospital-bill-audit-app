# document-intake infrastructure definitions

What the record store, the object store, the renderer host and the automatic checks are set up
with for document-intake (U3). Design: `aidlc/spaces/default/intents/261026-bill-audit-baseline/construction/document-intake/infrastructure-design/`.
Hosting is not decided, so nothing here is deployed yet; the same files drive the throwaway test
servers. No real bill goes to any environment until the founder has decided data residency and
hosting. Synthetic data only.

| Path                                             | What                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `roles.sql`                                      | `di_owner`, `di_web`, `di_worker` and `di_migrate`, with per-role timeouts and connection limits (R-05)      |
| `s3-policies/`                                   | the intake bucket's web and worker policies and its lifecycle rules (see its README)                         |
| `migrations/document-intake/`                    | the `document_intake` schema and grants, applied by `npm run document-intake:migrate`; never creates roles   |
| `renderer/launcher/hbc-renderer.slice`           | the host-wide memory cap for every renderer: `MemoryMax=8704M`, no swap (R-03)                               |
| `renderer/launcher/hbc-renderer-intake.socket`   | the intake socket, `MaxConnections=4`, equal to the permit count (R-02, R-03)                                |
| `renderer/launcher/hbc-renderer-intake@.service` | one renderer per intake connection, in the slice, stopped after 35 s (`RuntimeMaxSec=35`), no network (R-02) |

`renderer/launcher/install.sh` installs the slice first, then test-set-quality's socket and service and
the two intake units, and prints the SHA-256 of each unit file. Order on a host: slice and launcher
first, permit rows second (R-03).

## Migration 0001

`0001_schema_and_grants.sql` is not committed or deployed yet, so Group 1 added to it in place:
`uploaded_file.document_type` (the 14 types, default `unclassified-bill`), `type_source` (default
`none`) and `cleanup_pending` (R-04), beside the tables of the stores, the renderer permits and
tickets, the completion arrivals and the per-session rate count (`intake_rate_count`). Once it is
shipped, a file is never edited or renumbered.

## The automatic checks (`.github/workflows/checks.yml`, cicd-pipeline section 2)

- **`database` job:** an intake switch, set nightly and when a path under `units/document-intake/`,
  `migrations/document-intake/`, `tests/db/document-intake/`, `tests/unit/document-intake/`,
  `tests/fixtures/synthetic/document-intake/`, `scripts/document-intake/`, `infra/document-intake/` or
  `contracts/server/store/` changed; otherwise it reports "no intake paths changed". It starts the
  throwaway PostgreSQL and the S3-compatible server, sets up the intake bucket with these policies
  (`npm run test:s3:intake`, whose self-check fails the job), and runs `tests/db/document-intake`
  in band: migrations from empty, the role matrix, the store and lock, the permits across two pools,
  the rate count and the bucket. It removes the bucket's objects and both servers afterwards.
- **`renderer-checks` job:** also runs on changes under `units/document-intake/render/` and
  `contracts/server/renderer/`. The renderer lock covers `@neslinesli93/qpdf-wasm` 0.3.1 and
  `libheif-js` 1.23.7, and a step checks that both `.wasm` files and the LGPL notices are installed.
  The launcher install puts in all three new units and checks the intake socket is active. The
  intake-mode tests run in the container, child-process and launcher forms, and a missing form fails.
- **`checks` job:** `npm run renderer:build` runs before the unit and end-to-end tests, so the unit
  (the default C8 since Step 50) can cut files. Since Step 64 the document-intake end-to-end specs
  run on the skeleton's one server; the second server on port 3102 was folded in.

Secrets in CI are made in the run and never stored; no credential for a real environment exists yet.
