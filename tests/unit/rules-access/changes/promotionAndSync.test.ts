// Step 25 (business logic, Bolt 13): promotion (BR4.7; NFR4.1, NFR7.5) and the declaration sync as
// its own approval and version (BR4.2, BR4.3; R-21), through the facade and the builder's command.
// Synthetic data only: promotion record IDs are made up here, as test-set-quality would.
import type { CheckId, PromotionId, StaffId, StaffSessionId } from "@/contracts/types/ids";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { newId } from "@/contracts/server/ids/newId";
import { runDeclarationSync } from "@/units/rules-access/setup/commands";
import { BUILDER, applyEdits, provenance } from "../helpers";
import { ceilingFix, changeHarness, proposal, type ChangeHarness } from "./changeHarness";

const SHADOW_CHECK = "chk_dup-03" as CheckId; // shadow in the fixture states
const LIVE_CHECK = "chk_cal-01" as CheckId;

/** The label of the version in force, as test-set-quality would read it from promotionBasis (CN-45). */
async function inForce(h: ChangeHarness): Promise<string> {
  const latest = await h.library.latestVersion();
  if (!latest.ok || !latest.value) throw new Error("no library version");
  return `${latest.value.number}.${latest.value.publishedAt.slice(0, 10)}`;
}

async function checkRow(h: ChangeHarness, checkId: string) {
  const rows = await h.library.withLibraryLock((tx) =>
    tx.latestRevisions([{ itemType: "check", itemKey: checkId }]),
  );
  return rows.ok ? rows.value.get(`check|${checkId}`) : undefined;
}

