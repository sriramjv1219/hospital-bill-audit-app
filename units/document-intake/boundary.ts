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

/** Waits `ms` on the given clock's timeline; the real clock waits for real. */
export type Sleep = (ms: number) => Promise<void>;

/** A real wait. */
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
