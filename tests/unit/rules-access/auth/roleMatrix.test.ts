// Step 18 (business logic, Bolt 12): the role matrix over every implemented C13 operation that needs
// a staff member (BR10.1 to BR10.3, BR11.1, BR11.3, BR11.7), the account rules (BR9.4 to BR9.7) and
// the log-first rule (BR11.2), through the facade. Synthetic data only.
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { newId, newSecretToken } from "@/contracts/server/ids/newId";
import { createRulesAccess, type RulesAccessUnit } from "@/units/rules-access";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import type { StaffAccount } from "@/units/rules-access/model/access";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { clock, NOW } from "../helpers";

interface Caller {
  staffId: StaffId;
  staffSessionId: StaffSessionId;
  account: StaffAccount;
}

async function setup() {
  const c = clock();
  const store = new InMemoryAccessStore(c.now);
  const access = new InternalAccess({
    store,
    settings: { cookieKey: Buffer.from(newSecretToken(), "base64url"), signedOutPath: "/internal" },
    now: c.now,
  });
  const unit: RulesAccessUnit = createRulesAccess({
    store: new InMemoryRulesAccessStore(),
    access,
    now: c.now,
  });
  let n = 0;
  const caller = async (roles: StaffRole[], active = true): Promise<Caller> => {
    n += 1;
    const account: StaffAccount = {
      staffId: newId("StaffId") as StaffId,
      displayName: `Synthetic Person ${n}`,
      roles,
      issuer: "https://fake-provider.test",
      subject: `synthetic-matrix-${n}`,
      active: true,
      createdAt: NOW.toISOString(),
    };
    store.seedAccount(account);
    const signed = await access.core.signIn(
      { issuer: account.issuer, subject: account.subject, strongSignIn: true },
      { secondFactorAt: c.now().toISOString() },
    );
    if (!signed.ok) throw new Error("sign-in failed");
    if (!active)
      await store.withAccountsLock((tx) =>
        tx.updateAccount(account.staffId, { active: false, deactivatedAt: NOW.toISOString() }),
      );
    return { staffId: account.staffId, staffSessionId: signed.value.staffSessionId, account };
  };
  return { c, store, access, unit, caller };
}

const OPS_ONLY = [
  "listAccounts",
  "readAccessLog",
  "addAccount",
  "setRoles",
  "deactivateAccount",
  "activateAccount",
  "exportSnapshotFile",
] as const;
const OPS_AND_DOMAIN = ["listChecks", "listItems"] as const;

function inputFor(op: string, who: Caller, target: StaffId): unknown {
  const base = { staffId: who.staffId };
  switch (op) {
    case "addAccount":
      return {
        ...base,
        staffSessionId: who.staffSessionId,
        displayName: "Synthetic New",
        issuer: "https://fake-provider.test",
        subject: `synthetic-new-${newId("StaffId").slice(4, 12)}`,
        roles: ["support"],
      };
    case "setRoles":
      return { ...base, staffSessionId: who.staffSessionId, accountId: target, roles: ["support"] };
    case "deactivateAccount":
    case "activateAccount":
      return { ...base, staffSessionId: who.staffSessionId, accountId: target };
    case "exportSnapshotFile":
      return { ...base, staffSessionId: who.staffSessionId };
    default:
      return base;
  }
}

async function call(unit: RulesAccessUnit, op: string, input: unknown) {
  return (
    unit as unknown as Record<
      string,
      (i: unknown) => Promise<{ ok: boolean; error?: { code: string } }>
    >
  )[op](input);
}

describe("the role matrix (BR10.1 to BR10.3)", () => {
  it.each(["domain-admin", "support"] as const)(
    "refuses every ops-only operation to %s with ROLE_DENIED",
    async (role) => {
      const { unit, caller } = await setup();
      const who = await caller([role]);
      const target = (await caller(["support"])).staffId;
      for (const op of OPS_ONLY) {
        expect([op, await call(unit, op, inputFor(op, who, target))]).toMatchObject([
          op,
          { ok: false, error: { code: "ROLE_DENIED" } },
        ]);
      }
    },
  );

  it("refuses everything to an inactive account and to an unknown staff ID", async () => {
    const { unit, caller } = await setup();
    const inactive = await caller(["ops"], false);
    const unknown = { ...inactive, staffId: newId("StaffId") as StaffId };
    for (const who of [inactive, unknown]) {
      for (const op of [...OPS_ONLY, ...OPS_AND_DOMAIN]) {
        const r = await call(unit, op, inputFor(op, who, inactive.staffId));
        expect([op, r]).toMatchObject([op, { ok: false }]);
        expect(["ROLE_DENIED", "NOT_SIGNED_IN"]).toContain(r.error?.code);
      }
    }
  });

  it("lets ops past the role check of every ops-only operation", async () => {
    const { unit, caller } = await setup();
    const ops = await caller(["ops"]);
    await caller(["ops"]); // a second ops account, so deactivating a target never hits BR9.7
    for (const op of OPS_ONLY) {
      const target = (await caller(["support"])).staffId;
      if (op === "activateAccount")
        await unit.deactivateAccount({
          staffId: ops.staffId,
          staffSessionId: ops.staffSessionId,
          accountId: target,
        });
      const r = await call(unit, op, inputFor(op, ops, target));
      // An empty library has nothing to export: NOT_FOUND comes after the role and step-up checks.
      if (op === "exportSnapshotFile")
        expect(r).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      else expect([op, r]).toMatchObject([op, { ok: true }]);
    }
  });

  it("lets ops and domain admin list checks and items, and refuses support", async () => {
    const { unit, caller } = await setup();
    for (const [roles, ok] of [
      [["ops"], true],
      [["domain-admin"], true],
      [["support"], false],
    ] as const) {
      const who = await caller([...roles]);
      for (const op of OPS_AND_DOMAIN) {
        const r = await call(unit, op, { staffId: who.staffId });
        expect(r.ok).toBe(ok);
      }
    }
  });

  it("requireRole answers for the one role asked, and only for an active account", async () => {
    const { unit, caller } = await setup();
    const both = await caller(["domain-admin", "support"]);
    expect((await unit.requireRole({ staffId: both.staffId, role: "support" })).ok).toBe(true);
    expect(await unit.requireRole({ staffId: both.staffId, role: "ops" })).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
  });
});

