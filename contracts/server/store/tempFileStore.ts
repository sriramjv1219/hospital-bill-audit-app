import "server-only";
import { appendFile, chmod, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newOpaqueName } from "@/contracts/server/ids/newId";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";

/** Owner-only permissions (security-design.md section 8). */
export const FOLDER_MODE = 0o700;
/** Owner-only permissions for temporary files (NFR8.3; security-design.md section 8). */
export const FILE_MODE = 0o600;

/** File names inside a session folder are our own record IDs; nothing else is accepted. */
const FILE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

/**
 * One temporary folder per session under a root folder, named by a random value that is
 * not the session ID, with owner-only permissions (folder 0700, files 0600). Every call
 * runs under the store retry policy and answers `STORE_UNAVAILABLE` when it keeps failing
 * (Contract Design time limits); a file that does not exist is `NOT_FOUND`.
 */
export class TempFileStore {
  private readonly folders = new Map<string, string>();
  /** Folder creations under way, one per session (single-flight; see `ensureFolder`). */
  private readonly creating = new Map<string, Promise<string>>();
  /** The last queued write or delete per session (see `serial`). */
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly root: string) {}

  /** The session's folder path, when it has one (for tests and clean-up checks). */
  folderOf(sessionId: SessionId): string | undefined {
    return this.folders.get(sessionId);
  }

  /** Writes (or replaces) a file in the session's folder, creating the folder if needed. */
  write(sessionId: SessionId, name: string, data: Uint8Array): Promise<Result<void>> {
    return this.serial(sessionId, () =>
      this.call(name, async () => {
        const folder = await this.ensureFolder(sessionId);
        await writeFile(path.join(folder, name), data, { mode: FILE_MODE });
      }),
    );
  }

  /** Appends to a file in the session's folder, creating both if needed. */
  append(sessionId: SessionId, name: string, data: Uint8Array): Promise<Result<void>> {
    return this.serial(sessionId, () =>
      this.call(name, async () => {
        const folder = await this.ensureFolder(sessionId);
        await appendFile(path.join(folder, name), data, { mode: FILE_MODE });
      }),
    );
  }

  /** Reads a whole file of the session. */
  read(sessionId: SessionId, name: string): Promise<Result<Uint8Array>> {
    return this.call(name, async () => {
      const folder = this.folders.get(sessionId);
      if (!folder) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return new Uint8Array(await readFile(path.join(folder, name)));
    });
  }

  /** Removes one file of the session; removing a missing file is not an error. */
  deleteFile(sessionId: SessionId, name: string): Promise<Result<void>> {
    return this.serial(sessionId, () =>
      this.call(name, async () => {
        await this.settleCreation(sessionId);
        const folder = this.folders.get(sessionId);
        if (folder) await rm(path.join(folder, name), { force: true });
      }),
    );
  }

  /** Removes the session's whole folder with everything in it. */
  deleteSession(sessionId: SessionId): Promise<Result<void>> {
    return this.serial(sessionId, () =>
      this.call(undefined, async () => {
        await this.settleCreation(sessionId);
        const folder = this.folders.get(sessionId);
        if (folder) await rm(folder, { recursive: true, force: true });
        this.folders.delete(sessionId);
      }),
    );
  }

  /** The file names in the session's folder (empty when it has none). */
  listFiles(sessionId: SessionId): Promise<Result<string[]>> {
    return this.call(undefined, async () => {
      const folder = this.folders.get(sessionId);
      if (!folder) return [];
      try {
        return await readdir(folder);
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    });
  }

  /** True when the session's folder still exists on disk. */
  async folderExists(sessionId: SessionId): Promise<boolean> {
    const folder = this.folders.get(sessionId);
    if (!folder) return false;
    try {
      return (await stat(folder)).isDirectory();
    } catch {
      return false;
    }
  }

  /**
   * The session's folder, created at most once per session. The creation promise is
   * registered before the first await, so concurrent first writes for one session (two
   * files at once, or two tabs sharing the cookie) all share one folder; otherwise a
   * second folder would be created and the first, with its original bytes, would no
   * longer be tracked or deleted (NFR8.3, BR10.2). A failed creation is forgotten so the
   * next call (or the store retry policy) can try again.
   */
  private ensureFolder(sessionId: SessionId): Promise<string> {
    const known = this.folders.get(sessionId);
    if (known) return Promise.resolve(known);
    const pending = this.creating.get(sessionId);
    if (pending) return pending;
    const created = this.createFolder()
      .then((folder) => {
        this.folders.set(sessionId, folder);
        return folder;
      })
      .finally(() => this.creating.delete(sessionId));
    this.creating.set(sessionId, created);
    return created;
  }

  /** Creates one owner-only folder; removes it again if its mode cannot be set. */
  private async createFolder(): Promise<string> {
    await mkdir(this.root, { recursive: true });
    const folder = path.join(this.root, `hbc-${newOpaqueName()}`);
    await mkdir(folder, { mode: FOLDER_MODE });
    try {
      await chmod(folder, FOLDER_MODE); // in case the process umask narrowed the mode
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
    return folder;
  }

  /**
   * Runs the session's writes and deletes one after another, in the order they were called.
   * Without this a delete could run while a write was still creating its file: both answered
   * ok, yet the folder and the original bytes stayed on disk (about 3 in 100 tries; NFR8.3,
   * BR10.2). Reads and listings do not change the folder, so they are not queued.
   */
  private serial<T>(sessionId: SessionId, run: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(sessionId) ?? Promise.resolve();
    const next = previous.then(run, run);
    const tail = next.catch(() => undefined);
    this.tails.set(sessionId, tail);
    void tail.then(() => {
      if (this.tails.get(sessionId) === tail) this.tails.delete(sessionId);
    });
    return next;
  }

  /** Waits for a folder creation under way, so a delete never misses the folder it makes. */
  private async settleCreation(sessionId: SessionId): Promise<void> {
    const pending = this.creating.get(sessionId);
    if (pending) await pending.catch(() => undefined); // a failed creation left no folder
  }

  private async call<T>(name: string | undefined, op: () => Promise<T>): Promise<Result<T>> {
    if (name !== undefined && !FILE_NAME_PATTERN.test(name)) {
      return fail("VALIDATION_FAILED", "not a valid temporary file name");
    }
    return withRetry(STORE_POLICY, async () => {
      try {
        return ok(await op());
      } catch (error) {
        if (isMissing(error)) return fail("NOT_FOUND", "temporary file not found");
        return fail("STORE_UNAVAILABLE", "temporary file store call failed");
      }
    });
  }
}
