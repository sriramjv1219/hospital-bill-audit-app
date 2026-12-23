import { isOperationKey, type OperationKey } from "@/units/internal-ui/api/operationKeys";

/*
 * The internal pages' one way to call the API (internal-ui NFR7.4; security-design section 4;
 * performance-design section 5; code-generation Step 17). Keys only, never a URL: the path is built
 * from the key's template, always relative and under `/internal/api/`. JSON with
 * `credentials: 'same-origin'`; the browser sets the Origin, which the API checks on every write.
 *
 * - Timeouts: a read 15 s, a write 30 s, an upload chunk 60 s; a timeout answers `TIMEOUT`.
 * - A read that fails on the network or answers 502 or 504 is retried once after 1 s; a write never.
 * - 401 is told apart by its code: `NOT_SIGNED_IN` is `session-ended`; `STEP_UP_REQUIRED` is
 *   `step-up` with the address from `Link: <…>; rel="step-up"`.
 * - 429 pauses the whole tab for 60 s: no call is sent until it has passed.
 * No logging, no storage: answers live in the caller's memory only (NFR8.1).
 */

/** What a call sends. Path values are IDs only; labels and codes never go in a URL (NFR8.1). */
export interface CallOptions {
  readonly params?: Readonly<Record<string, string | number>>;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** A JSON body, or the bytes of an upload chunk. */
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  /**
   * Sent with `keepalive: true`, so it outlives the page (the label draft's leaving save only; the
   * caller keeps the body under the browser's 64 KiB keepalive limit, performance-design section 4).
   */
  readonly keepalive?: boolean;
  /**
   * The answer of a success is read as bytes (a `Blob`), not JSON: the export parts only (W19 step
   * 2; code-generation Step 43). A refusal is still read as JSON, so its code is known.
   */
  readonly binary?: boolean;
}

/** A refusal or failure, with the catalogue code and anything the API listed. */
export interface CallFailure {
  readonly ok: false;
  readonly status: number;
  /**
   * The API's browser code, or `NETWORK` (no answer), `TIMEOUT` (aborted after its time),
   * `ABORTED` (the caller aborted) or `PAUSED` (the tab is waiting after a 429).
   */
  readonly code: string;
  readonly kind: "refused" | "session-ended" | "step-up" | "rate-limited" | "unavailable";
  readonly stepUpAddress?: string;
  readonly problems?: readonly Record<string, unknown>[];
  readonly details?: Readonly<Record<string, unknown>>;
}

/** A call's answer. */
export type CallResult<T = unknown> =
  | { readonly ok: true; readonly status: number; readonly data: T; readonly headers: Headers }
  | CallFailure;

/** What the client needs from its surroundings; tests pass fakes. */
export interface ApiClientDeps {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Makes a timer that aborts; tests pass one they control. */
  readonly timeout?: (ms: number) => AbortSignal;
}

/** The longest wait of a read, a write and an upload chunk (security-design section 4). */
export const TIMEOUTS_MS = Object.freeze({ read: 15_000, write: 30_000, chunk: 60_000 });
/** The wait before the one retry of a read. */
export const READ_RETRY_DELAY_MS = 1_000;
/** How long the tab sends nothing after a 429. */
export const RATE_LIMIT_PAUSE_MS = 60_000;
/** Where every key's path is put. */
export const API_PREFIX = "/internal/api";

const PARAM = /^[A-Za-z0-9_-]{1,64}$/;

/** The path of a key with its values, or an Error for a missing or unsafe value. */
export function pathFor(key: OperationKey, params: CallOptions["params"] = {}): string {
  const template = key.slice(key.indexOf(" ") + 1);
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const value = params[name];
    const text = value === undefined ? "" : String(value);
    if (!PARAM.test(text)) throw new Error(`no usable value for {${name}}`);
    return text;
  });
}

