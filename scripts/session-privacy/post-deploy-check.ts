// session-privacy's post-deploy checks (code-generation Step 50; cicd-pipeline section 6, step 5;
// monitoring-design "Post-deploy checks that touch monitoring"; Infrastructure Design R-09). Run after
// each staging and production deploy, once hosting is decided, by the host's post-deploy command or
// the protected CI job. Never run against a real environment until then: the tests run every check
// against the routes in process and the throwaway store.
//
// The checks:
//   1. `POST /session` answers 403 to a foreign Origin;
//   2. `GET /session/status` answers 401 without a cookie;
//   3. every session route answers `Cache-Control: no-store` (asked without a cookie, so no family
//      session is made; the probe's own answers are checked too);
//   4. a probe session started through `POST /probe/session` gets a cookie with HttpOnly, Secure,
//      SameSite=Lax, Path=/ and no Domain, asserted without printing its value (R-09), and is ended
//      with `DELETE /session` answering 202 with `deleted` true;
//   5. a `session.sweep` event arrives within 2 minutes of the new worker starting, the gauges
//      `session-privacy.active`, `.ending`, `.ending-over-1h` and `.expired-rows` arrive after it,
//      and the probe's `DELETE /session` shows in a `session-privacy.calls` line within 3 minutes
//      (the next finished minute and the run after it);
//   6. the configuration has `APP_BUILD_PROFILE=launch`, time scale 1, `NEXT_TELEMETRY_DISABLED=1`
//      and the `SESSION_PRIVACY_AFTER_RESPONSE` value of the hosting decision;
//   7. `stuck-endings --count-only` prints 0 (R-09: the count only, never the listing).
// No check prints a cookie value, a session ID, a credential or the probe token.
import {
  readAfterResponseMode,
  type AfterResponseMode,
} from "@/contracts/server/config/afterResponseMode";
import { PROBE_TOKEN_HEADER } from "@/contracts/server/routes/probe";
import type { StreamItem } from "@/scripts/lib/check-alerts";
import { TIME_SCALE_ENV } from "@/units/session-privacy/config";

/** How one check ended. */
export interface CheckResult {
  readonly name: string;
  readonly passed: boolean;
  /** A short reason, with no ID, cookie value or secret in it. */
  readonly detail: string;
}

/** The whole answer. */
export interface PostDeployReport {
  readonly checks: readonly CheckResult[];
  readonly passed: boolean;
}

const passed = (name: string, detail: string): CheckResult => ({ name, passed: true, detail });
const failed = (name: string, detail: string): CheckResult => ({ name, passed: false, detail });

/** One request to the deployed app, below `/api`. */
export interface DeployRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  /** Our own site's Origin, a foreign one, or none. */
  readonly origin: "own" | "foreign" | "none";
  /** A session cookie value to send (the probe's only). */
  readonly cookie?: string;
  readonly json?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Sends a request: `fetch` against the deployment, or the route handlers in process in tests. */
export type SendRequest = (request: DeployRequest) => Promise<Response>;

const MINUTE = 60_000;
/** The sweep must run within this of the new worker starting. */
export const SWEEP_WITHIN_MS = 2 * MINUTE;
/** The probe's call must show in a calls line within this of its end. */
export const CALLS_WITHIN_MS = 3 * MINUTE;

/** The gauges each sweep run sends. */
export const SWEEP_GAUGES = [
  "session-privacy.active",
  "session-privacy.ending",
  "session-privacy.ending-over-1h",
  "session-privacy.expired-rows",
] as const;

/** Every session route asked without a cookie for the no-store check, with its expected answer. */
export const NO_COOKIE_ROUTES: readonly (Pick<DeployRequest, "method" | "path"> & {
  readonly status: number;
})[] = [
  { method: "GET", path: "/session/status", status: 401 },
  { method: "POST", path: "/session/keep-alive", status: 401 },
  { method: "POST", path: "/consent", status: 401 },
  { method: "POST", path: "/declaration", status: 401 },
  { method: "POST", path: "/beta-consent", status: 401 },
  { method: "POST", path: "/storage-consent", status: 401 },
  { method: "POST", path: "/session/finish", status: 401 },
  { method: "DELETE", path: "/session", status: 401 },
];

