import "server-only";
import { z } from "zod";
import type { BrowserErrorCode, Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ResolvedSession, ResolvePurpose } from "@/contracts/types/interfaces/units";
import { Deadline } from "@/contracts/server/deadline";
import type { FlowPoint } from "@/contracts/server/errors/registry";
import { fail, internal } from "@/contracts/server/errors/result";
import { newCorrelationId } from "@/contracts/server/ids/newId";
import { log, logFault } from "@/contracts/server/log/logger";
import { afterOrInline } from "@/contracts/server/routes/afterResponse";
import { readBodyLimited, readChunkBody, readJsonBody } from "@/contracts/server/routes/chunkBody";
import { readSessionCookie } from "@/contracts/server/routes/cookie";
import { mapFailure, type MappedError } from "@/contracts/server/routes/errorResponse";
import { isOwnOrigin } from "@/contracts/server/routes/origin";
import { PROBE_TOKEN_HEADER } from "@/contracts/server/routes/probe";
import { parseInput } from "@/contracts/server/schemas/parse";
import { getContainer, type StandInContainer } from "@/contracts/standins/container";

/**
 * Which gates a route needs (US1.4 to US1.7; CN-SP2, CN-SP6): consent only; every gate (consent,
 * declarations and the closed-beta answer); or every gate and the answers locked (`upload`).
 */
export type GateLevel = "none" | "consent" | "all" | "upload";

/**
 * What the outcome hook is told about a request (security-design section 5): success, or the code
 * the browser was answered with. Nothing else, so no session or input value reaches the hook.
 */
export type RouteOutcome = { readonly ok: true } | { readonly code: BrowserErrorCode };

/** The outcome hook's cap when a route names none: 200 ms (session-privacy settings). */
export const OUTCOME_CAP_MS = 200;

/** How the route's body is read: not at all, as JSON (64 KiB), or as raw bytes (4 MiB unless the route names less). */
export type BodyKind = "none" | "json" | "bytes";

/** Whether the route resolves the session cookie; only `POST /api/session` does not. */
export type SessionMode = "none" | "required";

/** The raw input every route's schema is checked against (NFR7.1). */
export interface RawRouteInput {
  readonly params: Record<string, unknown>;
  readonly query: Record<string, string>;
  readonly body: unknown;
  readonly headers: Record<string, string>;
}

/** What a route supplies to the wrapper (security-design.md section 2). */
export interface BoundarySpec<S extends z.ZodType, M extends SessionMode> {
  /** True for POST, PUT, PATCH and DELETE routes: the Origin check runs (D-CD8). */
  readonly changesState: boolean;
  readonly session: M;
  readonly gates?: GateLevel;
  readonly body?: BodyKind;
  /** The route's strict input schema, over `{ params, query, body, headers }`. */
  readonly input: S;
  /** Whether a successful call counts as a real user action; defaults to `changesState` (D-CD2). */
  readonly activity?: boolean;
  /** The point in the flow, for codes with two statuses (`LIMIT_PAGES`). */
  readonly flowPoint?: FlowPoint;
  /**
   * A per-session rate limit (change note CN-37), run after the session check and before the body
   * is read, so a call with a bad body still counts. A failure (`RATE_LIMITED`) is answered as is.
   */
  readonly rateLimit?: (
    sessionId: SessionId,
    container: StandInContainer,
    deadline?: Deadline,
  ) => Promise<Result<void>>;
  /**
   * The largest body the route reads (CN-37): for JSON the 64 KiB default when absent, for bytes
   * the 4 MiB chunk size when absent (the password route reads a few KiB, document-intake R-09).
   */
  readonly maxBodyBytes?: number;
  /**
   * A request deadline in milliseconds (security-design section 5, R-04). The boundary makes a
   * `Deadline` when the request arrives and passes it to `resolveSession`, the `rateLimit` hook,
   * `touchActivity` and the call (`RouteCall.deadline`); the first three are also raced against it,
   * so a stalled store answers `STORE_UNAVAILABLE` by the deadline. Absent: today's behaviour.
   */
  readonly deadlineMs?: number;
  /** Passed to `resolveSession` (CN-SP15): `discard` or `finish` answers an ENDING session too. */
  readonly resolvePurpose?: ResolvePurpose;
  /**
   * Called exactly once per request, on every return path, with `{ ok: true }` or `{ code }`
   * (security-design section 5). It runs through `afterOrInline` (R-02), so it adds no time to the
   * answer when the host runs `after()`; its failure is logged and never changes the answer.
   */
  readonly onOutcome?: (
    outcome: RouteOutcome,
    container: StandInContainer | undefined,
  ) => Promise<void | Result<unknown>>;
  /**
   * The outcome hook's cap before the answer in `unavailable` mode, in milliseconds; defaults to
   * {@link OUTCOME_CAP_MS}. The cap is never more than the request deadline's time left.
   */
  readonly outcomeCapMs?: number;
}

