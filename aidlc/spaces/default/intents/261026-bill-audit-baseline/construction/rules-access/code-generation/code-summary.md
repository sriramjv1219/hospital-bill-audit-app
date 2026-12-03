# Code Summary — rules-access (U9)

## Bolt 11 (Group 1, Steps 1 to 12): committed (eb04f9f)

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

## Bolt 12 (Group 2, Steps 13 to 20): done, waiting for your review and commit

Staff sign-in, roles and the access log (US10.2). The deny-all gate is replaced; the 11 Group 2 operations of C13 work (`signIn`, `signOut`, `requireRole`, `logAccess`, `authorize`, `addAccount`, `setRoles`, `deactivateAccount`, `activateAccount`, `listAccounts`, `readAccessLog`). The six Group 3 operations still answer `NOT_IMPLEMENTED`. Bolt 13 is not started.

### Files

- Contracts (CN-15 in `contract-summary.md`, with the new C2 paths): the error code `RATE_LIMITED` (429) and its text, `ACCESS_LOG_CHANNELS`, the events `accesslog.entry` and `auth.sign-out`, the steps `access-log-relay` and `access-log-retention`, the access-log log fields, `newSecretToken()`, the bodies `AddAccountBody`, `SetRolesBody` and `AccountRefBody`, and the container's internal access (from `STAFF_*`, seeds `SKELETON_STAFF_ACCOUNTS` in skeleton and test only) with its two jobs. OpenAPI: `scripts/openapi/internalPaths.ts`, `build.ts`, `openapi/internal-api.json` regenerated.
- Migration `migrations/0003_access.sql`: accounts, sessions, login states, the access log with its outbox, rate counters, and the retention function owned by the retention role.
- Unit `units/rules-access/`:
  - `model/access.ts`
  - `store/` (`accessStore.ts`, `memoryAccessStore.ts`, `pgAccessStore.ts`)
  - `accesslog/` (entry checks and writer, audit relay, retention job, rate limits)
  - `auth/` (settings, sealed cookies, sessions, gate, accounts, sign-in core, OpenID Connect flow, `internalAccess.ts`)
  - `setup/accounts.ts`, `setup/skeletonAccounts.ts`
  - `routes/` (internal boundary, cookies, handlers)
  - the facade, the access gate and telemetry updated.
- Routes: `app/internal/api/` with 10 route files: `auth/sign-in`, `auth/callback`, `auth/step-up`, `auth/sign-out`, `health`, `accounts`, `accounts/roles`, `accounts/deactivate`, `accounts/activate`, `access-log`.
- Command: `scripts/rules-access/first-account.ts` (`npm run rules-access:first-account`).
- Config: `next.config.ts` (`transpilePackages` for openid-client, oauth4webapi and jose), `package.json` (one script), `playwright.config.ts` (the fake provider as a second web server, and staff settings for the app), `.env.example` (placeholders only).
- Tests:
  - `tests/unit/rules-access/` in `model/`, `store/`, `accesslog/`, `auth/`, `setup/` and `routes/`
  - `tests/db/rules-access/accessMigrations.test.ts` and `accessStore.test.ts`
  - `tests/e2e/rules-access/staffSignIn.spec.ts`
  - `tests/fixtures/synthetic/rules-access/fakeProvider.ts` and `fakeProviderServer.ts`: a local fake provider with invented identities only

### Results (Node v24.19.0)

| Check | Result |
|---|---|
| `npm ci` | Passed |
| `npm audit --audit-level=high` | Passed: no high or critical findings; 24 moderate, reported only |
| `npm audit signatures` | 731 packages verified |
| Exact versions | Passed |
| Accepted findings | 2, both current |
| Lint, format check | Clean |
| Type check (`next typegen && tsc --noEmit`) | Clean |
| OpenAPI check | Documents match |
| Client-import guard | Holds |
| Jest | 103 suites; 1604 passed, 1 skipped |
| Coverage | 92.68% of lines (floor 80%, unchanged) |
| Database tests on real PostgreSQL (Docker) | 6 suites; 69 passed, 1 skipped |
| Playwright, fresh build (`CI=1`) | 24 passed: 14 skeleton and 10 staff sign-in, on phone and desktop |

The skipped tests are the opt-in 100,000-entry timing tests of Bolt 11.

The Bolt 12 demo passes through the browser:
- A signed-out request is refused.
- A sign-in with a second factor is allowed.
- The access is logged.
- A cross-site POST is refused.

The builder commands were run against the test database:
- `migrate` applied 0001 to 0003.
- `first-account` created one ops account, and refused a second run.
- `--recover` replaced the subject, and refused an unknown staff ID.
- `load-sample` loaded the sample library.

Secret scan (`gitleaks dir`): no findings in source. The 12 findings are all in the generated `.next/` build output, which is gitignored.

