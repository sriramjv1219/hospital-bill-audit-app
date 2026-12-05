// The contract every AccessStore must meet (plan Steps 15 and 16): run against the in-memory store in
// the unit suite and against real PostgreSQL in tests/db. Synthetic data only: every name and subject
// below is invented.
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { AccessLogEntry, StaffAccount, StaffSession } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** What a contract run needs from its host: a fresh store and its clean-up. */
export interface AccessStoreHarness {
  readonly store: AccessStore;
  cleanup(): Promise<void>;
}
export type AccessStoreFactory = () => Promise<AccessStoreHarness>;

export const ISSUER = "https://fake-provider.test";
const T0 = "2026-12-02T06:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();

export function syntheticAccount(overrides: Partial<StaffAccount> = {}): StaffAccount {
  return {
    staffId: newId("StaffId"),
    displayName: "Synthetic Person",
    roles: ["ops"],
    issuer: ISSUER,
    subject: `synthetic-${newId("StaffId").slice(4, 14)}`,
    active: true,
    createdAt: T0,
    ...overrides,
  };
}

export function syntheticSession(staffId: StaffId, overrides: Partial<StaffSession> = {}) {
  return {
    staffSessionId: newId("StaffSessionId"),
    tokenHash: uniqueHash(),
    staffId,
    startedAt: T0,
    lastActivityAt: T0,
    expiresAt: at(480),
    ...overrides,
  } satisfies StaffSession;
}

export function syntheticEntry(overrides: Partial<AccessLogEntry> = {}): AccessLogEntry {
  return {
    accessLogId: newId("AccessLogId"),
    staffId: newId("StaffId"),
    at: T0,
    action: "read",
    targetType: "test-bill",
    targetId: newId("TestBillId"),
    outcome: "allowed",
    channel: "web",
    ...overrides,
  };
}

/** A token hash nobody else in this run has: 64 hex characters from a fresh random ID. */
export function uniqueHash(): string {
  const raw = Buffer.from(newId("StaffSessionId") + newId("StaffSessionId")).toString("hex");
  return raw.slice(0, 64);
}

