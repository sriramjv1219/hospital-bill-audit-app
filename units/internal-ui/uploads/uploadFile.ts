import {
  CHUNK_SIZE,
  MAX_TEST_BILL_PAGES,
  MAX_TEST_PAGE_BYTES,
} from "@/contracts/shared/testSet/testSet";
import {
  RATE_LIMIT_PAUSE_MS,
  type ApiClient,
  type CallFailure,
  type CallResult,
} from "@/units/internal-ui/api/ApiClient";
import { CallPacer } from "@/units/internal-ui/api/callPacer";

/*
 * One page file sent to the bill's own upload routes (internal-ui W11 step 3, W14; NFR1.7;
 * performance-design section 5; code-generation Step 33): open the upload, send 4 MiB chunks one
 * at a time, complete it. The format comes from the file's first bytes, never its name or type.
 * - A chunk that fails on the network, times out or answers 5xx is resent after 2 s, 4 s and 8 s,
 *   at most three times, and only that chunk (a repeat has the same length).
 * - A 429 pauses 60 s, then the refused call is sent again (at most 5 pauses in one upload).
 * - Every call waits for the tab's pacer (110 calls in a rolling minute).
 * - A refusal (for example REAL_BILLS_NOT_ALLOWED while no residency decision is in force) stops
 *   the upload and is answered unchanged.
 * Bytes are read slice by slice and never kept after their chunk is sent (NFR8.1).
 */

/** The waits before the three resends of a failed chunk. */
export const RESEND_DELAYS_MS = Object.freeze([2_000, 4_000, 8_000]);
/** The most 60 s pauses one upload takes after 429 answers before it stops. */
export const MAX_RATE_LIMIT_PAUSES = 5;

/** A page file the uploader can read in slices; `fileSource` wraps a browser `File`. */
export interface PageSource {
  readonly size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

/** A browser file as a page source. */
export function fileSource(file: Blob): PageSource {
  return {
    size: file.size,
    read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
  };
}

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const starts = (bytes: Uint8Array, sig: readonly number[]) =>
  bytes.length >= sig.length && sig.every((b, i) => bytes[i] === b);

/** The page format by the file's first bytes: a PDF or a PNG, else undefined. */
export function sniffFormat(firstBytes: Uint8Array): "pdf" | "png" | undefined {
  if (starts(firstBytes, PDF)) return "pdf";
  if (starts(firstBytes, PNG)) return "png";
  return undefined;
}

/** The chunks of a file of `totalBytes`. */
export function chunkCountOf(totalBytes: number): number {
  return Math.ceil(totalBytes / CHUNK_SIZE);
}

/** A refusal made in the browser before anything is sent. */
export type LocalRefusal = "WRONG_TYPE" | "EMPTY" | "TOO_LARGE" | "BAD_PAGE_NUMBER";

/** How an upload ended. */
export type UploadOutcome =
  | { readonly ok: true; readonly pageNumber: number; readonly sha256: string }
  | { readonly ok: false; readonly local: LocalRefusal }
  | { readonly ok: false; readonly error: CallFailure };

/** What the uploader is doing, for the progress line. */
export type UploadProgress =
  | { readonly step: "opening" }
  | { readonly step: "sending"; readonly chunk: number; readonly of: number }
  | { readonly step: "resending"; readonly chunk: number; readonly attempt: number }
  | { readonly step: "paused" }
  | { readonly step: "completing" };

/** What an upload needs; tests pass a fake client, clock and pacer. */
export interface UploadDeps {
  readonly client: ApiClient;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pacer?: CallPacer;
  readonly onProgress?: (progress: UploadProgress) => void;
  readonly signal?: AbortSignal;
}

const transient = (e: CallFailure) =>
  e.code === "NETWORK" || e.code === "TIMEOUT" || e.status >= 500;
const limited = (e: CallFailure) => e.kind === "rate-limited";

/** Uploads one page file to `test-bills/{testBillId}/uploads` as page `pageNumber`. */
export async function uploadPage(
  input: { readonly testBillId: string; readonly pageNumber: number; readonly file: PageSource },
  deps: UploadDeps,
): Promise<UploadOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const pacer = deps.pacer ?? new CallPacer(undefined, sleep);
  const progress = deps.onProgress ?? (() => undefined);
  const { testBillId, pageNumber, file } = input;
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > MAX_TEST_BILL_PAGES) {
    return { ok: false, local: "BAD_PAGE_NUMBER" };
  }
  if (file.size < 1) return { ok: false, local: "EMPTY" };
  if (file.size > MAX_TEST_PAGE_BYTES) return { ok: false, local: "TOO_LARGE" };
  const format = sniffFormat(await file.read(0, Math.min(8, file.size)));
  if (!format) return { ok: false, local: "WRONG_TYPE" };

  let pauses = 0;
  /** One call, paced, sent again after each 429 pause (at most MAX_RATE_LIMIT_PAUSES). */
  const send = async (call: () => Promise<CallResult>): Promise<CallResult> => {
    for (;;) {
      await pacer.ready();
      const answer = await call();
      if (answer.ok || !limited(answer) || pauses >= MAX_RATE_LIMIT_PAUSES) return answer;
      pauses += 1;
      progress({ step: "paused" });
      await sleep(RATE_LIMIT_PAUSE_MS);
    }
  };

  const total = file.size;
  const count = chunkCountOf(total);
  progress({ step: "opening" });
  const opened = await send(() =>
    deps.client.call("POST /test-bills/{testBillId}/uploads", {
      params: { testBillId },
      body: { pageNumber, format, totalBytes: total, chunkCount: count },
      ...(deps.signal ? { signal: deps.signal } : {}),
    }),
  );
  if (!opened.ok) return { ok: false, error: opened };
  const uploadId = (opened.data as { uploadId?: unknown } | undefined)?.uploadId;
  if (typeof uploadId !== "string") {
    return { ok: false, error: { ok: false, status: 0, code: "INTERNAL", kind: "unavailable" } };
  }

  for (let n = 1; n <= count; n += 1) {
    progress({ step: "sending", chunk: n, of: count });
    const bytes = await file.read((n - 1) * CHUNK_SIZE, Math.min(n * CHUNK_SIZE, total));
    let attempt = 0;
    for (;;) {
      const put = await send(() =>
        deps.client.call("PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}", {
          params: { testBillId, uploadId, n },
          body: bytes,
          ...(deps.signal ? { signal: deps.signal } : {}),
        }),
      );
      if (put.ok) break;
      if (!transient(put) || attempt >= RESEND_DELAYS_MS.length || deps.signal?.aborted) {
        return { ok: false, error: put };
      }
      await sleep(RESEND_DELAYS_MS[attempt]!);
      attempt += 1;
      progress({ step: "resending", chunk: n, attempt });
    }
  }

  progress({ step: "completing" });
  const done = await send(() =>
    deps.client.call("POST /test-bills/{testBillId}/uploads/{uploadId}/complete", {
      params: { testBillId, uploadId },
      ...(deps.signal ? { signal: deps.signal } : {}),
    }),
  );
  if (!done.ok) return { ok: false, error: done };
  const answer = (done.data ?? {}) as { pageNumber?: unknown; sha256?: unknown };
  return {
    ok: true,
    pageNumber: typeof answer.pageNumber === "number" ? answer.pageNumber : pageNumber,
    sha256: typeof answer.sha256 === "string" ? answer.sha256 : "",
  };
}
