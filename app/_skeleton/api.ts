// The skeleton screens' only way to talk to the server: the C1 routes under /api, never
// cached (FR2.10), same-origin only. Error text is chosen from the text catalogue by code;
// a server reason never reaches the screen (BR1.6).
import { errorText } from "@/text/catalogue";

/** A successful call: the status, the parsed JSON body (if any) and the headers. */
export interface ApiSuccess<T> {
  readonly ok: true;
  readonly status: number;
  readonly data: T;
  readonly headers: Headers;
}

/** A failed call: the browser error code, the catalogue text for it, and `limit` if any. */
export interface ApiFailure {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly limit?: number;
}

export type ApiResult<T> = ApiSuccess<T> | ApiFailure;

/** What a call may send. */
export interface ApiRequest {
  readonly json?: unknown;
  readonly bytes?: Uint8Array;
  readonly headers?: Readonly<Record<string, string>>;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function failure(status: number, code: string, limit?: number): ApiFailure {
  return { ok: false, status, code, message: errorText(code), limit };
}

async function readFailure(response: Response): Promise<ApiFailure> {
  try {
    const body = (await response.json()) as { code?: unknown; limit?: unknown };
    const code = typeof body.code === "string" ? body.code : "INTERNAL";
    const limit = typeof body.limit === "number" ? body.limit : undefined;
    return failure(response.status, code, limit);
  } catch {
    return failure(response.status, "INTERNAL");
  }
}

async function readData(response: Response): Promise<unknown> {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return undefined;
  return response.json();
}

/**
 * Calls a C1 route. `path` is relative to `/api` (for example `/uploads`). A network
 * failure is reported as `INTERNAL`.
 */
export async function api<T = unknown>(
  method: string,
  path: string,
  request: ApiRequest = {},
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { ...request.headers };
  let body: BodyInit | undefined;
  if (request.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(request.json);
  } else if (request.bytes) {
    headers["Content-Type"] = "application/octet-stream";
    body = request.bytes as unknown as BodyInit;
  }
  let response: Response;
  try {
    response = await fetchImpl(`/api${path}`, {
      method,
      headers,
      body,
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    return failure(0, "INTERNAL");
  }
  if (!response.ok) return readFailure(response);
  try {
    return {
      ok: true,
      status: response.status,
      data: (await readData(response)) as T,
      headers: response.headers,
    };
  } catch {
    return failure(response.status, "INTERNAL");
  }
}