export function describeAccessStoreContract(name: string, factory: AccessStoreFactory): void {
  describe(`access store contract: ${name}`, () => {
    let harness: AccessStoreHarness;
    let store: AccessStore;
    beforeEach(async () => {
      harness = await factory();
      store = harness.store;
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    const addAccount = async (overrides: Partial<StaffAccount> = {}) => {
      const account = syntheticAccount(overrides);
      const r = await store.withAccountsLock((tx) => tx.insertAccount(account));
      expect(r.ok).toBe(true);
      return account;
    };

    it("starts empty and answers a ping", async () => {
      expect(await store.ping()).toEqual({ ok: true, value: undefined });
      expect(await store.listAccounts({ limit: 10 })).toEqual({ ok: true, value: { rows: [] } });
      expect(await store.readLog({ limit: 10 })).toEqual({ ok: true, value: { rows: [] } });
      expect(await store.pendingOutbox(10)).toEqual({ ok: true, value: [] });
    });

    it("finds an account by staff ID and by issuer and subject together (NFR7.14)", async () => {
      const account = await addAccount({ createdBy: newId("StaffId") });
      expect(await store.getAccount(account.staffId)).toEqual({ ok: true, value: account });
      expect(await store.findAccountByIdentity(ISSUER, account.subject)).toEqual({
        ok: true,
        value: account,
      });
      const other = await store.findAccountByIdentity("https://other.test", account.subject);
      expect(other).toEqual({ ok: true, value: undefined });
    });

    it("refuses a second account with the same issuer and subject, keeping the first (BR9.5)", async () => {
      const first = await addAccount();
      const clash = await store.withAccountsLock((tx) =>
        tx.insertAccount(syntheticAccount({ subject: first.subject })),
      );
      expect(clash).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
      const page = await store.listAccounts({ limit: 10 });
      expect(page.ok && page.value.rows).toHaveLength(1);
    });

    it("lists accounts by staff ID in keyset pages", async () => {
      for (let i = 0; i < 5; i += 1) await addAccount();
      const first = await store.listAccounts({ limit: 3 });
      if (!first.ok) throw new Error("list failed");
      expect(first.value.rows).toHaveLength(3);
      expect(first.value.next).toBe(first.value.rows[2].staffId);
      const second = await store.listAccounts({ limit: 3, after: first.value.next });
      if (!second.ok) throw new Error("list failed");
      expect(second.value.rows).toHaveLength(2);
      expect(second.value.next).toBeUndefined();
      const ids = [...first.value.rows, ...second.value.rows].map((a) => a.staffId);
      expect([...ids].sort()).toEqual(ids);
    });

    it("changes roles, deactivates and reactivates an account and counts active ops (BR9.6, BR9.7)", async () => {
      const a = await addAccount();
      const b = await addAccount({ roles: ["ops", "support"] });
      const r = await store.withAccountsLock(async (tx) => {
        expect(await tx.countActiveOps()).toEqual({ ok: true, value: 2 });
        expect(await tx.countActiveOps(a.staffId)).toEqual({ ok: true, value: 1 });
        await tx.updateAccount(b.staffId, { roles: ["support"] });
        await tx.updateAccount(a.staffId, { active: false, deactivatedAt: at(5) });
        return tx.countActiveOps();
      });
      expect(r).toEqual({ ok: true, value: 0 });
      const off = await store.getAccount(a.staffId);
      expect(off.ok && off.value).toMatchObject({ active: false, deactivatedAt: at(5) });
      await store.withAccountsLock((tx) => tx.updateAccount(a.staffId, { active: true }));
      const on = await store.getAccount(a.staffId);
      expect(on.ok && on.value).toMatchObject({ active: true });
      expect(on.ok && on.value && "deactivatedAt" in on.value).toBe(false);
      const missing = await store.withAccountsLock((tx) =>
        tx.updateAccount(newId("StaffId"), { roles: ["ops"] }),
      );
      expect(missing).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    });

    it("rolls back every write of a failed account transaction, its log entry included", async () => {
      const entry = syntheticEntry({ action: "account-added", targetType: "staff-account" });
      const r = await store.withAccountsLock(async (tx) => {
        await tx.insertAccount(syntheticAccount());
        await tx.appendLog(entry);
        return fail("VALIDATION_FAILED", "roles");
      });
      expect(r.ok).toBe(false);
      expect(await store.listAccounts({ limit: 10 })).toEqual({ ok: true, value: { rows: [] } });
      expect(await store.readLog({ limit: 10 })).toEqual({ ok: true, value: { rows: [] } });
    });

    it("runs two account transactions one after the other: 'only when none exists' makes one (BR9.3)", async () => {
      const createIfNone = () =>
        store.withAccountsLock(async (tx) => {
          const n = await tx.countAccounts();
          if (!n.ok) return n;
          if (n.value > 0) return fail("VALIDATION_FAILED", "an account exists");
          await new Promise((resolve) => setTimeout(resolve, 30));
          return tx.insertAccount(syntheticAccount());
        });
      const results = await Promise.all([createIfNone(), createIfNone()]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const page = await store.listAccounts({ limit: 10 });
      expect(page.ok && page.value.rows).toHaveLength(1);
    });

    it("finds a session only by its token hash, moves its activity and never changes it once ended (BR9.2)", async () => {
      const account = await addAccount();
      const session = syntheticSession(account.staffId, { tokenHash: uniqueHash() });
      expect((await store.createSession(session)).ok).toBe(true);
      expect(await store.findSessionByTokenHash(session.tokenHash)).toEqual({
        ok: true,
        value: session,
      });
      expect(await store.findSessionByTokenHash(uniqueHash())).toEqual({
        ok: true,
        value: undefined,
      });
      await store.touchSession(session.staffSessionId, at(10));
      await store.setSecondFactor(session.staffSessionId, at(11));
      expect(await store.endSession(session.staffSessionId, "signed-out", at(12))).toEqual({
        ok: true,
        value: true,
      });
      expect(await store.endSession(session.staffSessionId, "idle", at(13))).toEqual({
        ok: true,
        value: false,
      });
      await store.touchSession(session.staffSessionId, at(14));
      await store.setSecondFactor(session.staffSessionId, at(14));
      const ended = await store.getSession(session.staffSessionId as StaffSessionId);
      expect(ended.ok && ended.value).toEqual({
        ...session,
        lastActivityAt: at(10),
        lastSecondFactorAt: at(11),
        endedAt: at(12),
        endReason: "signed-out",
      });
    });

    it("ends every open session of an account in its transaction (BR9.6)", async () => {
      const account = await addAccount();
      const s1 = syntheticSession(account.staffId, { tokenHash: uniqueHash() });
      const s2 = syntheticSession(account.staffId, { tokenHash: uniqueHash() });
      await store.createSession(s1);
      await store.createSession(s2);
      await store.endSession(s1.staffSessionId, "signed-out", at(1));
      const ended = await store.withAccountsLock((tx) =>
        tx.endSessionsOf(account.staffId, "deactivated", at(2)),
      );
      expect(ended).toEqual({ ok: true, value: 1 });
      const two = await store.getSession(s2.staffSessionId);
      expect(two.ok && two.value).toMatchObject({ endReason: "deactivated", endedAt: at(2) });
      const one = await store.getSession(s1.staffSessionId);
      expect(one.ok && one.value).toMatchObject({ endReason: "signed-out" });
    });

    it("uses a login state once and never after it expires (NFR7.14)", async () => {
      const state = {
        stateHash: uniqueHash(),
        purpose: "sign-in" as const,
        createdAt: T0,
        expiresAt: at(10),
      };
      await store.saveLoginState(state);
      const taken = await store.takeLoginState(state.stateHash, at(1));
      expect(taken).toEqual({ ok: true, value: { ...state, usedAt: at(1) } });
      expect(await store.takeLoginState(state.stateHash, at(2))).toEqual({
        ok: true,
        value: undefined,
      });
      const late = { ...state, stateHash: uniqueHash() };
      await store.saveLoginState(late);
      expect(await store.takeLoginState(late.stateHash, at(10))).toEqual({
        ok: true,
        value: undefined,
      });
    });

    it("writes each log entry with its outbox row and reads the log newest first in pages (BR11.4)", async () => {
      const entries = [0, 1, 2, 3, 4].map((m) => syntheticEntry({ at: at(m) }));
      for (const e of entries)
        expect(await store.appendLog(e)).toEqual({ ok: true, value: undefined });
      const refused = syntheticEntry({
        at: at(4),
        action: "sign-in-refused",
        targetType: "other",
        outcome: "denied",
      });
      delete (refused as { staffId?: string }).staffId;
      delete (refused as { targetId?: string }).targetId;
      await store.appendLog(refused);
      const first = await store.readLog({ limit: 4 });
      if (!first.ok) throw new Error("read failed");
      expect(first.value.rows.map((e) => e.at)).toEqual([at(4), at(4), at(3), at(2)]);
      expect(first.value.rows).toContainEqual(refused);
      const second = await store.readLog({ limit: 4, after: first.value.next });
      if (!second.ok) throw new Error("read failed");
      expect(second.value.rows).toEqual([entries[1], entries[0]]);
      expect(second.value.next).toBeUndefined();
      const pending = await store.pendingOutbox(100);
      expect(pending.ok && pending.value.map((r) => r.entry)).toHaveLength(6);
      expect(await store.readLog({ limit: 4, after: "not-a-cursor" })).toMatchObject({
        ok: false,
        error: { code: "VALIDATION_FAILED" },
      });
    });

    it("marks audit copies sent once, oldest first, and reports the oldest unsent age (NFR7.8)", async () => {
      const entries = [3, 1, 2].map((m) => syntheticEntry({ at: at(m) }));
      for (const e of entries) await store.appendLog(e);
      const pending = await store.pendingOutbox(2);
      if (!pending.ok) throw new Error("outbox failed");
      expect(pending.value.map((r) => r.entry.at)).toEqual([at(1), at(2)]);
      expect(await store.oldestUnsentAgeMs(at(5))).toEqual({ ok: true, value: 4 * 60_000 });
      const ids = pending.value.map((r) => r.entry.accessLogId);
      expect(await store.markSent(ids, at(6))).toEqual({ ok: true, value: 2 });
      expect(await store.markSent(ids, at(7))).toEqual({ ok: true, value: 0 });
      const left = await store.pendingOutbox(10);
      expect(left.ok && left.value.map((r) => r.entry)).toEqual([entries[0]]);
      await store.markSent([entries[0].accessLogId], at(8));
      expect(await store.oldestUnsentAgeMs(at(9))).toEqual({ ok: true, value: 0 });
    });

    it("counts hits per key and window, starting again in a new window (NFR7.11)", async () => {
      const key = `sign-in:${"ab".repeat(16)}`;
      const other = `sign-in:${"cd".repeat(16)}`;
      for (let i = 1; i <= 3; i += 1)
        expect(await store.hit(key, T0)).toEqual({ ok: true, value: i });
      expect(await store.hit(other, T0)).toEqual({ ok: true, value: 1 });
      expect(await store.hit(key, at(1))).toEqual({ ok: true, value: 1 });
    });

    it("anonymises an inactive account for good and keeps the log marker (NFR8.3; CN-16)", async () => {
      const account = syntheticAccount({ active: false, deactivatedAt: T0 });
      const by = newId("StaffId");
      expect((await store.withAccountsLock((tx) => tx.insertAccount(account))).ok).toBe(true);
      const done = await store.withAccountsLock((tx) =>
        tx.updateAccount(account.staffId, { anonymise: { at: at(1), by } }),
      );
      expect(done.ok).toBe(true);
      const read = await store.getAccount(account.staffId);
      expect(read.ok && read.value).toMatchObject({
        staffId: account.staffId,
        displayName: `former-${account.staffId}`,
        subject: `former-${account.staffId}`,
        active: false,
        anonymisedAt: at(1),
        anonymisedBy: by,
      });
      const old = await store.findAccountByIdentity(ISSUER, account.subject);
      expect(old).toEqual({ ok: true, value: undefined });
      const reactivate = await store.withAccountsLock((tx) =>
        tx.updateAccount(account.staffId, { active: true }),
      );
      expect(reactivate.ok).toBe(false);
      const entry = syntheticEntry({
        action: "account-deactivated",
        targetType: "staff-account",
        targetId: account.staffId,
        marker: "anonymised",
      });
      expect((await store.appendLog(entry)).ok).toBe(true);
      const log = await store.readLog({ limit: 10 });
      expect(log.ok && log.value.rows.find((e) => e.accessLogId === entry.accessLogId)).toEqual(
        entry,
      );
    });
  });
}
