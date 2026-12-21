// The business-logic test harness for document-intake Group 1 (code-generation Step 20): the
// in-memory profile with a scripted fake renderer, a moved clock and a byte store that fails on
// demand. Every file is made up here from fixed synthetic bytes; nothing is a real bill.
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { BillStage } from "@/contracts/types/shapes";
import { createDocumentIntake, type IntakeProfileOptions } from "@/units/document-intake";
import type {
  ByteRange,
  ByteStore,
  ReadAnswer,
  StoredObject,
  WriteAnswer,
} from "@/units/document-intake/files/byteStore";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import { InMemoryPermits } from "@/units/document-intake/render/permits";
import { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";
import {
  answerBytes,
  FakeClock,
  FakeTransport,
  type FakeRun,
  type SeenRequest,
} from "../render/fakeRenderer";

export const SESSION = `ses_${"S".repeat(22)}` as SessionId;
export const OTHER_SESSION = `ses_${"T".repeat(22)}` as SessionId;
export const sessionOf = (c: string) => `ses_${c.repeat(22)}` as SessionId;

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Synthetic bytes of `size` that open as the given format by their first bytes only. */
export function syntheticFile(
  format: "pdf" | "jpeg" | "png" | "docx",
  size: number,
  seed = 1,
): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seed * 17) & 0xff;
  const head =
    format === "pdf"
      ? [...new TextEncoder().encode("%PDF-1.7\n")]
      : format === "jpeg"
        ? [0xff, 0xd8, 0xff, 0xe0]
        : format === "png"
          ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
          : [0x50, 0x4b, 0x03, 0x04];
  bytes.set(head.slice(0, size), 0);
  return bytes;
}

type Op = keyof ByteStore;

/** A byte store that fails chosen calls: `times` failures, or every call when `always`. */
export class FaultyBytes implements ByteStore {
  readonly faults = new Map<Op, number | "always">();
  readonly calls: Op[] = [];
  /** Runs before a call goes through (tests that need a step to happen mid-call). */
  before?: (op: Op) => Promise<void> | void;

  constructor(readonly inner: InMemoryByteStore = new InMemoryByteStore()) {}

  failNext(op: Op, times: number | "always" = 1): void {
    this.faults.set(op, times);
  }

  heal(): void {
    this.faults.clear();
  }

  private async fails(op: Op): Promise<boolean> {
    this.calls.push(op);
    await this.before?.(op);
    const left = this.faults.get(op);
    if (left === undefined) return false;
    if (left === "always") return true;
    if (left <= 1) this.faults.delete(op);
    else this.faults.set(op, left - 1);
    return true;
  }

