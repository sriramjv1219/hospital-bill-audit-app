# Unit Test Instructions — rules-access (U9)

Run `nvm use` first (Node v24.19.0). Commands are unit-scoped; the whole-project check set is run at the end of each group.

## Unit tests (Jest, no database)

```bash
npx jest tests/unit/rules-access
```

With coverage for this unit:

```bash
npx jest tests/unit/rules-access --coverage --collectCoverageFrom='units/rules-access/**/*.ts'
```

## Database tests (Jest, throwaway Docker PostgreSQL)

Requires Docker Desktop running. The script starts a throwaway PostgreSQL on a non-default port with a random password and removes it on stop.

```bash
npm run test:db:up
npx jest --config jest.db.config.ts tests/db/rules-access
npm run test:db:down
```

## End to end (Playwright, with the fake provider)

```bash
npx playwright test tests/e2e/rules-access
```

## Whole-project checks (end of each group)

`npm ci`, `npm audit --audit-level=high`, `npm audit signatures`, exact-version check, accepted-findings check, `npm run lint`, format check, `npm run typecheck`, `npx jest --coverage` (80% line floor), OpenAPI check, Playwright, client-import guard.

## Data rules

Synthetic data only. Sample launch files are labelled "SYNTHETIC - NOT REAL DATA". No real or redacted bill, price list presented as real, identity or secret appears in any test, fixture or log.