**Not verified:**
- CodeQL (CI only).
- The CI jobs on GitHub.
- `large-import` was not run after its fix.
- No real identity provider: the provider choice is still open (C4).
- The internal screens do not exist yet (internal-ui, U11). After sign-in, the browser lands on `/internal`, which shows the not-found page.

### First-account command (builder's machine only)

1. Apply the migrations with the migration owner's credential:

   ```
   RULES_ACCESS_MIGRATION_DATABASE_URL=... npm run rules-access:migrate
   ```

2. Create the first ops account with the set-up role:

   ```
   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:first-account -- --name "Display name" --issuer https://<provider issuer> --subject <provider subject>
   ```

   - It is refused once any account exists.
   - It prints the staff ID and your machine login, never the subject.
   - It writes an `account-added` entry marked `command`, with no staff ID.

3. To recover a lost identity of an ops account:

   ```
   RULES_ACCESS_SETUP_DATABASE_URL=... npm run rules-access:first-account -- --recover --staff stf_... --subject <new subject>
   ```

   This ends that account's sessions and logs `subject-replaced`.

Set both connection strings in your shell for the run only, and never commit them.

### Choices to confirm at the approval step

1. **New typed answer `RATE_LIMITED`** (429; CN-15). Limits:
   - 10 sign-in requests a minute per client address;
   - 120 API requests a minute per session;
   - refused sign-ins that match no account are logged at most 100 times a day per address.

   The counter key is an HMAC under the cookie key, not a plain hash. Without `STAFF_CLIENT_ADDRESS_HEADER`, all addresses share one bucket. The health route and sign-out are not rate limited.
2. **Audit relay runs every 60 s**, not 10 s, because 60 s is the JobRunner minimum. The retention run is recorded as the `accesslog.retention` log event, not as an access-log row, because there is no fixed action for it.
3. **Account IDs travel in request bodies**, never in paths. Sign-out answers 204 and gives the provider's end-session address in a `Link` header. `STEP_UP_REQUIRED` names the step-up route in a `Link` header. A failed callback answers JSON 401, as C2 shows.
4. **Cookies:**
   - `hbc_staff` uses `Path=/internal` and `Max-Age` 8 hours, and is always `Secure`.
   - `hbc_staff_login` uses `Path=/internal/api/auth` and 10 minutes, and is cleared on every callback.
   - A cross-site request never clears either cookie, because cookies are sent only after the Origin check passes.
5. **The C13 `signIn` makes a session but never returns its cookie.** The callback route sets the cookie from the same core call.
6. **When no secret is configured**, the provider client is public (PKCE, no secret). Secrets are read from the environment as the secret-store injection; rules-access cannot import bill-analysis's `SecretStore`.
7. **Step-up** accepts `auth_time` within 120 s. A sign-in accepts it within 300 s. The clock allowance is 60 s.
8. **Return paths** must match `/internal` plus up to three lowercase segments, never `/internal/api`. Anything else returns to `/internal`.
9. **Sign-out ends the session even when the log write fails.** In that case it answers 503 `STORE_UNAVAILABLE` and still clears the cookie. Deactivating an inactive account, or activating an active one, gives `VALIDATION_FAILED`.
10. **The skeleton seeds `SKELETON_STAFF_ACCOUNTS`**, in the skeleton and test profiles only. Anonymising (NFR8.3) is not built.
11. **Changes outside Bolt 12's own files:**
    - `transpilePackages` in `next.config.ts`, so Jest loads the ES-module-only sign-in library.
    - The `DENY_ALL_GATE` is removed.
    - A Bolt 11 migration test that forbade any delete grant now allows one, to the retention role only.
    - **Bolt 11 defect fixed:** the four builder commands (`migrate`, `load-sample`, `large-import`, `first-account`) failed at start, because tsx runs them as CommonJS and they used top-level await. Each now runs inside a `main()` function.
12. **The C2 error list in `contract-summary.md`** now also names `STEP_UP_REQUIRED` and `LIBRARY_BUSY`. CN-14 had added them to the generated document only.

## Founder's answers to the choices (2026-12-03)

Bolt 11 choices 1 to 7 and Bolt 12 choices 2 to 9, 11 and 12 are confirmed as written. Two Bolt 12 choices are confirmed with a change, both carried into Bolt 13:

- **Bolt 12, choice 1:** the rate limits and `RATE_LIMITED` are confirmed. In addition, the app refuses to start in the launch profile when `STAFF_CLIENT_ADDRESS_HEADER` is not set, so the shared fallback limit can never apply on the live site.
- **Bolt 12, choice 10:** `SKELETON_STAFF_ACCOUNTS` is confirmed. NFR8.3 (anonymise a deactivated account: ops-only, step-up, logged, reactivation refused) is added to Bolt 13. This changes the plan, so the plan needs a fresh approval before Bolt 13 starts, and the new operation gets a contract change note.

Still to do before launch: set the two optional analysis settings without a starting value (most consultant visits per day, repeat-test window), from Bolt 11 choice 5.