/** What the route's call receives once every check has passed. */
export interface RouteCall<I, M extends SessionMode> {
  readonly input: I;
  readonly sessionId: M extends "required" ? SessionId : undefined;
  /**
   * The resolved session (session-privacy CN-SP1): its gates, `answersLocked` and
   * `patientDeceased`, as `resolveSession` answered for this request. Undefined without a session.
   */
  readonly session: M extends "required" ? ResolvedSession : undefined;
  /** The raw `hbc_session` value, for `POST /api/session` to keep a live session. */
  readonly cookieValue: string | undefined;
  readonly container: StandInContainer;
  /** The request deadline when the route names `deadlineMs`; otherwise undefined. */
  readonly deadline: Deadline | undefined;
}

/** A successful reply: a status, an optional JSON body and extra headers. */
export interface Reply {
  readonly status: number;
  readonly json?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Next.js's second handler argument: the dynamic route parameters. */
export interface HandlerContext {
  readonly params: Promise<Record<string, string | string[] | undefined>>;
}

/** A route handler produced by {@link boundary}. */
export type BoundaryHandler = (request: Request, context: HandlerContext) => Promise<Response>;

/** Marks what {@link boundary} produces, for the coverage test (security-design.md section 2). */
export const BOUNDARY_MARKER = Symbol.for("hbc.routes.boundary");

/** True when `handler` was produced by {@link boundary}. */
export function isBoundaryHandler(handler: unknown): boolean {
  return (
    typeof handler === "function" &&
    (handler as unknown as Record<symbol, unknown>)[BOUNDARY_MARKER] === true
  );
}

/** A reply with a JSON body. */
export function replyJson(status: number, json: unknown, headers?: Record<string, string>): Reply {
  return { status, json, headers };
}

/** A reply with no body. */
export function replyEmpty(status: number, headers?: Record<string, string>): Reply {
  return { status, headers };
}

const EMPTY = z.strictObject({});

/**
 * Builds a route's strict input schema. Absent parts default to "nothing allowed": no path
 * parameters, no query parameters, no body. Request headers other than the ones a schema
 * names are dropped (NFR7.1, NFR7.2).
 */
export function routeInput<
  P extends z.ZodType = typeof EMPTY,
  Q extends z.ZodType = typeof EMPTY,
  B extends z.ZodType = z.ZodUndefined,
  H extends z.ZodType = z.ZodObject<Record<string, never>>,
>(parts: { params?: P; query?: Q; body?: B; headers?: H } = {}) {
  return z.strictObject({
    params: (parts.params ?? EMPTY) as P,
    query: (parts.query ?? EMPTY) as Q,
    body: (parts.body ?? z.undefined()) as B,
    headers: (parts.headers ?? z.object({})) as H,
  });
}

function gatesPassed(session: ResolvedSession, level: GateLevel): boolean {
  const { gates } = session;
  const consent = gates.noticeShown && gates.processingConsent;
  if (level === "none") return true;
  if (level === "consent") return consent;
  const all = consent && gates.declarationsComplete && gates.betaAnswered;
  return level === "all" ? all : all && session.answersLocked;
}

/** `work` raced against `deadline` when there is one; otherwise `work` as it is. */
function within<T>(work: Promise<Result<T>>, deadline: Deadline | undefined): Promise<Result<T>> {
  return deadline ? deadline.race(work) : work;
}

/**
 * The request headers routes may read, by lower-case name: the chunk offset, and the probe token
 * of the probe route (document-intake R-06), which only that route's schema names.
 */
const READ_HEADERS = ["upload-offset", PROBE_TOKEN_HEADER] as const;

function selectedHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of READ_HEADERS) {
    const value = headers.get(name);
    if (value !== null) out[name] = value;
  }
  return out;
}

