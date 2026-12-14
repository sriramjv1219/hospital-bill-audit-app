// The test-set-quality unit (U10) runs on the server only (security-design section 1). Every
// server-side entry point of the unit imports this module, so a client component that reaches the
// unit fails the build. It also holds the unit's small shared types.
import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { AuthorizeInput } from "@/contracts/types/interfaces/units";
import type { StaffSessionId } from "@/contracts/types/ids";

/** The clock every operation takes, so tests control time: milliseconds since the epoch, UTC. */
export interface TestSetClock {
  now(): number;
}

/** The real clock. */
export const systemClock: TestSetClock = Object.freeze({ now: () => Date.now() });

/**
 * What the unit needs from rules-access (C13; security-design section 2): `authorize`, the role
 * check and the access-log entry in one call, before any data is read (BR11.1). `stepUp` asks for a
 * second factor within 10 minutes as well (CN-TQ5). Until CN-TQ5 is built in rules-access (Step
 * 41), the container's binding refuses every call that asks for step-up with `STEP_UP_REQUIRED`.
 */
export interface TestSetAccess {
  authorize(
    input: AuthorizeInput & { readonly stepUp?: { readonly staffSessionId?: StaffSessionId } },
  ): Promise<Result<void>>;
}
