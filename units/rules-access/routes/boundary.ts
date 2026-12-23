import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail, internal } from "@/contracts/server/errors/result";
import { newCorrelationId } from "@/contracts/server/ids/newId";
import { log, logFault } from "@/contracts/server/log/logger";
import { readBodyLimited, readChunkBody, readJsonBody } from "@/contracts/server/routes/chunkBody";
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
  /**
   * `json` reads a JSON body; `bytes` reads a binary body (an upload chunk) through
   * `readChunkBody`, as a `Uint8Array` in `body` (test-set-quality CN-50; TS-8).
   */
  readonly body?: "none" | "json" | "bytes";
  /**
   * The largest body the route reads: for JSON 64 KiB by default (the change-set routes take up to
   * {@link MAX_CHANGE_SET_BYTES}, CN-16; NFR7.7); for bytes 4 MiB by default. A `Content-Length`
   * over it is refused before anything is read, and a streamed body is cut off past it.
   */
  readonly maxBodyBytes?: number;
  /**
   * True for routes with dynamic path segments (`{checkId}`, `{changeId}`): the input schema is then
   * over `{ query, body, params }`, so a malformed ID in the path is refused like any other field.
   */
  readonly pathParams?: boolean;
  /** Strict schema over `{ query, body }` (and `params`); unknown fields are refused (NFR7.7). */
  readonly input: S;
  /** `Set-Cookie` values sent on every answer of this route, success or failure. */
  readonly alwaysCookies?: readonly string[];
  /**
   * For a route the browser reaches by navigation (the sign-in callback, CN-IU11): every failure,
   * the boundary's own included, answers `303 See Other` to this same-site path instead of a JSON
   * error body. The address is built from the error's code only, never from request data.
   */
  readonly failureRedirect?: (error: { readonly code: string; readonly reason: string }) => string;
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

/** The only types a file answer may have (test-set-quality CN-50; security-design section 5). */
export const FILE_CONTENT_TYPES = ["image/png", "image/jpeg", "application/x-tar"] as const;
/** A file answer's type. */
export type FileContentType = (typeof FILE_CONTENT_TYPES)[number];

/**
 * A file answer (test-set-quality CN-50; R-14): bytes or a stream, a type from the fixed list and a
 * generated name. The boundary sets `Content-Type`, `Content-Disposition` and the sandbox policy.
 */
export interface InternalFile {
  readonly bytes?: Uint8Array;
  readonly stream?: AsyncIterable<Uint8Array>;
  readonly contentType: FileContentType;
  /** A generated name of letters, digits, dots, dashes and underscores; never a user's file name. */
  readonly filename: string;
  /** `inline` (a page picture) by default, or `attachment` (an export archive). */
  readonly disposition?: "inline" | "attachment";
  /** Runs only once the whole file was sent; never after an abort (R-14). */
  readonly onComplete?: () => void | Promise<void>;
}

/** A successful answer: status, optional JSON or file body, extra headers and cookies. */
export interface InternalReply {
  readonly status: number;
  readonly json?: unknown;
  /** A file answer (the snapshot export); its `Content-Type` comes in `headers`. */
  readonly bytes?: Uint8Array;
  /** A file answer with fixed headers (test-set-quality CN-50). */
  readonly file?: InternalFile;
  readonly headers?: Readonly<Record<string, string>>;
  readonly cookies?: readonly string[];
}

/** What Next.js passes a route handler besides the request: the dynamic segments, as a promise. */
export interface InternalRouteContext {
  readonly params: Promise<Record<string, string | string[] | undefined>>;
}

/** A C2 route handler, as Next.js calls it: the request and, for dynamic segments, the params. */
export type InternalHandler = (
  request: Request,
  context?: InternalRouteContext,
) => Promise<Response>;

/** The largest change-set body a C2 route reads: 2,000 edits with room to spare (CN-16). */
export const MAX_CHANGE_SET_BYTES = 4_194_304;

/** The most failing edits a refused change-set answer lists (BR2.3). */
const MAX_PROBLEMS = 100;
/** The longest text of one listed problem field. */
const MAX_PROBLEM_TEXT = 200;

/**
 * The failing edits of a refused change set (BR2.3), if the unit gave any: position, key, field and
 * reason, bounded in number and length. These describe the staff member's own edits, never data.
 */
function problemsOf(result: unknown): Record<string, unknown>[] | undefined {
  const problems = (result as { problems?: unknown }).problems;
  if (!Array.isArray(problems) || problems.length === 0) return undefined;
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, MAX_PROBLEM_TEXT) : "");
  return problems.slice(0, MAX_PROBLEMS).map((p: Record<string, unknown>) => ({
    position: typeof p.position === "number" ? p.position : -1,
    key: text(p.key),
    field: text(p.field),
    reason: text(p.reason),
  }));
}