function toResponse(status: number, json: unknown, headers: Record<string, string> = {}) {
  // 1. No-store on every response, success or failure (FR2.10, NFR7.8).
  const all = new Headers({ ...headers, "Cache-Control": "no-store" });
  if (json === undefined) return new Response(null, { status, headers: all });
  all.set("Content-Type", "application/json");
  return new Response(JSON.stringify(json), { status, headers: all });
}

function errorResponse(mapped: MappedError): Response {
  return toResponse(mapped.status, mapped.body);
}

async function readBody(
  request: Request,
  kind: BodyKind,
  maxBodyBytes: number | undefined,
): Promise<Result<unknown>> {
  if (kind === "json") return readJsonBody(request, maxBodyBytes);
  if (kind === "bytes") {
    return maxBodyBytes === undefined
      ? readChunkBody(request)
      : readBodyLimited(request, maxBodyBytes);
  }
  return { ok: true, value: undefined };
}

async function readParams(context: HandlerContext | undefined) {
  const params = context?.params ? await context.params : {};
  return params ?? {};
}

/**
 * The shared REST boundary every `/api` route handler is built with (security-design.md
 * section 2; BR10.5). In order: (1) `Cache-Control: no-store` on every response; (2) the
 * Origin check on state-changing methods (`403 ORIGIN_REJECTED`, D-CD8); (3) session
 * resolution from the `hbc_session` cookie (`401 SESSION_INVALID`) and the gates
 * (`403 GATE_NOT_PASSED`), then an optional per-session rate limit (`429 RATE_LIMITED`, CN-37);
 * (4) strict parsing of path, query, body and headers
 * (`422 VALIDATION_FAILED`, with no detail of which value failed); (5) the unit call, a
 * thrown fault becoming `INTERNAL` (BR1.5); (6) mapping the Result through the error
 * registry and the text catalogue (BR1.3, BR1.6, BR1.7, NFR7.5). A per-request random
 * correlation ID, never derived from the session, is attached to its log lines.
 */
