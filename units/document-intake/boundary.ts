// The document-intake unit (U3) runs on the server only (security-design section 1). Every
// server-side entry point of the unit imports this module, so a client component that reaches the
// unit fails the build. It also holds the unit's small shared types.
import "server-only";

/** The clock every operation takes, so tests control time: milliseconds since the epoch, UTC. */
export interface IntakeClock {
  now(): number;
}

/** The real clock. */
export const systemClock: IntakeClock = Object.freeze({ now: () => Date.now() });

/**
 * Waits `ms` on the given clock's timeline; the real clock waits for real. When `signal` aborts,
 * the wait ends early and its timer is cleared, so a wait that lost a race never keeps a process
 * alive (document-intake Step 56, the beta hand-over try).
 */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A real wait, cleared when its signal aborts. */
export const realSleep: Sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