const noStore = (response: Response) =>
  (response.headers.get("cache-control") ?? "").split(",").some((v) => v.trim() === "no-store");

// ---------- 1 to 3. The route boundary ----------

/** Check 1: a foreign Origin on `POST /session` is refused. */
export async function checkForeignOrigin(send: SendRequest): Promise<CheckResult> {
  const name = "foreign Origin";
  const response = await send({ method: "POST", path: "/session", origin: "foreign" });
  if (response.status !== 403)
    return failed(name, `POST /session answered ${response.status}, not 403`);
  if (!noStore(response)) return failed(name, "POST /session answered without no-store");
  return passed(name, "POST /session 403, no-store");
}

/** Checks 2 and 3: no cookie answers 401 on `GET /session/status`, and every route says no-store. */
export async function checkNoCookieRoutes(send: SendRequest): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const wrongStatus: string[] = [];
  const cached: string[] = [];
  for (const route of NO_COOKIE_ROUTES) {
    const response = await send({
      method: route.method,
      path: route.path,
      origin: route.method === "GET" ? "none" : "own",
      ...(route.method === "GET" ? {} : { json: {} }),
    });
    if (response.status !== route.status)
      wrongStatus.push(`${route.method} ${route.path} ${response.status}`);
    if (!noStore(response)) cached.push(`${route.method} ${route.path}`);
  }
  const status = wrongStatus.find((w) => w.startsWith("GET /session/status"));
  results.push(
    status
      ? failed("no cookie", `${status}, not 401`)
      : passed("no cookie", "GET /session/status 401"),
  );
  results.push(
    cached.length === 0 && wrongStatus.length === 0
      ? passed("no-store", `${NO_COOKIE_ROUTES.length} session routes answer no-store`)
      : failed(
          "no-store",
          [
            ...(cached.length ? [`without no-store: ${cached.join(", ")}`] : []),
            ...(wrongStatus.length ? [`unexpected answers: ${wrongStatus.join(", ")}`] : []),
          ].join("; "),
        ),
  );
  return results;
}

// ---------- 4. The probe ----------

/** The attributes the session cookie must carry, and the one it must not. */
export function cookieAttributesProblems(setCookie: string): string[] {
  const parts = setCookie.split(";").map((p) => p.trim());
  const attributes = parts.slice(1).map((p) => p.toLowerCase());
  const problems: string[] = [];
  if (!parts[0]?.startsWith("hbc_session=") || parts[0].length <= "hbc_session=".length)
    problems.push("no hbc_session value");
  if (!attributes.includes("httponly")) problems.push("HttpOnly missing");
  if (!attributes.includes("secure")) problems.push("Secure missing");
  if (!attributes.includes("samesite=lax")) problems.push("SameSite=Lax missing");
  if (!attributes.includes("path=/")) problems.push("Path=/ missing");
  if (attributes.some((a) => a.startsWith("domain="))) problems.push("a Domain is set");
  if (attributes.some((a) => a.startsWith("max-age=") || a.startsWith("expires=")))
    problems.push("a lifetime is set");
  return problems;
}

