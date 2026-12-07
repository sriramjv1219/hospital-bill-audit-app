import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { sha256Hex } from "@/units/accuracy-runner/shared/files";

/*
 * The start-up check of the reader's program and model files (security-design.md section 1;
 * bill-analysis TS-8; NFR7.1, NFR16.1). Every file the reader's lock file pins is hashed and compared
 * with its recorded SHA-256 before any bill is read. Any difference, a missing file or a damaged lock
 * file stops the run with `model-checksum-mismatch`. The checked set is the run log's model checksum
 * set (monitoring-design "(added)").
 */

/** Where the reader's lock file and its installed packages are in the image. */
export const READER_LOCK_PATH = "/reader/reader-image.lock.json";
/** The reader's installed packages in the image, checked against the lock (NFR7.8). */
export const READER_NODE_MODULES = "/reader/node_modules";

const LockFile = z.object({
  schemaVersion: z.literal(1),
  files: z
    .array(
      z.strictObject({
        package: z.string().regex(/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/),
        path: z.string().regex(/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .min(1),
});

/** The checked model checksums, or `model-checksum-mismatch` (NFR7.8). */
export type ModelCheck =
  | { readonly ok: true; readonly checksums: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly reason: "model-checksum-mismatch" };

const MISMATCH: ModelCheck = { ok: false, reason: "model-checksum-mismatch" };

/**
 * Hashes every pinned file under `nodeModules` and compares it with the lock file at `lockPath`.
 * Returns the checksum set by `package/path`, sorted, or `model-checksum-mismatch`.
 */
export async function checkModelFiles(
  lockPath: string = READER_LOCK_PATH,
  nodeModules: string = READER_NODE_MODULES,
): Promise<ModelCheck> {
  let lock: z.output<typeof LockFile>;
  try {
    const parsed = LockFile.safeParse(JSON.parse(await readFile(lockPath, "utf8")));
    if (!parsed.success) return MISMATCH;
    lock = parsed.data;
  } catch {
    return MISMATCH;
  }
  const checksums: Record<string, string> = {};
  for (const file of [...lock.files].sort((a, b) =>
    `${a.package}/${a.path}` < `${b.package}/${b.path}` ? -1 : 1,
  )) {
    let actual: string;
    try {
      actual = sha256Hex(await readFile(path.join(nodeModules, file.package, file.path)));
    } catch {
      return MISMATCH;
    }
    if (actual !== file.sha256) return MISMATCH;
    checksums[`${file.package}/${file.path}`] = actual;
  }
  return { ok: true, checksums };
}
