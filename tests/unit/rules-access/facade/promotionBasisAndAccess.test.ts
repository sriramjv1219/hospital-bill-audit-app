// Step 42 (test-set-quality Bolt 26): the C13 additions test-set-quality uses. promotionBasis reads
// the library facts of a promotion from the store (CN-44; BR8.11, RF1 A); checkAccess makes the
// checks of authorize and writes no entry, and authorize takes an optional step-up window (CN-TQ5,
// CN-43). Synthetic data only: promotion record IDs are made up here, as test-set-quality would.
import type { CheckId, PromotionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import {
  ceilingFix,
  changeHarness,
  proposal,
  type Caller,
  type ChangeHarness,
} from "../changes/changeHarness";

const SHADOW_CHECK = "chk_dup-03" as CheckId; // shadow in the fixture states
const OTHER_SHADOW = "chk_dup-04" as CheckId;
const LIVE_CHECK = "chk_cal-01" as CheckId;

async function label(h: ChangeHarness): Promise<string> {
  const basis = await h.unit.promotionBasis({
    checkId: SHADOW_CHECK,
    sinceVersion: "1.2026-12-01",
  });
  if (!basis.ok) throw new Error(`basis refused: ${basis.error.code}`);
  return basis.value.versionInForce;
}

const numberOf = (l: string) => Number(l.split(".")[0]);

async function promote(h: ChangeHarness, ops: Caller, checkId: CheckId): Promise<PromotionId> {
  const record = newId("PromotionId") as PromotionId;
  const done = await h.unit.setCheckLive({
    staffId: ops.staffId,
    staffSessionId: ops.staffSessionId,
    checkId,
    promotionRecordId: record,
    expectedVersionInForce: await label(h),
  });
  if (!done.ok) throw new Error(`promotion refused: ${done.error.code}`);
  return record;
}

describe("promotionBasis (C13 additive; CN-44; BR8.11, RF1 A)", () => {
  let h: ChangeHarness;
  let ops: Caller;
  beforeEach(async () => {
    h = await changeHarness({ fixtureStates: true });
    ops = await h.caller(["ops"]);
  });

  it("answers the version in force, the last non-promotion version and the check's state, from the store", async () => {
    const latest = await h.library.latestVersion();
    const number = latest.ok ? latest.value!.number : 0;
    const basis = await h.unit.promotionBasis({
      checkId: SHADOW_CHECK,
      sinceVersion: `${number}.2026-12-09`,
    });
    expect(basis.ok).toBe(true);
    if (!basis.ok) return;
    expect(numberOf(basis.value.versionInForce)).toBe(number);
    expect(basis.value.versionInForce).toMatch(/^\d+\.\d{4}-\d{2}-\d{2}$/);
    expect(numberOf(basis.value.lastNonPromotionVersion)).toBe(number);
    expect(basis.value).toMatchObject({ changedSinceRun: false, checkState: "shadow" });
    expect(basis.value.promotionRecordId).toBeUndefined();
  });

  it("keeps changedSinceRun false when only promotions were published after the run (RF1 A)", async () => {
    const run = await label(h);
    const first = await promote(h, ops, SHADOW_CHECK);
    await promote(h, ops, OTHER_SHADOW);
    const basis = await h.unit.promotionBasis({ checkId: SHADOW_CHECK, sinceVersion: run });
    expect(basis.ok).toBe(true);
    if (!basis.ok) return;
    expect(numberOf(basis.value.versionInForce)).toBe(numberOf(run) + 2);
    expect(basis.value.lastNonPromotionVersion).toBe(run);
    expect(basis.value).toMatchObject({
      changedSinceRun: false,
      checkState: "live",
      promotionRecordId: first,
    });
  });

  it("answers changedSinceRun true after an edit is approved, and lastNonPromotionVersion names it", async () => {
    const run = await label(h);
    await promote(h, ops, SHADOW_CHECK);
    const admin = await h.caller(["domain-admin"]);
    const proposed = await h.unit.proposeChange(proposal(admin, [ceilingFix(1, 170)]) as never);
    if (!proposed.ok) throw new Error("proposal refused");
    const approved = await h.unit.approveChange({
      staffId: h.builder.staffId,
      staffSessionId: h.builder.staffSessionId,
      changeId: proposed.value.changeId,
    });
    expect(approved.ok).toBe(true);
    const basis = await h.unit.promotionBasis({ checkId: OTHER_SHADOW, sinceVersion: run });
    expect(basis.ok).toBe(true);
    if (!basis.ok || !approved.ok) return;
    expect(basis.value.changedSinceRun).toBe(true);
    expect(numberOf(basis.value.lastNonPromotionVersion)).toBe(numberOf(run) + 2);
    expect(basis.value.versionInForce).toBe(basis.value.lastNonPromotionVersion);
    // A run of the edit's own version (or later) is not changed since.
    const later = await h.unit.promotionBasis({
      checkId: OTHER_SHADOW,
      sinceVersion: basis.value.lastNonPromotionVersion,
    });
    expect(later.ok && later.value.changedSinceRun).toBe(false);
  });

  it("answers a check already live with its state and no record when it was loaded live", async () => {
    const basis = await h.unit.promotionBasis({
      checkId: LIVE_CHECK,
      sinceVersion: await label(h),
    });
    expect(basis.ok && basis.value.checkState).toBe("live");
  });

  it("answers NOT_FOUND for a label that is not a library label, a version never published, or an unstored check", async () => {
    const inForce = await label(h);
    for (const input of [
      { checkId: SHADOW_CHECK, sinceVersion: "v-latest" },
      { checkId: SHADOW_CHECK, sinceVersion: `${numberOf(inForce) + 1}.2026-12-09` },
      { checkId: "chk_not-declared" as CheckId, sinceVersion: inForce },
    ])
      expect(await h.unit.promotionBasis(input)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
    expect(
      await h.unit.promotionBasis({ checkId: SHADOW_CHECK, sinceVersion: inForce, x: 1 } as never),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });

  it("answers STORE_UNAVAILABLE when the store is down", async () => {
    const inForce = await label(h);
    h.library.down = true;
    expect(
      await h.unit.promotionBasis({ checkId: SHADOW_CHECK, sinceVersion: inForce }),
    ).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
  });
});

describe("checkAccess and authorize with step-up (CN-TQ5, CN-43)", () => {
  let h: ChangeHarness;
  beforeEach(async () => {
    h = await changeHarness();
  });

  const request = (who: Caller) => ({
    staffId: who.staffId,
    staffSessionId: who.staffSessionId,
    roles: ["ops" as const],
    action: "download" as const,
    targetType: "export" as const,
    targetId: "exp_SyntheticExport0000001",
  });

  it("allows within 10 minutes of the second factor and denies after, writing no entry", async () => {
    const ops = await h.caller(["ops"]);
    const before = h.access.dumpLog().length;
    expect(await h.unit.checkAccess({ ...request(ops), stepUpWithinSeconds: 600 })).toEqual({
      ok: true,
      value: undefined,
    });
    h.c.advance(9 * 60_000);
    expect((await h.unit.checkAccess({ ...request(ops), stepUpWithinSeconds: 600 })).ok).toBe(true);
    // A shorter window the caller asks for is honoured.
    expect(await h.unit.checkAccess({ ...request(ops), stepUpWithinSeconds: 60 })).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
    h.c.advance(2 * 60_000);
    expect(await h.unit.checkAccess({ ...request(ops), stepUpWithinSeconds: 600 })).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
    // Without a step-up window only the role and an open session of the caller's own are needed.
    expect((await h.unit.checkAccess(request(ops))).ok).toBe(true);
    expect(h.access.dumpLog()).toHaveLength(before);
  });

  it("denies a missing role, another person's session and a window over 10 minutes", async () => {
    const ops = await h.caller(["ops"]);
    const support = await h.caller(["support"]);
    expect(await h.unit.checkAccess(request(support))).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    expect(
      await h.unit.checkAccess({ ...request(ops), staffSessionId: support.staffSessionId }),
    ).toMatchObject({ ok: false, error: { code: "NOT_SIGNED_IN" } });
    expect(await h.unit.checkAccess({ ...request(ops), stepUpWithinSeconds: 601 })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });

  it("authorize with stepUp logs the access when the second factor is fresh, and refuses with no entry when not", async () => {
    const ops = await h.caller(["ops"]);
    const base = { ...request(ops), stepUp: { withinSeconds: 600 } };
    const before = h.access.dumpLog().length;
    expect((await h.unit.authorize(base)).ok).toBe(true);
    expect(h.access.dumpLog()).toHaveLength(before + 1);
    expect(h.access.dumpLog().at(-1)).toMatchObject({
      action: "download",
      targetType: "export",
      outcome: "allowed",
    });
    await h.stale(ops);
    expect(await h.unit.authorize(base)).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
    const { staffSessionId: _omit, ...noSession } = base;
    void _omit;
    expect(await h.unit.authorize(noSession)).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
    expect(h.access.dumpLog()).toHaveLength(before + 1);
  });

  it("authorize with stepUp still logs a role refusal first, as role-denied", async () => {
    const support = await h.caller(["support"]);
    const before = h.access.dumpLog().length;
    expect(
      await h.unit.authorize({ ...request(support), stepUp: { withinSeconds: 600 } }),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    expect(h.access.dumpLog().slice(before)).toEqual([
      expect.objectContaining({ action: "role-denied", outcome: "denied" }),
    ]);
  });

  it("authorize without stepUp is unchanged: no second factor is asked", async () => {
    const ops = await h.caller(["ops"]);
    await h.stale(ops);
    const { staffSessionId: _omit, ...input } = request(ops);
    void _omit;
    expect((await h.unit.authorize(input)).ok).toBe(true);
  });
});
