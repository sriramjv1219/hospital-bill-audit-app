// The hourly internal-page header check (internal-ui code-generation Step 51; monitoring-design
// "The external header check"; D1 R-10, R-12). From outside the host it loads the public
// `/internal/sign-in` page twice, a few seconds apart, and checks each answer with the same rules
// as the per-merge policy spec (`units/internal-ui/policy/policyRules.ts`): one internal policy
// header (plus the baseline `frame-ancestors 'none'` one at most), a 16-byte nonce on every script,
// a different nonce on the second load, no cache hit, `no-store` and `noindex`. A failed pair is
// repeated once after 60 s, so one slow answer does not alert. It writes `header-check.json` with
// `passed`, `failed` or `not-run` per environment; an environment whose address variable is unset
// is `not-run` with a notice. No credentials: the page is public and holds no data. A nonce is
// never printed.
//   STAGING_URL=https://staging.example PRODUCTION_URL= npx tsx scripts/internal-ui/header-check.ts
import { writeFileSync } from "node:fs";
import {
  answerNonce,
  headerValues,
  nonceDiffers,
  pageAnswerRules,
  type HeaderValues,
  type RuleResult,
} from "@/units/internal-ui/policy/policyRules";

/** The page checked: public, drawn with the nonce, no session needed. */
export const CHECKED_PATH = "/internal/sign-in";
/** The wait between the two loads of a pair. */
export const BETWEEN_LOADS_MS = 3_000;
/** The wait before the one repeat of a failed pair. */
export const REPEAT_AFTER_MS = 60_000;
/** The most one load may take. */
export const LOAD_TIMEOUT_MS = 15_000;
/** The result file the workflow keeps. */
export const RESULT_FILE = "header-check.json";

/** The environments checked and the repository variable naming each one's address. */
export const ENVIRONMENTS = Object.freeze([
  { name: "staging", variable: "STAGING_URL" },
  { name: "production", variable: "PRODUCTION_URL" },
] as const);

export type EnvironmentName = (typeof ENVIRONMENTS)[number]["name"];
export type CheckResult = "passed" | "failed" | "not-run";

/** One environment's line in the result file. */
export interface EnvironmentResult {
  readonly result: CheckResult;
  /** Pairs loaded: 1, or 2 when the first failed and was repeated. */
  readonly attempts: number;
  /** Why it failed or did not run; never a nonce. */
  readonly reasons: readonly string[];
}

/** The result file (`header-check.json`). */
export interface HeaderCheckFile {
  readonly schemaVersion: 1;
  readonly checkedAt: string;
  readonly environments: Readonly<Record<EnvironmentName, EnvironmentResult>>;
}

/** What the check needs from the outside world; tests pass a fake clock. */
export interface CheckDeps {
  readonly fetch: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;
}

/** One load's headers and HTML. */
interface Load {
  readonly headers: HeaderValues;
  readonly html: string;
}

/**
 * Cache-hit headers a host or a cache in front of it may add (monitoring design: `age`, or the
 * host's own cache-status header showing a hit). `x-nextjs-cache` is checked by `pageAnswerRules`.
 */
export function noHostCacheHit(headers: HeaderValues): RuleResult {
  if ((headers["age"] ?? []).length > 0) return { pass: false, reason: "the answer carries age" };
  for (const name of ["cache-status", "x-cache", "x-vercel-cache", "cf-cache-status"]) {
    if ((headers[name] ?? []).some((v) => /\bhit\b/i.test(v))) {
      return { pass: false, reason: `the answer carries ${name} showing a hit` };
    }
  }
  return { pass: true };
}

async function load(base: string, deps: CheckDeps): Promise<Load> {
  const url = new URL(CHECKED_PATH, base);
  const answer = await deps.fetch(url, {
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
  });
  if (answer.status !== 200) throw new Error(`the sign-in page answered ${answer.status}`);
  return { headers: headerValues(answer.headers.entries()), html: await answer.text() };
}