export function boundary<S extends z.ZodType, M extends SessionMode>(
  spec: BoundarySpec<S, M>,
  call: (args: RouteCall<z.output<S>, M>) => Promise<Result<Reply>>,
): BoundaryHandler {
  const point = spec.flowPoint ?? "default";
  const handler = async (request: Request, context: HandlerContext): Promise<Response> => {
    // Every request property that ends prerendering (headers, URL) is read first, outside
    // any try, so Next.js renders the route per request and nothing it throws to stop a
    // prerender can be caught here (route-handlers.md, "With Cache Components").
    const originHeader = request.headers.get("origin");
    const cookieValue = readSessionCookie(request.headers.get("cookie"));
    const headers = selectedHeaders(request.headers);
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const correlationId = newCorrelationId();
    const deadline = spec.deadlineMs === undefined ? undefined : Deadline.after(spec.deadlineMs);
    let container: StandInContainer | undefined;
    let outcome: RouteOutcome = { code: "INTERNAL" };
    const answerFailure = (mapped: MappedError): Response => {
      outcome = { code: mapped.body.code };
      return errorResponse(mapped);
    };
    const failWith = (code: Parameters<typeof fail>[0], reason: string) => {
      log("route.failure", { code, correlationId });
      return answerFailure(mapFailure(fail(code, reason).error, point));
    };
    const answer = async (): Promise<Response> => {
      try {
        const c = getContainer();
        container = c;
        // 2. Origin
        if (spec.changesState && !isOwnOrigin(originHeader, c.config.siteOrigin)) {
          log("route.origin-rejected", { code: "ORIGIN_REJECTED", correlationId });
          return failWith("ORIGIN_REJECTED", "origin is not our site");
        }
        // 3. Session and gates
        let sessionId: SessionId | undefined;
        let session: ResolvedSession | undefined;
        if (spec.session === "required") {
          if (!cookieValue) return failWith("SESSION_INVALID", "no session cookie");
          const resolveInput =
            spec.resolvePurpose === undefined
              ? { cookieValue }
              : { cookieValue, purpose: spec.resolvePurpose };
          const resolved = await within(
            c.sessionPrivacy.resolveSession(resolveInput, deadline),
            deadline,
          );
          if (!resolved.ok) {
            const code = resolved.error.code;
            const kept = code === "STORE_UNAVAILABLE" || code === "INTERNAL";
            return failWith(kept ? code : "SESSION_INVALID", "session could not be resolved");
          }
          if (!gatesPassed(resolved.value, spec.gates ?? "none")) {
            return failWith("GATE_NOT_PASSED", "gates not passed");
          }
          sessionId = resolved.value.sessionId;
          session = resolved.value;
          // 3a. Rate limit (CN-37): before the body is read, so every call counts.
          if (spec.rateLimit) {
            const allowed = await within(spec.rateLimit(sessionId, c, deadline), deadline);
            if (!allowed.ok) {
              log("route.failure", { code: allowed.error.code, correlationId });
              return answerFailure(mapFailure(allowed.error, point));
            }
          }
        }
        // 4. Input
        const body = await readBody(request, spec.body ?? "none", spec.maxBodyBytes);
        if (!body.ok) return failWith("VALIDATION_FAILED", "body could not be read");
        const raw: RawRouteInput = {
          params: await readParams(context),
          query,
          body: body.value,
          headers,
        };
        const input = parseInput(spec.input, raw);
        if (!input.ok) return failWith("VALIDATION_FAILED", "input did not match its schema");
        // 5. Call (a real user action counts as activity; GET /api/progress never does)
        if (sessionId && (spec.activity ?? spec.changesState)) {
          await within(c.sessionPrivacy.touchActivity(sessionId, deadline), deadline);
        }
        let result: Result<Reply>;
        try {
          result = await call({
            input: input.value,
            sessionId: sessionId as RouteCall<z.output<S>, M>["sessionId"],
            session: session as RouteCall<z.output<S>, M>["session"],
            cookieValue,
            container: c,
            deadline,
          });
        } catch (error) {
          logFault("route.fault", error, { correlationId });
          result = internal();
        }
        // 6. Map
        if (result.ok) {
          outcome = { ok: true };
          return toResponse(result.value.status, result.value.json, result.value.headers);
        }
        log("route.failure", { code: result.error.code, correlationId });
        return answerFailure(mapFailure(result.error, point));
      } catch (error) {
        logFault("route.fault", error, { correlationId });
        return answerFailure(mapFailure(internal().error, point));
      }
    };
    const response = await answer();
    if (spec.onOutcome) await reportOutcome(spec, outcome, container, deadline);
    return response;
  };
  Object.defineProperty(handler, BOUNDARY_MARKER, { value: true });
  return handler;
}

/**
 * Runs the route's outcome hook once, through `afterOrInline` with its cap: the smaller of the
 * route's cap and the deadline's time left. Nothing it does, a bad R-02 setting included, can
 * change the answer: every failure is logged.
 */
async function reportOutcome<S extends z.ZodType, M extends SessionMode>(
  spec: BoundarySpec<S, M>,
  outcome: RouteOutcome,
  container: StandInContainer | undefined,
  deadline: Deadline | undefined,
): Promise<void> {
  const hook = spec.onOutcome;
  if (!hook) return;
  const capMs = Math.min(
    spec.outcomeCapMs ?? OUTCOME_CAP_MS,
    deadline ? deadline.msLeft() : Number.POSITIVE_INFINITY,
  );
  try {
    await afterOrInline(() => hook(outcome, container), { capMs });
  } catch (error) {
    logFault("unit.fault", error, { step: "after-response" });
  }
}