/** The shortfall kinds a refused promotion may name (test-set-quality BR8.6). */
const SHORTFALL_KINDS = new Set([
  "library-changed-since-run",
  "newer-run-exists",
  "no-real-bills",
  "already-live",
  "not-measured",
  "bills-with-error",
  "bills-without",
  "precision",
]);
/** The most bill IDs a refused import lists (test-set-quality BR7.2). */
const MAX_DETAIL_IDS = 100;
const DETAIL_ID = /^tbl_[A-Za-z0-9_-]{22}$/;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * The bounded details of a test-set refusal (test-set-quality code-generation Steps 48 and 50;
 * change note CN-50, extended): a refused promotion's ordered shortfalls (fixed kinds and numbers
 * only), a refused export's size in bytes, or up to 100 bill IDs of a refused import. Each part is
 * kept only when it has exactly this shape, so no unit text or bill content can reach the answer.
 */
function detailsOf(result: unknown): Record<string, unknown> | undefined {
  const details = (result as { details?: unknown }).details;
  if (typeof details !== "object" || details === null) return undefined;
  const d = details as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (Array.isArray(d.shortfalls)) {
    const shortfalls = d.shortfalls
      .slice(0, SHORTFALL_KINDS.size)
      .filter(
        (x): x is Record<string, unknown> =>
          typeof x === "object" && x !== null && SHORTFALL_KINDS.has(String(x.kind)),
      )
      .map((x) => ({
        kind: String(x.kind),
        ...(finite(x.measured) ? { measured: x.measured } : {}),
        ...(finite(x.required) ? { required: x.required } : {}),
      }));
    if (shortfalls.length > 0) out.shortfalls = shortfalls;
  }
  if (Number.isSafeInteger(d.sizeBytes) && (d.sizeBytes as number) > 0) out.sizeBytes = d.sizeBytes;
  if (Array.isArray(d.testBillIds)) {
    const ids = d.testBillIds
      .slice(0, MAX_DETAIL_IDS)
      .filter((x): x is string => typeof x === "string" && DETAIL_ID.test(x));
    if (ids.length > 0) out.testBillIds = ids;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Marks what {@link internalBoundary} produces, for the coverage test. */
export const INTERNAL_BOUNDARY_MARKER = Symbol.for("hbc.routes.internal-boundary");

/** True when `handler` was built with {@link internalBoundary} (the route coverage test, NFR7.6). */
export function isInternalBoundaryHandler(handler: unknown): boolean {
  return (
    typeof handler === "function" &&
    (handler as unknown as Record<symbol, unknown>)[INTERNAL_BOUNDARY_MARKER] === true
  );
}

/**
 * The key of the role list every {@link internalBoundary} handler carries (change note CN-IU9;
 * internal-ui security-design section 3): a frozen, non-enumerable, read-only property holding the
 * spec's `roles` (empty for a public route), so a test can compare each built handler's roles with
 * the operation's documented `x-roles` without calling it.
 */
export const INTERNAL_BOUNDARY_ROLES = Symbol.for("hbc.routes.internal-boundary-roles");

/**
 * The roles a handler built with {@link internalBoundary} lets through, or `undefined` for anything
 * else (CN-IU9). The answer is the frozen list on the handler itself, never a copy that could drift.
 */
export function internalBoundaryRoles(handler: unknown): readonly StaffRole[] | undefined {
  if (!isInternalBoundaryHandler(handler)) return undefined;
  return (handler as unknown as Record<symbol, readonly StaffRole[] | undefined>)[
    INTERNAL_BOUNDARY_ROLES
  ];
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

/** The shared rate-limit bucket of requests whose client address cannot be read. */
export const UNKNOWN_ADDRESS = "unknown";

/** The client address from the one forwarding header the host sets, or a shared bucket without one. */
export function clientAddressOf(headers: Headers, headerName: string | undefined): string {
  if (!headerName) return UNKNOWN_ADDRESS;
  const value = headers.get(headerName)?.split(",")[0]?.trim();
  return value && value.length <= MAX_ADDRESS ? value : UNKNOWN_ADDRESS;
}

/** The policy of a file answer: nothing it holds can run, load or be framed (CN-50). */
const FILE_POLICY = "sandbox; default-src 'none'; frame-ancestors 'none'";

const SAFE_FILENAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * A file answer's body as a stream that calls `onComplete` only after the last chunk was read by
 * the client, and never when the client aborts (R-14).
 */
function fileBody(file: InternalFile, correlationId: string): ReadableStream<Uint8Array> {
  const source: AsyncIterable<Uint8Array> =
    file.stream ??
    (async function* () {
      yield file.bytes ?? new Uint8Array();
    })();
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (!next.done) {
        controller.enqueue(next.value);
        return;
      }
      controller.close();
      try {
        await file.onComplete?.();
      } catch (error) {
        logFault("route.fault", error, { correlationId });
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

/** The answer for a file reply, or a refusal for a type or name outside the fixed rules. */
function respondFile(
  status: number,
  file: InternalFile,
  cookies: readonly string[],
  correlationId: string,
): Response | undefined {
  if (!FILE_CONTENT_TYPES.includes(file.contentType) || !SAFE_FILENAME.test(file.filename)) {
    return undefined;
  }
  const all = new Headers({
    ...SECURITY_HEADERS,
    "Content-Type": file.contentType,
    "Content-Disposition": `${file.disposition ?? "inline"}; filename="${file.filename}"`,
    "Content-Security-Policy": FILE_POLICY,
  });
  for (const cookie of cookies) all.append("Set-Cookie", cookie);
  return new Response(fileBody(file, correlationId), { status, headers: all });
}

function respond(
  status: number,
  json: unknown,
  headers: Readonly<Record<string, string>> = {},
  cookies: readonly string[] = [],
  bytes?: Uint8Array,
): Response {
  const all = new Headers({ ...headers, ...SECURITY_HEADERS });
  for (const cookie of cookies) all.append("Set-Cookie", cookie);
  if (bytes !== undefined) return new Response(bytes as BodyInit, { status, headers: all });
  if (json === undefined) return new Response(null, { status, headers: all });
  all.set("Content-Type", "application/json");
  return new Response(JSON.stringify(json), { status, headers: all });
}

/**
 * The shared boundary of every `/internal/api` route (security-design.md sections 2 and 3; D-CD8,
 * NFR7.4 to NFR7.11). In order: (1) the security headers, `Cache-Control: no-store` among them, on
 * every answer; (2) the Origin check on state-changing routes (`403 ORIGIN_REJECTED`); (3) the
 * per-address sign-in limit (`429 RATE_LIMITED`; in the launch profile a request with no readable
 * client address is refused the same way, never put in the shared bucket); (4) the staff session
 * from `hbc_staff` only, never the family cookie (`401 NOT_SIGNED_IN`); (5) the per-session API
 * limit; (6) the deny-by-default role check (`403 ROLE_DENIED`); (7) strict input
 * (`422 VALIDATION_FAILED`); (8) the call, a thrown fault becoming `INTERNAL`; (9) the error registry
 * and text catalogue, the unit's reason never sent. A
 * `STEP_UP_REQUIRED` answer carries the step-up address in a `Link` header; a refused change set
 * also lists its failing edits as `problems` (BR2.3, CN-16).
 */
export function internalBoundary<S extends z.ZodType>(
  spec: InternalSpec<S>,
  call: (args: InternalCall<z.output<S>>) => Promise<Result<InternalReply>>,
): InternalHandler {
  const handler = async (request: Request, context?: InternalRouteContext): Promise<Response> => {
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
    const answerFailure = (
      error: Parameters<typeof mapFailure>[0],
      problems?: Record<string, unknown>[],
      details?: Record<string, unknown>,
    ): Response => {
      if (spec.failureRedirect) {
        // A GET navigation route: no Origin check precedes the cookies, so they are always sent.
        const kept = spec.changesState ? cookies : (spec.alwaysCookies ?? []);
        return respond(303, undefined, { Location: spec.failureRedirect(error) }, kept);
      }
      const mapped = mapFailure(error);
      const headers: Record<string, string> =
        error.code === "STEP_UP_REQUIRED" ? { Link: `<${STEP_UP_PATH}>; rel="step-up"` } : {};
      const json = {
        ...mapped.body,
        ...(problems ? { problems } : {}),
        ...(details ? { details } : {}),
      };
      return respond(mapped.status, json, headers, cookies);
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
      // 3. Sign-in limit, per client address. In the launch profile a request whose address cannot be
      // read is refused, never counted in the shared bucket (NFR7.11; review R-02).
      if (spec.rateLimit === "sign-in") {
        if (access.settings.requireClientAddress && clientAddress === UNKNOWN_ADDRESS)
          return failWith("RATE_LIMITED", "no readable client address in the launch profile");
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
      const body =
        spec.body === "json"
          ? await readJsonBody(request, spec.maxBodyBytes)
          : spec.body === "bytes"
            ? spec.maxBodyBytes === undefined
              ? await readChunkBody(request)
              : await readBodyLimited(request, spec.maxBodyBytes)
            : { ok: true as const };
      if (!body.ok) return failWith("VALIDATION_FAILED", "body could not be read");
      const params = spec.pathParams ? { params: { ...((await context?.params) ?? {}) } } : {};
      const parsed = parseInput(spec.input, {
        query,
        body: "value" in body ? body.value : undefined,
        ...params,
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
        if (reply.file) {
          const sent = respondFile(
            reply.status,
            reply.file,
            [...cookies, ...(reply.cookies ?? [])],
            correlationId,
          );
          if (sent) return sent;
          log("route.failure", { code: "INTERNAL", correlationId });
          return answerFailure(internal().error);
        }
        return respond(
          reply.status,
          reply.json,
          reply.headers,
          [...cookies, ...(reply.cookies ?? [])],
          reply.bytes,
        );
      }
      log("route.failure", { code: result.error.code, correlationId });
      return answerFailure(result.error, problemsOf(result), detailsOf(result));
    } catch (error) {
      logFault("route.fault", error, { correlationId });
      return answerFailure(internal().error);
    }
  };
  Object.defineProperty(handler, INTERNAL_BOUNDARY_MARKER, { value: true });
  // CN-IU9: the role list, frozen and non-enumerable; not writable and not configurable.
  Object.defineProperty(handler, INTERNAL_BOUNDARY_ROLES, {
    value: Object.freeze([...(spec.roles ?? [])]),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return handler;
}