/** The reasons one pair of loads fails (none when it passes). */
export async function checkPair(base: string, deps: CheckDeps): Promise<string[]> {
  let first: Load;
  let second: Load;
  try {
    first = await load(base, deps);
    await deps.sleep(BETWEEN_LOADS_MS);
    second = await load(base, deps);
  } catch (error) {
    const why = error instanceof Error ? error.message : "the page could not be loaded";
    return [/^the sign-in page answered/.test(why) ? why : `the page could not be loaded: ${why}`];
  }
  const rules = [
    ...pageAnswerRules(first.headers, first.html, { allowBaseline: true }).map(
      (r) => ["load 1", r] as const,
    ),
    ...[noHostCacheHit(first.headers)].map((r) => ["load 1", r] as const),
    ...pageAnswerRules(second.headers, second.html, { allowBaseline: true }).map(
      (r) => ["load 2", r] as const,
    ),
    ...[noHostCacheHit(second.headers)].map((r) => ["load 2", r] as const),
    ["both loads", nonceDiffers(answerNonce(first.headers), answerNonce(second.headers))] as const,
  ];
  return rules.flatMap(([where, r]) => (r.pass ? [] : [`${where}: ${r.reason}`]));
}

/** One environment: a pair, and one repeat after 60 s when the pair fails. */
export async function checkEnvironment(
  base: string | undefined,
  deps: CheckDeps,
): Promise<EnvironmentResult> {
  if (base === undefined || base.trim() === "") {
    return { result: "not-run", attempts: 0, reasons: ["the address variable is not set"] };
  }
  let address: URL;
  try {
    address = new URL(base.trim());
  } catch {
    return { result: "failed", attempts: 0, reasons: ["the address is not a URL"] };
  }
  // Plain HTTP only for a server on this machine (the unit test's fake server).
  const local = address.hostname === "127.0.0.1" || address.hostname === "localhost";
  if (address.protocol !== "https:" && !(local && address.protocol === "http:")) {
    return { result: "failed", attempts: 0, reasons: ["the address is not https"] };
  }
  const first = await checkPair(address.toString(), deps);
  if (first.length === 0) return { result: "passed", attempts: 1, reasons: [] };
  await deps.sleep(REPEAT_AFTER_MS);
  const again = await checkPair(address.toString(), deps);
  return again.length === 0
    ? { result: "passed", attempts: 2, reasons: [] }
    : { result: "failed", attempts: 2, reasons: again };
}

/** Every environment, from the variables in `env`. */
export async function runHeaderCheck(
  env: Readonly<Record<string, string | undefined>>,
  deps: CheckDeps,
): Promise<HeaderCheckFile> {
  const environments = {} as Record<EnvironmentName, EnvironmentResult>;
  for (const e of ENVIRONMENTS)
    environments[e.name] = await checkEnvironment(env[e.variable], deps);
  return { schemaVersion: 1, checkedAt: deps.now().toISOString(), environments };
}

/** The workflow log lines: a notice for not run, an error per failure. */
export function logLines(file: HeaderCheckFile): string[] {
  return ENVIRONMENTS.flatMap(({ name, variable }) => {
    const r = file.environments[name];
    if (r.result === "not-run") return [`::notice::${name}: not run (${variable} is not set)`];
    if (r.result === "passed") return [`${name}: passed (${r.attempts} pair(s))`];
    return r.reasons.map((reason) => `::error::${name}: ${reason}`);
  });
}

/** The exit code: 1 when any environment failed; not run is not a failure of this run. */
export function exitCodeOf(file: HeaderCheckFile): number {
  return Object.values(file.environments).some((r) => r.result === "failed") ? 1 : 0;
}

/* istanbul ignore next -- the command-line entry; the parts above are tested */
async function main(): Promise<void> {
  const file = await runHeaderCheck(process.env, {
    fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date(),
  });
  writeFileSync(RESULT_FILE, `${JSON.stringify(file, null, 2)}\n`);
  for (const line of logLines(file)) console.log(line);
  process.exitCode = exitCodeOf(file);
}

/* istanbul ignore next */
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "the header check failed");
    process.exitCode = 1;
  });
}
