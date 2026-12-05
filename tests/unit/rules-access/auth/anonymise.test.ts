// Step 25 (business logic, Bolt 13): anonymising a deactivated staff account (NFR8.3; security-design
// section 10). The NFR8.3 acceptance: a deactivated account is anonymised and shows the placeholder,
// the unchanged staff ID and a log entry, and reactivation is refused. Synthetic data only.
import { changeHarness, proposal, ceilingFix } from "../changes/changeHarness";

describe("anonymising a deactivated account (NFR8.3)", () => {
  it("replaces the name and subject with the placeholder, keeps the staff ID, logs it and refuses reactivation", async () => {
    const h = await changeHarness();
    const ops = await h.caller(["ops"]);
    const leaver = await h.caller(["domain-admin"]);
    const proposed = await h.unit.proposeChange(proposal(leaver, [ceilingFix(1, 170)]) as never);
    if (!proposed.ok) throw new Error(proposed.error.code);
    const who = { staffId: ops.staffId, staffSessionId: ops.staffSessionId };
    expect((await h.unit.deactivateAccount({ ...who, accountId: leaver.staffId })).ok).toBe(true);

    expect(await h.unit.anonymiseAccount({ ...who, accountId: leaver.staffId })).toEqual({
      ok: true,
      value: undefined,
    });
    const stored = await h.access.getAccount(leaver.staffId);
    expect(stored.ok && stored.value).toMatchObject({
      staffId: leaver.staffId,
      displayName: `former-${leaver.staffId}`,
      subject: `former-${leaver.staffId}`,
      active: false,
      anonymisedBy: ops.staffId,
    });
    const listed = await h.unit.listAccounts({ staffId: ops.staffId });
    const row = listed.ok
      ? listed.value.rows.find((r) => r.accountId === leaver.staffId)
      : undefined;
    expect(row).toMatchObject({ displayName: `former-${leaver.staffId}`, active: false });
    expect(JSON.stringify(listed)).not.toContain(leaver.account.displayName);
    expect(h.access.dumpLog().at(-1)).toMatchObject({
      staffId: ops.staffId,
      action: "account-deactivated",
      targetType: "staff-account",
      targetId: leaver.staffId,
      marker: "anonymised",
      channel: "web",
    });
    // The change record still names who proposed it (BR9.6).
    const change = await h.library.getChange(proposed.value.changeId);
    expect(change.ok && change.value?.proposedBy).toBe(leaver.staffId);

    expect(await h.unit.activateAccount({ ...who, accountId: leaver.staffId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    // The old identity no longer signs in.
    const again = await h.internal.core.signIn({
      issuer: leaver.account.issuer,
      subject: leaver.account.subject,
      strongSignIn: true,
    });
    expect(again).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
  });

  it("refuses an active account, a second anonymising and an unknown account", async () => {
    const h = await changeHarness({ load: false });
    const ops = await h.caller(["ops"]);
    const other = await h.caller(["support"]);
    const who = { staffId: ops.staffId, staffSessionId: ops.staffSessionId };
    expect(await h.unit.anonymiseAccount({ ...who, accountId: other.staffId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    await h.deactivate(other.staffId);
    expect((await h.unit.anonymiseAccount({ ...who, accountId: other.staffId })).ok).toBe(true);
    expect(await h.unit.anonymiseAccount({ ...who, accountId: other.staffId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      await h.unit.anonymiseAccount({ ...who, accountId: "stf_SyntheticUnknown000001" as never }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("is ops only and needs a fresh second factor", async () => {
    const h = await changeHarness({ load: false });
    const support = await h.caller(["support"]);
    const admin = await h.caller(["domain-admin"]);
    const ops = await h.caller(["ops"]);
    const target = await h.caller(["support"]);
    await h.deactivate(target.staffId);
    for (const who of [support, admin]) {
      expect(
        await h.unit.anonymiseAccount({
          staffId: who.staffId,
          staffSessionId: who.staffSessionId,
          accountId: target.staffId,
        }),
      ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    }
    expect(
      await h.unit.anonymiseAccount({ staffId: ops.staffId, accountId: target.staffId }),
    ).toMatchObject({ ok: false, error: { code: "STEP_UP_REQUIRED" } });
    await h.stale(ops);
    expect(
      await h.unit.anonymiseAccount({
        staffId: ops.staffId,
        staffSessionId: ops.staffSessionId,
        accountId: target.staffId,
      }),
    ).toMatchObject({ ok: false, error: { code: "STEP_UP_REQUIRED" } });
    const stored = await h.access.getAccount(target.staffId);
    expect(stored.ok && stored.value?.anonymisedAt).toBeUndefined();
  });

  it("ends any session the account still has", async () => {
    const h = await changeHarness({ load: false });
    const ops = await h.caller(["ops"]);
    const target = await h.caller(["support"]);
    await h.deactivate(target.staffId);
    const before = await h.access.getSession(target.staffSessionId);
    expect(before.ok && before.value?.endedAt).toBeUndefined();
    expect(
      (
        await h.unit.anonymiseAccount({
          staffId: ops.staffId,
          staffSessionId: ops.staffSessionId,
          accountId: target.staffId,
        })
      ).ok,
    ).toBe(true);
    const after = await h.access.getSession(target.staffSessionId);
    expect(after.ok && after.value).toMatchObject({ endReason: "deactivated" });
  });

  it("writes nothing when its log entry cannot be written (BR11.2)", async () => {
    const h = await changeHarness({ load: false });
    const ops = await h.caller(["ops"]);
    const target = await h.caller(["support"]);
    await h.deactivate(target.staffId);
    h.access.failBetweenLogAndOutbox = true;
    const refused = await h.unit.anonymiseAccount({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      accountId: target.staffId,
    });
    expect(refused.ok).toBe(false);
    const stored = await h.access.getAccount(target.staffId);
    expect(stored.ok && stored.value?.displayName).not.toContain("former-");
  });
});
