import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { Page, StaffRole } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { newId } from "@/contracts/server/ids/newId";
import type { EntryInput } from "@/units/rules-access/accesslog/entries";
import { checkEntry } from "@/units/rules-access/accesslog/entries";
import type { StaffAccessGate } from "@/units/rules-access/auth/gate";
import { AccessLogEntry, Roles, type StaffAccount } from "@/units/rules-access/model/access";
import {
  ACCOUNT_CURSOR,
  type AccessStore,
  type AccountsTx,
} from "@/units/rules-access/store/accessStore";

/** Who is acting, as the C13 account operations carry it. */
export interface Caller {
  readonly staffId: StaffId;
  readonly staffSessionId?: StaffSessionId;
}

const PAGE_SIZE = 200;

/** One account as the internal tools see it: never the identity subject or issuer (BR12.3). */
export function accountRow(account: StaffAccount): Record<string, unknown> {
  return {
    accountId: account.staffId,
    displayName: account.displayName,
    roles: [...account.roles],
    active: account.active,
    createdAt: account.createdAt,
    ...(account.createdBy ? { createdBy: account.createdBy } : {}),
    ...(account.deactivatedAt ? { deactivatedAt: account.deactivatedAt } : {}),
    ...(account.anonymisedAt ? { anonymisedAt: account.anonymisedAt } : {}),
  };
}

/** Writes an entry inside an account transaction, with the same checks as the writer (BR11.5). */
export async function logInTx(tx: AccountsTx, input: EntryInput, now: Date): Promise<Result<void>> {
  const checked = checkEntry(input);
  if (!checked.ok) return checked;
  const entry = AccessLogEntry.safeParse({
    accessLogId: newId("AccessLogId"),
    ...(input.staffId ? { staffId: input.staffId } : {}),
    at: now.toISOString(),
    action: input.action,
    targetType: input.targetType,
    ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
    outcome: input.outcome,
    channel: input.channel,
    ...(input.marker ? { marker: input.marker } : {}),
  });
  if (!entry.success) return fail("VALIDATION_FAILED", "entry");
  return tx.appendLog(entry.data);
}

/** BR9.5: one to three roles from the fixed list, each once. */
function checkRoles(roles: readonly StaffRole[]): Result<readonly StaffRole[]> {
  const parsed = Roles.safeParse(roles);
  return parsed.success ? ok(parsed.data) : fail("VALIDATION_FAILED", "roles");
}

/**
 * [AccountService] (BR9.4 to BR9.7): adding an account, changing its roles, deactivating and
 * reactivating it. Each is ops only with a recent second factor (NFR7.5), runs under the accounts lock
 * so the last-ops check and the write cannot interleave with another change (BR9.7), and writes its
 * entry in the same transaction: if the entry cannot be written nothing changes (BR11.2).
 */
