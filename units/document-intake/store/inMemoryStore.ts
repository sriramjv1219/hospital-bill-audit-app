// The in-memory record store (code-generation Step 9; Q2): the same behaviour as the PostgreSQL
// store, for unit tests and the dev and E2E profile. One session's calls run one at a time; a call
// waits at most 5 s for the lock, then answers busy. Each call works on a copy of the session's
// records and commits it only when it succeeds, so a failure leaves nothing half-written.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import { fail, internal } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { realSleep, type Sleep } from "@/units/document-intake/boundary";
import type {
  IntakeChecklist,
  IntakeDocument,
  IntakeFile,
  IntakePage,
} from "@/units/document-intake/model/records";
import {
  LOCK_BUSY_REASON,
  SESSION_LOCK_TIMEOUT_MS,
  type DocumentPatch,
  type FileCondition,
  type FilePatch,
  type InsertFileAnswer,
  type IntakeReader,
  type IntakeStore,
  type IntakeTx,
  type PagePatch,
} from "@/units/document-intake/store/store";

interface SessionRecords {
  checklist?: IntakeChecklist;
  nextAnnounceSeq: number;
  files: Map<FileId, IntakeFile>;
  documents: IntakeDocument[];
  pages: IntakePage[];
}

const empty = (): SessionRecords => ({
  nextAnnounceSeq: 1,
  files: new Map(),
  documents: [],
  pages: [],
});

function copy(records: SessionRecords): SessionRecords {
  return structuredClone(records);
}

const PENDING_STATES = new Set(["announced", "receiving", "splitting", "complete"]);

/** What the in-memory store is built with; tests shorten the lock wait and control sleeping. */
export interface InMemoryStoreOptions {
  readonly lockTimeoutMs?: number;
  readonly sleep?: Sleep;
}

/** The in-memory store. */
export class InMemoryIntakeStore implements IntakeStore {
  private readonly sessions = new Map<SessionId, SessionRecords>();
  private readonly locks = new Map<SessionId, Promise<void>>();
  private readonly lockTimeoutMs: number;
  private readonly sleep: Sleep;

  constructor(options: InMemoryStoreOptions = {}) {
    this.lockTimeoutMs = options.lockTimeoutMs ?? SESSION_LOCK_TIMEOUT_MS;
    this.sleep = options.sleep ?? realSleep;
  }

  async withSessionLock<T>(
    sessionId: SessionId,
    options: { readonly create?: boolean },
    body: (tx: IntakeTx) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    const gate = this.locks.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(
      sessionId,
      gate.then(() => mine),
    );
    const acquired = await Promise.race([
      gate.then(() => true),
      this.sleep(this.lockTimeoutMs).then(() => false),
    ]);
    if (!acquired) {
      // Pass the turn on as soon as the holder finishes, so later callers are not held up.
      void gate.then(release);
      return fail("STORE_UNAVAILABLE", LOCK_BUSY_REASON);
    }
    try {
      const working = copy(this.sessions.get(sessionId) ?? empty());
      if (options.create && !working.checklist) working.checklist = this.newChecklist(sessionId);
      const tx = this.tx(sessionId, working);
      let result: Result<T>;
      try {
        result = await body(tx);
      } catch {
        return internal("store transaction failed");
      }
      if (result.ok) this.commit(sessionId, working);
      return result;
    } finally {
      release();
    }
  }

  async read<T>(
    sessionId: SessionId,
    body: (reader: IntakeReader) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    try {
      return await body(this.reader(sessionId, copy(this.sessions.get(sessionId) ?? empty())));
    } catch {
      return internal("store read failed");
    }
  }

  async close(): Promise<void> {
    // Nothing to close.
  }

  /** Sessions with any record (tests and the deletion-list check). */
  sessionCount(): number {
    return this.sessions.size;
  }

  private commit(sessionId: SessionId, working: SessionRecords): void {
    const isEmpty =
      !working.checklist && working.files.size === 0 && working.documents.length === 0;
    if (isEmpty) this.sessions.delete(sessionId);
    else this.sessions.set(sessionId, working);
  }

  private newChecklist(sessionId: SessionId): IntakeChecklist {
    return {
      checklistId: newId("ChecklistId"),
      sessionId,
      summaryBillFileIds: [],
      duplicatePages: [],
    };
  }

