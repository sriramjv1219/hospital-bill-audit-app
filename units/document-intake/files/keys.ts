// The temporary store's key layout (security-design section 1; code-generation Step 5):
//   intake/<sessionId>/<fileId>/c/<i>        chunk i of the original, 0 to chunkCount - 1
//   intake/<sessionId>/<fileId>/o            the joined original
//   intake/<sessionId>/<fileId>/a<n>/p<k>    part k (1 to 60) of cut attempt n (1 to 5)
// The bounds stop any key outside a file's own space from being built. Pure: no I/O.
import "@/units/document-intake/boundary";
import { idPattern } from "@/contracts/server/ids/kinds";
import type { FileId, SessionId } from "@/contracts/types/ids";

/** The top folder of every intake key. */
export const KEY_ROOT = "intake";
/** The most cut attempts a file may have (reliability-design section 3). */
export const MAX_SPLIT_ATTEMPTS = 5;
/** The most parts a cut may write (BR2.3). */
export const MAX_PARTS = 60;
/** The most chunks a file may have: 25,000,000 bytes in 4 MiB chunks is 6 (BR2.2, BR3.1). */
export const MAX_CHUNKS = 6;

const SESSION = idPattern("SessionId");
const FILE = idPattern("FileId");

function checkIds(sessionId: SessionId, fileId: FileId): void {
  if (!SESSION.test(sessionId)) throw new RangeError("not a session ID");
  if (!FILE.test(fileId)) throw new RangeError("not a file ID");
}

function wholeIn(value: number, min: number, max: number, what: string): void {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new RangeError(`${what} out of range`);
}

/** The folder of one session: everything under it belongs to that session. */
export function sessionPrefix(sessionId: SessionId): string {
  if (!SESSION.test(sessionId)) throw new RangeError("not a session ID");
  return `${KEY_ROOT}/${sessionId}/`;
}

/** The folder of one file. */
export function filePrefix(sessionId: SessionId, fileId: FileId): string {
  checkIds(sessionId, fileId);
  return `${KEY_ROOT}/${sessionId}/${fileId}/`;
}

/** Chunk `index` of a file with `chunkCount` chunks. */
export function chunkKey(
  sessionId: SessionId,
  fileId: FileId,
  index: number,
  chunkCount: number,
): string {
  wholeIn(chunkCount, 1, MAX_CHUNKS, "chunk count");
  wholeIn(index, 0, chunkCount - 1, "chunk index");
  return `${filePrefix(sessionId, fileId)}c/${index}`;
}

/** Every chunk key of a file, in order. */
export function chunkKeys(sessionId: SessionId, fileId: FileId, chunkCount: number): string[] {
  return Array.from({ length: chunkCount }, (_, i) => chunkKey(sessionId, fileId, i, chunkCount));
}

/** The joined original. */
export function originalKey(sessionId: SessionId, fileId: FileId): string {
  return `${filePrefix(sessionId, fileId)}o`;
}

/** Part `part` (1 to 60) of cut attempt `attempt` (1 to 5). */
export function partKey(
  sessionId: SessionId,
  fileId: FileId,
  attempt: number,
  part: number,
): string {
  wholeIn(attempt, 1, MAX_SPLIT_ATTEMPTS, "split attempt");
  wholeIn(part, 1, MAX_PARTS, "part number");
  return `${filePrefix(sessionId, fileId)}a${attempt}/p${part}`;
}

/** Every key a file can ever have, for a removal or a stray-key sweep. */
export function allKeysOf(sessionId: SessionId, fileId: FileId, chunkCount: number): string[] {
  const keys = [...chunkKeys(sessionId, fileId, chunkCount), originalKey(sessionId, fileId)];
  for (let a = 1; a <= MAX_SPLIT_ATTEMPTS; a += 1) {
    for (let p = 1; p <= MAX_PARTS; p += 1) keys.push(partKey(sessionId, fileId, a, p));
  }
  return keys;
}

const KEY_PATTERN = new RegExp(
  `^${KEY_ROOT}/(ses_[A-Za-z0-9_-]{22})/(fil_[A-Za-z0-9_-]{22})/(?:c/([0-5])|o|a([1-5])/p(\\d{1,2}))$`,
);

/** The parts of a key, or `undefined` when it is not a key of this layout (stray-key sweep). */
export function parseKey(key: string):
  | {
      readonly sessionId: SessionId;
      readonly fileId: FileId;
      readonly kind: "chunk" | "original" | "part";
    }
  | undefined {
  const m = KEY_PATTERN.exec(key);
  if (!m) return undefined;
  const kind = m[3] !== undefined ? "chunk" : m[4] !== undefined ? "part" : "original";
  if (kind === "part" && (Number(m[5]) < 1 || Number(m[5]) > MAX_PARTS)) return undefined;
  return { sessionId: m[1] as SessionId, fileId: m[2] as FileId, kind };
}