describe("setCheckLive: the one road to live (BR4.7)", () => {
  let h: ChangeHarness;
  beforeEach(async () => {
    h = await changeHarness({ fixtureStates: true });
  });

  it("promotes a shadow check with a promotion record, an ops session and a fresh second factor", async () => {
    const ops = await h.caller(["ops"]);
    const record = newId("PromotionId") as PromotionId;
    const promoted = await h.unit.setCheckLive({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      checkId: SHADOW_CHECK,
      promotionRecordId: record,
      expectedVersionInForce: await inForce(h),
    });
    // Q15: the contract answers the version the promotion published.
    expect(promoted).toEqual({ ok: true, value: { ruleLibraryVersion: expect.any(String) } });
    const row = await checkRow(h, SHADOW_CHECK);
    expect(row?.value).toMatchObject({ state: "live", promotionRecordId: record });
    expect(row?.source).toBe(`promotion ${record}`);
    const [promotion] = h.library.dumpPromotions();
    expect(promotion).toMatchObject({
      promotionId: record,
      checkId: SHADOW_CHECK,
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      libraryVersion: row?.libraryVersion,
    });
    expect(promotion.steppedUpAt <= promotion.promotedAt).toBe(true);
    const changes = await h.unit.listChanges({ staffId: ops.staffId, limit: 1 });
    expect(changes.ok && changes.value.rows[0]).toMatchObject({
      kind: "promotion",
      selfApproved: true,
      why: `promoted after a recorded pass (${record})`,
    });
  });

  it("refuses with PROMOTION_REQUIRED without a record, with a wrong prefix, or a malformed one", async () => {
    const ops = await h.caller(["ops"]);
    const base = {
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      checkId: SHADOW_CHECK,
    };
    for (const promotionRecordId of [undefined, "chg_SyntheticChange0000001", "prm_short", 7]) {
      expect(await h.unit.setCheckLive({ ...base, promotionRecordId } as never)).toMatchObject({
        ok: false,
        error: { code: "PROMOTION_REQUIRED" },
      });
    }
    expect((await checkRow(h, SHADOW_CHECK))?.value.state).toBe("shadow");
  });

  it("refuses a support or domain-admin caller, and an ops caller whose step-up has expired", async () => {
    const support = await h.caller(["support"]);
    const admin = await h.caller(["domain-admin"]);
    const ops = await h.caller(["ops"]);
    const input = async (who: { staffId: StaffId; staffSessionId: StaffSessionId }) => ({
      staffId: who.staffId,
      staffSessionId: who.staffSessionId,
      checkId: SHADOW_CHECK,
      promotionRecordId: newId("PromotionId") as PromotionId,
      expectedVersionInForce: await inForce(h),
    });
    expect(await h.unit.setCheckLive(await input(support))).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    expect(await h.unit.setCheckLive(await input(admin))).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    await h.stale(ops);
    expect(await h.unit.setCheckLive(await input(ops))).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
    expect(
      await h.unit.setCheckLive({
        staffId: ops.staffId,
        checkId: SHADOW_CHECK,
        promotionRecordId: newId("PromotionId") as PromotionId,
        expectedVersionInForce: await inForce(h),
      }),
    ).toMatchObject({ ok: false, error: { code: "STEP_UP_REQUIRED" } });
  });

  it("refuses a check already live, a record used before, and a check that is not declared", async () => {
    const ops = await h.caller(["ops"]);
    const who = { staffId: ops.staffId, staffSessionId: ops.staffSessionId };
    expect(
      await h.unit.setCheckLive({
        ...who,
        checkId: LIVE_CHECK,
        promotionRecordId: newId("PromotionId") as PromotionId,
        expectedVersionInForce: await inForce(h),
      }),
    ).toMatchObject({ ok: false, error: { code: "PROMOTION_REQUIRED" } });
    const record = newId("PromotionId") as PromotionId;
    expect(
      (
        await h.unit.setCheckLive({
          ...who,
          checkId: SHADOW_CHECK,
          promotionRecordId: record,
          expectedVersionInForce: await inForce(h),
        })
      ).ok,
    ).toBe(true);
    expect(
      await h.unit.setCheckLive({
        ...who,
        checkId: "chk_dup-04" as CheckId,
        promotionRecordId: record,
        expectedVersionInForce: await inForce(h),
      }),
    ).toMatchObject({ ok: false, error: { code: "PROMOTION_REQUIRED" } });
    expect(
      await h.unit.setCheckLive({
        ...who,
        checkId: "chk_not-declared" as CheckId,
        promotionRecordId: newId("PromotionId") as PromotionId,
        expectedVersionInForce: await inForce(h),
      }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("refuses a retired check", async () => {
    const ops = await h.caller(["ops"]);
    // Retire one declared check directly, as a removed declaration would (BR4.3).
    const row = await checkRow(h, SHADOW_CHECK);
    await applyEdits(
      h.library,
      [
        {
          targetType: "check",
          targetKey: SHADOW_CHECK,
          operation: "end",
          beforeRevision: row?.revision,
          endOn: "2026-12-02",
        },
      ],
      { kind: "declaration-sync", rules: { allowLive: false, declarationSync: true } },
    );
    expect(
      await h.unit.setCheckLive({
        staffId: ops.staffId,
        staffSessionId: ops.staffSessionId,
        checkId: SHADOW_CHECK,
        promotionRecordId: newId("PromotionId") as PromotionId,
        expectedVersionInForce: await inForce(h),
      }),
    ).toMatchObject({ ok: false, error: { code: "PROMOTION_REQUIRED" } });
  });
});

describe("setCheckLive compares the version in force inside the library lock (CN-TQ6, CN-45)", () => {
  let h: ChangeHarness;
  beforeEach(async () => {
    h = await changeHarness({ fixtureStates: true });
  });

  it("refuses LIBRARY_CHANGED when an approval waiting on the lock publishes first, and uses no record", async () => {
    const ops = await h.caller(["ops"]);
    const admin = await h.caller(["domain-admin"]);
    const proposed = await h.unit.proposeChange(proposal(admin, [ceilingFix(1, 170)]) as never);
    if (!proposed.ok) throw new Error("proposal refused");
    const read = await inForce(h); // what promotionBasis answered before the approval
    const record = newId("PromotionId") as PromotionId;

    // Hold the library lock, queue the approval, then the promotion with the old version.
    let release: () => void = () => undefined;
    const held = h.library.withLibraryLock(
      () =>
        new Promise<{ ok: true; value: undefined }>((resolve) => {
          release = () => resolve({ ok: true, value: undefined });
        }),
    );
    const approval = h.unit.approveChange({
      staffId: h.builder.staffId,
      staffSessionId: h.builder.staffSessionId,
      changeId: proposed.value.changeId,
    });
    const promotion = h.unit.setCheckLive({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      checkId: SHADOW_CHECK,
      promotionRecordId: record,
      expectedVersionInForce: read,
    });
    await new Promise((r) => setTimeout(r, 20));
    release();
    await held;
    expect((await approval).ok).toBe(true);
    expect(await promotion).toMatchObject({ ok: false, error: { code: "LIBRARY_CHANGED" } });
    expect(h.library.dumpPromotions()).toEqual([]);
    expect((await checkRow(h, SHADOW_CHECK))?.value.state).toBe("shadow");

    // The same record ID was not used, so it succeeds against the version now in force.
    const now = await inForce(h);
    expect(now).not.toBe(read);
    const again = await h.unit.setCheckLive({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      checkId: SHADOW_CHECK,
      promotionRecordId: record,
      expectedVersionInForce: now,
    });
    expect(again.ok).toBe(true);
    // A used record ID is still refused, even with the right version.
    expect(
      await h.unit.setCheckLive({
        staffId: ops.staffId,
        staffSessionId: ops.staffSessionId,
        checkId: "chk_dup-04" as CheckId,
        promotionRecordId: record,
        expectedVersionInForce: await inForce(h),
      }),
    ).toMatchObject({ ok: false, error: { code: "PROMOTION_REQUIRED" } });
  });

  it("refuses an expected version that is not a library label, writing nothing", async () => {
    const ops = await h.caller(["ops"]);
    expect(
      await h.unit.setCheckLive({
        staffId: ops.staffId,
        staffSessionId: ops.staffSessionId,
        checkId: SHADOW_CHECK,
        promotionRecordId: newId("PromotionId") as PromotionId,
        expectedVersionInForce: "v-latest",
      }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(h.library.dumpPromotions()).toEqual([]);
  });
});

describe("the declaration sync (BR4.2, BR4.3; R-21)", () => {
  it("adds shadow rows only for declared checks with none, as its own version, and a second run changes nothing", async () => {
    const h = await changeHarness({ load: false });
    // A library whose launch load stored only two checks.
    await applyEdits(
      h.library,
      CHECK_DECLARATIONS.slice(0, 2).map((d) => ({
        targetType: "check" as const,
        targetKey: d.checkId,
        operation: "add" as const,
        after: { state: "shadow", thresholds: {}, ...provenance() },
      })),
      { kind: "declaration-sync", rules: { allowLive: false, declarationSync: true } },
    );
    const ops = await h.caller(["ops"]);
    const first = await h.unit.syncDeclarations({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
    });
    expect(first).toMatchObject({
      ok: true,
      value: {
        added: CHECK_DECLARATIONS.length - 2,
        retired: 0,
        revived: 0,
        ruleLibraryVersion: "2.2026-12-02",
      },
    });
    for (const d of CHECK_DECLARATIONS) {
      const row = await checkRow(h, d.checkId);
      expect(row?.value.state).toBe("shadow");
    }
    const second = await h.unit.syncDeclarations({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
    });
    expect(second).toEqual({ ok: true, value: { added: 0, retired: 0, revived: 0 } });
    expect((await h.library.latestVersion()).ok && (await h.library.latestVersion())).toMatchObject(
      {
        value: { number: 2 },
      },
    );
    const changes = await h.unit.listChanges({ staffId: ops.staffId, limit: 1 });
    expect(changes.ok && changes.value.rows[0]).toMatchObject({
      kind: "declaration-sync",
      why: "declaration sync",
      source: `declaration sync by ${ops.staffId}`,
      selfApproved: true,
    });
  });

  it("retires a stored check that is no longer declared and brings a retired one back as shadow", async () => {
    const h = await changeHarness({ fixtureStates: true });
    const ops = await h.caller(["ops"]);
    const row = await checkRow(h, LIVE_CHECK);
    await applyEdits(
      h.library,
      [
        {
          targetType: "check",
          targetKey: LIVE_CHECK,
          operation: "end",
          beforeRevision: row?.revision,
          endOn: "2026-12-02",
        },
      ],
      { kind: "declaration-sync", rules: { allowLive: false, declarationSync: true } },
    );
    // A check an earlier release declared and this one no longer does (written as the store holds it).
    await h.library.withLibraryLock(async (tx) => {
      const latest = await tx.latestVersion();
      const number = (latest.ok ? (latest.value?.number ?? 0) : 0) + 1;
      await tx.insertVersion({
        number,
        publishedAt: h.c.now().toISOString(),
        changeId: newId("ChangeId") as never,
        chainHash: "b".repeat(64),
      });
      return tx.insertRevisions(number, [
        {
          itemType: "check",
          itemKey: "chk_old-check",
          revision: 1,
          value: { name: "Old", family: "CAL", state: "shadow", thresholds: {} },
          ended: false,
          source: "SYNTHETIC - NOT REAL DATA",
          effectiveFrom: "2026-01-01",
          owner: BUILDER,
          reviewDate: "2027-01-01",
        },
      ]);
    });
    const synced = await h.unit.syncDeclarations({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
    });
    expect(synced).toMatchObject({ ok: true, value: { added: 0, retired: 1, revived: 1 } });
    expect(await checkRow(h, "chk_old-check")).toMatchObject({
      ended: true,
      effectiveFrom: "2026-12-02",
    });
    const back = await checkRow(h, LIVE_CHECK);
    expect(back).toMatchObject({ ended: false, value: { state: "shadow" } });
    expect(back?.value.promotionRecordId).toBeUndefined();
  });

  it("is ops only with a fresh second factor, never starts an empty library, and runs as the builder's command", async () => {
    const empty = await changeHarness({ load: false });
    const ops = await empty.caller(["ops"]);
    const admin = await empty.caller(["domain-admin"]);
    expect(
      await empty.unit.syncDeclarations({
        staffId: ops.staffId,
        staffSessionId: ops.staffSessionId,
      }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      await empty.unit.syncDeclarations({
        staffId: admin.staffId,
        staffSessionId: admin.staffSessionId,
      }),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    expect(await empty.unit.syncDeclarations({ staffId: ops.staffId })).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });

    const loaded = await changeHarness();
    const report = await runDeclarationSync(loaded.unit, { staffId: BUILDER });
    expect(report).toEqual({
      exitCode: 0,
      lines: [
        "declaration-sync: the stored checks already match the declarations; nothing published",
      ],
    });
    expect(loaded.access.dumpLog().at(-1)).toMatchObject({ action: "write", channel: "command" });
    const refused = await runDeclarationSync(loaded.unit, { staffId: newId("StaffId") as never });
    expect(refused.exitCode).toBe(1);
  });
});
