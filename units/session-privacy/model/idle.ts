// The idle computation of W9 (BR5.1 to BR5.6; NFR3.4; functional-spec section 9). Pure; instants are
// milliseconds from the injected clock. The limits are never scaled (infrastructure-specification
// "Test time scale").
import type { Millis } from "@/units/session-privacy/boundary";
import { IDLE_LIMITS_S } from "@/units/session-privacy/settings";

/** What the idle clock is computed from. */
export interface IdleInputs {
  readonly now: Millis;
  readonly lastActivityAt: Millis;
  /** True while a report is being prepared, or while case-processing cannot say (BR5.3, BR5.6). */
  readonly paused: boolean;
  /** The end of the last report preparation, as last answered by `preparationStatus` (CN-SP10). */
  readonly preparationEndedAt?: Millis;
}

/** The idle clock's answer. */
export interface IdleAnswer {
  /** Whole seconds since the idle start; 0 while paused. */
  readonly idleSeconds: number;
  /** True from 1,500 s of unpaused idle (never at 1,499 s, BR5.4). */
  readonly warn: boolean;
  readonly paused: boolean;
  /** True from 1,800 s of unpaused idle, or once the 2-hour ceiling is reached (BR5.5). */
  readonly idleEndDue: boolean;
  /** True once 7,200 s have passed since the later of the last activity and the last preparation end. */
  readonly ceilingReached: boolean;
}

const seconds = (ms: Millis) => Math.max(0, Math.floor(ms / 1000));

/** The later of the last activity and the last end of preparation: where idle time counts from. */
export function idleStart(lastActivityAt: Millis, preparationEndedAt?: Millis): Millis {
  return preparationEndedAt === undefined
    ? lastActivityAt
    : Math.max(lastActivityAt, preparationEndedAt);
}

/** True once the 2-hour ceiling has passed since `from` (W10 step 2 uses `lastActivityAt` alone). */
export function ceilingReached(now: Millis, from: Millis): boolean {
  return seconds(now - from) >= IDLE_LIMITS_S.ceiling;
}

/**
 * W9 step 3: `idleStart`, `idleSeconds`, `warn` and `idleEndDue`. A paused clock answers 0 seconds
 * and no warning, and ends only at the ceiling. The ceiling counts from the same later instant, so
 * a session paused for 2 hours since its last real action and its last preparation end ends anyway.
 */
export function idleAnswer(inputs: IdleInputs): IdleAnswer {
  const from = idleStart(inputs.lastActivityAt, inputs.preparationEndedAt);
  const idleSeconds = inputs.paused ? 0 : seconds(inputs.now - from);
  const ceiling = ceilingReached(inputs.now, from);
  return {
    idleSeconds,
    warn: !inputs.paused && idleSeconds >= IDLE_LIMITS_S.warn,
    paused: inputs.paused,
    idleEndDue: (!inputs.paused && idleSeconds >= IDLE_LIMITS_S.end) || ceiling,
    ceilingReached: ceiling,
  };
}
