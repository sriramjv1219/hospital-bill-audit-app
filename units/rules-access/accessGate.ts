import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail } from "@/contracts/server/errors/result";
import type {
  AccessLogAction,
  AccessLogTargetType,
} from "@/contracts/server/vocabulary/vocabulary";

/** One access-log entry as the unit hands it to the gate (BR11.5: fixed lists, IDs only). */
export interface AccessEntry {
  readonly staffId: StaffId;
  readonly action: AccessLogAction;
  readonly targetType: AccessLogTargetType;
  readonly targetId?: string;
  readonly outcome: "allowed" | "denied";
}

/**
 * What the library operations need from internal access (BR10, BR11): a role check, a step-up check
 * and the access-log write. Bolt 12 implements it with accounts, sessions and the log; until then the
 * default gate refuses every call, so no library operation that needs a staff member can be reached
 * without one (fail closed, BR11.2). Tests pass their own gate.
 */
export interface AccessGate {
  /** Succeeds only for an active account holding one of `roles` (BR10.1). Errors: ROLE_DENIED. */
  requireRole(staffId: StaffId, roles: readonly StaffRole[]): Promise<Result<void>>;
  /** Succeeds only when the session holds a recent second factor (NFR7.5). Errors: STEP_UP_REQUIRED. */
  requireStepUp(
    staffId: StaffId,
    staffSessionId: StaffSessionId | undefined,
  ): Promise<Result<void>>;
  /** Writes one entry; a failure refuses the action (BR11.2). Errors: STORE_UNAVAILABLE. */
  log(entry: AccessEntry): Promise<Result<void>>;
}

/** The gate used until internal access exists: every call is refused. */
export const DENY_ALL_GATE: AccessGate = Object.freeze({
  requireRole: async () => fail("ROLE_DENIED", "no staff access is wired"),
  requireStepUp: async () => fail("STEP_UP_REQUIRED", "no staff access is wired"),
  log: async () => fail("STORE_UNAVAILABLE", "no access log is wired"),
});
