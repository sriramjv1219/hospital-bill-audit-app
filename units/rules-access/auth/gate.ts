import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type {
  AccessLogAction,
  AccessLogTargetType,
} from "@/contracts/server/vocabulary/vocabulary";
import type { AccessEntry, AccessGate } from "@/units/rules-access/accessGate";
import type { AccessLogWriter } from "@/units/rules-access/accesslog/entries";
import type { SessionService } from "@/units/rules-access/auth/sessions";
import type { StaffAccount } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** What `authorize` is given (C13 AuthorizeInput, CN-13). */
export interface AuthorizeRequest {
  readonly staffId: StaffId;
  readonly roles: readonly StaffRole[];
  readonly action: AccessLogAction;
  readonly targetType: AccessLogTargetType;
  readonly targetId?: string;
}

/** Whether the account is active and holds at least one of `roles` (BR10.1). Deny by default. */
export function holdsRole(account: StaffAccount | undefined, roles: readonly StaffRole[]): boolean {
  return (
    account !== undefined && account.active && roles.some((role) => account.roles.includes(role))
  );
}

/**
 * [AuthorizeGate] (security-design.md section 3): the one place a role is checked. It replaces the
 * deny-all gate of Bolt 11. A role list that is empty refuses; an unknown or inactive account
 * refuses; `authorize` writes the access-log entry, allowed or denied, before it answers (BR11.1,
 * BR11.3), and an allowed access whose entry cannot be written is refused (BR11.2).
 */
export class StaffAccessGate implements AccessGate {
  constructor(
    private readonly store: AccessStore,
    private readonly sessions: SessionService,
    private readonly writer: AccessLogWriter,
  ) {}

  async requireRole(staffId: StaffId, roles: readonly StaffRole[]): Promise<Result<void>> {
    if (roles.length === 0) return fail("ROLE_DENIED", "no role may use this");
    const account = await this.store.getAccount(staffId);
    if (!account.ok) return account;
    return holdsRole(account.value, roles) ? okVoid() : fail("ROLE_DENIED", "role");
  }

  async requireStepUp(
    staffId: StaffId,
    staffSessionId: StaffSessionId | undefined,
  ): Promise<Result<void>> {
    if (!staffSessionId) return fail("STEP_UP_REQUIRED", "a recent second factor is needed");
    const active = await this.sessions.check(staffId, staffSessionId);
    if (!active.ok) return active;
    return this.sessions.hasFreshSecondFactor(active.value.session)
      ? okVoid()
      : fail("STEP_UP_REQUIRED", "a recent second factor is needed");
  }

  async log(entry: AccessEntry): Promise<Result<void>> {
    const written = await this.writer.write({ ...entry, channel: "web" });
    return written.ok ? okVoid() : written;
  }

  /** The role check and the access-log entry in one call, before any data is read (BR10.1, BR11.1). */
  async authorize(request: AuthorizeRequest): Promise<Result<void>> {
    const allowed = await this.requireRole(request.staffId, request.roles);
    if (!allowed.ok && allowed.error.code !== "ROLE_DENIED") return allowed;
    const target = request.targetId !== undefined ? { targetId: request.targetId } : {};
    if (!allowed.ok) {
      // BR11.3: the refusal is logged; if the entry cannot be written the refusal still stands.
      await this.writer.write({
        staffId: request.staffId,
        action: "role-denied",
        targetType: request.targetType,
        ...target,
        outcome: "denied",
        channel: "web",
      });
      return allowed;
    }
    const written = await this.writer.write({
      staffId: request.staffId,
      action: request.action,
      targetType: request.targetType,
      ...target,
      outcome: "allowed",
      channel: "web",
    });
    return written.ok ? okVoid() : written;
  }
}
