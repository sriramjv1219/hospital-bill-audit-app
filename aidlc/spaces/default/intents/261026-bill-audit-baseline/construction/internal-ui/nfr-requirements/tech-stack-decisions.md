# Tech Stack Decisions — internal-ui (U11)

internal-ui is built on the project's existing stack. This file records what it uses, what it adds, and why. Every choice is free. Nothing here needs a paid service.

## Sources

- The current stack: `package.json` (Next.js 16.4.6, React 19.3.0, Tailwind 4, zod 4.6.7, Jest 30, Playwright 1.65, `@axe-core/playwright`, fast-check, Prettier) and `aidlc/spaces/default/codekb/hospital-bill-audit-app/technology-stack.md` (written before the build started; `package.json` is the current record).
- The design system: `inception/refined-mockups/design-system-mapping.md` (shadcn/ui parts or native elements per component; the native element wins when a part pushes a page over its budget).
- Project rules: Tailwind with shadcn/ui copied into `components/ui/` (`project.md` Tech Stack); exact versions, `npm ci` from the lockfile, `npm audit` and package-signature checks, read the Next.js guides in `node_modules/next/dist/docs/` before writing Next.js code (`team.md`).
- Inception requirements NFR11, NFR12, NFR20, NFR21: `inception/requirements-analysis/requirements.md`.
- Answers Q8 B (charts) of the Functional Design, and Q3 A, Q4 A and Q5 A of this stage: `functional-design-questions.md`, `nfr-requirements-questions.md`.

## Decisions

