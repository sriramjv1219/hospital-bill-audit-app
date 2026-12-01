import "server-only";
import type { SessionId } from "@/contracts/types/ids";

/**
 * One queue of changes per session (security-design.md section 5; functional-spec.md W8 step 3).
 * The bill-model writes, the check-run writes and the session's deletion all run through the same
 * queue, one after another in the order they were called, as `TempFileStore.serial` does for the
 * temporary files. So deletion always waits for a write already under way, and its sweep can
 * never run while a write is still landing: no model or run is ever left behind (BR16.2). Reads
 * are not queued. A failed or faulting change never blocks the ones after it.
 */
export class SessionQueue {
  /** The last queued change per session. */
  private readonly tails = new Map<string, Promise<unknown>>();

  /** Runs `change` after every change already queued for the session. */
  run<T>(sessionId: SessionId, change: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(sessionId) ?? Promise.resolve();
    const next = previous.then(change, change);
    const tail = next.catch(() => undefined);
    this.tails.set(sessionId, tail);
    void tail.then(() => {
      if (this.tails.get(sessionId) === tail) this.tails.delete(sessionId);
    });
    return next;
  }

  /** Sessions with a change queued or under way (tests). */
  get pending(): number {
    return this.tails.size;
  }
}
