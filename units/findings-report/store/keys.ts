import "@/units/findings-report/boundary";
import type { ChunkPart } from "@/units/findings-report/model/stored";

/*
 * The document keys under one session (security-design section 10). Every key lives under the
 * session's own key space; nothing names another session (NFR7.1).
 */

/** The pointer document. */
export const POINTER_KEY = "pointer";
/** The first look document. */
export const FIRST_LOOK_KEY = "first-look";
/** The marks document. */
export const MARKS_KEY = "marks";

/** The key prefix of one revision's documents. */
export function revisionPrefix(revision: number): string {
  return `rev:${revision}:`;
}

/** The header key of a revision. */
export function headerKey(revision: number): string {
  return `${revisionPrefix(revision)}header`;
}

/** The key of one chunk of a revision. */
export function chunkKey(revision: number, part: ChunkPart, index: number): string {
  return `${revisionPrefix(revision)}chunk:${part}:${index}`;
}

/** The revision number a key belongs to, or undefined for a key outside any revision. */
export function revisionOf(key: string): number | undefined {
  const match = /^rev:(\d+):/.exec(key);
  return match ? Number(match[1]) : undefined;
}

/** The largest stored item, serialised with its key and metadata: 256 KB (R-12). */
export const MAX_STORED_ITEM_BYTES = 256 * 1024;

const encoder = new TextEncoder();

/** The stored form of one document: its key, its session and its value (R-12). */
export function storedItem(sessionId: string, key: string, value: unknown): string {
  return JSON.stringify({ sessionId, key, value });
}

/** The size in bytes of a stored item as stored (R-12). */
export function byteLength(text: string): number {
  return encoder.encode(text).length;
}
