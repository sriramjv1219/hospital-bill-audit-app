// The case-processing unit (U5) runs on the server only (security-design section 8). Every
// server-side module of the unit imports this one, so a client component that reaches the unit
// fails the build. It also holds the unit's small shared types: the clock and the wait.
import "server-only";

/** Milliseconds since the epoch, UTC: how the unit keeps instants. */
export type Millis = number;

/** The clock every operation and the worker take, so tests control time. */
export interface ProcessingClock {
  now(): Millis;
}

/** The real clock. */
export const systemClock: ProcessingClock = Object.freeze({ now: () => Date.now() });

/** Waits `ms`; the real wait ends early when `signal` aborts, and its timer is cleared. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** A real wait, cleared when its signal aborts, so a lost race never keeps a process alive. */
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
