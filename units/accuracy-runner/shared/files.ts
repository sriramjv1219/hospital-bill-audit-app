import { createHash } from "node:crypto";
import { open, rename as fsRename } from "node:fs/promises";
import { canonicalJsonBytes } from "@/scripts/lib/canonical-json";

/*
 * File writing shared by the launcher and the runner (security-design.md sections 5.2 and 5.4;
 * NFR6.1, NFR7.5). Every file of a run is written to `<name>.partial`, flushed to disk, then renamed,
 * so a final name never holds a half-written file.
 */

/** The suffix of a file being written. */
export const PARTIAL_SUFFIX = ".partial";

/** The SHA-256 of bytes, in lower-case hex (`node:crypto`, TS-3). */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** What `writeAtomic` renames with; tests pass one that fails, to stand for a stopped run. */
export type RenameFn = (from: string, to: string) => Promise<void>;

/**
 * Writes `bytes` to `<target>.partial`, flushes them, then renames the file to `target`. If the
 * rename never happens, only the `.partial` file is left, which the launcher's clean-up removes.
 */
export async function writeAtomic(
  target: string,
  bytes: Uint8Array,
  rename: RenameFn = fsRename,
): Promise<void> {
  const partial = `${target}${PARTIAL_SUFFIX}`;
  const handle = await open(partial, "w", 0o644);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(partial, target);
}

/** Writes `value` as canonical JSON with `writeAtomic`, and returns the bytes written. */
export async function writeCanonicalJson(
  target: string,
  value: unknown,
  rename?: RenameFn,
): Promise<Uint8Array> {
  const bytes = canonicalJsonBytes(value);
  await writeAtomic(target, bytes, rename);
  return bytes;
}
