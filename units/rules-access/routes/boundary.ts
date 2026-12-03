import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail, internal } from "@/contracts/server/errors/result";
import { newCorrelationId } from "@/contracts/server/ids/newId";
import { log, logFault } from "@/contracts/server/log/logger";
import { readJsonBody } from "@/contracts/server/routes/chunkBody";
import { mapFailure } from "@/contracts/server/routes/errorResponse";
import { isOwnOrigin } from "@/contracts/server/routes/origin";
import { parseInput } from "@/contracts/server/schemas/parse";
import { getContainer, type StandInContainer } from "@/contracts/standins/container";
import type { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import type { ActiveSession } from "@/units/rules-access/auth/sessions";
import { LOGIN_COOKIE, readCookie, STAFF_COOKIE } from "@/units/rules-access/routes/cookies";

/** The step-up route a `STEP_UP_REQUIRED` answer points to (security-design.md section 2). */
export const STEP_UP_PATH = "/internal/api/auth/step-up";

/** Which rate limit a route counts against (NFR7.11): per client address, per session, or none. */
export type RateLimitKind = "sign-in" | "api" | "none";

/** What an internal route supplies to the wrapper (security-design.md sections 2 and 3). */
export interface InternalSpec<S extends z.ZodType> {
  /** True for POST, PUT and DELETE routes: the Origin check runs before anything else (D-CD8). */
  readonly changesState: boolean;
  /** `public` routes need no staff session (the sign-in routes and the health route, D-CD14). */
  readonly access: "public" | "session";
  /**
   * The roles that may use a session route. Deny by default: a session route with no role list is
   * refused with `ROLE_DENIED` before its input is read (NFR7.6).
   */
  readonly roles?: readonly StaffRole[];
  /**
   * The call runs the combined `authorize` itself (role check and access-log entry, allowed or
   * denied, BR11.1), so the wrapper does not check the role first and the denial is still logged.
   */
  readonly authorizeInCall?: boolean;
  readonly rateLimit: RateLimitKind;
  readonly body?: "none" | "json";
  /** Strict schema over `{ query, body }`; unknown fields are refused (NFR7.7). */
  readonly input: S;
  /** `Set-Cookie` values sent on every answer of this route, success or failure. */
  readonly alwaysCookies?: readonly string[];
}

/** The signed-in caller of a session route. */
export interface Caller {
  readonly staffId: StaffId;
  readonly staffSessionId: StaffSessionId;
}

/** What the route's call receives once every check has passed. */
export interface InternalCall<I> {
  readonly input: I;
  readonly active?: ActiveSession;
  readonly caller?: Caller;
  readonly staffCookie: string | undefined;
  readonly loginCookie: string | undefined;
  readonly clientAddress: string;
  readonly requestUrl: URL;
  readonly container: StandInContainer;
  readonly access: InternalAccess;
  readonly siteOrigin: string;
}

/** A successful answer: status, optional JSON body, extra headers and cookies. */
export interface InternalReply {
  readonly status: number;
  readonly json?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly cookies?: readonly string[];
}

export type InternalHandler = (request: Request) => Promise<Response>;

/** Marks what {@link internalBoundary} produces, for the coverage test. */
export const INTERNAL_BOUNDARY_MARKER = Symbol.for("hbc.routes.internal-boundary");

export function isInternalBoundaryHandler(handler: unknown): boolean {
  return (
    typeof handler === "function" &&
    (handler as unknown as Record<symbol, unknown>)[INTERNAL_BOUNDARY_MARKER] === true
  );
}

/**
 * The headers on every internal answer: no caching anywhere (a staff page or list is never stored by
 * the browser or a proxy), no content sniffing, nothing loaded and no framing (security-design.md 2).
 */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
};

/** The longest client address kept from the forwarding header. */
const MAX_ADDRESS = 64;

/** The client address from the one forwarding header the host sets, or a shared bucket without one. */
export function clientAddressOf(headers: Headers, headerName: string | undefined): string {
  if (!headerName) return "unknown";
  const value = headers.get(headerName)?.split(",")[0]?.trim();
  return value && value.length <= MAX_ADDRESS ? value : "unknown";
}

function respond(
  status: number,
  json: unknown,
  headers: Readonly<Record<string, string>> = {},
  cookies: readonly string[] = [],
): Response {
  const all = new Headers({ ...headers, ...SECURITY_HEADERS });
  for (const cookie of cookies) all.append("Set-Cookie", cookie);
  if (json === undefined) return new Response(null, { status, headers: all });
  all.set("Content-Type", "application/json");
  return new Response(JSON.stringify(json), { status, headers: all });
}

/**
 * The shared boundary of every `/internal/api` route (security-design.md sections 2 and 3; D-CD8,
 * NFR7.4 to NFR7.11). In order: (1) the security headers, `Cache-Control: no-store` among them, on
 * every answer; (2) the Origin check on state-changing routes (`403 ORIGIN_REJECTED`); (3) the
 * per-address sign-in limit (`429 RATE_LIMITED`); (4) the staff session from `hbc_staff` only, never
 * the family cookie (`401 NOT_SIGNED_IN`); (5) the per-session API limit; (6) the deny-by-default role
 * check (`403 ROLE_DENIED`); (7) strict input (`422 VALIDATION_FAILED`); (8) the call, a thrown fault
 * becoming `INTERNAL`; (9) the error registry and text catalogue, the unit's reason never sent. A
 * `STEP_UP_REQUIRED` answer carries the step-up address in a `Link` header.
 */
