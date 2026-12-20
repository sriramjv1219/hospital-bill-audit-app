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

/** What `authorize` is given (C13 AuthorizeInput, CN-13; `staffSessionId` and `stepUp` by CN-43). */
export interface AuthorizeRequest {
  readonly staffId: StaffId;
  readonly staffSessionId?: StaffSessionId;
  readonly roles: readonly StaffRole[];
  readonly action: AccessLogAction;
  readonly targetType: AccessLogTargetType;
  readonly targetId?: string;
  readonly stepUp?: { readonly withinSeconds: number };
}

/** What `checkAccess` is given (C13 CheckAccessInput; CN-TQ5, CN-43): `authorize` with no entry. */
export interface CheckAccessRequest {
  readonly staffId: StaffId;
  readonly staffSessionId: StaffSessionId;
  readonly roles: readonly StaffRole[];
  readonly action: AccessLogAction;
  readonly targetType: AccessLogTargetType;
  readonly targetId?: string;
  readonly stepUpWithinSeconds?: number;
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
    withinMs?: number,
  ): Promise<Result<void>> {
    if (!staffSessionId) return fail("STEP_UP_REQUIRED", "a recent second factor is needed");
    const active = await this.sessions.check(staffId, staffSessionId);
    if (!active.ok) return active;
    return this.sessions.hasFreshSecondFactor(active.value.session, withinMs)
      ? okVoid()
      : fail("STEP_UP_REQUIRED", "a recent second factor is needed");
  }

  /**
   * `checkAccess` (CN-TQ5, CN-43): the role check and, when asked, the step-up check of
   * `authorize`, answering allow or deny and writing no access-log entry. The session must be the
   * caller's own and open, step-up or not (NFR7.5).
   */
  async checkAccess(request: CheckAccessRequest): Promise<Result<void>> {
    const allowed = await this.requireRole(request.staffId, request.roles);
    if (!allowed.ok) return allowed;
    if (request.stepUpWithinSeconds !== undefined)
      return this.requireStepUp(
        request.staffId,
        request.staffSessionId,
        request.stepUpWithinSeconds * 1000,
      );
    const active = await this.sessions.check(request.staffId, request.staffSessionId);
    return active.ok ? okVoid() : active;
  }

  async log(entry: AccessEntry): Promise<Result<void>> {
    const written = await this.writer.write({ ...entry, channel: "web" });
    return written.ok ? okVoid() : written;
  }

  /**
   * The role check and the access-log entry in one call, before any data is read (BR10.1, BR11.1).
   * With `stepUp`, the step-up check runs after the role check: a role refusal is logged as
   * `role-denied`, a lapsed second factor answers STEP_UP_REQUIRED and writes no entry, as the
   * library operations' own step-up does (CN-TQ5, CN-43).
   */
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
    if (request.stepUp) {
      const stepped = await this.requireStepUp(
        request.staffId,
        request.staffSessionId,
        request.stepUp.withinSeconds * 1000,
      );
      if (!stepped.ok) return stepped;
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