export class AccountService {
  constructor(
    private readonly store: AccessStore,
    private readonly gate: StaffAccessGate,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async opsWithStepUp(caller: Caller): Promise<Result<void>> {
    const role = await this.gate.requireRole(caller.staffId, ["ops"]);
    if (!role.ok) return role;
    return this.gate.requireStepUp(caller.staffId, caller.staffSessionId);
  }

  async add(
    caller: Caller,
    input: { displayName: string; issuer: string; subject: string; roles: readonly StaffRole[] },
  ): Promise<Result<{ accountId: StaffId }>> {
    const allowed = await this.opsWithStepUp(caller);
    if (!allowed.ok) return allowed;
    const roles = checkRoles(input.roles);
    if (!roles.ok) return roles;
    const accountId = newId("StaffId");
    const now = this.now();
    return this.store.withAccountsLock(async (tx) => {
      const clash = await tx.findAccountByIdentity(input.issuer, input.subject);
      if (!clash.ok) return clash;
      if (clash.value) return fail("VALIDATION_FAILED", "subject");
      const inserted = await tx.insertAccount({
        staffId: accountId,
        displayName: input.displayName,
        roles: [...roles.value],
        issuer: input.issuer,
        subject: input.subject,
        active: true,
        createdAt: now.toISOString(),
        createdBy: caller.staffId,
      });
      if (!inserted.ok) return inserted;
      const logged = await logInTx(
        tx,
        {
          staffId: caller.staffId,
          action: "account-added",
          targetType: "staff-account",
          targetId: accountId,
          outcome: "allowed",
          channel: "web",
        },
        now,
      );
      return logged.ok ? ok({ accountId }) : logged;
    });
  }

  async setRoles(
    caller: Caller,
    accountId: StaffId,
    newRoles: readonly StaffRole[],
  ): Promise<Result<void>> {
    const allowed = await this.opsWithStepUp(caller);
    if (!allowed.ok) return allowed;
    const roles = checkRoles(newRoles);
    if (!roles.ok) return roles;
    const now = this.now();
    return this.store.withAccountsLock(async (tx) => {
      const target = await tx.getAccount(accountId);
      if (!target.ok) return target;
      if (!target.value) return fail("NOT_FOUND", "accountId");
      const losesOps =
        target.value.active && target.value.roles.includes("ops") && !roles.value.includes("ops");
      if (losesOps) {
        const others = await tx.countActiveOps(accountId);
        if (!others.ok) return others;
        if (others.value === 0) return fail("VALIDATION_FAILED", "the last ops account keeps ops");
      }
      const updated = await tx.updateAccount(accountId, { roles: roles.value });
      if (!updated.ok) return updated;
      return logInTx(
        tx,
        {
          staffId: caller.staffId,
          action: "roles-changed",
          targetType: "staff-account",
          targetId: accountId,
          outcome: "allowed",
          channel: "web",
        },
        now,
      );
    });
  }

  async deactivate(caller: Caller, accountId: StaffId): Promise<Result<void>> {
    const allowed = await this.opsWithStepUp(caller);
    if (!allowed.ok) return allowed;
    const now = this.now();
    return this.store.withAccountsLock(async (tx) => {
      const target = await tx.getAccount(accountId);
      if (!target.ok) return target;
      if (!target.value) return fail("NOT_FOUND", "accountId");
      if (!target.value.active) return fail("VALIDATION_FAILED", "the account is not active");
      if (target.value.roles.includes("ops")) {
        const others = await tx.countActiveOps(accountId);
        if (!others.ok) return others;
        if (others.value === 0)
          return fail("VALIDATION_FAILED", "the last ops account stays active");
      }
      const updated = await tx.updateAccount(accountId, {
        active: false,
        deactivatedAt: now.toISOString(),
      });
      if (!updated.ok) return updated;
      // BR9.6: the account's sessions end with it.
      const ended = await tx.endSessionsOf(accountId, "deactivated", now.toISOString());
      if (!ended.ok) return ended;
      return logInTx(
        tx,
        {
          staffId: caller.staffId,
          action: "account-deactivated",
          targetType: "staff-account",
          targetId: accountId,
          outcome: "allowed",
          channel: "web",
        },
        now,
      );
    });
  }

  async activate(caller: Caller, accountId: StaffId): Promise<Result<void>> {
    const allowed = await this.opsWithStepUp(caller);
    if (!allowed.ok) return allowed;
    const now = this.now();
    return this.store.withAccountsLock(async (tx) => {
      const target = await tx.getAccount(accountId);
      if (!target.ok) return target;
      if (!target.value) return fail("NOT_FOUND", "accountId");
      if (target.value.active) return fail("VALIDATION_FAILED", "the account is already active");
      // NFR8.3: an anonymised account is never reactivated.
      if (target.value.anonymisedAt) return fail("VALIDATION_FAILED", "the account was anonymised");
      const updated = await tx.updateAccount(accountId, { active: true });
      if (!updated.ok) return updated;
      return logInTx(
        tx,
        {
          staffId: caller.staffId,
          action: "account-activated",
          targetType: "staff-account",
          targetId: accountId,
          outcome: "allowed",
          channel: "web",
        },
        now,
      );
    });
  }

  /**
   * Anonymises a deactivated account (NFR8.3; security-design section 10): ops with a recent second
   * factor. In one transaction under the accounts lock it replaces the display name and the identity
   * subject with the placeholder `former-<staff ID>`, records when and by whom, ends any session the
   * account still has, and writes an `account-deactivated` entry marked `anonymised`. The staff ID
   * stays, so every change record still names who acted; the account can never be reactivated.
   * Errors: ROLE_DENIED, STEP_UP_REQUIRED, NOT_FOUND, VALIDATION_FAILED (active or already anonymised).
   */
  async anonymise(caller: Caller, accountId: StaffId): Promise<Result<void>> {
    const allowed = await this.opsWithStepUp(caller);
    if (!allowed.ok) return allowed;
    const now = this.now();
    return this.store.withAccountsLock(async (tx) => {
      const target = await tx.getAccount(accountId);
      if (!target.ok) return target;
      if (!target.value) return fail("NOT_FOUND", "accountId");
      if (target.value.active)
        return fail("VALIDATION_FAILED", "deactivate the account before anonymising it");
      if (target.value.anonymisedAt)
        return fail("VALIDATION_FAILED", "the account is already anonymised");
      const updated = await tx.updateAccount(accountId, {
        anonymise: { at: now.toISOString(), by: caller.staffId },
      });
      if (!updated.ok) return updated;
      const ended = await tx.endSessionsOf(accountId, "deactivated", now.toISOString());
      if (!ended.ok) return ended;
      const logged = await logInTx(
        tx,
        {
          staffId: caller.staffId,
          action: "account-deactivated",
          targetType: "staff-account",
          targetId: accountId,
          outcome: "allowed",
          channel: "web",
          marker: "anonymised",
        },
        now,
      );
      if (!logged.ok) return logged;
      log("auth.account.anonymised", {});
      return logged;
    });
  }

  /** Ops only (BR10.3); no step-up, since nothing changes. */
  async list(
    caller: Caller,
    input: { after?: string; limit?: number },
  ): Promise<Result<Page<Record<string, unknown>>>> {
    const allowed = await this.gate.requireRole(caller.staffId, ["ops"]);
    if (!allowed.ok) return allowed;
    if (input.after !== undefined && !ACCOUNT_CURSOR.test(input.after))
      return fail("VALIDATION_FAILED", "after");
    const page = await this.store.listAccounts({
      ...(input.after !== undefined ? { after: input.after } : {}),
      limit: input.limit ?? PAGE_SIZE,
    });
    if (!page.ok) return page;
    return ok({
      rows: page.value.rows.map(accountRow),
      ...(page.value.next ? { next: page.value.next } : {}),
    });
  }

  /** BR11.6, BR11.7: ops only, and every reading of the log is itself logged first. */
  async readLog(
    caller: Caller,
    input: { after?: string; limit?: number },
  ): Promise<Result<Page<Record<string, unknown>>>> {
    const authorized = await this.gate.authorize({
      staffId: caller.staffId,
      roles: ["ops"],
      action: "read",
      targetType: "access-log",
    });
    if (!authorized.ok) return authorized;
    const page = await this.store.readLog({
      ...(input.after !== undefined ? { after: input.after } : {}),
      limit: input.limit ?? PAGE_SIZE,
    });
    if (!page.ok) return page;
    return ok({
      rows: page.value.rows.map((e) => ({ ...e })),
      ...(page.value.next ? { next: page.value.next } : {}),
    });
  }
}
