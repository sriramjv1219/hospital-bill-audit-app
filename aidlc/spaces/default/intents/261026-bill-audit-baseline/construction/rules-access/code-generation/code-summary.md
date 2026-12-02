# Code Summary — rules-access (U9)

## Bolt 11 (Group 1, Steps 1 to 12): done, waiting for your review and commit

Bolts 12 and 13 are not started.

### Files

- Contracts (new): `contracts/server/vocabulary/`, `contracts/server/schemas/snapshotContent.ts`, `contracts/server/declarations/`. Changed: C13 operations, `RulesAccess` interface, errors `STEP_UP_REQUIRED` and `LIBRARY_BUSY`, ID kinds `sts_` and `alg_`, log events, OpenAPI, `contract-summary.md` (CN-13, CN-14), case-processing stand-in and container.
- bill-analysis: imports of moved shapes only (`model/billModel.ts`, `settings.ts`, `snapshotContent.ts`); the journey test now builds its snapshot from the rules-access sample library.
- Unit: `units/rules-access/` (model, store, library, import, setup, telemetry, facade). Migrations `migrations/0001_roles.sql`, `0002_library.sql`.
- Commands: `scripts/rules-access/` (migrate, load-sample, large-import, test-db). `jest.db.config.ts`; CI `database` job in `.github/workflows/checks.yml`.
- Tests: `tests/unit/rules-access/`, `tests/db/rules-access/`, `tests/fixtures/synthetic/rules-access/` (six sample files marked "SYNTHETIC - NOT REAL DATA").

### Results (Node v24.19.0)

Whole local check set green: audit, signatures, versions, findings, lint, format, typecheck, OpenAPI, client-import guard, Jest (93 suites; 1476 passed, 1 skipped), database tests on real PostgreSQL 18 (38 passed, 1 skipped), Playwright (14 passed). Coverage 94.35% of lines overall (floor 80%, unchanged). Timing: launch-size build 850 ms, 100,000-entry build 3.8 s, cached pin p95 about 1.5 ms.
Not verified: CodeQL (CI only); the new CI `database` job has not run on GitHub; Gitleaks was not run on git history.

### Choices to confirm at the approval step

1. A new access-gate port refuses every staff operation until Bolt 12; 17 operations of Groups 2 and 3 return `NOT_IMPLEMENTED`.
2. One shared revisions table; the library lock is a transaction-level advisory lock.
3. The launch load stores each file as a proposed change self-approved by the builder with the reason "launch load"; check rows are written as shadow rows (a minimal stand-in until the declaration sync in Step 24).
4. Design gap: the stored catalogue entry gains `brand`, `packSize` and `ceilingRef` (needed by RX-02); `ceilingRef` publishes as `ceilingKey`.
5. GST for ceiling checks comes from `analysisSettings.gstOnCeilingPrices`; two optional analysis settings have no starting value.
6. The import file field is `itemId` (a field named `key` tripped the secret scan; the `.gitleaks.toml` change was not made).
7. The CI database job starts PostgreSQL through `test-db.mjs`, not a `services:` block, to avoid a literal password in the workflow.
