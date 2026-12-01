# NFR Requirements Questions — contracts (U1)

The contracts unit is types, interfaces, the error-code and session-keyed registries, and the walking-skeleton stand-ins (`construction/contracts/functional-design/`). For a spec unit this stage produces security requirements and tech-stack decisions only; speed, scaling, availability and monitoring targets belong to the service and UI units.

## Already settled (not asked again)

- Language and framework: TypeScript in `strict` mode, Next.js 16.4.3, Node v24.19.0, Jest through `next/jest`, Playwright, ESLint 9 and Prettier (`team.md`; codekb `technology-stack.md`).
- Browser-to-server calls are REST route handlers described with OpenAPI (project rule, D-CD1); every state-changing route checks `Origin` (D-CD8).
- Synthetic bills only in tests; no real bill within the AI assistant's reach (`team.md`).
- `npm ci` from the committed lockfile; `npm audit` blocks high and critical; lockfile changes reviewed like code (`team.md`).

Applied directly as decisions (one sensible resolution each):
- Random IDs (BR3.2) are 16 bytes from the platform's cryptographically secure generator, written as URL-safe base64 (22 characters) after the kind prefix. A standard random UUID carries only 122 random bits and default nanoid 126, both below the 128-bit rule.
- The contracts unit is a folder in the one codebase (D-UG3), split into a part with types only, which client screens may import, and a server-only part (registries, validators, stand-ins) that refuses to load in the browser.
- Data handled at the contract boundaries is classified: page images, bill text, line values and PDF passwords are restricted; session IDs are confidential; error codes, record IDs of other kinds and timings are internal.

## Q1. How inputs are checked at the boundaries

Every REST route, the rule-snapshot reader and the accuracy-result import must check input at runtime: types, ranges, ID prefixes, the money sign policy, and, for the accuracy file, refusing any field the schema does not list (BR4.2). Nothing does this today; `zod` is only a transitive dependency.

A. (Recommended) Use a schema library (zod) as the single source: each boundary shape is declared once as a schema, the type is derived from it, strict objects refuse unlisted fields, and the OpenAPI documents for C1 and C2 are generated from the same schemas. Reason: one declaration gives the type, the runtime check and the API document, so they cannot drift.
B. JSON Schema checked by a validator library (ajv), with the schemas written from the OpenAPI documents and the types written separately.
C. Hand-written type guards for each shape, no library.
X. Other (please specify)

[Answer]: A

## Q2. How "no bill content in logs" is enforced

Rules BR1.4, BR3.4 and BR9.1 say no log line, error report or reason may carry page content, line values, amounts, patient identifiers, the session ID or a password. The logger is the main place this can fail.

A. (Recommended) A structured logger (pino) behind a small wrapper that writes only fields on a fixed allow-list (event name, error code, record IDs of non-session kinds, step, durations, counts). Any other field is dropped before writing, and a test feeds synthetic bill content through every failure path and scans the output. Reason: an allow-list fails safe; a redaction list misses whatever nobody thought of.
B. The same logger with a deny-list that redacts known sensitive field names.
C. Plain console logging, relying on code review.
X. Other (please specify)

[Answer]: A

## Q3. How dependency versions are recorded

The contracts unit brings in the first runtime dependencies beyond Next.js and React (the schema and logging libraries). `team.md` already requires the lockfile and `npm audit`.

A. (Recommended) Exact versions in `package.json` for every runtime dependency (no `^` or `~`), on top of the lockfile; upgrades are deliberate pull requests that update both. Reason: what is declared is exactly what runs, and an upgrade is always a reviewed change.
B. Caret ranges in `package.json`, relying on the lockfile alone.
C. Exact versions for runtime and build-tool dependencies alike.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the contracts NFR requirements:

- Q1, input checks: zod schemas are the single source for every boundary shape; types, runtime checks and the C1 and C2 OpenAPI documents come from them; strict objects refuse unlisted fields (A).
- Q2, safe logs: a structured logger (pino) behind a wrapper that writes only allow-listed fields and drops everything else; a test pushes synthetic bill content through every failure path and scans the output (A).
- Q3, versions: exact versions for every runtime dependency in package.json, on top of the lockfile; upgrades are deliberate reviewed pull requests (A).
- Applied directly: random IDs are 16 secure random bytes as URL-safe base64 after the kind prefix; the contracts folder is split into a types-only part and a server-only part; boundary data is classified restricted, confidential or internal.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
