// The accuracy snapshot command's arguments and output path (accuracy-runner plan Steps 15 and 16).
// No database: every case here is refused before the throwaway PostgreSQL would start. The database
// part runs in tests/db/accuracy-runner/snapshot.test.ts. Folders are under the OS temp folder.
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { makeSnapshot, parseSnapshotArgs, safeOutFile } from "@/scripts/accuracy/snapshot";

const REPO = path.resolve(__dirname, "../../..");
let outside: string;
beforeEach(async () => {
  outside = await mkdtemp(path.join(os.tmpdir(), "accuracy-snapshot-"));
});
afterEach(async () => {
  await rm(outside, { recursive: true, force: true });
});

describe("accuracy:snapshot arguments", () => {
  it("takes only --out <file>", () => {
    expect(parseSnapshotArgs(["--out", "/x/s.json"])).toEqual({ out: "/x/s.json" });
    expect(parseSnapshotArgs([])).toBeUndefined();
    expect(parseSnapshotArgs(["--out"])).toBeUndefined();
    expect(parseSnapshotArgs(["--out", ""])).toBeUndefined();
    expect(parseSnapshotArgs(["--out", "/x", "--extra", "1"])).toBeUndefined();
    expect(parseSnapshotArgs(["--file", "/x"])).toBeUndefined();
  });
});

describe("accuracy:snapshot output path", () => {
  it("accepts a new file outside the repository, including beside a test set", async () => {
    await mkdir(path.join(outside, "accuracy-test-set"));
    const file = await safeOutFile(path.join(outside, "snapshot.json"), REPO);
    expect(file).toMatch(/snapshot\.json$/);
  });

  it("refuses a file in the repository, the repository and the folder above it", async () => {
    expect(await safeOutFile(path.join(REPO, "snapshot.json"), REPO)).toBeUndefined();
    expect(await safeOutFile(path.join(REPO, "units", "s.json"), REPO)).toBeUndefined();
    expect(await safeOutFile(REPO, REPO)).toBeUndefined();
    expect(await safeOutFile(path.join(REPO, ".."), REPO)).toBeUndefined();
  });

  it("refuses a link into the repository, a missing folder and an existing folder", async () => {
    const link = path.join(outside, "into-repo");
    await symlink(path.join(REPO, "units"), link);
    expect(await safeOutFile(path.join(link, "s.json"), REPO)).toBeUndefined();
    expect(await safeOutFile(path.join(outside, "missing", "s.json"), REPO)).toBeUndefined();
    await mkdir(path.join(outside, "folder"));
    expect(await safeOutFile(path.join(outside, "folder"), REPO)).toBeUndefined();
    await symlink(path.join(REPO, "package.json"), path.join(outside, "file-link.json"));
    expect(await safeOutFile(path.join(outside, "file-link.json"), REPO)).toBeUndefined();
  });

  it("refuses before starting any database and writes nothing", async () => {
    expect(await makeSnapshot(["--out", path.join(REPO, "s.json")], REPO)).toEqual({
      ok: false,
      reason: "unsafe-path",
    });
    expect(await makeSnapshot(["--nope"], REPO)).toEqual({ ok: false, reason: "bad-arguments" });
    expect(await readdir(REPO)).not.toContain("s.json");
  });
});
