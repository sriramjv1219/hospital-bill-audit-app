// The intake renderer client (LC-6; reliability-design section 3; security-design section 7;
// R-14; code-generation Step 13). It takes a renderer permit, starts a fresh renderer per cut (no
// warm renderer), streams the original from `o` to the renderer's input and the answered parts to
// `a<n>/p<k>` as they arrive, checking the framing and every bound as the bytes stream. The 30 s
// working limit kills the renderer; a time-out or memory breach is retried once in a fresh
// renderer on the same permit (BR3.7). Any cut stops 80 s after its permit was taken (R-14), and
// the permit is given back on every exit. The password is written only to the renderer's input and
// its buffer is overwritten afterwards; it is never logged or kept (BR5.1).
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import {
  encodeIntakeRequestPrefix,
  MAX_INTAKE_ANSWER_HEADER_BYTES,
  parseIntakeAnswerHeader,
  type IntakeAnswerHeader,
  type IntakeFormat,
  type IntakeMode,
} from "@/contracts/server/renderer/protocol";
import type { IntakeClock, Sleep } from "@/units/document-intake/boundary";
import type { ByteStore, WriteAnswer } from "@/units/document-intake/files/byteStore";
import type { RendererPermits } from "@/units/document-intake/render/permits";
import type {
  ConnectionEnd,
  IntakeRendererConnection,
  IntakeRendererTransport,
} from "@/units/document-intake/render/transport";

/** The working limit of one renderer run (security-design section 6). */
export const WORKING_LIMIT_MS = 30_000;
/** Every cut stops this long after its permit was taken (R-14). */
export const CUT_STOP_MS = 80_000;
/** Read in pieces of at most this many bytes while streaming the original. */
export const READ_PIECE = 256 * 1024;

/** What one cut is asked. */
export interface CutRequest {
  readonly sessionId: SessionId;
  readonly fileId: FileId;
  readonly requestId: string;
  readonly mode: IntakeMode;
  /** 60, or 1 for a replacement (BR2.4). */
  readonly maxPages: number;
  readonly originalKey: string;
  /** Where part `k` (from 1) of this cut goes. */
  partKey(k: number): string;
  /** The password for this one attempt; overwritten once written (BR5.1). */
  readonly password?: Uint8Array;
  /**
   * Runs once the permit is held and before any renderer starts: the completion's "start" step
   * (reliability-design section 3 step 4), which sets the file `splitting` under the lock. A
   * failure gives the permit back and is answered as it is; no renderer runs.
   */
  readonly start?: () => Promise<Result<void>>;
}

/** A part written to the store. */
export interface WrittenPart extends WriteAnswer {
  readonly key: string;
}

/** How a cut ended. */
export type CutOutcome =
  | {
      readonly kind: "ok";
      readonly format?: IntakeFormat;
      readonly pageCount?: number;
      readonly encrypted?: boolean;
      /** Page-1 text, for the type only: used once and dropped (BR6.2). */
      readonly text: string;
      readonly parts: readonly WrittenPart[];
    }
  | { readonly kind: "encrypted" | "wrong-password" | "damaged" | "timeout" | "memory" }
  /**
   * Platform failures, not the file's fault (reliability-design section 3 step 9, R-13): no
   * renderer could be reached, or the store failed while the original was read or a part was
   * written. The caller puts the file back as it was before the cut.
   */
  | { readonly kind: "unreachable" | "store-error" }
  | { readonly kind: "too-many-pages"; readonly pageCount?: number };

/** What a cut answers besides its outcome. */
export interface CutAnswer {
  readonly outcome: CutOutcome;
  /** Renderer runs made: 1, or 2 after a retry. */
  readonly runs: number;
  readonly permitWaitedMs: number;
  /** True when the 80 s stop ended the cut (R-14). */
  readonly stopped: boolean;
}

/** What the client is built with. */
export interface IntakeClientDeps {
  readonly permits: RendererPermits;
  readonly transport: IntakeRendererTransport;
  readonly bytes: ByteStore;
  readonly clock: IntakeClock;
  readonly sleep: Sleep;
  readonly workingLimitMs?: number;
  readonly cutStopMs?: number;
}

class Damaged extends Error {}
/** The store failed on our side: the original could not be read or a part could not be written. */
class StoreFailed extends Error {}

/** Reads exact lengths from an answer stream, with bounds checked as bytes arrive. */
class AnswerReader {
  private buffer = new Uint8Array(0);
  private readonly source: AsyncIterator<Uint8Array>;
  private done = false;

  constructor(output: AsyncIterable<Uint8Array>) {
    this.source = output[Symbol.asyncIterator]();
  }

  private async more(): Promise<boolean> {
    if (this.done) return false;
    const next = await this.source.next();
    if (next.done) {
      this.done = true;
      return false;
    }
    const joined = new Uint8Array(this.buffer.byteLength + next.value.byteLength);
    joined.set(this.buffer, 0);
    joined.set(next.value, this.buffer.byteLength);
    this.buffer = joined;
    return true;
  }

