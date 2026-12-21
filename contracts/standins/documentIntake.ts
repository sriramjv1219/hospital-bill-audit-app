import "server-only";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { BetaHandoverSink } from "@/contracts/types/interfaces/c6";
import type {
  AnnounceFileInput,
  AppendChunkInput,
  BillModelInputs,
  DocumentIntake,
  FileListing,
  FileRefInput,
  PageRefInput,
  PageToProcess,
  RecordBillModelResultsInput,
  RecordReadResultsInput,
  SetBillStageInput,
  SetDocumentTypeInput,
  SkipReuploadInput,
  UnlockPdfInput,
} from "@/contracts/types/interfaces/units";
import type { Checklist, DocumentType } from "@/contracts/types/shapes";
import { fail, notImplemented, ok, okVoid } from "@/contracts/server/errors/result";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import { BETA_HANDOVER_POLICY } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import {
  AnnounceFileInput as AnnounceFileSchema,
  AppendChunkInput as AppendChunkSchema,
  CHUNK_SIZE,
  FileRefInput as FileRefSchema,
  PageRefInput as PageRefSchema,
  RecordBillModelResultsInput as RecordBillModelResultsSchema,
  RecordReadResultsInput as RecordReadResultsSchema,
  SkipReuploadInput as SkipReuploadSchema,
} from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import { KeyedStore } from "@/contracts/server/store/keyedStore";
import type { TempFileStore } from "@/contracts/server/store/tempFileStore";
import { nowInstant, operation } from "@/contracts/standins/operation";

/** At most 20 files per session (FR4.4). */
export const MAX_FILES = 20;
/** At most 25,000,000 bytes per file (FR4.4, D-CD16). */
export const MAX_FILE_BYTES = 25_000_000;
/**
 * In the skeleton every file is one page of this document type: a hospital bill whose type is
 * not yet known (document-intake change note CN-DI2 replaced `itemised-bill`).
 */
export const SKELETON_DOCUMENT_TYPE: DocumentType = "unclassified-bill";

type FileState = "ANNOUNCED" | "RECEIVING" | "COMPLETE" | "ORIGINAL_DELETED";

/** An uploaded file's record. It keeps no file name or media type: they are not needed. */
interface FileRecord {
  readonly fileId: FileId;
  readonly sizeBytes: number;
  readonly sha256: string;
  state: FileState;
  received: number;
  /** True while a chunk is being written, so a second chunk at the same time is refused. */
  appending: boolean;
  /** The chunk write under way, so a release can wait for it to finish. */
  appendInFlight?: Promise<unknown>;
  /**
   * The release under way. Once set, no chunk or completion changes the file, so a file
   * being removed never comes back to life and no bytes are written for it (BR10.2).
   */
  releasing?: Promise<Result<{ deleted: true }>>;
  pageId?: PageId;
  originalDeletedAt?: string;
  /** In the skeleton each file is its own document (CN-DI2 `pagesToProcess.documentId`). */
  readonly documentId: DocumentId;
}

interface PageRecord {
  readonly pageId: PageId;
  readonly fileId: FileId;
  readonly pageNumber: number;
  readonly documentId: DocumentId;
  readonly documentType: DocumentType;
}

/** What the document-intake stand-in is built with. */
export interface DocumentIntakeDeps {
  readonly tempFiles: TempFileStore;
  /** The closed beta switch; off in every skeleton profile (BR7.3). */
  readonly betaEnabled?: boolean;
  /** Not wired in any skeleton profile; tests pass a fake (BR7.1). */
  readonly betaSink?: BetaHandoverSink;
  /** The session's beta consent, if any; session-privacy's stand-in records none. */
  readonly betaConsentFor?: (sessionId: SessionId) => BetaConsentId | undefined;
}

/**
 * The document-intake stand-in (C8; functional-spec.md section 7). Originals live only in
 * the session's owner-only temporary folder and are deleted for real once read, including
 * when reading fails, and at session end (BR10.2, NFR8.3). Writes are refused once the
 * session's deletion has started (BR5.9).
 */
