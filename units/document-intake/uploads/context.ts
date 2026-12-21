// What the upload operations share (code-generation Step 17): their dependencies, the in-memory
// file-name matches kept from announce to completion (BR6.2), the bounded wait on a cut under way
// (reliability-design section 5), and the deletion of a file's stored bytes.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { DocumentType } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import type { IntakeClock, Sleep } from "@/units/document-intake/boundary";
import type { ByteStore } from "@/units/document-intake/files/byteStore";
import { allKeysOf } from "@/units/document-intake/files/keys";
import type { IntakeFile } from "@/units/document-intake/model/records";
import type { BetaWiring, HandoversUnderWay } from "@/units/document-intake/deletion/beta";
import type { IntakeRendererClient } from "@/units/document-intake/render/intakeClient";
import type { RendererPermits } from "@/units/document-intake/render/permits";
import type { IntakeStore } from "@/units/document-intake/store/store";
import type { ArrivalLog } from "@/units/document-intake/telemetry/burst";
import {
  CUT_WAIT_REASON,
  logDeletion,
  type DeletionKind,
} from "@/units/document-intake/telemetry/events";

/** A bounded wait re-reads the file this often (reliability-design section 5). */
export const CUT_WAIT_STEP_MS = 250;
/** A bounded wait gives up after this long and answers `busy` (reliability-design section 5). */
export const CUT_WAIT_MS = 5_000;
/** A chunk write older than this counts as abandoned (reliability-design section 6). */
export const CHUNK_ABANDONED_MS = 30_000;

/** What the upload operations are built with. */
export interface IntakeDeps {
  readonly store: IntakeStore;
  readonly bytes: ByteStore;
  readonly client: Pick<IntakeRendererClient, "cut">;
  readonly arrivals: ArrivalLog;
  readonly clock: IntakeClock;
  readonly sleep: Sleep;
  /** The permits, read for the permits-held gauge after each completion (observability-design 1). */
  readonly permits?: Pick<RendererPermits, "held">;
  /** The closed beta as this process is wired with it (BR8.5); off when absent. */
  readonly beta?: BetaWiring;
  /** This process's hand-overs under way, cancelled by session deletion (BR8.4). */
  readonly handovers?: HandoversUnderWay;
  /** A rate count held in this process's memory, whose rows go with the session (dev profile). */
  readonly rateCounter?: { forget(sessionId: SessionId): void };
}

/**
 * The file-name matches of announced files, kept in this process's memory only until the file's
 * completion and never stored or logged (BR6.2, BR1.2). Only the matched type is kept, never the
 * name. A completion that runs in another process finds none and keeps `unclassified-bill`.
 */
export class NameMatches {
  private readonly bySession = new Map<SessionId, Map<FileId, DocumentType>>();

  set(sessionId: SessionId, fileId: FileId, type: DocumentType | undefined): void {
    if (!type) return;
    let files = this.bySession.get(sessionId);
    if (!files) {
      files = new Map();
      this.bySession.set(sessionId, files);
    }
    files.set(fileId, type);
  }

  /** The match for a file, taken out once used. */
  take(sessionId: SessionId, fileId: FileId): DocumentType | undefined {
    const files = this.bySession.get(sessionId);
    const type = files?.get(fileId);
    files?.delete(fileId);
    if (files && files.size === 0) this.bySession.delete(sessionId);
    return type;
  }

  forget(sessionId: SessionId, fileId?: FileId): void {
    if (fileId === undefined) this.bySession.delete(sessionId);
    else this.take(sessionId, fileId);
  }

  /** How many matches are held (tests). */
  get size(): number {
    let n = 0;
    for (const files of this.bySession.values()) n += files.size;
    return n;
  }
}

/** Reads one file of the session without the lock. */
export async function readFile(
  deps: IntakeDeps,
  sessionId: SessionId,
  fileId: FileId,
): Promise<Result<IntakeFile | undefined>> {
  return deps.store.read(sessionId, async (reader) => ok(await reader.file(fileId)));
}

/**
 * Waits while the file is `splitting`, re-reading every 250 ms for at most 5 s. Answers the file
 * once it has left `splitting`, or `busy` (`cut-wait`) when it has not (R-15).
 */
export async function waitWhileSplitting(
  deps: IntakeDeps,
  sessionId: SessionId,
  fileId: FileId,
): Promise<Result<IntakeFile | undefined>> {
  const until = deps.clock.now() + CUT_WAIT_MS;
  for (;;) {
    await deps.sleep(CUT_WAIT_STEP_MS);
    const read = await readFile(deps, sessionId, fileId);
    if (!read.ok) return read;
    if (read.value?.uploadState !== "splitting") return read;
    if (deps.clock.now() >= until) return fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
  }
}

/** Every key a file may hold: its chunks, its original and every attempt's parts. */
export function keysOfFile(
  file: Pick<IntakeFile, "sessionId" | "fileId" | "chunkCount">,
): string[] {
  return allKeysOf(file.sessionId, file.fileId, file.chunkCount);
}

/** Deletes keys and logs the deletion; a failure answers STORE_UNAVAILABLE. */
export async function deleteKeys(
  deps: IntakeDeps,
  keys: readonly string[],
  kind: DeletionKind,
): Promise<Result<void>> {
  const deleted = await deps.bytes.deleteKeys(keys);
  logDeletion(kind, deleted.ok, keys.length);
  return deleted.ok ? ok(undefined) : fail("STORE_UNAVAILABLE", "stored bytes not deleted");
}