  /** The header line, without its newline; more than the bound without one is damaged. */
  async line(max: number): Promise<Uint8Array> {
    for (;;) {
      const at = this.buffer.indexOf(0x0a);
      if (at >= 0) {
        if (at > max) throw new Damaged("header too long");
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        return line;
      }
      if (this.buffer.byteLength > max) throw new Damaged("header too long");
      if (!(await this.more())) throw new Damaged("answer ended before its header");
    }
  }

  /** Exactly `n` bytes. */
  async exactly(n: number): Promise<Uint8Array> {
    while (this.buffer.byteLength < n) {
      if (!(await this.more())) throw new Damaged("answer ended early");
    }
    const out = this.buffer.slice(0, n);
    this.buffer = this.buffer.slice(n);
    return out;
  }

  /** Exactly `n` bytes, streamed. */
  async *stream(n: number): AsyncGenerator<Uint8Array> {
    let left = n;
    while (left > 0) {
      if (this.buffer.byteLength === 0 && !(await this.more()))
        throw new Damaged("answer ended early");
      const take = Math.min(left, this.buffer.byteLength);
      const piece = this.buffer.slice(0, take);
      this.buffer = this.buffer.slice(take);
      left -= take;
      yield piece;
    }
  }

  /** True when nothing follows. */
  async atEnd(): Promise<boolean> {
    while (this.buffer.byteLength === 0) {
      if (!(await this.more())) return true;
    }
    return false;
  }
}

type RunEnd =
  | { readonly kind: "answer"; readonly outcome: CutOutcome }
  | { readonly kind: "limit"; readonly why: "timeout" | "memory" };

/** The intake renderer client. */
export class IntakeRendererClient {
  private readonly workingLimitMs: number;
  private readonly cutStopMs: number;

  constructor(private readonly deps: IntakeClientDeps) {
    this.workingLimitMs = deps.workingLimitMs ?? WORKING_LIMIT_MS;
    this.cutStopMs = deps.cutStopMs ?? CUT_STOP_MS;
  }

