# Tech-Stack Decisions — rules-access (U9)

These are the technology choices this unit adds to the existing stack. The base stack is not reopened: TypeScript in `strict` mode, Next.js 16.4.3, React 19.3.0 and Node v24.19.0 (`aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`), and the tools the contracts unit and bill-analysis already chose (zod, Jest, Playwright, fast-check, the allow-list logger). Free and open-source tools are preferred; where only a paid option exists, it is said so.

## Sources

- Requirements this stack must meet: `security-requirements.md`, `performance-requirements.md`, `scalability-requirements.md`, `reliability-requirements.md` and `observability-requirements.md` in this folder.
- What the unit does: `construction/rules-access/functional-design/functional-spec.md` and `rules.md`.
- Inception requirements NFR13, NFR20, NFR21: `inception/requirements-analysis/requirements.md`.
- The contracts unit's stack: `construction/contracts/nfr-requirements/tech-stack-decisions.md`; bill-analysis's: `construction/bill-analysis/nfr-requirements/tech-stack-decisions.md`.
- Answers Q1 to Q6 in `nfr-requirements-questions.md` in this folder.

## Decisions

| ID | Decision | Rationale | Alternatives rejected | Requirements met |
|---|---|---|---|---|
| TS-1 | The library, accounts and access log are held in a relational, PostgreSQL-compatible store with real transactions, unique constraints and a restricted application role (no update or delete on the log); a daily retention job runs under a second role that can delete only access-log rows older than 180 days (security NFR7.8). The product and host are chosen with hosting (OQ2); several have free plans. | Atomic publishing of a library version (BR3.5), one account per identity, an append-only log and exact history are simple guarantees in this kind of store (Q6 A). | A document store (unique keys and one-version-per-change harder to hold exact); files in the repository (needs our own locking and bypasses approval) | NFR3.4, NFR7.8, NFR15.1 |
| TS-2 | Staff sign in with OpenID Connect, authorization-code flow with PKCE (S256), through the `openid-client` library (MIT licence), with the checks of security NFR7.2, NFR7.5 and NFR7.14. The provider must make a second factor mandatory and return `amr` and `auth_time`, and must allow `prompt=login` and `max_age`. Candidates, each to be verified in Infrastructure Design before it is chosen (none is assumed to qualify yet): the free plan of Auth0; the free tier of Microsoft Entra ID; Cloudflare Access only if its OpenID Connect output is shown to carry the claims. A self-hosted provider such as Keycloak is not a candidate for 'no credentials kept by us': it would hold staff credentials and need its own server and patching, so it is chosen only if the founder explicitly accepts that. | A maintained standard client, no credentials kept by us, and the second factor enforced by a specialist (Q1 A). | Our own passwords, one-time codes or passkeys (we would keep staff credentials; also changes the approved C4); a social sign-in whose second factor we cannot see | NFR7.2, NFR7.3, NFR7.14 |
| TS-3 | The staff cookie token is 32 random bytes from Node's cryptographically secure generator; the store keeps its SHA-256 (Node's built-in crypto). No session library is added. | Dependency-free and small; the hash-only store follows NFR7.4. | A session framework (new dependency for one cookie) | NFR7.4 |
| TS-4 | The snapshot serialiser, the checksum and the canonical key order are written in the unit: JSON with object keys sorted and arrays in key order, hashed with Node's built-in SHA-256. No canonicalisation library is added. | About thirty lines, exactly specified by BR5.9, and byte-for-byte testable. | A canonical-JSON package (a dependency for a rule this small) | NFR6.1, NFR7.12 |
| TS-5 | The process cache is a small least-recently-used map in the unit, bounded by label count and bytes (8 labels, 256 MB), held in the worker, the long-lived process that makes every pin. No cache service. | Snapshots are immutable by label, so a plain in-process cache is correct; the worker is long-lived (D-UG3), so the cache and the store-down fallback work even if the family side runs on short-lived instances (Q4 A). | A shared cache service (extra cost and moving part for two to five users); a cache in short-lived request handlers (cold on most calls) | NFR1.1, NFR3.1, NFR14.2 |
| TS-6 | Rate limits (NFR7.11) are counted in the store with a fixed time window per client address or staff session, so they hold across processes. | Correct on any host with no extra service. | An in-memory counter (wrong with several processes); a paid gateway feature | NFR7.11, NFR14.4 |
| TS-7 | Input is validated with zod strict schemas (already in the contracts unit), including the import file, the change set and the snapshot file. | One validation tool across the project; unknown fields refused. | A second validation library | NFR7.7 |
| TS-8 | The first-account and recovery set-up command (BR9.3, BR9.9), the large-file import (security NFR7.7) and the deployment-step declaration sync (BR4.2 c) are Node scripts run by the builder from a machine with access to the store, with the store credentials in the environment from the secret store, using the same validation code as the web routes. They are not part of the web build. | Keeps the one-time, high-trust step out of every web route (NFR7.11). | A setup web page (a route that must then be guarded) | NFR7.11 |
| TS-9 | The unit's dependency rules are enforced by ESLint's built-in restricted-imports rule: only test-set-quality may import `setCheckLive`; rules-access may not import bill-analysis or test-set-quality. | Uses the linter already in the automatic checks; no new tool. | A separate architecture-lint package | NFR4.1 |
| TS-10 | Tests use Jest and Playwright as the team's tools, and fast-check (MIT, development only, already chosen for bill-analysis) for property tests of the in-force rule (BR1.6) and snapshot determinism (BR5.3). | Finds date and ordering edge cases that example tests miss; reuses an existing tool. | Example tests only | NFR6.1, NFR20.1 |
| TS-11 | Exact library versions are the current stable releases at Code Generation, recorded exactly in the lockfile and reviewed like code. Backups use the chosen store's own backup feature; alerts use the alerting service chosen with hosting. | Matches team practice; nothing new to maintain. | Custom backup scripts | NFR3.3, NFR18.2 |

## Standing requirements this stack honours

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR13.1 | The unit stores and returns money as whole paise and days as ISO calendar dates in IST; it holds no user-facing text, so no string is hard-coded for families. Labels and days use the IST calendar day (BR5.2). | Tests over a day boundary near midnight IST; a search finds no user-facing string in the unit. | NFR13; BR5.2 |
| NFR20.1 | The unit's code keeps at least 80% line coverage with Jest and Playwright using synthetic data only. Each rule group of BR1 to BR13 has a happy-path test and at least two edge or error cases; every status code and every refusal of the functional design has a test. | Coverage report in the automatic checks. | NFR20; `team.md` |
| NFR21.1 | Next.js usage reporting is off in every build and host (`NEXT_TELEMETRY_DISABLED=1`) and the identity provider's client sends no analytics. | Build and host configuration review. | NFR21; `team.md` |

## Not decided here (left to hosting and Code Generation)

- The store product, host, identity provider, backup tool, alerting service and dashboard tool are chosen with hosting (OQ2) and designed in Infrastructure Design.
- Exact library versions are recorded at Code Generation.

## Assumptions & Open Questions

- A free plan exists for the store and for the identity provider that meets NFR7.2 (a mandatory second factor) and NFR19.1 (data-processing terms with a no-training term). If none does, the founder decides on a paid plan or a self-hosted provider. [assumption]
- Several app and worker processes may each hold a cache (TS-5); if hosting runs a single process, the cache bound simply matters less.