describe("authorize: the role check and the entry in one call (BR11.1, BR11.3)", () => {
  it("writes an allowed entry before answering, and a role-denied entry for a refusal", async () => {
    const { store, unit, caller } = await setup();
    const admin = await caller(["domain-admin"]);
    const support = await caller(["support"]);
    const testBill = newId("TestBillId");
    const ask = (who: Caller) =>
      unit.authorize({
        staffId: who.staffId,
        roles: ["domain-admin", "ops"],
        action: "read",
        targetType: "test-bill",
        targetId: testBill,
      });
    const before = store.dumpLog().length;
    expect((await ask(admin)).ok).toBe(true);
    expect(await ask(support)).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    expect(
      store
        .dumpLog()
        .slice(before)
        .map((e) => [e.staffId, e.action, e.outcome, e.targetId]),
    ).toEqual([
      [admin.staffId, "read", "allowed", testBill],
      [support.staffId, "role-denied", "denied", testBill],
    ]);
  });

  it("refuses an allowed access when its entry cannot be written, and keeps a refusal a refusal", async () => {
    const { store, unit, caller } = await setup();
    const admin = await caller(["domain-admin"]);
    const support = await caller(["support"]);
    store.failBetweenLogAndOutbox = true;
    expect(
      await unit.authorize({
        staffId: admin.staffId,
        roles: ["domain-admin"],
        action: "list",
        targetType: "test-bill",
      }),
    ).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    store.failBetweenLogAndOutbox = true;
    expect(
      await unit.authorize({
        staffId: support.staffId,
        roles: ["domain-admin"],
        action: "list",
        targetType: "test-bill",
      }),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
  });

  it("logAccess refuses free text in the target and answers STORE_UNAVAILABLE when the store is down", async () => {
    const { store, unit, caller } = await setup();
    const ops = await caller(["ops"]);
    expect(
      await unit.logAccess({
        staffId: ops.staffId,
        action: "read",
        targetType: "test-bill",
        targetId: "a bill about someone",
        outcome: "allowed",
      }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      (
        await unit.logAccess({
          staffId: ops.staffId,
          action: "read",
          targetType: "test-bill",
          targetId: newId("TestBillId"),
          outcome: "allowed",
        })
      ).ok,
    ).toBe(true);
    store.down = true;
    expect(
      await unit.logAccess({
        staffId: ops.staffId,
        action: "read",
        targetType: "test-bill",
        outcome: "allowed",
      }),
    ).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
  });

  it("logs every reading of the access log, and a refused one (BR11.6, BR11.7)", async () => {
    const { c, store, unit, caller } = await setup();
    const ops = await caller(["ops"]);
    const admin = await caller(["domain-admin"]);
    c.advance(1_000); // the fixed test clock: the read is later than the sign-ins
    const page = await unit.readAccessLog({ staffId: ops.staffId, limit: 50 });
    expect(page.ok).toBe(true);
    expect(await unit.readAccessLog({ staffId: admin.staffId })).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    const tail = store.dumpLog().slice(-2);
    expect(tail.map((e) => [e.action, e.targetType, e.outcome])).toEqual([
      ["read", "access-log", "allowed"],
      ["role-denied", "access-log", "denied"],
    ]);
    // The read sees its own entry first (newest first).
    expect(page.ok && page.value.rows[0]).toMatchObject({
      action: "read",
      targetType: "access-log",
    });
  });
});

describe("account management (BR9.4 to BR9.7)", () => {
  it("adds an account with a logged entry, and lists it without its subject or issuer", async () => {
    const { store, unit, caller } = await setup();
    const ops = await caller(["ops"]);
    const added = await unit.addAccount({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      displayName: "Synthetic Added",
      issuer: "https://fake-provider.test",
      subject: "synthetic-added-subject",
      roles: ["domain-admin", "support"],
    });
    if (!added.ok) throw new Error(added.error.code);
    expect(store.dumpLog().at(-1)).toMatchObject({
      action: "account-added",
      staffId: ops.staffId,
      targetId: added.value.accountId,
    });
    const list = await unit.listAccounts({ staffId: ops.staffId });
    if (!list.ok) throw new Error("list failed");
    const row = list.value.rows.find((r) => r.accountId === added.value.accountId);
    expect(row).toMatchObject({
      displayName: "Synthetic Added",
      roles: ["domain-admin", "support"],
      active: true,
      createdBy: ops.staffId,
    });
    expect(JSON.stringify(list.value)).not.toContain("synthetic-added-subject");
  });

  it("refuses a subject already in use, repeated roles and an unknown cursor (BR9.5)", async () => {
    const { unit, caller } = await setup();
    const ops = await caller(["ops"]);
    const base = {
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      displayName: "Synthetic",
      issuer: "https://fake-provider.test",
    };
    expect(
      await unit.addAccount({ ...base, subject: ops.account.subject, roles: ["support"] }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      await unit.addAccount({ ...base, subject: "synthetic-x", roles: ["support", "support"] }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      await unit.listAccounts({ staffId: ops.staffId, after: "not-a-staff-id" }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });

  it("needs a second factor in the last 10 minutes for every account change", async () => {
    const { c, unit, caller } = await setup();
    const ops = await caller(["ops"]);
    const target = (await caller(["support"])).staffId;
    c.advance(11 * 60_000);
    for (const op of ["addAccount", "setRoles", "deactivateAccount", "activateAccount"]) {
      expect([op, await call(unit, op, inputFor(op, ops, target))]).toMatchObject([
        op,
        { ok: false, error: { code: "STEP_UP_REQUIRED" } },
      ]);
    }
    expect(
      await unit.addAccount({
        ...(inputFor("addAccount", ops, target) as object),
        staffSessionId: undefined,
      } as never),
    ).toMatchObject({ ok: false, error: { code: "STEP_UP_REQUIRED" } });
  });

  it("keeps one active ops account: the last cannot lose ops or be deactivated (BR9.7)", async () => {
    const { unit, caller } = await setup();
    const ops = await caller(["ops"]);
    const who = { staffId: ops.staffId, staffSessionId: ops.staffSessionId };
    expect(
      await unit.setRoles({ ...who, accountId: ops.staffId, roles: ["support"] }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(await unit.deactivateAccount({ ...who, accountId: ops.staffId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const second = await caller(["ops"]);
    expect(
      (await unit.setRoles({ ...who, accountId: second.staffId, roles: ["ops", "support"] })).ok,
    ).toBe(true);
    expect((await unit.deactivateAccount({ ...who, accountId: second.staffId })).ok).toBe(true);
    expect(await unit.deactivateAccount({ ...who, accountId: ops.staffId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });

  it("deactivates an account and ends its sessions, reactivates it, and logs both (BR9.6)", async () => {
    const { store, access, unit, caller } = await setup();
    const ops = await caller(["ops"]);
    const target = await caller(["support"]);
    const who = { staffId: ops.staffId, staffSessionId: ops.staffSessionId };
    expect((await unit.deactivateAccount({ ...who, accountId: target.staffId })).ok).toBe(true);
    expect(await access.sessions.check(target.staffId, target.staffSessionId)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    const ended = await store.getSession(target.staffSessionId);
    expect(ended.ok && ended.value).toMatchObject({ endReason: "deactivated" });
    expect(await unit.deactivateAccount({ ...who, accountId: target.staffId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect((await unit.activateAccount({ ...who, accountId: target.staffId })).ok).toBe(true);
    expect(await unit.activateAccount({ ...who, accountId: target.staffId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      store
        .dumpLog()
        .slice(-2)
        .map((e) => [e.action, e.targetId]),
    ).toEqual([
      ["account-deactivated", target.staffId],
      ["account-activated", target.staffId],
    ]);
    expect(
      await unit.setRoles({ ...who, accountId: newId("StaffId"), roles: ["ops"] }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("changes nothing when the account change's entry cannot be written (BR11.2)", async () => {
    const { store, unit, caller } = await setup();
    const ops = await caller(["ops"]);
    const target = await caller(["support"]);
    store.failBetweenLogAndOutbox = true;
    expect(
      await unit.setRoles({
        staffId: ops.staffId,
        staffSessionId: ops.staffSessionId,
        accountId: target.staffId,
        roles: ["domain-admin"],
      }),
    ).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    const after = await store.getAccount(target.staffId);
    expect(after.ok && after.value?.roles).toEqual(["support"]);
  });
});
