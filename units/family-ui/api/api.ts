// The one family API client (NFR7.2, NFR7.5, NFR7.7, NFR3.1; BR1.4, BR2.5, BR2.7, BR9.1; security
// design sections 6 and 15). Every call goes to a relative /api/ path, same-origin, never cached,
// with a 15 s timeout, and nothing is sent while the browser is offline. Each answer goes through
// its named guard; an answer that fails its guard is the generic error. It imports C1 types with
// `import type` only, never a server module (BR11.5).
import type { ErrorCode } from "@/contracts/types/errors";
import { noteRequest } from "@/units/family-ui/journey/offline";
import { errorCodeOf, FamilyError } from "./errors";

/** The request timeout (NFR3.1): a call with no answer in 15 s fails as `TIMEOUT`. */
export const REQUEST_TIMEOUT_MS = 15_000;

/** The methods the family routes use. */
export type ApiMethod = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A guard: true when the answer has the fields the screens branch on (Step 14). */
export type Guard<T> = (value: unknown) => value is T;

/** A successful answer: its status and, for a guarded JSON answer, the value. */
export interface ApiAnswer<T> {
  readonly status: number;
  readonly value: T;
  readonly headers: Headers;
}

/** What a call may add: a JSON body, a guard for the answer, extra request headers. */
export interface ApiOptions<T> {
  readonly body?: unknown;
  readonly guard?: Guard<T>;
  readonly headers?: Readonly<Record<string, string>>;
  /** Raw bytes for an upload chunk, sent as `application/octet-stream`. */
  readonly bytes?: Uint8Array;
  /**
   * True for the start screen's probe reads (W1 step 2, BR1.7, BR1.8): a 401 there means "no
   * session yet", so the 401 hook is not run and the call simply fails with `SESSION_INVALID`.
   */
  readonly quiet401?: boolean;
}

let onUnauthorised: (() => void) | undefined;

/** Sees every answer that reached the browser: method, path, status and the parsed body. */
export type AnswerObserver = (
  method: ApiMethod,
  path: string,
  status: number,
  value: unknown,
) => void;
const observers = new Set<AnswerObserver>();

/**
 * Adds an answer observer (the provider records the file IDs of any 200 `GET /api/uploads` while
 * the rebuild is pending, Infrastructure Design R-07 step 2). Returns the function that removes it.
 */
export function observeAnswers(observer: AnswerObserver): () => void {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
}

/**
 * Wires the 401 hook (BR1.4): the store sets it to `endTab("ended")`. Returns a function that
 * removes it again, for the provider's clean-up.
 */
export function setUnauthorisedHook(hook: () => void): () => void {
  onUnauthorised = hook;
  return () => {
    if (onUnauthorised === hook) onUnauthorised = undefined;
  };
}

/** True for a relative path under /api/ with no scheme, host, `..` or backslash. */
export function isApiPath(path: string): boolean {
  return (
    path.startsWith("/api/") &&
    !path.startsWith("//") &&
    !path.includes("\\") &&
    !path.split(/[?#]/)[0]!.split("/").includes("..")
  );
}

function offline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

async function bodyOf(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Calls a family route and answers its guarded value. Fails with a `FamilyError` carrying a code
 * only: `NETWORK` (offline or no connection), `TIMEOUT`, `GUARD` (the answer is not the shape the
 * screens need) or the C1 code of an error answer (`INTERNAL` when the body names none).
 */
export async function api<T = undefined>(
  method: ApiMethod,
  path: string,
  options: ApiOptions<T> = {},
): Promise<ApiAnswer<T>> {
  if (!isApiPath(path)) throw new Error("api() accepts only a relative /api/ path");
  if (offline()) {
    noteRequest("network");
    throw new FamilyError("NETWORK");
  }

  const headers = new Headers(options.headers);
  let body: BodyInit | undefined;
  if (options.bytes !== undefined) {
    headers.set("Content-Type", "application/octet-stream");
    body = options.bytes as unknown as BodyInit;
  } else if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(options.body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  let value: unknown;
  try {
    response = await fetch(path, {
      method,
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
    value = method === "HEAD" ? undefined : await bodyOf(response);
  } catch {
    // A timeout is not a network failure: the connection may be fine and the server slow.
    if (!controller.signal.aborted) noteRequest("network");
    throw new FamilyError(controller.signal.aborted ? "TIMEOUT" : "NETWORK");
  } finally {
    clearTimeout(timer);
  }
  // Any answer from the server, success or error, shows the connection works (Step 46).
  noteRequest("answered");
  for (const observe of [...observers]) observe(method, path, response.status, value);

  if (!response.ok) {
    const code = (errorCodeOf(value) ?? "INTERNAL") as ErrorCode;
    if (response.status === 401 && !options.quiet401) onUnauthorised?.();
    throw new FamilyError(response.status === 401 ? "SESSION_INVALID" : code, response.status);
  }

  if (options.guard && !options.guard(value)) throw new FamilyError("GUARD", response.status);
  return { status: response.status, value: value as T, headers: response.headers };
}

/** The type of `api()`, for the modules that take a fake call in tests. */
export type ApiCall = typeof api;
