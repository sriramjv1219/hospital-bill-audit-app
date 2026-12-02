import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { ids } from "@/contracts/server/schemas/primitives";
import { logInTx } from "@/units/rules-access/auth/accounts";
import { StaffAccount } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";
import type { CommandReport } from "@/units/rules-access/setup/commands";

/** What the first-account command is given: a named ops person and their provider identity. */
export interface FirstAccountInput {
  readonly displayName: string;
  readonly issuer: string;
  readonly subject: string;
}

/**
 * The first ops account (BR9.3): in one transaction under the accounts lock, refuses when any account
 * exists, otherwise creates an ops account with no `createdBy` and writes an `account-added` entry with
 * no staff ID, channel `command`. Two runs at once make one account. Reachable only from the builder's
 * machine through the set-up role; no route calls it.
 */
export async function createFirstAccount(
  store: AccessStore,
  input: FirstAccountInput,
  now: () => Date = () => new Date(),
): Promise<Result<{ staffId: StaffId }>> {
  const at = now();
  const account = StaffAccount.safeParse({
    staffId: newId("StaffId"),
    displayName: input.displayName,
    roles: ["ops"],
    issuer: input.issuer,
    subject: input.subject,
    active: true,
    createdAt: at.toISOString(),
  });
  if (!account.success) return fail("VALIDATION_FAILED", "displayName, issuer or subject");
  return store.withAccountsLock(async (tx) => {
    const count = await tx.countAccounts();
    if (!count.ok) return count;
    if (count.value > 0) return fail("VALIDATION_FAILED", "an account already exists");
    const inserted = await tx.insertAccount(account.data);
    if (!inserted.ok) return inserted;
    const logged = await logInTx(
      tx,
      {
        action: "account-added",
        targetType: "staff-account",
        targetId: account.data.staffId,
        outcome: "allowed",
        channel: "command",
      },
      at,
    );
    return logged.ok ? ok({ staffId: account.data.staffId }) : logged;
  });
}

/**
 * Recovery mode (BR9.9): replaces an ops account's identity subject, ends its sessions and writes a
 * `subject-replaced` entry with no staff ID, channel `command`. Refuses any account that is not an
 * active ops account, and a subject another account already uses.
 */
export async function replaceSubject(
  store: AccessStore,
  input: { staffId: string; subject: string },
  now: () => Date = () => new Date(),
): Promise<Result<void>> {
  const staffId = ids.StaffId.safeParse(input.staffId);
  if (!staffId.success) return fail("VALIDATION_FAILED", "staffId");
  if (input.subject.length < 1 || input.subject.length > 256)
    return fail("VALIDATION_FAILED", "subject");
  const at = now();
  const id = staffId.data as StaffId;
  return store.withAccountsLock(async (tx) => {
    const account = await tx.getAccount(id);
    if (!account.ok) return account;
    if (!account.value) return fail("NOT_FOUND", "staffId");
    if (!account.value.active || !account.value.roles.includes("ops"))
      return fail("VALIDATION_FAILED", "recovery is for an active ops account only");
    const clash = await tx.findAccountByIdentity(account.value.issuer, input.subject);
    if (!clash.ok) return clash;
    if (clash.value) return fail("VALIDATION_FAILED", "subject");
    const updated = await tx.updateAccount(id, { subject: input.subject });
    if (!updated.ok) return updated;
    const ended = await tx.endSessionsOf(id, "subject-replaced", at.toISOString());
    if (!ended.ok) return ended;
    return logInTx(
      tx,
      {
        action: "subject-replaced",
        targetType: "staff-account",
        targetId: id,
        outcome: "allowed",
        channel: "command",
      },
      at,
    );
  });
}

/** The first-account command's report: the new staff ID, never the subject (BR12.3). */
export async function runFirstAccount(
  store: AccessStore,
  input: FirstAccountInput,
  operator: string,
): Promise<CommandReport> {
  const made = await createFirstAccount(store, input);
  if (!made.ok)
    return {
      exitCode: 1,
      lines: [`first-account: refused (${made.error.code}): ${made.error.reason}`],
    };
  return {
    exitCode: 0,
    lines: [
      `first-account: ops account ${made.value.staffId} created`,
      `first-account: run by ${operator} on this machine (for the builder's records)`,
    ],
  };
}

/** The recovery command's report. */
export async function runRecovery(
  store: AccessStore,
  input: { staffId: string; subject: string },
  operator: string,
): Promise<CommandReport> {
  const replaced = await replaceSubject(store, input);
  if (!replaced.ok)
    return {
      exitCode: 1,
      lines: [
        `first-account --recover: refused (${replaced.error.code}): ${replaced.error.reason}`,
      ],
    };
  return {
    exitCode: 0,
    lines: [
      `first-account --recover: identity of ${input.staffId} replaced; its sessions ended`,
      `first-account --recover: run by ${operator} on this machine (for the builder's records)`,
    ],
  };
}
