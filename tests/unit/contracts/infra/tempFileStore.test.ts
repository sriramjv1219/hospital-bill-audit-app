// Step 8: the per-session temporary file store (NFR8.3; security-design.md section 8).
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FILE_MODE, FOLDER_MODE, TempFileStore } from "@/contracts/server/store/tempFileStore";
import { newId } from "@/contracts/server/ids/newId";

describe("TempFileStore", () => {
  let root: string;
  let store: TempFileStore;
  const session = newId("SessionId");
  const other = newId("SessionId");
  const bytes = new TextEncoder().encode("synthetic chunk bytes");

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "hbc-tfs-test-"));
    store = new TempFileStore(path.join(root, "nested"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("creates the session folder with owner-only permissions and files with 0600", async () => {
    expect((await store.write(session, "fil_one", bytes)).ok).toBe(true);
    const folder = store.folderOf(session)!;
    expect((await stat(folder)).mode & 0o777).toBe(FOLDER_MODE);
    expect((await stat(path.join(folder, "fil_one"))).mode & 0o777).toBe(FILE_MODE);
  });

  it("names the folder with a random value that is not the session ID", async () => {
    await store.write(session, "fil_one", bytes);
    await store.write(other, "fil_one", bytes);
    const a = path.basename(store.folderOf(session)!);
    const b = path.basename(store.folderOf(other)!);
    expect(a).toMatch(/^hbc-[A-Za-z0-9_-]{22}$/);
    expect(a).not.toContain(session.slice(4));
    expect(a).not.toBe(b);
  });

  it("appends chunks and reads the whole file back", async () => {
    await store.append(session, "fil_one", new Uint8Array([1, 2]));
    await store.append(session, "fil_one", new Uint8Array([3]));
    expect(await store.read(session, "fil_one")).toEqual({
      ok: true,
      value: new Uint8Array([1, 2, 3]),
    });
  });

  it("answers NOT_FOUND for a missing file and for another session's file", async () => {
    await store.write(session, "fil_one", bytes);
    expect((await store.read(session, "fil_two")).ok).toBe(false);
    const crossSession = await store.read(other, "fil_one");
    expect(crossSession.ok ? "" : crossSession.error.code).toBe("NOT_FOUND");
  });

  it("refuses a file name that could leave the folder", async () => {
    const result = await store.write(session, "../escape", bytes);
    expect(result.ok ? "" : result.error.code).toBe("VALIDATION_FAILED");
    expect(await readdir(root)).toEqual([]);
  });

  it("deletes a file, and deleting it again is not an error", async () => {
    await store.write(session, "fil_one", bytes);
    expect((await store.deleteFile(session, "fil_one")).ok).toBe(true);
    expect((await store.deleteFile(session, "fil_one")).ok).toBe(true);
    expect(await store.listFiles(session)).toEqual({ ok: true, value: [] });
  });

  it("deletes the whole session folder with its chunks and leaves other sessions", async () => {
    await store.append(session, "fil_one", bytes);
    await store.append(session, "fil_two", bytes);
    await store.write(other, "fil_one", bytes);
    const folder = store.folderOf(session)!;
    expect((await store.deleteSession(session)).ok).toBe(true);
    await expect(stat(folder)).rejects.toThrow();
    expect(store.folderOf(session)).toBeUndefined();
    expect(await store.folderExists(session)).toBe(false);
    expect(await store.folderExists(other)).toBe(true);
  });

  it("returns STORE_UNAVAILABLE after its retries when the disk keeps failing", async () => {
    // The root sits under a plain file, so creating the session folder fails every time.
    const plainFile = path.join(root, "plain");
    await writeFile(plainFile, "x");
    const failing = new TempFileStore(path.join(plainFile, "sub"));
    const result = await failing.write(session, "fil_one", bytes);
    expect(result.ok ? "" : result.error.code).toBe("STORE_UNAVAILABLE");
    expect(failing.folderOf(session)).toBeUndefined();
  });

  describe("concurrent first writes for one session (R-01; NFR8.3, BR10.2)", () => {
    const sessionFolders = async () => readdir(path.join(root, "nested"));

    it("two concurrent first appends for different files leave exactly one folder, gone after deleteSession", async () => {
      const [a, b] = await Promise.all([
        store.append(session, "fil_one", bytes),
        store.append(session, "fil_two", bytes),
      ]);
      expect([a.ok, b.ok]).toEqual([true, true]);
      const folders = await sessionFolders();
      expect(folders).toHaveLength(1);
      expect(path.join(root, "nested", folders[0])).toBe(store.folderOf(session));
      expect((await readdir(store.folderOf(session)!)).sort()).toEqual(["fil_one", "fil_two"]);
      expect((await store.deleteSession(session)).ok).toBe(true);
      expect(await sessionFolders()).toEqual([]);
      expect(await store.folderExists(session)).toBe(false);
    });

    it("many concurrent first writes and appends still share one folder", async () => {
      const names = Array.from({ length: 8 }, (_, n) => `fil_${n}`);
      const results = await Promise.all(
        names.map((name, n) =>
          n % 2 === 0 ? store.write(session, name, bytes) : store.append(session, name, bytes),
        ),
      );
      expect(results.every((result) => result.ok)).toBe(true);
      expect(await sessionFolders()).toHaveLength(1);
      expect((await readdir(store.folderOf(session)!)).sort()).toEqual([...names].sort());
    });

    it("concurrent first writes for two sessions give each its own folder", async () => {
      await Promise.all([
        store.append(session, "fil_one", bytes),
        store.append(other, "fil_one", bytes),
        store.append(session, "fil_two", bytes),
        store.append(other, "fil_two", bytes),
      ]);
      expect(await sessionFolders()).toHaveLength(2);
      expect(store.folderOf(session)).not.toBe(store.folderOf(other));
    });

    it("deleteSession started during a first write removes the folder that write creates", async () => {
      const writing = store.append(session, "fil_one", bytes);
      const deleting = store.deleteSession(session);
      await Promise.all([writing, deleting]);
      expect(await sessionFolders()).toEqual([]);
      expect(store.folderOf(session)).toBeUndefined();
    });

    it("never leaves a folder when a delete races a first write, over many tries", async () => {
      // Before writes and deletes were queued per session, about 3 in 100 tries left the
      // folder and its file on disk while both calls answered ok.
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const id = newId("SessionId");
        const [written, deleted] = await Promise.all([
          store.append(id, "fil_one", bytes),
          store.deleteSession(id),
        ]);
        expect(written.ok).toBe(true);
        expect(deleted.ok).toBe(true);
        expect(store.folderOf(id)).toBeUndefined();
      }
      expect(await sessionFolders()).toEqual([]);
    });

    it("a write queued after a delete gets a fresh folder that a second delete removes", async () => {
      const first = store.append(session, "fil_one", bytes);
      const deleting = store.deleteSession(session);
      const second = store.append(session, "fil_two", bytes);
      await Promise.all([first, deleting, second]);
      expect(await store.listFiles(session)).toEqual({ ok: true, value: ["fil_two"] });
      expect((await store.deleteSession(session)).ok).toBe(true);
      expect(await sessionFolders()).toEqual([]);
    });

    it("forgets a failed folder creation, so the next write creates the folder", async () => {
      // The root sits under a plain file at first, so creating the folder fails.
      const parent = path.join(root, "parent");
      await writeFile(parent, "x");
      const recovering = new TempFileStore(path.join(parent, "sub"));
      const failed = await recovering.append(session, "fil_one", bytes);
      expect(failed.ok ? "" : failed.error.code).toBe("STORE_UNAVAILABLE");
      await rm(parent);
      const [a, b] = await Promise.all([
        recovering.append(session, "fil_one", bytes),
        recovering.append(session, "fil_two", bytes),
      ]);
      expect([a.ok, b.ok]).toEqual([true, true]);
      expect(await readdir(path.join(parent, "sub"))).toHaveLength(1);
    });
  });
});