| Area | Decision | Why | Alternatives rejected |
|---|---|---|---|
| Framework | Next.js 16.4.6 App Router, React 19.3.0, TypeScript `strict` | The project's framework; pages and REST route handlers in one app | — |
| Rendering | Every internal page renders whole per request, with no static shell: `app/internal/layout.tsx` awaits `connection()` from `next/server` outside any `<Suspense>` and exports `instant = false`; no `loading.tsx` above it; no `use cache` anywhere in the unit; prefetch off on links to test-set pages. `cacheComponents` and `partialPrefetching` stay on site-wide, so the family pages do not change. Proved by the spike at the start of NFR Design (security NFR7.3) | BR1.6; Partial Prerendering would prebuild a shell whose scripts have no nonce (Next.js `content-security-policy.md`) | Turning `cacheComponents` off site-wide: rejected, it changes every family page to fix two staff tools. A partial shell with client data: rejected, its scripts would have no nonce. A hash-based policy: rejected, the framework's inline scripts differ per page and per build |
| Request hook | A new `proxy.ts` (the Next.js 16 name for middleware; none exists yet) matching `/internal/:path*` except `/internal/api/`. It makes a 16-byte nonce with `crypto.getRandomValues`, sets `Content-Security-Policy` and `x-nonce` on the forwarded request headers (so Next.js reads the nonce while rendering) and the same policy on the response | Q3 A; the framework's documented place for a nonce | Headers in `next.config.ts`: rejected, they cannot carry a per-request nonce. The guide's `randomUUID` recipe: rejected, it carries 122 random bits, under the 128 required |
| Styling | Tailwind 4 with the project's design tokens | `project.md` Tech Stack | — |
| Components | shadcn/ui parts copied into `components/ui/`: Button, Card, Input, Label, Textarea, Table, Badge, Dialog, AlertDialog and the chart part. Native elements for selects, tables of figures, disclosure (`<details>`) and progress | Q5 A; `design-system-mapping.md` | Native elements only: rejected in Q5 B |
| Component helpers | The copied parts use a small local class-joining helper and plain variant maps, in place of `clsx`, `tailwind-merge` and `class-variance-authority`. No `asChild` or Slot, so no `@radix-ui/react-slot` | Keeps Q5 A's "fewest new packages"; the helper is about 10 lines | The three helper packages: free, but three more dependencies for very little |
| New browser packages | `@radix-ui/react-dialog` and `@radix-ui/react-alert-dialog` (MIT), and `recharts` (MIT), each pinned to the exact latest stable version at the time of Code Generation | Q5 A; Q8 B | Other chart libraries: settled in Q8 B |
| Icons | A few inline SVG icons in the unit, no icon package | No dependency for a handful of icons | `lucide-react`: free, but a dependency for under ten icons |
| Charts | shadcn's chart part on Recharts, loaded with a dynamic import only on the dashboard and run pages; animation off when "reduce motion" is set. The copied part sets its colour variables in the container's `style` attribute, not in a `<style>` element written with `dangerouslySetInnerHTML`, so it needs no nonce (security NFR7.7) | Q8 B; first-load budget NFR11.1; the Content Security Policy | Passing the nonce to the part's `<style>` element: rejected, it would keep a `dangerouslySetInnerHTML` that the lint rule refuses |
| Data loading | A small `useApiData` hook and `ApiClient` module over `fetch`, holding data in page memory only | Security NFR8.1 forbids persisted caches; no library needed for two users | SWR or TanStack Query: free, but their caches would have to be configured never to persist, and they add a dependency |
| Forms and validation | React state with the shared zod schemas from the browser-safe contracts module of CN-IU6 (the value schemas and the analysis-setting declarations' types and limits). Nothing under `contracts/server/` is imported by a page's client code | One definition for browser and server checks; `contracts/server/` is server-only | A form library: not needed |
| CSV | A parser written in the unit, RFC 4180, single pass (Q4 A) | No new dependency; security NFR7.6 | Papa Parse: rejected in Q4 B |
| Uploads | The unit's `ChunkedUploader` over the C2 upload routes, 4 MiB chunks | D-CD16; W11 | An upload library: not needed |
| Markdown | A small renderer for headings, paragraphs and lists only, raw HTML dropped (BR7.1) | Support material is one known file | A Markdown library: more than needed, and must be configured to drop HTML |
| Text and formats | The shared text catalogue and the shared ₹ and IST formatters | NFR13; BR6.1; BR6.5 | — |
| Tests | Jest through `next/jest` with Testing Library for components and hooks; fast-check for the CSV parser; Playwright for pages, with `@axe-core/playwright` for accessibility; synthetic data only; at least 80% line coverage (NFR20). `async` Server Components are covered by Playwright | `team.md` Testing Posture | — |
| Telemetry | Next.js usage reporting off (`NEXT_TELEMETRY_DISABLED=1`), `experimental.agentFeedback` off, no browser analytics and no browser error reporting | NFR21; security NFR7.9 | — |

## Requirements

| ID | Requirement | Verification | Source |
|---|---|---|---|
| NFR11.3 | No internal page imports Recharts or a Radix package unless it uses them; the chart part is a dynamic import on the dashboard and run pages only. | The bundle test of performance NFR11.1 and security NFR7.10. | NFR11; Q5 A; Q8 B |
| NFR20.1 | The unit's code keeps at least 80% line coverage with Jest and Playwright, using synthetic data only, and the tests run before every merge. Each page has at least one Playwright test of its happy path and of its "No access" case; each shared component and hook has Jest tests of its happy path and at least two error or edge cases. | The coverage report in the automatic checks. | NFR20; `team.md` |
| NFR21.1 | The internal pages send nothing to any analytics, telemetry or error-reporting service, and the build and hosts keep Next.js usage reporting and `experimental.agentFeedback` off. | A review of the dependencies and `next.config.ts`; the CSP's `connect-src 'self'` blocks any other host. | NFR21 |

## Assumptions & Open Questions

- The exact versions of Recharts and the two Radix packages are chosen in Code Generation as the latest stable at that time, and recorded in the lockfile and the code summary. If either package has a high or critical audit finding at that time, Code Generation stops and asks. [assumption]
- shadcn/ui's chart part targets Recharts 3. If the copied part needs a different major version, the part is adjusted rather than pinning an old Recharts. [assumption]