/** Check 4: the probe session's cookie and its end; answers when it ended, for check 5. */
export async function checkProbe(
  send: SendRequest,
  probeToken: string,
  now: () => number,
): Promise<{ result: CheckResult; endedAt?: number }> {
  const name = "probe session";
  const started = await send({
    method: "POST",
    path: "/probe/session",
    origin: "own",
    headers: { [PROBE_TOKEN_HEADER]: probeToken },
  });
  if (started.status !== 201)
    return { result: failed(name, `POST /probe/session answered ${started.status}, not 201`) };
  if (!noStore(started))
    return { result: failed(name, "POST /probe/session answered without no-store") };
  const setCookie = started.headers.get("set-cookie") ?? "";
  const problems = cookieAttributesProblems(setCookie);
  if (problems.length > 0) return { result: failed(name, `cookie: ${problems.join(", ")}`) };
  // The value is used once, to end the probe, and never written anywhere.
  const value = setCookie.split(";")[0]!.slice("hbc_session=".length);
  const ended = await send({ method: "DELETE", path: "/session", origin: "own", cookie: value });
  const endedAt = now();
  if (ended.status !== 202)
    return { result: failed(name, `DELETE /session answered ${ended.status}, not 202`), endedAt };
  if (!noStore(ended))
    return { result: failed(name, "DELETE /session answered without no-store"), endedAt };
  let deleted: unknown;
  try {
    deleted = ((await ended.json()) as { deleted?: unknown }).deleted;
  } catch {
    deleted = undefined;
  }
  if (deleted !== true)
    return { result: failed(name, "DELETE /session did not answer deleted true"), endedAt };
  return {
    result: passed(
      name,
      "cookie HttpOnly, Secure, SameSite=Lax, Path=/, no Domain; ended 202 deleted true",
    ),
    endedAt,
  };
}

// ---------- 5. The sweep and its gauges ----------

/** Check 5: the sweep runs within 2 minutes of the worker start, its gauges arrive, the probe's call is counted. */
export function checkSweepAndGauges(
  events: readonly StreamItem[],
  workerStartedAt: number,
  probeEndedAt?: number,
): CheckResult {
  const name = "sweep and gauges";
  const sweep = events.find(
    (e) =>
      e.name === "session.sweep" &&
      e.at >= workerStartedAt &&
      e.at - workerStartedAt <= SWEEP_WITHIN_MS,
  );
  if (!sweep) return failed(name, "no session.sweep within 2 minutes of the worker start");
  const missing = SWEEP_GAUGES.filter(
    (gauge) => !events.some((e) => e.name === gauge && e.at >= workerStartedAt),
  );
  if (missing.length > 0) return failed(name, `no ${missing.join(", ")} after the worker start`);
  if (probeEndedAt !== undefined) {
    const counted = events.some(
      (e) =>
        e.name === "session-privacy.calls" &&
        e.at > probeEndedAt &&
        e.at - probeEndedAt <= CALLS_WITHIN_MS &&
        typeof e.fields?.count === "number" &&
        e.fields.count >= 1,
    );
    if (!counted)
      return failed(name, "the probe's DELETE /session was not counted within 3 minutes");
  }
  return passed(
    name,
    "session.sweep within 2 minutes; the four gauges arrived; the probe's call counted",
  );
}

// ---------- 6. The configuration ----------

/** Check 6: the deployed configuration (names and values only; no credential is read). */
export function checkConfiguration(
  env: Readonly<Record<string, string | undefined>>,
  hostingDecision: AfterResponseMode,
): CheckResult {
  const name = "configuration";
  const problems: string[] = [];
  if (env.APP_BUILD_PROFILE !== "launch") problems.push("APP_BUILD_PROFILE is not launch");
  const scale = env[TIME_SCALE_ENV];
  if (scale !== undefined && scale !== "" && Number(scale) !== 1)
    problems.push(`${TIME_SCALE_ENV} is not 1`);
  if (env.NEXT_TELEMETRY_DISABLED !== "1") problems.push("NEXT_TELEMETRY_DISABLED is not 1");
  const mode = readAfterResponseMode(env);
  if (!mode.ok) problems.push("SESSION_PRIVACY_AFTER_RESPONSE is not available or unavailable");
  else if (mode.value !== hostingDecision)
    problems.push(
      `SESSION_PRIVACY_AFTER_RESPONSE is ${mode.value}, the hosting decision says ${hostingDecision}`,
    );
  return problems.length === 0
    ? passed(name, `launch, time scale 1, telemetry off, after() ${hostingDecision}`)
    : failed(name, problems.join("; "));
}

