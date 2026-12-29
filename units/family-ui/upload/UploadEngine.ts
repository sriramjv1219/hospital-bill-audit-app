// The upload engine (NFR11.8, NFR8.6; BR4.2 to BR4.8; W6, W7; performance design section 7). One
// instance per tab, owned by `JourneyProvider`, so sends keep going while Next.js keeps the upload
// page hidden. Per file: hash -> POST /uploads -> HEAD -> PATCH per 4 MiB chunk in order -> POST
// …/complete, then GET /uploads once (the screen reads GET /checklist on `onCompleted`). At most
// three files are in flight. A failed call is retried after 1, 2, 4 and 8 s and the file is then
// "Paused"; a 429 waits 60 s and is not counted; `resumeAll()` (the `online` event) and "Try again"
// continue from the server's offset. The engine keeps a chosen `File` only until it is sent and
// never keeps a name in a log; rows are plain data for the store.
import { api, type ApiAnswer, type ApiCall } from "@/units/family-ui/api/api";
import { FamilyError, isFamilyError } from "@/units/family-ui/api/errors";
import { isAnnounced, isFileListing, type GuardedFile } from "@/units/family-ui/api/guards";
import { countsTowardLimit, type FileRowModel, type FileStatus } from "./fileStatus";
import { sha256OfFile } from "./hash";
import { checkLimits } from "./limits";

/** The chunk size the contract fixes (D-CD16). */
export const CHUNK_BYTES = 4_194_304;
/** At most three files in flight (BR4.4). */
export const MAX_IN_FLIGHT = 3;
/** The waits before each resend of a failed call (BR4.5); the fifth failure pauses the file. */
export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;
/** The wait after a 429: the boundary sends no Retry-After (performance design section 7). */
export const RATE_LIMIT_WAIT_MS = 60_000;
/** How many offset mismatches in a row the engine follows before it gives up on a file. */
export const MAX_RESYNCS = 3;

/** The API call the engine uses (the real `api()` by default; tests pass a fake). */
export type { ApiCall };

/** One call that `attempt` may send again. */
interface Sender<T> {
  (): Promise<ApiAnswer<T>>;
}

/** Works out a file's SHA-256 in hex (the real `sha256OfFile` by default). */
export interface FileHasher {
  (file: UploadSource): Promise<string>;
}