  private static down<T>(): Result<T> {
    return { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "synthetic store fault" } };
  }

  async putChunk(key: string, bytes: Uint8Array): Promise<Result<void>> {
    return (await this.fails("putChunk")) ? FaultyBytes.down() : this.inner.putChunk(key, bytes);
  }

  async joinChunks(
    keys: readonly string[],
    original: string,
    size: number,
  ): Promise<Result<WriteAnswer>> {
    return (await this.fails("joinChunks"))
      ? FaultyBytes.down()
      : this.inner.joinChunks(keys, original, size);
  }

  async putStream(
    key: string,
    source: AsyncIterable<Uint8Array>,
    size: number,
  ): Promise<Result<WriteAnswer>> {
    if (await this.fails("putStream")) {
      // Drain what the caller sends, as a store that fails on its answer would.
      for await (const _ of source) void _;
      return FaultyBytes.down();
    }
    return this.inner.putStream(key, source, size);
  }

  async getStream(
    key: string,
    range?: ByteRange,
  ): Promise<Result<ReadAnswer<AsyncIterable<Uint8Array>>>> {
    return (await this.fails("getStream")) ? FaultyBytes.down() : this.inner.getStream(key, range);
  }

  async getBytes(key: string, max: number): Promise<Result<ReadAnswer<Uint8Array>>> {
    return (await this.fails("getBytes")) ? FaultyBytes.down() : this.inner.getBytes(key, max);
  }

  async deleteKeys(keys: readonly string[]): Promise<Result<{ deleted: number }>> {
    return (await this.fails("deleteKeys")) ? FaultyBytes.down() : this.inner.deleteKeys(keys);
  }

  async list(prefix: string): Promise<Result<string[]>> {
    return (await this.fails("list")) ? FaultyBytes.down() : this.inner.list(prefix);
  }

  async listObjects(prefix: string): Promise<Result<StoredObject[]>> {
    return (await this.fails("listObjects")) ? FaultyBytes.down() : this.inner.listObjects(prefix);
  }

  /** The keys held for one file, or for the whole session. */
  keysOf(sessionId: SessionId, fileId?: FileId): string[] {
    const prefix = fileId ? `intake/${sessionId}/${fileId}/` : `intake/${sessionId}/`;
    return [...this.inner.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}

/** The answer of a good cut of `pages` pages: one small synthetic part per page. */
export function okRun(
  pages: number,
  text = "",
  format: "pdf" | "jpeg" | "png" | "webp" | "heic" = "pdf",
): (run: number, request: SeenRequest) => FakeRun {
  return (_run, request) => ({
    answer: answerBytes(
      {
        requestId: request.header.requestId,
        outcome: "ok",
        format: format === "heic" ? "jpeg" : format,
        pageCount: pages,
        encrypted: false,
      },
      text,
      Array.from({ length: pages }, (_, k) => new Uint8Array(64 + k).fill(k + 1)),
    ),
  });
}

/** An answer of one outcome other than ok. */
export function outcomeRun(
  outcome: "damaged" | "encrypted" | "too-many-pages" | "wrong-password",
): (run: number, request: SeenRequest) => FakeRun {
  return (_run, request) => ({
    answer: answerBytes({
      requestId: request.header.requestId,
      outcome,
      ...(outcome === "too-many-pages" ? { pageCount: 61 } : {}),
    }),
  });
}

export interface SetUpOptions {
  readonly permitCount?: number;
  readonly lockTimeoutMs?: number;
  /** The closed beta wiring (Group 4); off when absent. */
  readonly beta?: IntakeProfileOptions["beta"];
  /** session-privacy's liveness for the clean-up job (Group 4); none leaves every session. */
  readonly liveness?: IntakeProfileOptions["liveness"];
  readonly quotaBytes?: number;
}

/** The in-memory profile with a fake renderer whose answers the test sets in `script`. */
export function setUp(options: SetUpOptions = {}) {
  const clock = new FakeClock();
  const bytes = new FaultyBytes(new InMemoryByteStore({ now: clock.now }));
  const state: { script: (run: number, request: SeenRequest) => FakeRun } = { script: okRun(1) };
  const transport = new FakeTransport((run, request) => state.script(run, request));
  // Real time for the lock wait, on a timer that never keeps the test run alive.
  const lockSleep = (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms).unref();
    });
  const store = new InMemoryIntakeStore({
    sleep: lockSleep,
    ...(options.lockTimeoutMs !== undefined ? { lockTimeoutMs: options.lockTimeoutMs } : {}),
  });
  const permits = new InMemoryPermits(clock, clock.sleep, options.permitCount ?? 4);
  const unit = createDocumentIntake({
    store,
    bytes,
    permits,
    transport,
    clock,
    sleep: clock.sleep,
    ...(options.beta ? { beta: options.beta } : {}),
    ...(options.liveness ? { liveness: options.liveness } : {}),
    ...(options.quotaBytes !== undefined ? { quotaBytes: options.quotaBytes } : {}),
  });
  const service = unit.service;

  /** Answers the bill stage so files may be announced. */
  const stage = (sessionId: SessionId = SESSION, billStage: BillStage = "at-discharge") =>
    service.setBillStage({ sessionId, billStage });

  /** Announces a file. */
  const announce = (
    file: Uint8Array,
    more: {
      sessionId?: SessionId;
      fileName?: string;
      groupingKey?: string;
      replacesPageId?: string;
    } = {},
  ) =>
    service.announceFile({
      sessionId: more.sessionId ?? SESSION,
      fileName: more.fileName ?? "IMG_0042.pdf",
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/pdf",
      groupingKey: more.groupingKey ?? "g1",
      ...(more.replacesPageId ? { replacesPageId: more.replacesPageId } : {}),
    });

  /** Sends every chunk of a file from `from`. */
  const send = async (
    fileId: FileId,
    file: Uint8Array,
    sessionId: SessionId = SESSION,
    from = 0,
  ): Promise<Result<void>> => {
    for (let offset = from; offset < file.byteLength; offset += INTAKE_CHUNK_SIZE) {
      const sent = await service.appendChunk({
        sessionId,
        fileId,
        offset,
        bytes: file.subarray(offset, Math.min(offset + INTAKE_CHUNK_SIZE, file.byteLength)),
      });
      if (!sent.ok) return sent;
    }
    return { ok: true, value: undefined };
  };

  /** Announces and sends a file, answering its file ID. */
  const upload = async (
    file: Uint8Array,
    more: Parameters<typeof announce>[1] = {},
  ): Promise<FileId> => {
    const announced = await announce(file, more);
    if (!announced.ok) throw new Error(`announce failed: ${announced.error.code}`);
    const sent = await send(announced.value.fileId, file, more.sessionId ?? SESSION);
    if (!sent.ok) throw new Error(`send failed: ${sent.error.code}`);
    return announced.value.fileId;
  };

  const complete = (fileId: FileId, sessionId: SessionId = SESSION) =>
    service.completeFile({ sessionId, fileId });

  /** The file record as the store holds it. */
  const record = async (fileId: FileId, sessionId: SessionId = SESSION) => {
    const read = await store.read(sessionId, async (r) => ({
      ok: true as const,
      value: await r.file(fileId),
    }));
    return read.ok ? read.value : undefined;
  };

  const pagesOf = async (fileId: FileId, sessionId: SessionId = SESSION) => {
    const read = await store.read(sessionId, async (r) => ({
      ok: true as const,
      value: await r.pages(fileId),
    }));
    return read.ok ? read.value : [];
  };

  return {
    clock,
    bytes,
    transport,
    store,
    permits,
    unit,
    service,
    state,
    stage,
    announce,
    send,
    upload,
    complete,
    record,
    pagesOf,
  };
}

export type Harness = ReturnType<typeof setUp>;
