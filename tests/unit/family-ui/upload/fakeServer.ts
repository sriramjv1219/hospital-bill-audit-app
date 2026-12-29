// A fake of the C1 upload routes for the engine and the upload screen tests (synthetic files only).
// Each call is recorded; a test can queue failures for a method and path, and the listing follows
// what was announced and completed.
import type { ApiAnswer, ApiCall, ApiOptions } from "@/units/family-ui/api/api";
import { FamilyError, type FamilyErrorCode } from "@/units/family-ui/api/errors";
import type { GuardedFile } from "@/units/family-ui/api/guards";
import type { UploadSource } from "@/units/family-ui/upload/UploadEngine";

export interface Sent {
  readonly method: string;
  readonly path: string;
  readonly options?: ApiOptions<unknown>;
}

export interface Failure {
  readonly code: FamilyErrorCode;
  readonly status?: number;
}

/** A made-up file of `size` bytes. */
export function fakeFile(name: string, size: number, type = "application/pdf"): UploadSource {
  return {
    name,
    size,
    type,
    slice: (start: number, end: number) => ({
      arrayBuffer: async () => new Uint8Array(Math.max(0, end - start)).buffer,
    }),
  };
}

export class FakeServer {
  readonly sent: Sent[] = [];
  readonly failures = new Map<string, Failure[]>();
  readonly listing: GuardedFile[] = [];
  readonly offsets = new Map<string, number>();
  /** Extra answers by "METHOD path" (a value, or a function of the options). */
  readonly answers = new Map<string, unknown>();
  private next = 0;

  /** Queues failures for "METHOD path-prefix" (matched with startsWith). */
  fail(key: string, ...failures: Failure[]): void {
    this.failures.set(key, [...(this.failures.get(key) ?? []), ...failures]);
  }

  private takeFailure(method: string, path: string): Failure | undefined {
    for (const [key, list] of this.failures) {
      const [m, p] = key.split(" ");
      if (m === method && path.startsWith(p!) && list.length > 0) return list.shift();
    }
    return undefined;
  }

  readonly call: ApiCall = (async (method: string, path: string, options?: ApiOptions<unknown>) => {
    this.sent.push({ method, path, ...(options ? { options } : {}) });
    const failure = this.takeFailure(method, path);
    if (failure) throw new FamilyError(failure.code, failure.status);
    return this.answer(method, path, options);
  }) as ApiCall;

  private ok<T>(value: T, headers: Record<string, string> = {}, status = 200): ApiAnswer<T> {
    return { status, value, headers: new Headers(headers) };
  }

  private answer(method: string, path: string, options?: ApiOptions<unknown>): ApiAnswer<unknown> {
    const extra = this.answers.get(`${method} ${path}`);
    if (extra !== undefined) {
      return this.ok(
        typeof extra === "function" ? (extra as (o: unknown) => unknown)(options) : extra,
      );
    }
    if (method === "GET" && path === "/api/uploads") return this.ok({ files: [...this.listing] });
    if (method === "POST" && path === "/api/uploads") {
      this.next += 1;
      const fileId = `file-${this.next}`;
      const body = options?.body as { sizeBytes: number };
      this.listing.push({
        fileId,
        uploadState: "announced",
        sizeBytes: body.sizeBytes,
        documentType: "unclassified-bill",
      });
      this.offsets.set(fileId, 0);
      return this.ok({ fileId, chunkSize: 4_194_304 }, {}, 201);
    }
    const id = /^\/api\/uploads\/([^/]+)/.exec(path)?.[1];
    if (id && method === "HEAD") {
      return this.ok(undefined, { "upload-offset": String(this.offsets.get(id) ?? 0) });
    }
    if (id && method === "PATCH") {
      const bytes = (options as { bytes?: Uint8Array }).bytes!;
      this.offsets.set(id, (this.offsets.get(id) ?? 0) + bytes.byteLength);
      return this.ok(undefined, {}, 204);
    }
    if (id && method === "POST" && path.endsWith("/complete")) {
      const row = this.listing.find((f) => f.fileId === id);
      if (row)
        Object.assign(row, { uploadState: "complete", pageCount: 2, documentType: "final-bill" });
      return this.ok(undefined, {}, 202);
    }
    if (id && method === "DELETE") {
      const at = this.listing.findIndex((f) => f.fileId === id);
      if (at >= 0) this.listing.splice(at, 1);
      return this.ok(undefined, {}, 204);
    }
    return this.ok(undefined, {}, 202);
  }

  /** The calls with this method and path prefix. */
  calls(method: string, prefix = ""): Sent[] {
    return this.sent.filter((s) => s.method === method && s.path.startsWith(prefix));
  }
}
