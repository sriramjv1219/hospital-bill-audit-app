// Step 18 (business logic, Bolt 12): the builder's first-account command and its recovery mode
// (BR9.3, BR9.9), and the skeleton's synthetic accounts. Synthetic data only.
import type { StaffId } from "@/contracts/types/ids";
import { newSecretToken } from "@/contracts/server/ids/newId";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import {
  createFirstAccount,
  replaceSubject,
  runFirstAccount,
  runRecovery,
} from "@/units/rules-access/setup/accounts";
import { readSkeletonAccounts } from "@/units/rules-access/setup/skeletonAccounts";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { NOW } from "../helpers";

const ISSUER = "https://fake-provider.test";
const FIRST = {
  displayName: "Synthetic First Ops",
  issuer: ISSUER,
  subject: "synthetic-first-subject",
};

describe("the first ops account (BR9.3)", () => {
  it("creates one ops account with no creator and an account-added entry with no staff ID, via command", async () => {
    const store = new InMemoryAccessStore();
    const made = await createFirstAccount(store, FIRST, () => NOW);
    if (!made.ok) throw new Error(made.error.code);
    const account = await store.getAccount(made.value.staffId);
    expect(account.ok && account.value).toMatchObject({ roles: ["ops"], active: true });
    expect(account.ok && account.value && "createdBy" in account.value).toBe(false);
    expect(store.dumpLog()).toEqual([
      expect.objectContaining({
        action: "account-added",
        targetId: made.value.staffId,
        channel: "command",
      }),
    ]);
    expect(store.dumpLog()[0].staffId).toBeUndefined();
  });

  it("refuses once any account exists, and two runs at once make one account", async () => {
    const store = new InMemoryAccessStore();
    const [a, b] = await Promise.all([
      createFirstAccount(store, FIRST),
      createFirstAccount(store, { ...FIRST, subject: "synthetic-second-subject" }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await createFirstAccount(store, { ...FIRST, subject: "synthetic-third" })).toMatchObject(
      { ok: false, error: { code: "VALIDATION_FAILED" } },
    );
    const list = await store.listAccounts({ limit: 10 });
    expect(list.ok && list.value.rows).toHaveLength(1);
  });

  it("refuses a bad name or subject and prints the staff ID, never the subject", async () => {
    const store = new InMemoryAccessStore();
    expect(await createFirstAccount(store, { ...FIRST, displayName: "" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const report = await runFirstAccount(store, FIRST, "synthetic-operator");
    expect(report.exitCode).toBe(0);
    expect(report.lines.join("\n")).toMatch(/stf_[A-Za-z0-9_-]{22}/);
    expect(report.lines.join("\n")).not.toContain(FIRST.subject);
    const again = await runFirstAccount(store, FIRST, "synthetic-operator");
    expect(again.exitCode).toBe(1);
  });
});

describe("recovery mode (BR9.9)", () => {
  async function withOps() {
    const store = new InMemoryAccessStore();
    const access = new InternalAccess({
      store,
      settings: {
        cookieKey: Buffer.from(newSecretToken(), "base64url"),
        signedOutPath: "/internal",
      },
    });
    const made = await createFirstAccount(store, FIRST);
    if (!made.ok) throw new Error("setup failed");
    return { store, access, staffId: made.value.staffId as StaffId };
  }

  it("replaces the subject: the old identity is refused, the new accepted, sessions ended, logged without a staff ID", async () => {
    const { store, access, staffId } = await withOps();
    const old = await access.core.signIn({
      issuer: ISSUER,
      subject: FIRST.subject,
      strongSignIn: true,
    });
    if (!old.ok) throw new Error("sign-in failed");
    expect((await replaceSubject(store, { staffId, subject: "synthetic-new-subject" })).ok).toBe(
      true,
    );
    expect(await access.session(old.value.cookie)).toMatchObject({
      ok: false,
      error: { code: "NOT_SIGNED_IN" },
    });
    expect(
      await access.core.signIn({ issuer: ISSUER, subject: FIRST.subject, strongSignIn: true }),
    ).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
    expect(
      (
        await access.core.signIn({
          issuer: ISSUER,
          subject: "synthetic-new-subject",
          strongSignIn: true,
        })
      ).ok,
    ).toBe(true);
    const entry = store.dumpLog().find((e) => e.action === "subject-replaced");
    expect(entry).toMatchObject({ targetId: staffId, channel: "command" });
    expect(entry?.staffId).toBeUndefined();
  });

  it("refuses an account that is not an active ops account, an unknown ID and a malformed one", async () => {
    const { store, staffId } = await withOps();
    const support = {
      staffId: "stf_SyntheticSupportOnly01" as StaffId,
      displayName: "Synthetic Support",
      roles: ["support" as const],
      issuer: ISSUER,
      subject: "synthetic-support",
      active: true,
      createdAt: NOW.toISOString(),
    };
    store.seedAccount(support);
    expect(await replaceSubject(store, { staffId: support.staffId, subject: "x" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      await replaceSubject(store, { staffId: "stf_SyntheticUnknownOne001", subject: "x" }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await replaceSubject(store, { staffId: "not-an-id", subject: "x" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(await replaceSubject(store, { staffId, subject: "synthetic-support" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const report = await runRecovery(
      store,
      { staffId, subject: "synthetic-other" },
      "synthetic-operator",
    );
    expect(report.exitCode).toBe(0);
    expect(report.lines.join("\n")).not.toContain("synthetic-other");
  });
});

describe("the skeleton's synthetic accounts", () => {
  const raw = JSON.stringify([
    { displayName: "Synthetic Ops", subject: "synthetic-e2e-ops", roles: ["ops"] },
    {
      displayName: "Synthetic Support",
      subject: "synthetic-e2e-support",
      roles: ["support"],
      active: false,
    },
  ]);

  it("reads them in the skeleton and test profiles only, and only with a provider", () => {
    const read = readSkeletonAccounts(raw, "skeleton", ISSUER, NOW);
    expect(read.ok && read.value.map((a) => [a.subject, a.active, a.issuer])).toEqual([
      ["synthetic-e2e-ops", true, ISSUER],
      ["synthetic-e2e-support", false, ISSUER],
    ]);
    expect(readSkeletonAccounts(raw, "launch", ISSUER).ok).toBe(false);
    expect(readSkeletonAccounts(raw, "reader-test", ISSUER).ok).toBe(false);
    expect(readSkeletonAccounts(raw, "test", undefined).ok).toBe(false);
    expect(readSkeletonAccounts(undefined, "launch", undefined)).toEqual({ ok: true, value: [] });
  });

  it("refuses a list that is not JSON or not of accounts", () => {
    expect(readSkeletonAccounts("{", "test", ISSUER).ok).toBe(false);
    expect(
      readSkeletonAccounts(
        JSON.stringify([{ subject: "x", roles: ["admin"], displayName: "x" }]),
        "test",
        ISSUER,
      ).ok,
    ).toBe(false);
  });
});
