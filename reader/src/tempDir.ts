import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The reader's private temporary folder (bill-analysis security-design.md section 2): made with
 * owner-only access under a memory-backed root in the container, wiped after every page, and
 * checked empty, so no page leaves residue on disk (NFR7.5, NFR8.2).
 */
export interface TempArea {
  readonly path: string;
  /** Removes everything inside the folder. */
  wipe(): void;
  isEmpty(): boolean;
  /** Removes the folder itself. */
  remove(): void;
}

export function createTempArea(root: string = os.tmpdir()): TempArea {
  const dir = mkdtempSync(path.join(root, "reader-"));
  return {
    path: dir,
    wipe() {
      for (const entry of readdirSync(dir))
        rmSync(path.join(dir, entry), { recursive: true, force: true });
    },
    isEmpty() {
      return readdirSync(dir).length === 0;
    },
    remove() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