export function internalBoundary<S extends z.ZodType>(
  spec: InternalSpec<S>,
  call: (args: InternalCall<z.output<S>>) => Promise<Result<InternalReply>>,
): InternalHandler {
  const handler = async (request: Request): Promise<Response> => {
    // Request headers and the URL are read before any try, so Next.js renders the route per
    // request and nothing it throws to stop a prerender is caught here (route-handlers.md).
    const originHeader = request.headers.get("origin");
    const cookieHeader = request.headers.get("cookie");
    const requestHeaders = new Headers(request.headers);
    const requestUrl = new URL(request.url);
    const query = Object.fromEntries(requestUrl.searchParams);
    const correlationId = newCorrelationId();
    // The route's own cookies are sent only once the Origin check has passed, so a cross-site POST
    // to sign-out cannot clear a staff cookie (D-CD8).
    let cookies: readonly string[] = [];
    const answerFailure = (error: Parameters<typeof mapFailure>[0]): Response => {
      const mapped = mapFailure(error);
      const headers: Record<string, string> =
        error.code === "STEP_UP_REQUIRED" ? { Link: `<${STEP_UP_PATH}>; rel="step-up"` } : {};
      return respond(mapped.status, mapped.body, headers, cookies);
    };
    const failWith = (code: Parameters<typeof fail>[0], reason: string): Response => {
      log("route.failure", { code, correlationId });
      return answerFailure(fail(code, reason).error);
    };
    try {
      const container = getContainer();
      const access = container.rulesAccess.access;
      const siteOrigin = container.config.siteOrigin;
      const clientAddress = clientAddressOf(requestHeaders, access.settings.clientAddressHeader);
      // 2. Origin
      if (spec.changesState && !isOwnOrigin(originHeader, siteOrigin)) {
        log("route.origin-rejected", { code: "ORIGIN_REJECTED", correlationId });
        return failWith("ORIGIN_REJECTED", "origin is not our site");
      }
      cookies = spec.alwaysCookies ?? [];
      // 3. Sign-in limit, per client address
      if (spec.rateLimit === "sign-in") {
        const limited = await access.limit("sign-in", clientAddress);
        if (!limited.ok) return answerFailure(limited.error);
      }
      // 4. Session
      const staffCookie = readCookie(cookieHeader, STAFF_COOKIE);
      let active: ActiveSession | undefined;
      if (spec.access === "session") {
        const resolved = await access.session(staffCookie);
        if (!resolved.ok) {
          const kept = resolved.error.code === "STORE_UNAVAILABLE";
          return failWith(kept ? "STORE_UNAVAILABLE" : "NOT_SIGNED_IN", "no valid staff session");
        }
        active = resolved.value;
        // 5. API limit, per session
        if (spec.rateLimit === "api") {
          const limited = await access.limit("api", active.session.staffSessionId);
          if (!limited.ok) return answerFailure(limited.error);
        }
        // 6. Role, deny by default
        if (!spec.authorizeInCall) {
          const allowed = await access.gate.requireRole(active.account.staffId, spec.roles ?? []);
          if (!allowed.ok) return answerFailure(allowed.error);
        } else if (!spec.roles || spec.roles.length === 0) {
          return failWith("ROLE_DENIED", "no role may use this");
        }
      }
      // 7. Input
      const body = spec.body === "json" ? await readJsonBody(request) : { ok: true as const };
      if (!body.ok) return failWith("VALIDATION_FAILED", "body could not be read");
      const parsed = parseInput(spec.input, {
        query,
        body: "value" in body ? body.value : undefined,
      });
      if (!parsed.ok) return failWith("VALIDATION_FAILED", "input did not match its schema");
      // 8. Call
      let result: Result<InternalReply>;
      try {
        result = await call({
          input: parsed.value,
          ...(active
            ? {
                active,
                caller: {
                  staffId: active.account.staffId,
                  staffSessionId: active.session.staffSessionId,
                },
              }
            : {}),
          staffCookie,
          loginCookie: readCookie(cookieHeader, LOGIN_COOKIE),
          clientAddress,
          requestUrl,
          container,
          access,
          siteOrigin,
        });
      } catch (error) {
        logFault("route.fault", error, { correlationId });
        result = internal();
      }
      // 9. Map
      if (result.ok) {
        const reply = result.value;
        return respond(reply.status, reply.json, reply.headers, [
          ...cookies,
          ...(reply.cookies ?? []),
        ]);
      }
      log("route.failure", { code: result.error.code, correlationId });
      return answerFailure(result.error);
    } catch (error) {
      logFault("route.fault", error, { correlationId });
      return answerFailure(internal().error);
    }
  };
  Object.defineProperty(handler, INTERNAL_BOUNDARY_MARKER, { value: true });
  return handler;
}
