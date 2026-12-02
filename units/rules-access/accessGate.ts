import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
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
 * and the access-log write. Bolt 12 implements it with accounts, sessions and the log
 * (`auth/gate.ts`, `StaffAccessGate`), which replaced Bolt 11's deny-all gate; tests of the library
 * pass their own gate.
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