export class DocumentIntakeStandIn implements DocumentIntake {
  private readonly files = new KeyedStore<FileRecord>();
  private readonly pages = new KeyedStore<PageRecord>();
  private readonly guard = new LateWriteGuard();

  constructor(private readonly deps: DocumentIntakeDeps) {}

  announceFile(input: AnnounceFileInput): Promise<Result<{ fileId: FileId; chunkSize: number }>> {
    return operation(AnnounceFileSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        if (i.sizeBytes > MAX_FILE_BYTES) {
          return fail("LIMIT_FILE_SIZE", "file is over the size limit", MAX_FILE_BYTES);
        }
        if (this.files.countFor(i.sessionId) >= MAX_FILES) {
          return fail("LIMIT_FILES", "session already has the most files allowed", MAX_FILES);
        }
        const fileId = newId("FileId");
        this.files.put(i.sessionId, fileId, {
          fileId,
          sizeBytes: i.sizeBytes,
          sha256: i.sha256,
          state: "ANNOUNCED",
          received: 0,
          appending: false,
          documentId: newId("DocumentId"),
        });
        return ok({ fileId, chunkSize: CHUNK_SIZE });
      }),
    );
  }

  receivedOffset(input: FileRefInput): Promise<Result<{ offset: number }>> {
    return operation(FileRefSchema, input, async (i) => {
      const file = this.files.get(i.sessionId, i.fileId);
      return file.ok ? ok({ offset: file.value.received }) : file;
    });
  }

  appendChunk(input: AppendChunkInput): Promise<Result<void>> {
    return operation(AppendChunkSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        const found = this.files.get(i.sessionId, i.fileId);
        if (!found.ok) return found;
        const file = found.value;
        const receiving =
          (file.state === "ANNOUNCED" || file.state === "RECEIVING") && !file.releasing;
        // A chunk at the wrong offset, a second chunk while one is being written, or a chunk
        // for a file being removed or already removed is refused, so no chunk is ever
        // written twice and a removed file never receives bytes (functional-spec.md
        // section 7; BR10.2).
        if (!receiving || file.appending || i.offset !== file.received) {
          return fail("UPLOAD_OFFSET_MISMATCH", "chunk offset does not match the received bytes");
        }
        if (file.received + i.bytes.byteLength > file.sizeBytes) {
          return fail("VALIDATION_FAILED", "chunk runs past the announced size");
        }
        file.appending = true;
        const write = this.deps.tempFiles.append(i.sessionId, file.fileId, i.bytes);
        file.appendInFlight = write;
        try {
          const written = await write;
          if (!written.ok) return written;
          if (file.releasing || file.state === "ORIGINAL_DELETED") {
            // The file is being removed (the release waits for this write) or is removed:
            // drop what was just written, refuse the chunk and never revive the record. The
            // release deletes the file again after this write, so a failure here leaves
            // nothing behind; its result is not needed.
            await this.deps.tempFiles.deleteFile(i.sessionId, file.fileId);
            return fail("UPLOAD_OFFSET_MISMATCH", "file was removed while the chunk was written");
          }
          file.received += i.bytes.byteLength;
          file.state = "RECEIVING";
          return okVoid();
        } finally {
          file.appending = false;
          file.appendInFlight = undefined;
        }
      }),
    );
  }

  completeFile(input: FileRefInput): Promise<Result<void>> {
    return operation(FileRefSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        const found = this.files.get(i.sessionId, i.fileId);
        if (!found.ok) return found;
        const file = found.value;
        const removed = () => file.state === "ORIGINAL_DELETED" || file.releasing !== undefined;
        if (file.state === "COMPLETE" || removed()) return okVoid();
        if (file.appending) {
          return fail("UPLOAD_OFFSET_MISMATCH", "a chunk is still being written");
        }
        const data =
          file.received > 0 ? await this.deps.tempFiles.read(i.sessionId, file.fileId) : undefined;
        // A release that started while the bytes were read wins: the record stays removed and
        // no page is built from a file the user removed (BR10.2).
        if (removed()) return okVoid();
        if (data && !data.ok) return data;
        const digest = createHash("sha256")
          .update(data?.value ?? new Uint8Array())
          .digest("hex");
        if (file.received !== file.sizeBytes || digest !== file.sha256) {
          // Start the file again: the browser resends it from offset 0.
          const cleared = await this.deps.tempFiles.deleteFile(i.sessionId, file.fileId);
          if (!cleared.ok) return cleared;
          file.received = 0;
          file.state = "RECEIVING";
          return fail("CHECKSUM_MISMATCH", "file checksum does not match the announced value");
        }
        const pageId = newId("PageId");
        file.state = "COMPLETE";
        file.pageId = pageId;
        this.pages.put(i.sessionId, pageId, {
          pageId,
          fileId: file.fileId,
          pageNumber: 1,
          documentId: file.documentId,
          documentType: SKELETON_DOCUMENT_TYPE,
        });
        log("upload.completed", { count: 1 });
        return okVoid();
      }),
    );
  }

  /** Not part of the skeleton (CN-DI2); the real unit lists files without names (BR3.9). */
  async listFiles(sessionId: SessionId): Promise<Result<FileListing>> {
    void sessionId;
    return notImplemented();
  }

  /**
   * The skeleton's removal is its release: the original and any chunks are deleted (BR10.2).
   * C1's DELETE maps here (CN-DI2).
   */
  removeFile(input: FileRefInput): Promise<Result<{ removed: true }>> {
    return this.releaseOriginal(input).then((released) =>
      released.ok ? ok({ removed: true as const }) : released,
    );
  }

  async unlockPdf(input: UnlockPdfInput): Promise<Result<void>> {
    void input; // the stand-in never accepts a password (NFR8.4)
    return notImplemented();
  }

  async setDocumentType(input: SetDocumentTypeInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  /** Not part of the skeleton: the stand-in never flags a file as not a hospital document. */
  async keepFile(input: FileRefInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  /**
   * CN-DI2 `billModelInputs`, as far as the skeleton knows: every file whose page exists, each
   * its own document of type `unclassified-bill`. The stand-in keeps no bill stage and cannot tell
   * a removal from a release (both delete the original), so it lists no removed file.
   */
  billModelInputs(sessionId: SessionId): Promise<Result<BillModelInputs>> {
    return operation(ids.SessionId, sessionId, async (sid) =>
      ok({
        documents: this.pages.list(sid).map((page) => ({
          fileId: page.fileId,
          documentId: page.documentId,
          documentType: page.documentType,
          removed: false,
        })),
      }),
    );
  }

  /** CN-DI2 `recordBillModelResults`: accepted; the skeleton raises no page prompts. */
  recordBillModelResults(input: RecordBillModelResultsInput): Promise<Result<void>> {
    return operation(RecordBillModelResultsSchema, input, async () => okVoid());
  }

  async setBillStage(input: SetBillStageInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  checklist(sessionId: SessionId): Promise<Result<Checklist>> {
    return operation(ids.SessionId, sessionId, async () =>
      ok({ present: [], missing: [], optional: [], pagePrompts: [] }),
    );
  }

  pagesToProcess(sessionId: SessionId): Promise<Result<PageToProcess[]>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      const pages = this.pages.list(sid).filter((page) => {
        const file = this.files.find(sid, page.fileId);
        return file?.state === "COMPLETE";
      });
      return ok(
        pages.map(({ fileId, pageId, pageNumber, documentId, documentType }) => ({
          fileId,
          pageId,
          pageNumber,
          documentId,
          documentType,
        })),
      );
    });
  }

  pageImage(input: PageRefInput): Promise<Result<Uint8Array>> {
    return operation(PageRefSchema, input, async (i) => {
      const page = this.pages.get(i.sessionId, i.pageId);
      if (!page.ok) return page;
      const file = this.files.find(i.sessionId, page.value.fileId);
      if (file?.state !== "COMPLETE") return fail("NOT_FOUND", "page image not available");
      return this.deps.tempFiles.read(i.sessionId, file.fileId);
    });
  }

  /**
   * CN-DI2 `recordReadResults`: accepted for a page of the session, so case-processing can record
   * every read; the skeleton keeps no reading state and raises no page prompts.
   */
  recordReadResults(input: RecordReadResultsInput): Promise<Result<void>> {
    return operation(RecordReadResultsSchema, input, async (i) => {
      const page = this.pages.get(i.sessionId, i.pageId);
      return page.ok ? okVoid() : page;
    });
  }

  /** CN-DI2 `skipReupload`: the skeleton never asks for a re-upload, so there is none to skip. */
  skipReupload(input: SkipReuploadInput): Promise<Result<void>> {
    return operation(SkipReuploadSchema, input, async (i) => {
      const page = this.pages.get(i.sessionId, i.pageId);
      return page.ok ? fail("VALIDATION_FAILED", "no re-upload was asked for this page") : page;
    });
  }

  releaseOriginal(input: FileRefInput): Promise<Result<{ deleted: true }>> {
    return operation(FileRefSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        const found = this.files.get(i.sessionId, i.fileId);
        if (!found.ok) return found;
        const file = found.value;
        if (file.state === "ORIGINAL_DELETED") return ok({ deleted: true as const });
        // Marked before the first await, so no chunk is accepted from here on; a second
        // release at the same time joins this one instead of handing the file over twice.
        file.releasing ??= this.release(i.sessionId, file).finally(() => {
          file.releasing = undefined;
        });
        return file.releasing;
      }),
    );
  }

  /**
   * Deletes one original. A chunk write already under way is waited for rather than
   * refused: the release must happen in every case (functional-spec.md section 6 step 2),
   * C8 gives `releaseOriginal` no failure code for a busy file, and `DELETE
   * /api/uploads/{fileId}` documents only 204. The wait is bounded by the store retry
   * policy (5 s). The chunk itself is then refused, so its bytes never outlive the release.
   */
  private async release(
    sessionId: SessionId,
    file: FileRecord,
  ): Promise<Result<{ deleted: true }>> {
    await file.appendInFlight;
    await this.handOverIfBeta(sessionId, file);
    // In every case the original and any partial chunks are deleted (BR7.2, BR10.2).
    const removed = await this.deps.tempFiles.deleteFile(sessionId, file.fileId);
    if (!removed.ok) return removed;
    file.state = "ORIGINAL_DELETED";
    file.received = 0;
    file.originalDeletedAt = nowInstant();
    log("original.released", { step: "release-original" });
    return ok({ deleted: true as const });
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      await this.guard.close(sid); // refuses later writes, waits for writes under way (BR5.9)
      this.files.deleteSession(sid);
      this.pages.deleteSession(sid);
      const removed = await this.deps.tempFiles.deleteSession(sid);
      if (!removed.ok) return removed;
      const remains =
        this.files.countFor(sid) > 0 ||
        this.pages.countFor(sid) > 0 ||
        (await this.deps.tempFiles.folderExists(sid));
      if (remains) return fail("STORE_UNAVAILABLE", "session data remains after deletion");
      return ok({ deleted: true as const }); // idempotent: nothing held is also deleted (BR5.4)
    });
  }

  listSessionKeyedEntities(): readonly string[] {
    return ["UploadedFile", "DocumentChecklist"];
  }

  /** Hands a closed-beta original to the sink before deletion; failure raises an alert (BR7.1, BR7.2). */
  private async handOverIfBeta(sessionId: SessionId, file: FileRecord): Promise<void> {
    const { betaEnabled, betaSink, betaConsentFor } = this.deps;
    const betaConsentId = betaConsentFor?.(sessionId);
    if (!betaEnabled || !betaSink || !betaConsentId || file.state !== "COMPLETE") return;
    const data = await this.deps.tempFiles.read(sessionId, file.fileId);
    const handed = data.ok
      ? await withRetry(BETA_HANDOVER_POLICY, () =>
          betaSink.acceptBetaOriginal({
            file: data.value,
            documentType: SKELETON_DOCUMENT_TYPE,
            betaConsentId,
          }),
        )
      : data;
    if (!handed.ok)
      raiseAlert("alert.beta-handover-failed", { step: "beta-handover", code: handed.error.code });
  }
}
