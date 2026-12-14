// The test-set-quality unit (U10) runs on the server only (security-design section 1). Every
// server-side entry point of the unit imports this module, so a client component that reaches the
// unit fails the build. It also holds the unit's small shared types.
import "server-only";
import type { RulesAccess } from "@/contracts/types/interfaces/units";

/** The clock every operation takes, so tests control time: milliseconds since the epoch, UTC. */
export interface TestSetClock {
  now(): number;
}

/** The real clock. */
export const systemClock: TestSetClock = Object.freeze({ now: () => Date.now() });

/**
 * What the unit needs from rules-access (C13; security-design sections 2 and 8):
 *
 * - `authorize`, the role check and the access-log entry in one call, before any data is read
 *   (BR11.1); with `stepUp` the staff session must also hold a second factor within that window
 *   (CN-TQ5; change note CN-43);
 * - `checkAccess`, the same checks with no entry, for export parts 2 onwards and the export state
 *   read only (CN-TQ5; an ESLint rule keeps it in `export/`);
 * - `promotionBasis`, the library facts a promotion needs (BR8.11; CN-44);
 * - `setCheckLive`, called only by `promotion/promote.ts` (BR8.7; CN-45; ESLint).
 */
export type TestSetAccess = Pick<
  RulesAccess,
  "authorize" | "checkAccess" | "promotionBasis" | "setCheckLive"
>;

/** The step-up window this unit asks for: rules-access's 10 minutes (security-design section 2). */
export const STEP_UP_WITHIN_SECONDS = 600;
