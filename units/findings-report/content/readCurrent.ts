import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import type { RevisionHeader } from "@/units/findings-report/model/stored";
import type { Marks } from "@/units/findings-report/report/ranking";
import { revisionFrom, type RevisionData } from "@/units/findings-report/publish/revisionData";
import type { ReportStore } from "@/units/findings-report/store/reportStore";

/*
 * The read side's one way in (security-design section 10; NFR7.1): reads follow only the
 * pointer's `current`, so a building, refused or left-over revision is never served. Every store
 * call has the store time limit and retries.
 */

/** The served revision, with the marks held now. */
export interface CurrentRevision {
  readonly header: RevisionHeader;
  readonly data: RevisionData;
  readonly marks: Marks;
}

/** A store call under the store policy (5 s, three retries). */
export function storeCall<T>(call: () => Promise<Result<T>>): Promise<Result<T>> {
  return withRetry(STORE_POLICY, call);
}

/**
 * How many times a read follows the pointer (code review R-01). The pointer, the header and the
 * chunks are separate store calls, so a newer build can publish and delete the revision a read is
 * following between them. The read then reads the pointer again and follows the new `current`.
 */
export const READ_ATTEMPTS = 3;

/**
 * The current revision and the marks; NOT_FOUND only when the pointer names no revision (before the
 * first published report). When the revision the pointer named disappears during the read, the
 * pointer is read again, up to READ_ATTEMPTS times; a read that still cannot follow a consistent
 * revision gives the retryable STORE_UNAVAILABLE, never NOT_FOUND (R-01).
 */
export async function readCurrent(
  store: ReportStore,
  sessionId: SessionId,
): Promise<Result<CurrentRevision>> {
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
    const pointer = await storeCall(() => store.readPointer(sessionId));
    if (!pointer.ok) return pointer;
    const current = pointer.value?.current;
    if (current === undefined) return fail("NOT_FOUND", "no report yet");
    const header = await storeCall(() => store.readHeader(sessionId, current));
    if (!header.ok) {
      if (header.error.code === "NOT_FOUND") continue;
      return header;
    }
    const chunks = await storeCall(() => store.readChunks(sessionId, header.value));
    if (!chunks.ok) {
      if (chunks.error.code === "NOT_FOUND") continue;
      return chunks;
    }
    const data = revisionFrom(chunks.value);
    if (!data.ok) return data;
    const marks = await storeCall(() => store.readMarks(sessionId));
    if (!marks.ok) return marks;
    return ok({ header: header.value, data: data.value, marks: marks.value?.marks ?? {} });
  }
  return fail("STORE_UNAVAILABLE", "the current revision changed during every read attempt");
}
