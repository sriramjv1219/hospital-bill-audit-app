# NFR Design Questions — contracts (U1)

For a spec unit this stage produces the security design only (`security-design.md`), turning the contracts unit's security requirements (`construction/contracts/nfr-requirements/security-requirements.md`, NFR5.1 to NFR21.1) into concrete patterns.

## Already settled (not asked again)

- zod schemas as the single source for boundary checks, pino behind an allow-list wrapper, exact runtime versions, 16-byte random IDs, a types-only and a server-only part (`tech-stack-decisions.md` TS-1 to TS-9).
- Every state-changing route checks `Origin` (D-CD8); responses with bill data are `no-store` (FR2.10).

Applied directly as decisions (one sensible resolution each):
- The Origin check compares the request's `Origin` header with the site origin set in configuration; a state-changing request with no `Origin` header is refused like a foreign one.
- Jest loads server-only modules by mapping Next.js's `server-only` marker to an empty module in the Jest configuration only; the build still refuses client imports.
- pino stays outside the server bundle: Next.js 16.4.3 lists it among its default server-external packages (`node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/serverExternalPackages.md`).
- Baseline security headers for every route are set once in the Next.js configuration: strict transport security, no MIME sniffing, no referrer, no framing. The script policy (CSP) for the family screens is designed by family-ui.
- For the skeleton's in-memory and temporary-file stores, the late-write guard (BR5.9) is a per-session guard in the server-only contracts part: a closed-session set plus a count of writes in progress per session. Owners with real stores implement the same rule atomically in their own store, designed in their units.

## Q1. Where the boundary checks run for each REST route

Every REST route must: check `Origin` on state-changing requests, resolve the session, check its input against the zod schema, call the unit, turn the `Result` into the HTTP response through the error registry, and set `Cache-Control: no-store`. Next.js 16 offers a request-intercepting file (`proxy.ts`, formerly middleware) that runs before routes, as well as the route handlers themselves.

A. (Recommended) One shared wrapper around every route handler does all six steps; the route handler supplies only its schema and the unit call. A test lists every route file and fails if any handler is not wrapped. Reason: the checks run in the same place as the handler, cannot be skipped by a path pattern, and are unit-testable; Next.js's own guidance is not to rely on `proxy.ts` alone for security checks.
B. `proxy.ts` does the Origin check and headers for all `/api/` paths; each handler does the rest itself.
C. Both: `proxy.ts` as a first line for Origin and headers, and the shared wrapper for everything, including a second Origin check.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Answers to be used for the contracts security design:

- Q1, route checks: one shared wrapper around every REST route handler does the Origin check, session resolution, schema check, the unit call, the Result-to-HTTP mapping and the no-store header; a test fails if any route handler is not wrapped (A).
- Applied directly: a missing Origin is refused like a foreign one; Jest maps the server-only marker to an empty module; pino stays outside the server bundle by Next.js default; baseline security headers are set once in the Next.js configuration, with the family screens' script policy left to family-ui; the skeleton's late-write guard is a per-session guard in the server-only contracts part.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