/** A chosen file: a browser `File`, or any blob with a name for tests. */
export interface UploadSource {
  readonly size: number;
  readonly type: string;
  readonly name?: string;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** What the engine tells its owner. */
export interface UploadEngineDeps {
  readonly onChange: (files: readonly FileRowModel[], knowsAllFiles: boolean) => void;
  /** A 201 on `POST /uploads` adds the ID; a `DELETE` removes it (`checkFileIds`, Step 44). */
  readonly onFileId?: (change: { readonly added?: string; readonly removed?: string }) => void;
  /** A file finished (or was unlocked) and the listing was read: read `GET /checklist`. */
  readonly onCompleted?: () => void;
  /** A 403 `GATE_NOT_PASSED` on a call: the screen goes to `/consent` (BR1.3). */
  readonly onGateClosed?: () => void;
  /** `BILL_STAGE_REQUIRED`: the screen focuses "When are you checking?" (BR4.1). */
  readonly onStageRequired?: () => void;
  /** A row's status kind changed (the screen announces finished, failed and paused, BR4.8). */
  readonly onStatus?: (row: FileRowModel) => void;
  readonly call?: ApiCall;
  readonly hash?: FileHasher;
  readonly randomKey?: () => string;
}

/** The screen's handlers for the engine's events, set while the upload screen is mounted. */
export interface UploadHandlers {
  readonly completed?: () => void;
  readonly status?: (row: FileRowModel) => void;
  readonly gateClosed?: () => void;
  readonly stageRequired?: () => void;
}

/** How a file is being added: its grouping key and, for a retaken page, the page it replaces. */
export interface AddOptions {
  readonly groupingKey?: string;
  readonly replacesPageId?: string;
}

/** The outcome of a password try (W8 step 4). */
export type UnlockOutcome = "unlocked" | "wrong" | "used" | "failed";

interface Entry {
  row: FileRowModel;
  file?: UploadSource;
  sha256?: string;
  replacesPageId?: string;
  running: boolean;
  cancelled: boolean;
  checksumResent: boolean;
}

type Attempt<T> =
  | { readonly ok: true; readonly answer: ApiAnswer<T> }
  | { readonly ok: false; readonly paused: true }
  | { readonly ok: false; readonly paused?: false; readonly error: FamilyError }
  | { readonly stopped: true; readonly ok: false };

/** A new random grouping key: 22 characters of letters, digits, - and _ (BR4.3). */
export function newGroupingKey(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The media type announced for a file; an unknown type is sent as a generic binary. */
export function mediaTypeOf(file: UploadSource): string {
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(file.type) ? file.type : "application/octet-stream";
}

/** The name announced for a file: at most 255 characters, never empty. */
export function announcedName(file: UploadSource): string {
  const name = (file.name ?? "").trim();
  return (name.length > 0 ? name : "document").slice(0, 255);
}

/** True for a photo (one page, camera or picture), false for a PDF or other document. */
export function isPhoto(file: UploadSource): boolean {
  return file.type.startsWith("image/");
}

/** True for a failure worth sending again: no answer, no answer in time, or a server error. */
function retryable(error: FamilyError): boolean {
  return error.code === "NETWORK" || error.code === "TIMEOUT" || (error.status ?? 0) >= 500;
}

/** A row's status from the server's listing (BR4.7). `previous` keeps a file this tab still sends. */
export function statusOfListed(file: GuardedFile, previous?: FileStatus): FileStatus {
  const pages = file.pageCount ?? 0;
  switch (file.uploadState) {
    case "announced":
    case "receiving":
      return previous && ["queued", "hashing", "sending", "paused"].includes(previous.kind)
        ? previous
        : { kind: "unfinished" };
    case "splitting":
      return { kind: "splitting" };
    case "locked":
      return file.attemptsLeft === undefined
        ? { kind: "locked" }
        : { kind: "locked", attemptsLeft: file.attemptsLeft };
    case "complete":
      return { kind: "done", pages, type: file.documentType };
    case "released":
      return { kind: "released", pages, type: file.documentType };
    case "refused":
      return { kind: "refused", code: file.refusalCode ?? "FILE_DAMAGED" };
    case "removed":
      return { kind: "refused", code: "NOT_FOUND" };
  }
}

/** The upload engine. */
export class UploadEngine {
  private entries: Entry[] = [];
  private knowsAll = true;
  private generation = 0;
  private counter = 0;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly call: ApiCall;
  private readonly hash: FileHasher;
  private readonly randomKey: () => string;
  private handlers: UploadHandlers = {};

  constructor(private readonly deps: UploadEngineDeps) {
    this.call = deps.call ?? (api as ApiCall);
    this.hash = deps.hash ?? ((file) => sha256OfFile(file));
    this.randomKey = deps.randomKey ?? newGroupingKey;
  }

  /** Sets the screen's handlers; returns the function that removes them again. */
  setHandlers(handlers: UploadHandlers): () => void {
    this.handlers = handlers;
    return () => {
      if (this.handlers === handlers) this.handlers = {};
    };
  }

  private completed(): void {
    this.deps.onCompleted?.();
    this.handlers.completed?.();
  }

  private gateClosed(): void {
    this.deps.onGateClosed?.();
    this.handlers.gateClosed?.();
  }

  private stageRequired(): void {
    this.deps.onStageRequired?.();
    this.handlers.stageRequired?.();
  }

  /** The rows as the store holds them. */
  get rows(): readonly FileRowModel[] {
    return this.entries.map((e) => e.row);
  }

  /** False once the listing named a file this tab did not add (a reload, BR4.2). */
  get knowsAllFiles(): boolean {
    return this.knowsAll;
  }

  /**
   * Adds chosen files (one camera run or one picker choice share `groupingKey`). Files over a
   * limit are added as refused rows naming the limit; the rest are queued. Returns the grouping
   * key used, so "Take the next page" can join the same camera run.
   */
  add(files: readonly UploadSource[], options: AddOptions = {}): string {
    const groupingKey = options.groupingKey ?? this.randomKey();
    const counted = this.entries.filter((e) => countsTowardLimit(e.row.status)).length;
    const verdicts = checkLimits(
      files.map((f) => ({ size: f.size, ...(isPhoto(f) ? { pages: 1 } : {}) })),
      counted,
      this.knowsAll,
      options.replacesPageId !== undefined,
    );
    files.forEach((file, i) => {
      const verdict = verdicts[i]!;
      this.counter += 1;
      const row: FileRowModel = {
        localKey: `local-${this.counter}`,
        ...(file.name ? { name: file.name } : {}),
        sizeBytes: file.size,
        mediaKind: isPhoto(file) ? "photo" : "pdf",
        groupingKey,
        status: verdict.ok ? { kind: "queued" } : { kind: "refused", code: verdict.code },
      };
      this.entries.push({
        row,
        ...(verdict.ok ? { file } : {}),
        ...(options.replacesPageId ? { replacesPageId: options.replacesPageId } : {}),
        running: false,
        cancelled: false,
        checksumResent: false,
      });
    });
    this.emit();
    this.pump();
    return groupingKey;
  }

  /** "Try again" on a paused or failed row: it continues from the server's offset. */
  retry(localKey: string): void {
    const entry = this.find(localKey);
    if (!entry?.file || entry.running) return;
    if (!["paused", "failed"].includes(entry.row.status.kind)) return;
    this.set(entry, { kind: "queued" });
    this.pump();
  }

  /** The browser is back online: every paused file this tab holds continues (BR4.5). */
  resumeAll(): void {
    for (const entry of this.entries) {
      if (entry.file && !entry.running && entry.row.status.kind === "paused") {
        this.set(entry, { kind: "queued" });
      }
    }
    this.pump();
  }

  /**
   * Removes a row. A file the server knows is removed with `DELETE /uploads/{fileId}` first; the
   * row stays when that fails. Answers the failure's code, or undefined when the row went.
   */
  async remove(localKey: string): Promise<string | undefined> {
    const entry = this.find(localKey);
    if (!entry) return undefined;
    entry.cancelled = true;
    const fileId = entry.row.fileId;
    if (fileId) {
      try {
        await this.call("DELETE", `/api/uploads/${encodeURIComponent(fileId)}`);
      } catch (error) {
        entry.cancelled = false;
        return isFamilyError(error) ? error.code : "INTERNAL";
      }
      this.deps.onFileId?.({ removed: fileId });
    }
    this.entries = this.entries.filter((e) => e !== entry);
    this.emit();
    this.pump();
    return undefined;
  }

  /** Sends a protected PDF's password once (W8 step 4). The engine never keeps it. */
  async unlock(localKey: string, password: string): Promise<UnlockOutcome> {
    const entry = this.find(localKey);
    const fileId = entry?.row.fileId;
    if (!entry || !fileId) return "failed";
    try {
      await this.call("POST", `/api/uploads/${encodeURIComponent(fileId)}/password`, {
        body: { password },
      });
    } catch (error) {
      const code = isFamilyError(error) ? error.code : "INTERNAL";
      if (code === "PASSWORD_ATTEMPTS_USED") {
        this.set(entry, { kind: "refused", code });
        return "used";
      }
      if (code === "PASSWORD_WRONG") {
        await this.refresh();
        return "wrong";
      }
      return "failed";
    }
    this.set(entry, { kind: "done", pages: 0, type: entry.row.documentType ?? "" });
    await this.refresh();
    this.completed();
    return "unlocked";
  }

  /** Reads `GET /uploads` and draws every row from it. Answers false when the read failed. */
  async refresh(): Promise<boolean> {
    try {
      const listed = await this.call("GET", "/api/uploads", { guard: isFileListing });
      this.applyListing(listed.value.files);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Draws the rows from the server's listing (W7, BR4.7): a file this tab added keeps its name;
   * a file it did not add becomes a row of its own, and the tab then no longer knows every file.
   */
  applyListing(files: readonly GuardedFile[]): void {
    const listedIds = new Set(files.map((f) => f.fileId));
    for (const file of files) {
      if (file.uploadState === "removed") continue;
      const entry = this.entries.find((e) => e.row.fileId === file.fileId);
      if (!entry) {
        this.counter += 1;
        this.knowsAll = false;
        this.entries.push({
          row: {
            localKey: `listed-${this.counter}`,
            fileId: file.fileId,
            sizeBytes: file.sizeBytes,
            documentType: file.documentType,
            ...(file.documentId ? { documentId: file.documentId } : {}),
            announced: true,
            status: statusOfListed(file),
          },
          running: false,
          cancelled: false,
          checksumResent: false,
        });
        continue;
      }
      // A file still being sent keeps its own status; a just-finished one takes the listing's
      // type and page count in place of its "done" placeholder.
      const sending = entry.running && entry.row.status.kind !== "done";
      const status = sending ? entry.row.status : statusOfListed(file, entry.row.status);
      entry.row = {
        ...entry.row,
        status,
        documentType: file.documentType,
        ...(file.documentId ? { documentId: file.documentId } : {}),
      };
      if (status.kind === "done" || status.kind === "released") delete entry.file;
    }
    const removed = new Set(files.filter((f) => f.uploadState === "removed").map((f) => f.fileId));
    this.entries = this.entries.filter(
      (e) =>
        e.row.fileId === undefined ||
        e.running ||
        (listedIds.has(e.row.fileId) && !removed.has(e.row.fileId)),
    );
    this.emit();
  }

  /**
   * Infrastructure Design R-12 (Step 45): the return read answered 200 on `/upload` for a tab that
   * could not prove the listing is its own. Every send stops; only files picked on this device
   * and never announced stay, and start again from the beginning to the session the cookie
   * names. Every row that was announced (with or without a server file ID) is dropped as from
   * another check. Answers true when any row was dropped, so the screen shows the one text.
   */
  keepOnlyUnannounced(): boolean {
    this.generation += 1;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    const kept: Entry[] = [];
    let dropped = false;
    for (const entry of this.entries) {
      const local = entry.file !== undefined && !entry.row.announced && !entry.row.fileId;
      if (!local) {
        if (entry.row.status.kind !== "refused" || entry.row.fileId) dropped = true;
        continue;
      }
      const row: FileRowModel = { ...entry.row, status: { kind: "queued" } };
      kept.push({
        row,
        file: entry.file!,
        ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
        ...(entry.replacesPageId ? { replacesPageId: entry.replacesPageId } : {}),
        running: false,
        cancelled: false,
        checksumResent: false,
      });
    }
    this.entries = kept;
    this.knowsAll = true;
    this.emit();
    this.pump();
    return dropped;
  }

  /**
   * Stops every send and forgets every row: `pagehide` and every ending (BR2.9). The server keeps
   * what it has; nothing is resent after this.
   */
  reset(): void {
    this.generation += 1;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.entries = [];
    this.knowsAll = true;
    this.emit();
  }

  // ---------- internals ----------

  private find(localKey: string): Entry | undefined {
    return this.entries.find((e) => e.row.localKey === localKey);
  }

  private emit(): void {
    this.deps.onChange(this.rows, this.knowsAll);
  }

  private set(entry: Entry, status: FileStatus): void {
    // A row dropped by `reset` or `keepOnlyUnannounced` says nothing more: its late answers are
    // not this tab's to show or announce.
    if (!this.entries.includes(entry)) return;
    const changed = entry.row.status.kind !== status.kind;
    entry.row = { ...entry.row, status };
    this.emit();
    if (changed) {
      this.deps.onStatus?.(entry.row);
      this.handlers.status?.(entry.row);
    }
  }

  private pump(): void {
    let running = this.entries.filter((e) => e.running).length;
    for (const entry of this.entries) {
      if (running >= MAX_IN_FLIGHT) break;
      if (entry.running || !entry.file || entry.row.status.kind !== "queued") continue;
      running += 1;
      void this.run(entry);
    }
  }

  private wait(ms: number, generation: number): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        resolve(generation === this.generation);
      }, ms);
      this.timers.add(timer);
    });
  }

  private live(entry: Entry, generation: number): boolean {
    return generation === this.generation && !entry.cancelled && this.entries.includes(entry);
  }

  /** One call with the resend rules of BR4.5: four resends, then paused; a 429 waits 60 s. */
  private async attempt<T>(entry: Entry, generation: number, send: Sender<T>): Promise<Attempt<T>> {
    let failures = 0;
    for (;;) {
      if (!this.live(entry, generation)) return { stopped: true, ok: false };
      try {
        return { ok: true, answer: await send() };
      } catch (caught) {
        const error = isFamilyError(caught) ? caught : new FamilyError("INTERNAL");
        if (error.code === "RATE_LIMITED") {
          if (!(await this.wait(RATE_LIMIT_WAIT_MS, generation)))
            return { stopped: true, ok: false };
          continue;
        }
        if (!retryable(error)) return { ok: false, error };
        if (failures >= RETRY_DELAYS_MS.length) return { ok: false, paused: true };
        const delay = RETRY_DELAYS_MS[failures]!;
        failures += 1;
        if (!(await this.wait(delay, generation))) return { stopped: true, ok: false };
      }
    }
  }

  private async run(entry: Entry): Promise<void> {
    const generation = this.generation;
    entry.running = true;
    try {
      await this.send(entry, generation);
    } finally {
      entry.running = false;
      if (generation === this.generation) this.pump();
    }
  }

  /** Settles a failed call: paused, gate, stay answer, or refused with its code. */
  private settle(entry: Entry, failure: Attempt<unknown>): void {
    if ("stopped" in failure || failure.ok) return;
    if (failure.paused) return this.set(entry, { kind: "paused" });
    const code = failure.error.code;
    if (code === "SESSION_INVALID") return this.set(entry, { kind: "paused" });
    if (code === "GATE_NOT_PASSED") {
      this.set(entry, { kind: "paused" });
      return this.gateClosed();
    }
    if (code === "BILL_STAGE_REQUIRED") {
      this.set(entry, { kind: "paused" });
      return this.stageRequired();
    }
    if (code === "PASSWORD_REQUIRED") {
      this.set(entry, { kind: "locked" });
      void this.refresh();
      return;
    }
    delete entry.file;
    this.set(entry, { kind: "refused", code });
  }

  private async headOffset(
    entry: Entry,
    generation: number,
    path: string,
  ): Promise<number | Attempt<unknown>> {
    const head = await this.attempt(entry, generation, () => this.call("HEAD", path));
    if (!head.ok) return head;
    const offset = Number(head.answer.headers.get("upload-offset") ?? "0");
    return Number.isFinite(offset) && offset >= 0 ? offset : 0;
  }

  private async send(entry: Entry, generation: number): Promise<void> {
    const file = entry.file;
    if (!file) return;

    if (!entry.sha256) {
      this.set(entry, { kind: "hashing" });
      try {
        entry.sha256 = await this.hash(file);
      } catch {
        if (this.live(entry, generation)) this.set(entry, { kind: "failed" });
        return;
      }
      if (!this.live(entry, generation)) return;
    }

    if (!entry.row.fileId) {
      entry.row = { ...entry.row, announced: true };
      this.set(entry, { kind: "sending", percent: 0 });
      const announced = await this.attempt(entry, generation, () =>
        this.call("POST", "/api/uploads", {
          guard: isAnnounced,
          body: {
            fileName: announcedName(file),
            sizeBytes: file.size,
            sha256: entry.sha256,
            mediaType: mediaTypeOf(file),
            groupingKey: entry.row.groupingKey,
            ...(entry.replacesPageId ? { replacesPageId: entry.replacesPageId } : {}),
          },
        }),
      );
      if (!announced.ok) return this.settle(entry, announced);
      const fileId = announced.answer.value.fileId;
      // A re-chosen unfinished file comes back with its own file ID: one row, not two (W7 step 2).
      this.entries = this.entries.filter((e) => e === entry || e.row.fileId !== fileId);
      entry.row = { ...entry.row, fileId };
      this.deps.onFileId?.({ added: fileId });
    }

    const path = `/api/uploads/${encodeURIComponent(entry.row.fileId!)}`;
    const first = await this.headOffset(entry, generation, path);
    if (typeof first !== "number") return this.settle(entry, first);
    let offset = first;
    let resyncs = 0;

    for (;;) {
      while (offset < file.size) {
        this.set(entry, { kind: "sending", percent: Math.floor((offset / file.size) * 100) });
        const end = Math.min(offset + CHUNK_BYTES, file.size);
        const at = offset;
        const bytes = new Uint8Array(await file.slice(at, end).arrayBuffer());
        const sent = await this.attempt(entry, generation, () =>
          this.call("PATCH", path, { bytes, headers: { "Upload-Offset": String(at) } }),
        );
        if (sent.ok) {
          offset = end;
          resyncs = 0;
          continue;
        }
        if (
          "error" in sent &&
          sent.error.code === "UPLOAD_OFFSET_MISMATCH" &&
          resyncs < MAX_RESYNCS
        ) {
          resyncs += 1;
          const again = await this.headOffset(entry, generation, path);
          if (typeof again !== "number") return this.settle(entry, again);
          offset = again;
          continue;
        }
        return this.settle(entry, sent);
      }

      this.set(entry, { kind: "sending", percent: 100 });
      const completed = await this.attempt(entry, generation, () =>
        this.call("POST", `${path}/complete`),
      );
      if (completed.ok) break;
      if ("error" in completed) {
        const code = completed.error.code;
        if (code === "CHECKSUM_MISMATCH" && !entry.checksumResent) {
          // Sent again from 0, once (BR4.6); a second mismatch refuses the file with its text.
          entry.checksumResent = true;
          offset = 0;
          continue;
        }
        if (code === "UPLOAD_OFFSET_MISMATCH" && resyncs < MAX_RESYNCS) {
          resyncs += 1;
          const again = await this.headOffset(entry, generation, path);
          if (typeof again !== "number") return this.settle(entry, again);
          offset = again;
          continue;
        }
      }
      return this.settle(entry, completed);
    }

    // Done: the bytes are no longer held; the listing fills the type and the page count.
    delete entry.file;
    this.set(entry, { kind: "done", pages: 0, type: "" });
    await this.refresh();
    if (this.live(entry, generation)) this.completed();
  }
}