// ---------- 7. Stuck endings ----------

/** Check 7: `stuck-endings --count-only` prints 0 (R-09). */
export async function checkStuckEndings(countOnly: () => Promise<string>): Promise<CheckResult> {
  const name = "stuck endings";
  let out: string;
  try {
    out = (await countOnly()).trim();
  } catch {
    return failed(name, "stuck-endings --count-only failed");
  }
  if (!/^\d+$/.test(out)) return failed(name, "stuck-endings --count-only did not print a number");
  return out === "0"
    ? passed(name, "none ENDING for an hour or more")
    : failed(name, `${out} ENDING for an hour or more`);
}

// ---------- All of them ----------

/** What the checks run with. */
export interface PostDeployDeps {
  readonly send: SendRequest;
  /** The probe token from the secret store. */
  readonly probeToken: string;
  /** The events and gauges the logging service received, read after the probe. */
  readonly events: () => Promise<readonly StreamItem[]>;
  readonly workerStartedAt: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The `after()` value the hosting decision recorded (R-02). */
  readonly hostingDecision: AfterResponseMode;
  /** Runs `stuck-endings --count-only` on the worker host; answers its standard output. */
  readonly stuckCountOnly: () => Promise<string>;
  readonly now?: () => number;
}

/** Runs every check; never throws, never prints a cookie value. */
export async function runPostDeployChecks(deps: PostDeployDeps): Promise<PostDeployReport> {
  const now = deps.now ?? Date.now;
  const guard = async <T>(
    name: string,
    work: () => Promise<T>,
    fallback: (detail: string) => T,
  ) => {
    try {
      return await work();
    } catch {
      return fallback(`${name} could not be run`);
    }
  };
  const checks: CheckResult[] = [];
  checks.push(
    await guard(
      "foreign Origin",
      () => checkForeignOrigin(deps.send),
      (d) => failed("foreign Origin", d),
    ),
  );
  checks.push(
    ...(await guard(
      "no cookie",
      () => checkNoCookieRoutes(deps.send),
      (d) => [failed("no cookie", d)],
    )),
  );
  const probe = await guard(
    "probe session",
    () => checkProbe(deps.send, deps.probeToken, now),
    (d) => ({ result: failed("probe session", d), endedAt: undefined as number | undefined }),
  );
  checks.push(probe.result);
  checks.push(
    await guard(
      "sweep and gauges",
      async () => checkSweepAndGauges(await deps.events(), deps.workerStartedAt, probe.endedAt),
      (d) => failed("sweep and gauges", d),
    ),
  );
  checks.push(checkConfiguration(deps.env, deps.hostingDecision));
  checks.push(await checkStuckEndings(deps.stuckCountOnly));
  return { checks, passed: checks.every((c) => c.passed) };
}

/** The printed report. */
export function formatReport(report: PostDeployReport): string {
  return [
    `session-privacy post-deploy checks: ${report.passed ? "passed" : "FAILED"}`,
    ...report.checks.map((c) => `${c.passed ? "pass" : "fail"} ${c.name}: ${c.detail}`),
  ].join("\n");
}

/** `fetch` against a deployment's base URL. */
export function fetchSender(baseUrl: string, ownOrigin: string): SendRequest {
  return async (request) => {
    const headers = new Headers(request.headers);
    if (request.origin === "own") headers.set("Origin", ownOrigin);
    if (request.origin === "foreign") headers.set("Origin", "https://post-deploy-check.invalid");
    if (request.cookie) headers.set("Cookie", `hbc_session=${request.cookie}`);
    let body: string | undefined;
    if (request.json !== undefined) {
      body = JSON.stringify(request.json);
      headers.set("Content-Type", "application/json");
    }
    return fetch(`${baseUrl}/api${request.path}`, {
      method: request.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      redirect: "manual",
    });
  };
}
