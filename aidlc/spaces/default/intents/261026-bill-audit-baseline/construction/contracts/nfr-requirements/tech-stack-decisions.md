# Tech-Stack Decisions — contracts (U1)

The technology choices this unit adds to the existing stack. The base stack is already fixed and is not reopened here: TypeScript in `strict` mode, Next.js 16.4.3, React 19.3.0, Node v24.19.0, ESLint 9 with Prettier, Jest through `next/jest`, Playwright (`aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md`; `team.md`). The codekb notes that no validation library, logger, test runner or formatter is installed yet; Bolt 1, which this unit carries, adds them.

## Sources

- Requirements this stack must meet: `security-requirements.md` in this folder (NFR7.1 to NFR21.1).
- Shapes and rules the stack implements: `construction/contracts/functional-design/functional-spec.md` and `rules.md`.
- REST with OpenAPI (D-CD1), strict accuracy file (D-CD7), versioned shapes (D-CD4): `inception/contract-design/contract-summary.md`.
- Inception requirements NFR7, NFR8, NFR12, NFR20, NFR21: `inception/requirements-analysis/requirements.md`.
- Answers Q1 to Q3 in `nfr-requirements-questions.md` in this folder.

## Decisions

| ID | Decision | Rationale | Alternatives rejected | Requirements met |
|---|---|---|---|---|
| TS-1 | **zod** (major version 4) as the schema library for every boundary shape. Each shape is declared once; its type is derived with zod's type inference; file shapes and request bodies use strict objects. | One declaration gives the type, the runtime check and the API document, so they cannot drift (Q1 A). Version 4 emits JSON Schema natively. | ajv with hand-maintained JSON Schema: two sources to keep in step. Hand-written guards: no single source, easy to miss a field. | NFR7.1, NFR7.2, NFR16.1 |
| TS-2 | The C1 and C2 OpenAPI 3.1 documents are generated from the zod schemas with zod's built-in JSON Schema output, wrapped in a small script that adds paths and responses; no extra OpenAPI library. | OpenAPI 3.1 uses JSON Schema 2020-12, which zod 4 emits; avoids a dependency. | A dedicated zod-to-OpenAPI library: one more dependency for little gain. Hand-written OpenAPI: drifts from the code. | D-CD1; NFR7.1 |
| TS-3 | **pino** as the structured logger, used only through a project wrapper whose log call accepts only allow-listed fields and fixed message strings; JSON lines to standard output. | An allow-list fails safe (Q2 A); JSON to standard output works on any host (hosting undecided). | A redaction deny-list: misses unlisted fields. Plain console: no structure, relies on review. | NFR8.1 |
| TS-4 | Random IDs from the platform's built-in cryptographically secure generator (16 random bytes, URL-safe base64); no ID library. | Meets the 128-bit rule (BR3.2) with no dependency. | Random UUIDs: 122 random bits. nanoid defaults: 126 bits, one more dependency. | NFR7.3 |
| TS-5 | Next.js's `server-only` marker on every module in the server-only part of the contracts folder. | The build fails if client code imports it (NFR7.6); this is the framework's own mechanism. | A lint rule only: catches less and can be disabled per line. | NFR7.6 |
| TS-6 | Exact versions (no `^` or `~`) for every runtime dependency in `package.json`, checked by a script in the automatic checks; build and test tools keep caret ranges, held in place by the lockfile. | What is declared is what runs; upgrades are reviewed pull requests (Q3 A). | Caret ranges for everything: runtime versions move with a lockfile refresh. Exact for build tools too: more upgrade churn for tools that never ship. | NFR7.9 |
| TS-7 | The automated accessibility check in the skeleton's Playwright test uses the axe engine's Playwright integration (development dependency). | Standard WCAG 2.2 rule set with no runtime cost. | Manual checks only: not repeatable before every merge. | NFR12.1 |
| TS-8 | Contract tests run under Jest: shape tests for every interface operation, behaviour tests for implemented stand-in operations, the session-keyed registry test, and the log-scan test. Synthetic fixtures only. | Same runner as the rest of the code (team.md); counts toward the coverage floor. | A separate contract-test framework: unnecessary for in-process interfaces in one codebase. | NFR20.1, NFR8.1, NFR8.2 |
| TS-9 | Bolt 1's automatic checks set `NEXT_TELEMETRY_DISABLED=1`; `experimental.agentFeedback` stays off in `next.config.ts`. The rest of the check pipeline (secret scan, dependency and signature checks, code security scan) is designed in the CI Pipeline stage. | Required by team practice and NFR21 from the first slice. | — | NFR21.1 |

## Not decided here

- Stores, the job runner, the scheduler and the alerting service are chosen with hosting (OQ2) and designed in the service units' NFR and Infrastructure Design.
- The bill-reading service is chosen by the reader trial (OQ8); this unit fixes only the adapter interface.
- The exact zod and pino patch versions are the current stable releases at Code Generation, recorded exactly (TS-6).

## Assumptions & Open Questions

- zod 4 is assumed to be released and stable at Code Generation; if not, zod 3 with a JSON Schema converter replaces TS-2. [assumption]
- pino writing JSON to standard output assumes the chosen host collects standard output; this is checked when hosting is decided.