  /**
   * Runs one cut. A busy permit wait answers STORE_UNAVAILABLE (reason `renderer-queue-full` or
   * `renderer-wait`); everything else answers an outcome. Parts of a failed run are deleted.
   */
  async cut(request: CutRequest): Promise<Result<CutAnswer>> {
    // The caller's buffer is overwritten at once; one copy lives only until the cut ends, so a
    // retry in a fresh renderer can send it again.
    const secret = request.password?.slice();
    request.password?.fill(0);
    const permit = await this.deps.permits.acquire({
      sessionId: request.sessionId,
      fileId: request.fileId,
    });
    if (!permit.ok) {
      secret?.fill(0);
      return permit;
    }
    const stopAt = this.deps.clock.now() + this.cutStopMs;
    let runs = 0;
    let stopped = false;
    try {
      if (request.start) {
        const started = await request.start();
        if (!started.ok) return started;
      }
      let outcome: CutOutcome = { kind: "damaged" };
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const left = stopAt - this.deps.clock.now();
        if (left <= 0) {
          stopped = true;
          outcome = { kind: "timeout" };
          break;
        }
        runs += 1;
        const limit = Math.min(this.workingLimitMs, left);
        const end = await this.run(request, secret, limit);
        if (end.kind === "answer") {
          outcome = end.outcome;
          break;
        }
        outcome = { kind: end.why };
        if (limit < this.workingLimitMs && end.why === "timeout") {
          stopped = true;
          break;
        }
      }
      return ok({ outcome, runs, permitWaitedMs: permit.value.waitedMs, stopped });
    } finally {
      secret?.fill(0);
      await this.deps.permits.release(permit.value).catch(() => undefined);
    }
  }

  /** One renderer run under its working limit. */
  private async run(
    request: CutRequest,
    secret: Uint8Array | undefined,
    limitMs: number,
  ): Promise<RunEnd> {
    const connection = this.deps.transport.open();
    const written: WrittenPart[] = [];
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<"limit">((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        connection.kill();
        resolve("limit");
      }, limitMs);
    });
    const work = (async (): Promise<CutOutcome> => {
      const sending = this.send(connection, request, secret).catch((error: unknown) => {
        // Our own side failed (the original could not be read): stop the renderer at once. A
        // write refused because the renderer stopped reading is judged by its answer instead.
        if (error instanceof Damaged || error instanceof StoreFailed) connection.kill();
        throw error;
      });
      const [sent, answered] = await Promise.allSettled([
        sending,
        this.receive(connection, request, written),
      ]);
      if (
        sent.status === "rejected" &&
        (sent.reason instanceof Damaged || sent.reason instanceof StoreFailed)
      )
        throw sent.reason;
      if (answered.status === "rejected") throw answered.reason;
      if (sent.status === "rejected" && answered.value.kind === "ok")
        throw new Damaged("input not taken");
      return answered.value;
    })();
    let outcome: CutOutcome | undefined;
    let end: ConnectionEnd;
    try {
      const first = await Promise.race([work.then((o) => ({ o })), limit]);
      if (first !== "limit") outcome = first.o;
    } catch (error) {
      outcome = error instanceof StoreFailed ? { kind: "store-error" } : { kind: "damaged" };
      connection.kill();
    } finally {
      if (timer) clearTimeout(timer);
    }
    work.catch(() => undefined);
    try {
      end = await connection.ended;
    } catch {
      end = "crashed";
    }
    if (timedOut) {
      await this.discard(written);
      return { kind: "limit", why: "timeout" };
    }
    if (end === "unreachable") {
      await this.discard(written);
      return { kind: "answer", outcome: { kind: "unreachable" } };
    }
    if (outcome?.kind === "store-error") {
      await this.discard(written);
      return { kind: "answer", outcome };
    }
    if (end === "memory" && (outcome === undefined || outcome.kind !== "ok")) {
      await this.discard(written);
      return { kind: "limit", why: "memory" };
    }
    if (outcome === undefined || (outcome.kind === "ok" && end !== "normal")) {
      await this.discard(written);
      return { kind: "answer", outcome: { kind: "damaged" } };
    }
    if (outcome.kind !== "ok") await this.discard(written);
    return { kind: "answer", outcome };
  }

  private async send(
    connection: IntakeRendererConnection,
    request: CutRequest,
    secret: Uint8Array | undefined,
  ): Promise<void> {
    const prefix = encodeIntakeRequestPrefix(
      { requestId: request.requestId, mode: request.mode, maxPages: request.maxPages },
      secret,
    );
    if (!prefix.ok) throw new Damaged(prefix.reason);
    try {
      await connection.write(prefix.value.slice());
    } finally {
      prefix.value.fill(0);
    }
    const original = await this.deps.bytes.getStream(request.originalKey);
    if (!original.ok || !original.value.found) throw new StoreFailed("original not readable");
    const source = original.value.value[Symbol.asyncIterator]();
    for (;;) {
      let next: IteratorResult<Uint8Array>;
      try {
        next = await source.next();
      } catch {
        // The store failed part-way through the original: our side, not the file.
        throw new StoreFailed("original read failed");
      }
      if (next.done) break;
      const chunk = next.value;
      for (let at = 0; at < chunk.byteLength; at += READ_PIECE) {
        await connection.write(chunk.subarray(at, at + READ_PIECE));
      }
    }
    await connection.end();
  }

  private async receive(
    connection: IntakeRendererConnection,
    request: CutRequest,
    written: WrittenPart[],
  ): Promise<CutOutcome> {
    const reader = new AnswerReader(connection.output);
    const line = await reader.line(MAX_INTAKE_ANSWER_HEADER_BYTES);
    const parsed = parseIntakeAnswerHeader(line, {
      requestId: request.requestId,
      mode: request.mode,
      maxPages: request.maxPages,
    });
    if (!parsed.ok) throw new Damaged(parsed.reason);
    const header: IntakeAnswerHeader = parsed.value;
    let text = "";
    if (header.textLength > 0) {
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(
          await reader.exactly(header.textLength),
        );
      } catch (error) {
        if (error instanceof Damaged) throw error;
        throw new Damaged("text is not UTF-8");
      }
      if ([...text].length > 500) throw new Damaged("text too long");
    }
    for (let k = 1; k <= header.partLengths.length; k += 1) {
      const length = header.partLengths[k - 1];
      const key = request.partKey(k);
      // A part the renderer cut short is the renderer's fault (damaged); a write the store
      // refused is ours (store-error).
      let framing: unknown;
      const source = (async function* () {
        try {
          yield* reader.stream(length);
        } catch (error) {
          framing = error;
          throw error;
        }
      })();
      const put = await this.deps.bytes.putStream(key, source, length);
      if (!put.ok) {
        written.push({ key, sizeBytes: 0, sha256: "" });
        if (framing instanceof Damaged) throw framing;
        throw new StoreFailed("part not stored");
      }
      written.push({ key, ...put.value });
    }
    if (!(await reader.atEnd())) throw new Damaged("bytes after the last part");
    switch (header.outcome) {
      case "ok":
        return {
          kind: "ok",
          format: header.format,
          pageCount: header.pageCount,
          encrypted: header.encrypted,
          text,
          parts: written.slice(),
        };
      case "too-many-pages":
        return { kind: "too-many-pages", pageCount: header.pageCount };
      default:
        return { kind: header.outcome };
    }
  }

  private async discard(parts: readonly WrittenPart[]): Promise<void> {
    if (parts.length > 0) await this.deps.bytes.deleteKeys(parts.map((p) => p.key));
  }
}

/** The busy reasons the client passes on from the permits, for callers mapping them to `busy`. */
export { BUSY_QUEUE_FULL, BUSY_WAIT } from "@/units/document-intake/render/permits";