  private reader(sessionId: SessionId, records: SessionRecords): IntakeReader {
    return {
      sessionId,
      checklist: async () => (records.checklist ? structuredClone(records.checklist) : undefined),
      files: async () =>
        [...records.files.values()]
          .sort((a, b) => a.announceSeq - b.announceSeq)
          .map((f) => structuredClone(f)),
      file: async (fileId) => {
        const found = records.files.get(fileId);
        return found ? structuredClone(found) : undefined;
      },
      documents: async () => records.documents.map((d) => structuredClone(d)),
      pages: async (fileId) =>
        records.pages
          .filter((p) => fileId === undefined || p.fileId === fileId)
          .map((p) => structuredClone(p)),
    };
  }

  private tx(sessionId: SessionId, records: SessionRecords): IntakeTx {
    const reader = this.reader(sessionId, records);
    return {
      ...reader,
      setBillStage: async (stage, at) => {
        records.checklist ??= this.newChecklist(sessionId);
        records.checklist.billStage = stage;
        records.checklist.billStageSetAt = at;
        return structuredClone(records.checklist);
      },
      markDeletionStarted: async (at) => {
        records.checklist ??= this.newChecklist(sessionId);
        records.checklist.deletionStartedAt ??= at;
      },
      takeAnnounceSeq: async () => {
        const seq = records.nextAnnounceSeq;
        records.nextAnnounceSeq += 1;
        return seq;
      },
      insertFile: async (file): Promise<InsertFileAnswer> => {
        if (file.sessionId !== sessionId) throw new Error("file of another session");
        if (file.replacesPageId) {
          const pending = [...records.files.values()].find(
            (f) =>
              f.replacesPageId === file.replacesPageId &&
              PENDING_STATES.has(f.uploadState) &&
              !f.replacementApplied,
          );
          if (pending) return { pendingReplacement: pending.fileId };
        }
        records.files.set(file.fileId, structuredClone(file));
        return { inserted: structuredClone(file) };
      },
      updateFile: async (fileId: FileId, patch: FilePatch, condition: FileCondition = {}) => {
        const found = records.files.get(fileId);
        if (!found) return undefined;
        if (condition.states && !condition.states.includes(found.uploadState)) return undefined;
        if (condition.splitAttempt !== undefined && found.splitAttempt !== condition.splitAttempt) {
          return undefined;
        }
        const next: IntakeFile = { ...found };
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete (next as unknown as Record<string, unknown>)[key];
          else (next as unknown as Record<string, unknown>)[key] = value;
        }
        records.files.set(fileId, next);
        return structuredClone(next);
      },
      insertDocument: async (document) => {
        if (document.sessionId !== sessionId) throw new Error("document of another session");
        records.documents.push(structuredClone(document));
      },
      updateDocument: async (documentId, patch: DocumentPatch) => {
        const index = records.documents.findIndex((d) => d.documentId === documentId);
        if (index < 0) return undefined;
        const next: IntakeDocument = { ...records.documents[index] };
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete (next as unknown as Record<string, unknown>)[key];
          else (next as unknown as Record<string, unknown>)[key] = value;
        }
        records.documents[index] = next;
        return structuredClone(next);
      },
      insertPages: async (pages) => {
        for (const page of pages) {
          if (!records.files.has(page.fileId)) throw new Error("page of an unknown file");
          records.pages.push(structuredClone(page));
        }
      },
      updatePage: async (pageId, patch: PagePatch) => {
        const index = records.pages.findIndex((p) => p.pageId === pageId);
        if (index < 0) return undefined;
        const next: IntakePage = { ...records.pages[index] };
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete (next as unknown as Record<string, unknown>)[key];
          else (next as unknown as Record<string, unknown>)[key] = value;
        }
        records.pages[index] = next;
        return structuredClone(next);
      },
      setBillModelResults: async (results, at) => {
        records.checklist ??= this.newChecklist(sessionId);
        records.checklist.duplicatePages = results.duplicatePages.map((p) => ({ ...p }));
        records.checklist.summaryBillFileIds = [...results.summaryBillFileIds];
        records.checklist.lastBillModelAt = at;
        return structuredClone(records.checklist);
      },
      deletePagesOf: async (fileId) => {
        records.pages = records.pages.filter((p) => p.fileId !== fileId);
      },
      deleteSession: async () => {
        records.files.clear();
        records.documents = [];
        records.pages = [];
        records.checklist = undefined;
        records.nextAnnounceSeq = 1;
      },
    };
  }
}
