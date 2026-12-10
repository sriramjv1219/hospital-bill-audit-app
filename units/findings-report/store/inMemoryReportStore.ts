import "@/units/findings-report/boundary";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { ReportId, SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { KeyedStore } from "@/contracts/server/store/keyedStore";
import {
  FirstLookSummary,
  MarksDocument,
  RevisionChunk,
  RevisionHeader,
  RevisionPointer,
  STORED_SCHEMA_VERSION,
  type ChunkPart,
} from "@/units/findings-report/model/stored";
import {
  byteLength,
  chunkKey,
  FIRST_LOOK_KEY,
  headerKey,
  MARKS_KEY,
  MAX_STORED_ITEM_BYTES,
  POINTER_KEY,
  revisionOf,
  storedItem,
} from "@/units/findings-report/store/keys";
import type { OpenedRevision, ReportStore } from "@/units/findings-report/store/reportStore";
import { immediateScheduler, type Scheduler } from "@/units/findings-report/store/scheduler";

/**
 * The in-memory ReportStore on the contracts `KeyedStore` (plan Step 6), following
 * bill-analysis's in-memory store: a closed-session marker set, and every document stored as its
 * serialised item (key, session and value), so sizes are measured as stored (R-12) and no caller
 * can hold a reference into the store. Each call yields to the scheduler once, then checks and
 * writes in one synchronous step, so every call is atomic.
 */
export class InMemoryReportStore implements ReportStore {
  private readonly docs = new KeyedStore<string>();
  private readonly closed = new Set<string>();

  constructor(private readonly scheduler: Scheduler = immediateScheduler) {}

  async readPointer(sessionId: SessionId): Promise<Result<RevisionPointer | undefined>> {
    await this.scheduler.yield();
    return this.readOptional(sessionId, POINTER_KEY, RevisionPointer);
  }

  async openRevision(
    sessionId: SessionId,
    expectedLatest: number,
    reportId: ReportId,
  ): Promise<Result<OpenedRevision>> {
    await this.scheduler.yield();
    if (this.closed.has(sessionId)) return fail("SESSION_INVALID", "session is closed");
    const pointer = this.readOptional(sessionId, POINTER_KEY, RevisionPointer);
    if (!pointer.ok) return pointer;
    const latest = pointer.value?.latestStarted ?? 0;
    if (latest !== expectedLatest) return fail("VALIDATION_FAILED", "latestStarted moved");
    const next: RevisionPointer = pointer.value
      ? { ...pointer.value, latestStarted: latest + 1 }
      : { schemaVersion: STORED_SCHEMA_VERSION, reportId, latestStarted: 1 };
    this.put(sessionId, POINTER_KEY, next);
    return ok({
      revision: next.latestStarted,
      reportId: next.reportId,
      ...(next.current !== undefined ? { current: next.current } : {}),
    });
  }

  async writeChunk(
    sessionId: SessionId,
    revision: number,
    part: ChunkPart,
    index: number,
    chunk: RevisionChunk,
  ): Promise<Result<void>> {
    await this.scheduler.yield();
    if (chunk.part !== part) return fail("VALIDATION_FAILED", "chunk part does not match");
    const parsed = RevisionChunk.safeParse(chunk);
    if (!parsed.success) return fail("VALIDATION_FAILED", "chunk does not parse");
    const held = this.holds(sessionId, revision);
    if (!held.ok) return held;
    return this.putSized(sessionId, chunkKey(revision, part, index), parsed.data);
  }

  async writeHeader(sessionId: SessionId, header: RevisionHeader): Promise<Result<void>> {
    await this.scheduler.yield();
    const parsed = RevisionHeader.safeParse(header);
    if (!parsed.success) return fail("VALIDATION_FAILED", "header does not parse");
    const held = this.holds(sessionId, header.revision);
    if (!held.ok) return held;
    return this.putSized(sessionId, headerKey(header.revision), parsed.data);
  }

  async readHeader(sessionId: SessionId, revision: number): Promise<Result<RevisionHeader>> {
    await this.scheduler.yield();
    const header = this.readOptional(sessionId, headerKey(revision), RevisionHeader);
    if (!header.ok) return header;
    return header.value ? ok(header.value) : fail("NOT_FOUND", "no such revision");
  }

  async readChunks(sessionId: SessionId, header: RevisionHeader): Promise<Result<RevisionChunk[]>> {
    await this.scheduler.yield();
    const chunks: RevisionChunk[] = [];
    for (const ref of header.chunks) {
      const chunk = this.readOptional(
        sessionId,
        chunkKey(header.revision, ref.part, ref.index),
        RevisionChunk,
      );
      if (!chunk.ok) return chunk;
      if (!chunk.value) return fail("NOT_FOUND", "a chunk is missing");
      chunks.push(chunk.value);
    }
    return ok(chunks);
  }

  async publish(
    sessionId: SessionId,
    revision: number,
    firstLook?: FirstLookSummary,
  ): Promise<Result<void>> {
    await this.scheduler.yield();
    if (this.closed.has(sessionId)) return fail("SESSION_INVALID", "session is closed");
    const pointer = this.readOptional(sessionId, POINTER_KEY, RevisionPointer);
    if (!pointer.ok) return pointer;
    const p = pointer.value;
    if (!p || p.latestStarted !== revision) return fail("VALIDATION_FAILED", "overtaken");
    if (p.current !== undefined && p.current >= revision) {
      return fail("VALIDATION_FAILED", "current is not older");
    }
    const header = this.readOptional(sessionId, headerKey(revision), RevisionHeader);
    if (!header.ok) return header;
    if (!header.value || header.value.state !== "building") {
      return fail("VALIDATION_FAILED", "revision is not building");
    }
    let look: FirstLookSummary | undefined;
    if (firstLook) {
      const parsed = FirstLookSummary.safeParse(firstLook);
      if (!parsed.success) return fail("VALIDATION_FAILED", "first look does not parse");
      look = parsed.data;
    }
    // One synchronous step: nothing can run between these writes (atomic publish).
    this.put(sessionId, headerKey(revision), { ...header.value, state: "complete" });
    this.put(sessionId, POINTER_KEY, { ...p, current: revision });
    if (look) this.put(sessionId, FIRST_LOOK_KEY, look);
    return okVoid();
  }

  async deleteRevision(sessionId: SessionId, revision: number): Promise<Result<void>> {
    await this.scheduler.yield();
    const current = this.currentOf(sessionId);
    if (current === revision) return okVoid();
    this.removeWhere(sessionId, (n) => n === revision);
    return okVoid();
  }

  async deleteRevisionsBelow(sessionId: SessionId, revision: number): Promise<Result<void>> {
    await this.scheduler.yield();
    const current = this.currentOf(sessionId);
    this.removeWhere(sessionId, (n) => n < revision && n !== current);
    return okVoid();
  }

  async sweepAtOpen(sessionId: SessionId, revision: number): Promise<Result<void>> {
    await this.scheduler.yield();
    const current = this.currentOf(sessionId);
    this.removeWhere(sessionId, (n) => n < revision && n !== current);
    return okVoid();
  }

  async readFirstLook(sessionId: SessionId): Promise<Result<FirstLookSummary | undefined>> {
    await this.scheduler.yield();
    return this.readOptional(sessionId, FIRST_LOOK_KEY, FirstLookSummary);
  }

  async readMarks(sessionId: SessionId): Promise<Result<MarksDocument | undefined>> {
    await this.scheduler.yield();
    return this.readOptional(sessionId, MARKS_KEY, MarksDocument);
  }

  async replaceMarks(sessionId: SessionId, marks: MarksDocument): Promise<Result<void>> {
    await this.scheduler.yield();
    if (this.closed.has(sessionId)) return fail("SESSION_INVALID", "session is closed");
    const parsed = MarksDocument.safeParse(marks);
    if (!parsed.success) return fail("VALIDATION_FAILED", "marks do not parse");
    return this.putSized(sessionId, MARKS_KEY, parsed.data);
  }

  async closeSession(sessionId: SessionId): Promise<Result<void>> {
    await this.scheduler.yield();
    this.closed.add(sessionId);
    return okVoid();
  }

  async listSession(sessionId: SessionId): Promise<Result<string[]>> {
    await this.scheduler.yield();
    return ok(this.keysOf(sessionId));
  }

  async deleteSession(sessionId: SessionId): Promise<Result<void>> {
    await this.scheduler.yield();
    this.docs.deleteSession(sessionId);
    return okVoid();
  }

  async confirmEmpty(sessionId: SessionId): Promise<Result<boolean>> {
    await this.scheduler.yield();
    return ok(this.docs.countFor(sessionId) === 0);
  }

  /** Every stored item as stored, for the tests' scans (no letter, no audience). Test use only. */
  storedItemsFor(sessionId: SessionId): string[] {
    return this.docs.list(sessionId);
  }

  // ---------- helpers: synchronous, so each public call stays atomic ----------

  private keysOf(sessionId: SessionId): string[] {
    return this.docs.list(sessionId).map((item) => (JSON.parse(item) as { key: string }).key);
  }

  private holds(sessionId: SessionId, revision: number): Result<void> {
    if (this.closed.has(sessionId)) return fail("SESSION_INVALID", "session is closed");
    const pointer = this.readOptional(sessionId, POINTER_KEY, RevisionPointer);
    if (!pointer.ok) return pointer;
    if (!pointer.value || pointer.value.latestStarted !== revision) {
      return fail("VALIDATION_FAILED", "overtaken");
    }
    return okVoid();
  }

  private currentOf(sessionId: SessionId): number | undefined {
    const pointer = this.readOptional(sessionId, POINTER_KEY, RevisionPointer);
    return pointer.ok ? pointer.value?.current : undefined;
  }

  private removeWhere(sessionId: SessionId, match: (revision: number) => boolean): void {
    for (const key of this.keysOf(sessionId)) {
      const revision = revisionOf(key);
      if (revision !== undefined && match(revision)) this.docs.remove(sessionId, key);
    }
  }

  private put(sessionId: SessionId, key: string, value: unknown): void {
    this.docs.put(sessionId, key, storedItem(sessionId, key, value));
  }

  private putSized(sessionId: SessionId, key: string, value: unknown): Result<void> {
    const item = storedItem(sessionId, key, value);
    if (byteLength(item) > MAX_STORED_ITEM_BYTES) {
      return fail("VALIDATION_FAILED", "item above 256 KB");
    }
    this.docs.put(sessionId, key, item);
    return okVoid();
  }

  private readOptional<S extends z.ZodType>(
    sessionId: SessionId,
    key: string,
    schema: S,
  ): Result<z.output<S> | undefined> {
    const item = this.docs.find(sessionId, key);
    if (item === undefined) return ok(undefined);
    const stored = JSON.parse(item) as { sessionId: string; key: string; value: unknown };
    if (stored.sessionId !== sessionId || stored.key !== key) {
      return fail("NOT_FOUND", "record not found");
    }
    const parsed = schema.safeParse(stored.value);
    // A document of another schema version, or damaged, is never served (R-19).
    if (!parsed.success) return fail("INTERNAL", "stored document does not parse");
    return ok(parsed.data);
  }
}
