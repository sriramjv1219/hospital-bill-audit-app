// The feedback-insights unit (U7) runs on the server only (security-design section 1). Every
// server-side entry point of the unit imports this module, so a client component that reaches the
// unit fails the build. It also holds the unit's small public types.
import "server-only";

/**
 * The clock every operation of the unit takes, so tests control time (functional-spec section 1;
 * AC7.7.1): milliseconds since the epoch, UTC.
 */
export interface FeedbackClock {
  now(): number;
}

/** The real clock. */
export const systemClock: FeedbackClock = Object.freeze({ now: () => Date.now() });
