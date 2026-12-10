import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  STORED_SCHEMA_VERSION,
  type ChunkPart,
  type RevisionChunk,
} from "@/units/findings-report/model/stored";
import {
  byteLength,
  chunkKey,
  MAX_STORED_ITEM_BYTES,
  storedItem,
} from "@/units/findings-report/store/keys";

/** One chunk ready to write, with its position. */
export interface PlannedChunk {
  readonly part: ChunkPart;
  readonly index: number;
  readonly chunk: RevisionChunk;
}

/**
 * Splits one part's items into chunks so that each stored item, serialised with its key, session
 * and metadata exactly as the store writes it, is at most 256 KB (R-12). Items stay in order. The
 * size is measured on the stored form, not on the payload alone. An item too large to fit alone in
 * a chunk is `VALIDATION_FAILED`.
 */
export function chunkPart<T>(
  sessionId: string,
  revision: number,
  part: ChunkPart,
  items: readonly T[],
  limit = MAX_STORED_ITEM_BYTES,
): Result<PlannedChunk[]> {
  const chunks: PlannedChunk[] = [];
  const sized = items.map((item) => ({ item, bytes: byteLength(JSON.stringify(item)) }));
  let index = 0;
  let start = 0;
  // The empty chunk's size, by index; each item adds its bytes plus one comma after the first.
  const base = (i: number) =>
    byteLength(
      storedItem(sessionId, chunkKey(revision, part, i), {
        schemaVersion: STORED_SCHEMA_VERSION,
        part,
        items: [],
      }),
    );
  if (sized.length === 0) {
    return ok([{ part, index: 0, chunk: make(part, []) }]);
  }
  while (start < sized.length) {
    let size = base(index);
    let end = start;
    while (end < sized.length) {
      const add = sized[end].bytes + (end > start ? 1 : 0);
      if (size + add > limit) break;
      size += add;
      end += 1;
    }
    if (end === start) return fail("VALIDATION_FAILED", "an item is larger than 256 KB");
    const slice = sized.slice(start, end).map((s) => s.item);
    const chunk = make(part, slice);
    // The arithmetic above is exact; this confirms it on the stored form (R-12).
    const actual = byteLength(storedItem(sessionId, chunkKey(revision, part, index), chunk));
    if (actual !== size || actual > limit) return fail("INTERNAL", "chunk size mismatch");
    chunks.push({ part, index, chunk });
    index += 1;
    start = end;
  }
  return ok(chunks);
}

function make(part: ChunkPart, items: unknown[]): RevisionChunk {
  return { schemaVersion: STORED_SCHEMA_VERSION, part, items } as RevisionChunk;
}

/** The item type of each chunk part. */
export type ChunkItems = { [K in ChunkPart]: Extract<RevisionChunk, { part: K }>["items"] };

/** The items of every chunk of one part, in order. */
export function itemsOf<P extends ChunkPart>(
  chunks: readonly RevisionChunk[],
  part: P,
): ChunkItems[P] {
  const items: unknown[] = [];
  for (const c of chunks) if (c.part === part) items.push(...(c.items as readonly unknown[]));
  return items as ChunkItems[P];
}
