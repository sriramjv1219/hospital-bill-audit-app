import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type { AccessGate } from "@/units/rules-access/accessGate";
import type { EntryInput } from "@/units/rules-access/accesslog/entries";
import { holdsRole } from "@/units/rules-access/auth/gate";
import type { AccessLogEntry, StaffAccount } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";
import type { RulesAccessStore } from "@/units/rules-access/store/store";

/**
 * Who makes a library change, and through which channel (security-design section 2): a signed-in
 * staff member on the internal tools (`web`), or a builder command run on the builder's own machine
 * under the set-up role, naming an ops account (`command`). The command channel has no session, so it
 * has no step-up; it is reachable only with the set-up database role (NFR7.10).
 */
export type Actor =
  | {
      readonly channel: "web";
      readonly staffId: StaffId;
      readonly staffSessionId?: StaffSessionId;
    }
  | { readonly channel: "command"; readonly staffId: StaffId };

/** What the change operations are built with. */
export interface ChangeDeps {
  readonly store: RulesAccessStore;
  /** The role and step-up checks of the web channel (BR10.1; NFR7.5). */
  readonly gate: AccessGate;
  /** Accounts (owners, proposers and the command channel's named account) and sessions (step-up time). */
  readonly accounts: Pick<AccessStore, "getAccount" | "getSession">;
  /** The access-log writer; an action whose entry cannot be written is refused (BR11.2). */
  readonly writer: { write(input: EntryInput): Promise<Result<AccessLogEntry>> };
  readonly now: () => Date;
}

/**
 * The role check of a change operation (BR3.1, BR10.1, BR10.3), and the step-up check when
 * `stepUp` is set (NFR7.5). On the web it goes through the gate; on the command channel the named
 * account must be active and hold one of the roles. Deny by default.
 */
export async function allow(
  deps: ChangeDeps,
  actor: Actor,
  roles: readonly StaffRole[],
  stepUp: boolean,
): Promise<Result<void>> {
  if (actor.channel === "web") {
    const role = await deps.gate.requireRole(actor.staffId, roles);
    if (!role.ok) return role;
    return stepUp ? deps.gate.requireStepUp(actor.staffId, actor.staffSessionId) : okVoid();
  }
  const account = await deps.accounts.getAccount(actor.staffId);
  if (!account.ok) return account;
  return holdsRole(account.value, roles) ? okVoid() : fail("ROLE_DENIED", "role");
}

/** Whether the actor holds one of `roles` (no step-up, no failure): used to pick a rule, not to allow. */
export async function holds(
  deps: ChangeDeps,
  actor: Actor,
  roles: readonly StaffRole[],
): Promise<boolean> {
  const checked =
    actor.channel === "web"
      ? await deps.gate.requireRole(actor.staffId, roles)
      : await allow(deps, actor, roles, false);
  return checked.ok;
}

/**
 * Writes the access-log entry of a library write (BR11.1, BR11.5): action `write`, target type
 * `other`, the change, check or promotion ID as the target, on the actor's channel. The entry is
 * written before the change applies; when it cannot be written, nothing changes (BR11.2).
 */
export async function recordWrite(
  deps: ChangeDeps,
  actor: Actor,
  targetId: string,
): Promise<Result<void>> {
  const written = await deps.writer.write({
    staffId: actor.staffId,
    action: "write",
    targetType: "other",
    targetId,
    outcome: "allowed",
    channel: actor.channel,
  });
  return written.ok ? okVoid() : written;
}

/** Answers `true` for an active staff account (BR1.2, BR2.2); a store failure is passed on. */
export async function isActiveAccount(
  deps: Pick<ChangeDeps, "accounts">,
  staffId: string,
  cache: Map<string, boolean> = new Map(),
): Promise<Result<boolean>> {
  const known = cache.get(staffId);
  if (known !== undefined) return { ok: true, value: known };
  const account = await deps.accounts.getAccount(staffId as StaffId);
  if (!account.ok) return account;
  const active = isActive(account.value);
  cache.set(staffId, active);
  return { ok: true, value: active };
}

function isActive(account: StaffAccount | undefined): boolean {
  return account !== undefined && account.active;
}