/** The `?…` of a call, without undefined fields, in key order. */
export function queryFor(query: CallOptions["query"] = {}): string {
  const entries = Object.entries(query)
    .filter((e): e is [string, string | number | boolean] => e[1] !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (entries.length === 0) return "";
  return `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`;
}

/** The address in `Link: <…>; rel="step-up"`, if it is a path on this site. */
export function stepUpAddressOf(link: string | null): string | undefined {
  if (!link) return undefined;
  const found = /<([^>]+)>\s*;\s*rel="?step-up"?/.exec(link)?.[1];
  return found !== undefined && found.startsWith("/") && !found.startsWith("//")
    ? found
    : undefined;
}

const kindOf = (status: number, code: string): CallFailure["kind"] => {
  if (status === 401 && code === "STEP_UP_REQUIRED") return "step-up";
  if (status === 401) return "session-ended";
  if (status === 429) return "rate-limited";
  if (status >= 500) return "unavailable";
  return "refused";
};

/** The client. One per tab: the 429 pause covers every call made through it. */
export class ApiClient {
  private pausedUntil = 0;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeout: (ms: number) => AbortSignal;

  constructor(deps: ApiClientDeps = {}) {
    this.fetch = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.timeout = deps.timeout ?? ((ms) => AbortSignal.timeout(ms));
  }

  /** Whether the tab is waiting after a 429, and until when. */
  pauseEndsAt(): number | undefined {
    return this.now() < this.pausedUntil ? this.pausedUntil : undefined;
  }

  async call<T = unknown>(key: OperationKey, options: CallOptions = {}): Promise<CallResult<T>> {
    if (!isOperationKey(key)) throw new Error("unknown operation");
    const method = key.slice(0, key.indexOf(" "));
    const url = `${API_PREFIX}${pathFor(key, options.params)}${queryFor(options.query)}`;
    const read = method === "GET";
    const first = await this.send<T>(method, url, key, options);
    if (!read || options.signal?.aborted) return first;
    const retry =
      !first.ok && (first.code === "NETWORK" || first.status === 502 || first.status === 504);
    if (!retry) return first;
    await this.sleep(READ_RETRY_DELAY_MS);
    return this.send<T>(method, url, key, options);
  }

  private async send<T>(
    method: string,
    url: string,
    key: OperationKey,
    options: CallOptions,
  ): Promise<CallResult<T>> {
    if (this.now() < this.pausedUntil) {
      return { ok: false, status: 429, code: "PAUSED", kind: "rate-limited" };
    }
    const chunk = key.includes("/chunks/");
    const limit = chunk
      ? TIMEOUTS_MS.chunk
      : method === "GET"
        ? TIMEOUTS_MS.read
        : TIMEOUTS_MS.write;
    const timer = this.timeout(limit);
    const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
    const headers: Record<string, string> = {
      Accept: options.binary ? "application/x-tar, application/json" : "application/json",
    };
    let body: BodyInit | undefined;
    if (options.body !== undefined) {
      if (options.body instanceof Uint8Array) {
        headers["Content-Type"] = "application/octet-stream";
        body = options.body as BodyInit;
      } else {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(options.body);
      }
    }
    let response: Response;
    try {
      response = await this.fetch(url, {
        method,
        headers,
        body,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
        ...(options.keepalive ? { keepalive: true } : {}),
      });
    } catch {
      if (options.signal?.aborted)
        return { ok: false, status: 0, code: "ABORTED", kind: "refused" };
      if (timer.aborted) return { ok: false, status: 0, code: "TIMEOUT", kind: "unavailable" };
      return { ok: false, status: 0, code: "NETWORK", kind: "unavailable" };
    }
    if (response.ok && options.binary) {
      try {
        const bytes = await response.blob();
        return { ok: true, status: response.status, data: bytes as T, headers: response.headers };
      } catch {
        if (timer.aborted) return { ok: false, status: 0, code: "TIMEOUT", kind: "unavailable" };
        return { ok: false, status: 0, code: "NETWORK", kind: "unavailable" };
      }
    }
    const json = await response
      .text()
      .then((text) => (text === "" ? undefined : (JSON.parse(text) as unknown)))
      .catch(() => undefined);
    if (response.ok)
      return { ok: true, status: response.status, data: json as T, headers: response.headers };
    const answer = (json ?? {}) as {
      code?: unknown;
      problems?: unknown;
      details?: unknown;
    };
    const code = typeof answer.code === "string" ? answer.code : "INTERNAL";
    if (response.status === 429) this.pausedUntil = this.now() + RATE_LIMIT_PAUSE_MS;
    const stepUpAddress =
      response.status === 401 && code === "STEP_UP_REQUIRED"
        ? stepUpAddressOf(response.headers.get("link"))
        : undefined;
    return {
      ok: false,
      status: response.status,
      code,
      kind: kindOf(response.status, code),
      ...(stepUpAddress ? { stepUpAddress } : {}),
      ...(Array.isArray(answer.problems)
        ? { problems: answer.problems as Record<string, unknown>[] }
        : {}),
      ...(answer.details && typeof answer.details === "object"
        ? { details: answer.details as Record<string, unknown> }
        : {}),
    };
  }
}

let shared: ApiClient | undefined;

/** The tab's one client (the 429 pause covers the whole tab). */
export function tabClient(): ApiClient {
  shared ??= new ApiClient();
  return shared;
}
