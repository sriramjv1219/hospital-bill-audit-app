// Step 25 (business logic, Bolt 13): proposing, approving, withdrawing, switch now, the web limit and
// the large-approval command, the change and overdue lists, and the Bolt 13 demo (W2 to W5; BR1.2,
// BR2.1 to BR2.7, BR3.1 to BR3.6, BR4.1, BR4.5, BR4.6, BR4.8, BR10.3; NFR3.4). Synthetic data only.
import type { ChangeId, CheckId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { MAX_WEB_EDITS } from "@/units/rules-access/model/library";
import { runLargeApproval, runPause } from "@/units/rules-access/setup/commands";
import { provenance, refAdd } from "../helpers";
import { ceilingFix, changeHarness, proposal, type ChangeHarness } from "./changeHarness";

const CHECK = "chk_cal-01" as CheckId;

async function proposeOk(h: ChangeHarness, input: unknown): Promise<ChangeId> {
  const proposed = await h.unit.proposeChange(input as never);
  if (!proposed.ok) throw new Error(`proposal refused: ${proposed.error.code}`);
  return proposed.value.changeId;
}

describe("proposing a change (W2; BR2.1 to BR2.4, BR10.3)", () => {
  let h: ChangeHarness;
  beforeEach(async () => {
    h = await changeHarness();
  });

  it("stores a domain admin's change set as proposed and changes nothing a snapshot reads (BR2.1)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const before = await h.unit.pinSnapshot();
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    const stored = await h.library.getChange(changeId);
    expect(stored.ok && stored.value).toMatchObject({
      status: "proposed",
      proposedBy: admin.staffId,
    });
    const after = await h.unit.pinSnapshot();
    expect(after.ok && before.ok && after.value.snapshot.ruleLibraryVersion).toBe(
      before.ok && before.value.snapshot.ruleLibraryVersion,
    );
    // The write is logged first, on the web channel (BR11.1).
    const log = h.access.dumpLog();
    expect(log.at(-1)).toMatchObject({ action: "write", targetId: changeId, channel: "web" });
  });

  it("refuses by role: reference items need domain admin, checks need ops, support proposes nothing", async () => {
    const ops = await h.caller(["ops"]);
    const admin = await h.caller(["domain-admin"]);
    const support = await h.caller(["support"]);
    const checkEdit = {
      targetType: "check",
      targetKey: CHECK,
      operation: "replace",
      beforeRevision: 1,
      after: { state: "off", thresholds: {}, ...provenance() },
    };
    expect(await h.unit.proposeChange(proposal(ops, [ceilingFix(1, 170)]) as never)).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    expect(await h.unit.proposeChange(proposal(admin, [checkEdit]) as never)).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    expect(
      await h.unit.proposeChange(proposal(support, [ceilingFix(1, 170)]) as never),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    expect((await h.unit.proposeChange(proposal(ops, [checkEdit]) as never)).ok).toBe(true);
  });

  it("refuses an empty reason or source with MISSING_PROVENANCE, and any kind but edit or import", async () => {
    const admin = await h.caller(["domain-admin"]);
    expect(
      await h.unit.proposeChange(proposal(admin, [ceilingFix(1, 170)], { why: " " }) as never),
    ).toMatchObject({ ok: false, error: { code: "MISSING_PROVENANCE" } });
    expect(
      await h.unit.proposeChange(
        proposal(admin, [ceilingFix(1, 170)], { kind: "promotion" }) as never,
      ),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });

  it("lists up to 100 failing edits by position, never a value (BR2.3), and refuses two edits on one item (BR2.4)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const bad = Array.from({ length: 120 }, (_, i) => refAdd("gst-rate", `bad-${i}`, { rate: 7 }));
    const refused = (await h.unit.proposeChange(proposal(admin, bad) as never)) as unknown as {
      ok: false;
      error: { code: string };
      problems: { position: number; field: string; reason: string }[];
    };
    expect(refused.ok).toBe(false);
    expect(refused.error.code).toBe("VALIDATION_FAILED");
    expect(refused.problems).toHaveLength(100);
    expect(refused.problems[0].position).toBe(0);
    expect(JSON.stringify(refused.problems)).not.toContain('"7"');
    const twice = await h.unit.proposeChange(
      proposal(admin, [ceilingFix(1, 170), ceilingFix(1, 160)]) as never,
    );
    expect(twice).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });

  it("refuses a stale beforeRevision, an add of an existing item and an owner who is not active (BR1.2)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const former = await h.caller(["domain-admin"]);
    await h.deactivate(former.staffId);
    for (const edits of [
      [ceilingFix(2, 170)],
      [
        refAdd(
          "nppa-ceiling",
          "nppa-paracetamol-500-tab",
          { ceilingPaisePerUnit: 1 },
          { unit: "tablet" },
        ),
      ],
      [ceilingFix(1, 170, former.staffId)],
      [ceilingFix(1, 170, newId("StaffId"))],
    ]) {
      expect(await h.unit.proposeChange(proposal(admin, edits) as never)).toMatchObject({
        ok: false,
        error: { code: "VALIDATION_FAILED" },
      });
    }
  });

  it("refuses a move to live, or a new check in any state but shadow, with PROMOTION_REQUIRED (BR4.1)", async () => {
    const ops = await h.caller(["ops"]);
    const live = {
      targetType: "check",
      targetKey: CHECK,
      operation: "replace",
      beforeRevision: 1,
      after: {
        state: "live",
        thresholds: {},
        promotionRecordId: newId("PromotionId"),
        ...provenance(),
      },
    };
    expect(await h.unit.proposeChange(proposal(ops, [live]) as never)).toMatchObject({
      ok: false,
      error: { code: "PROMOTION_REQUIRED" },
    });
  });

  it("refuses the whole set when the library after it would not parse (BR5.11), on a copy", async () => {
    const admin = await h.caller(["domain-admin"]);
    const end = {
      targetType: "labelling-settings",
      targetKey: "settings",
      operation: "end",
      beforeRevision: 1,
      endOn: "2026-12-02",
    };
    expect((await h.unit.proposeChange(proposal(admin, [end]) as never)).ok).toBe(false);
  });
});

describe("a threshold change on a live check (BR4.8; R-15)", () => {
  it("keeps the check live and answers with a warning naming its promotion record", async () => {
    const h = await changeHarness({ fixtureStates: true });
    const ops = await h.caller(["ops"]);
    const rows = await h.library.withLibraryLock((tx) =>
      tx.latestRevisions([{ itemType: "check", itemKey: CHECK }]),
    );
    const current = rows.ok ? rows.value.get(`check|${CHECK}`) : undefined;
    expect(current?.value.state).toBe("live");
    const record = current?.value.promotionRecordId as string;
    const edit = {
      targetType: "check",
      targetKey: CHECK,
      operation: "replace",
      beforeRevision: current?.revision,
      after: { state: "live", thresholds: {}, promotionRecordId: record, ...provenance() },
    };
    const proposed = await h.unit.proposeChange(proposal(ops, [edit]) as never);
    expect(proposed).toMatchObject({
      ok: true,
      value: {
        warnings: [{ code: "live-threshold-change", checkId: CHECK, promotionRecordId: record }],
      },
    });
    if (!proposed.ok) return;
    const approved = await h.unit.approveChange({
      staffId: h.builder.staffId,
      staffSessionId: h.builder.staffSessionId,
      changeId: proposed.value.changeId,
    });
    expect(approved.ok).toBe(true);
    const after = await h.library.withLibraryLock((tx) =>
      tx.latestRevisions([{ itemType: "check", itemKey: CHECK }]),
    );
    expect(after.ok && after.value.get(`check|${CHECK}`)?.value).toMatchObject({
      state: "live",
      promotionRecordId: record,
    });
  });
});

describe("approving a change (W3; BR3.1 to BR3.6)", () => {
  let h: ChangeHarness;
  beforeEach(async () => {
    h = await changeHarness();
  });

  it("applies it as the next version, closes it as approved and answers the label (BR3.5)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    const before = await h.library.latestVersion();
    const approved = await h.unit.approveChange({
      staffId: h.builder.staffId,
      staffSessionId: h.builder.staffSessionId,
      changeId,
    });
    const number = (before.ok ? (before.value?.number ?? 0) : 0) + 1;
    expect(approved).toEqual({ ok: true, value: { ruleLibraryVersion: `${number}.2026-12-02` } });
    const stored = await h.library.getChange(changeId);
    expect(stored.ok && stored.value).toMatchObject({
      status: "approved",
      approvedBy: h.builder.staffId,
      selfApproved: false,
      libraryVersion: number,
    });
  });

  it("refuses support and an approver without a fresh second factor, then accepts once stepped up (NFR7.5)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const support = await h.caller(["support"]);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    expect(
      await h.unit.approveChange({
        staffId: support.staffId,
        staffSessionId: support.staffSessionId,
        changeId,
      }),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    const ops = await h.caller(["ops"]);
    expect(await h.unit.approveChange({ staffId: ops.staffId, changeId })).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
    await h.stale(ops);
    expect(
      await h.unit.approveChange({
        staffId: ops.staffId,
        staffSessionId: ops.staffSessionId,
        changeId,
      }),
    ).toMatchObject({ ok: false, error: { code: "STEP_UP_REQUIRED" } });
    await h.access.setSecondFactor(ops.staffSessionId, h.c.now().toISOString());
    expect(
      (
        await h.unit.approveChange({
          staffId: ops.staffId,
          staffSessionId: ops.staffSessionId,
          changeId,
        })
      ).ok,
    ).toBe(true);
  });

  it("refuses a self-approval without a reason, and records one with its reason (BR3.3)", async () => {
    const changeId = await proposeOk(h, proposal(h.builder, [ceilingFix(1, 170)]));
    const who = { staffId: h.builder.staffId, staffSessionId: h.builder.staffSessionId };
    expect(await h.unit.approveChange({ ...who, changeId })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      (await h.unit.approveChange({ ...who, changeId, selfApprovalReason: "weekend fix" })).ok,
    ).toBe(true);
    const stored = await h.library.getChange(changeId);
    expect(stored.ok && stored.value).toMatchObject({
      selfApproved: true,
      selfApprovalReason: "weekend fix",
    });
  });

  it("refuses a closed change (BR2.7) and a change that does not exist", async () => {
    const admin = await h.caller(["domain-admin"]);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    const who = { staffId: h.builder.staffId, staffSessionId: h.builder.staffSessionId };
    expect((await h.unit.approveChange({ ...who, changeId })).ok).toBe(true);
    expect(await h.unit.approveChange({ ...who, changeId })).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED" },
    });
    expect(
      await h.unit.approveChange({ ...who, changeId: newId("ChangeId") as ChangeId }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("makes a change stale when its item changed since, and shows why (BR3.2)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const first = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    const second = await proposeOk(h, proposal(admin, [ceilingFix(1, 160)]));
    const who = { staffId: h.builder.staffId, staffSessionId: h.builder.staffSessionId };
    expect((await h.unit.approveChange({ ...who, changeId: first })).ok).toBe(true);
    expect(await h.unit.approveChange({ ...who, changeId: second })).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED" },
    });
    const listed = await h.unit.listChanges({ staffId: admin.staffId });
    const row = listed.ok ? listed.value.rows.find((r) => r.changeId === second) : undefined;
    expect(row).toMatchObject({ status: "stale", closedReason: "item-changed-since" });
  });

  it("makes a change stale when an owner was deactivated since it was proposed (BR1.2, BR3.2)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const owner = await h.caller(["domain-admin"]);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170, owner.staffId)]));
    await h.deactivate(owner.staffId);
    expect(
      await h.unit.approveChange({
        staffId: h.builder.staffId,
        staffSessionId: h.builder.staffSessionId,
        changeId,
      }),
    ).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
    const stored = await h.library.getChange(changeId);
    expect(stored.ok && stored.value).toMatchObject({
      status: "stale",
      closedReason: "invalid-since",
    });
  });

  it("refuses with MISSING_PROVENANCE and leaves the change proposed when the proposer left (BR3.4)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    await h.deactivate(admin.staffId);
    expect(
      await h.unit.approveChange({
        staffId: h.builder.staffId,
        staffSessionId: h.builder.staffSessionId,
        changeId,
      }),
    ).toMatchObject({ ok: false, error: { code: "MISSING_PROVENANCE" } });
    const stored = await h.library.getChange(changeId);
    expect(stored.ok && stored.value?.status).toBe("proposed");
  });

  it("applies 2,000 edits on the web and refuses 2,001, which the large-approval command applies", async () => {
    const admin = await h.caller(["domain-admin"]);
    const edits = (n: number, prefix: string) =>
      Array.from({ length: n }, (_, i) => refAdd("gst-rate", `${prefix}-${i}`, { rate: 0.05 }));
    const who = { staffId: h.builder.staffId, staffSessionId: h.builder.staffSessionId };
    const atLimit = await proposeOk(h, proposal(admin, edits(MAX_WEB_EDITS, "a")));
    expect((await h.unit.approveChange({ ...who, changeId: atLimit })).ok).toBe(true);
    const over = await proposeOk(h, proposal(admin, edits(MAX_WEB_EDITS + 1, "b")));
    expect(await h.unit.approveChange({ ...who, changeId: over })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const report = await runLargeApproval(h.unit, { staffId: h.builder.staffId, changeId: over });
    expect(report.exitCode).toBe(0);
    expect(h.access.dumpLog().at(-1)).toMatchObject({ targetId: over, channel: "command" });
  }, 30_000);

  it("refuses the large-approval command for an account that may not approve", async () => {
    const admin = await h.caller(["domain-admin"]);
    const support = await h.caller(["support"]);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    const report = await runLargeApproval(h.unit, { staffId: support.staffId, changeId });
    expect(report).toMatchObject({ exitCode: 1 });
    expect(report.lines[0]).toContain("ROLE_DENIED");
  });

  it("refuses the approval when its access-log entry cannot be written (BR11.2)", async () => {
    const admin = await h.caller(["domain-admin"]);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    h.access.failBetweenLogAndOutbox = true;
    const refused = await h.unit.approveChange({
      staffId: h.builder.staffId,
      staffSessionId: h.builder.staffSessionId,
      changeId,
    });
    expect(refused.ok).toBe(false);
    const stored = await h.library.getChange(changeId);
    expect(stored.ok && stored.value?.status).toBe("proposed");
  });
});

describe("withdrawing a change (BR2.6)", () => {
  it("lets the proposer or an ops user withdraw, refuses anyone else and a closed change", async () => {
    const h = await changeHarness();
    const admin = await h.caller(["domain-admin"]);
    const other = await h.caller(["domain-admin"]);
    const ops = await h.caller(["ops"]);
    const a = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    const b = await proposeOk(h, proposal(admin, [refAdd("gst-rate", "w", { rate: 0.1 })]));
    expect(await h.unit.withdrawChange({ staffId: other.staffId, changeId: a })).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    expect(await h.unit.withdrawChange({ staffId: admin.staffId, changeId: a })).toEqual({
      ok: true,
      value: undefined,
    });
    expect((await h.unit.withdrawChange({ staffId: ops.staffId, changeId: b })).ok).toBe(true);
    expect(await h.unit.withdrawChange({ staffId: admin.staffId, changeId: a })).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED" },
    });
    expect(
      await h.unit.withdrawChange({
        staffId: ops.staffId,
        changeId: newId("ChangeId") as ChangeId,
      }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const stored = await h.library.getChange(a);
    expect(stored.ok && stored.value).toMatchObject({
      status: "withdrawn",
      closedReason: "withdrawn",
    });
  });
});

describe("switch now and the pause command (BR4.5, BR4.6)", () => {
  let h: ChangeHarness;
  beforeEach(async () => {
    h = await changeHarness({ fixtureStates: true });
  });

  const state = async (checkId: string) => {
    const rows = await h.library.withLibraryLock((tx) =>
      tx.latestRevisions([{ itemType: "check", itemKey: checkId }]),
    );
    return rows.ok ? rows.value.get(`check|${checkId}`) : undefined;
  };

  it("moves a live check to off in one action with the new version, a self-approval with its reason", async () => {
    const ops = await h.caller(["ops"]);
    const switched = await h.unit.switchCheckState({
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      checkId: CHECK,
      state: "off",
      reason: "synthetic false alarms",
    });
    expect(switched).toMatchObject({ ok: true, value: { ruleLibraryVersion: expect.any(String) } });
    const row = await state(CHECK);
    expect(row?.value).toMatchObject({ state: "off" });
    expect(row?.value.promotionRecordId).toBeUndefined();
    expect(row?.source).toBe(`state switch by ${ops.staffId}`);
    const changes = await h.unit.listChanges({ staffId: ops.staffId, limit: 1 });
    expect(changes.ok && changes.value.rows[0]).toMatchObject({
      kind: "state-switch",
      status: "approved",
      selfApproved: true,
      selfApprovalReason: "synthetic false alarms",
      why: "synthetic false alarms",
    });
  });

  it("refuses live, a domain admin, no step-up, the state it already has, and an unknown check", async () => {
    const ops = await h.caller(["ops"]);
    const admin = await h.caller(["domain-admin"]);
    const base = {
      staffId: ops.staffId,
      staffSessionId: ops.staffSessionId,
      checkId: CHECK,
      reason: "synthetic",
    };
    expect(await h.unit.switchCheckState({ ...base, state: "live" } as never)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      await h.unit.changes.switchState(
        { channel: "web", staffId: ops.staffId, staffSessionId: ops.staffSessionId },
        { checkId: CHECK, state: "live", reason: "synthetic" },
      ),
    ).toMatchObject({ ok: false, error: { code: "PROMOTION_REQUIRED" } });
    expect(
      await h.unit.switchCheckState({
        ...base,
        staffId: admin.staffId,
        staffSessionId: admin.staffSessionId,
        state: "off",
      }),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    expect(
      await h.unit.switchCheckState({
        staffId: ops.staffId,
        checkId: CHECK,
        state: "off",
        reason: "x",
      }),
    ).toMatchObject({ ok: false, error: { code: "STEP_UP_REQUIRED" } });
    expect(
      await h.unit.switchCheckState({ ...base, checkId: "chk_dup-03" as CheckId, state: "shadow" }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      await h.unit.switchCheckState({
        ...base,
        checkId: "chk_not-declared" as CheckId,
        state: "off",
      }),
    ).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("pauses from the builder's machine on the command channel, and can never make a check live", async () => {
    const ops = await h.caller(["ops"]);
    const paused = await runPause(h.unit, {
      staffId: ops.staffId,
      checkId: CHECK,
      state: "shadow",
      reason: "synthetic pause",
    });
    expect(paused.exitCode).toBe(0);
    expect((await state(CHECK))?.value.state).toBe("shadow");
    expect(h.access.dumpLog().at(-1)).toMatchObject({ action: "write", channel: "command" });
    const live = await runPause(h.unit, {
      staffId: ops.staffId,
      checkId: CHECK,
      state: "live",
      reason: "synthetic",
    });
    expect(live.exitCode).toBe(1);
    expect(live.lines[0]).toContain("PROMOTION_REQUIRED");
    const admin = await h.caller(["domain-admin"]);
    const denied = await runPause(h.unit, {
      staffId: admin.staffId,
      checkId: CHECK,
      state: "off",
      reason: "synthetic",
    });
    expect(denied.lines[0]).toContain("ROLE_DENIED");
  });
});

describe("the change and overdue lists (BR1.3, BR9.6, BR10.3)", () => {
  it("lists changes newest first for ops and domain admin, in pages, and refuses support", async () => {
    const h = await changeHarness();
    const admin = await h.caller(["domain-admin"]);
    const support = await h.caller(["support"]);
    const first = await h.unit.listChanges({ staffId: admin.staffId, limit: 2 });
    expect(first.ok && first.value.rows).toHaveLength(2);
    expect(first.ok && first.value.next).toBeDefined();
    const next = await h.unit.listChanges({
      staffId: admin.staffId,
      limit: 200,
      ...(first.ok && first.value.next ? { after: first.value.next } : {}),
    });
    expect(next.ok && next.value.rows.length).toBeGreaterThan(0);
    expect(await h.unit.listChanges({ staffId: support.staffId })).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    expect(await h.unit.listChanges({ staffId: admin.staffId, after: "nonsense" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });

  it("lists items past their review date and items whose owner is no longer active, oldest first", async () => {
    const h = await changeHarness();
    const admin = await h.caller(["domain-admin"]);
    const leaver = await h.caller(["domain-admin"]);
    const changeId = await proposeOk(
      h,
      proposal(admin, [
        refAdd("gst-rate", "overdue", { rate: 0.1 }, {}, { reviewDate: "2026-06-01" }),
        refAdd("gst-rate", "orphan", { rate: 0.1 }, {}, { owner: leaver.staffId }),
      ]),
    );
    expect(
      (
        await h.unit.approveChange({
          staffId: h.builder.staffId,
          staffSessionId: h.builder.staffSessionId,
          changeId,
        })
      ).ok,
    ).toBe(true);
    await h.deactivate(leaver.staffId);
    const overdue = await h.unit.listOverdue({ staffId: admin.staffId });
    if (!overdue.ok) throw new Error(overdue.error.code);
    const keys = overdue.value.rows.map((r) => [r.itemKey, r.reason]);
    expect(keys).toContainEqual(["gst-rate/overdue", "review-date-passed"]);
    expect(keys).toContainEqual(["gst-rate/orphan", "owner-inactive"]);
    const dates = overdue.value.rows.map((r) => r.reviewDate as string);
    expect([...dates].sort()).toEqual(dates);
    expect(await h.unit.listOverdue({ staffId: admin.staffId, after: "x" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });
});

describe("the Bolt 13 demo: a price fix reaches the next pin, an earlier label is unchanged", () => {
  it("approves a ceiling fix; the next pin carries it and the earlier label rebuilds the old price", async () => {
    const h = await changeHarness();
    const admin = await h.caller(["domain-admin"]);
    const earlier = await h.unit.pinSnapshot();
    if (!earlier.ok) throw new Error(earlier.error.code);
    const changeId = await proposeOk(h, proposal(admin, [ceilingFix(1, 170)]));
    const approved = await h.unit.approveChange({
      staffId: h.builder.staffId,
      staffSessionId: h.builder.staffSessionId,
      changeId,
    });
    if (!approved.ok) throw new Error(approved.error.code);
    const next = await h.unit.pinSnapshot();
    if (!next.ok) throw new Error(next.error.code);
    expect(next.value.snapshot.ruleLibraryVersion).toBe(approved.value.ruleLibraryVersion);
    const price = (snapshot: unknown) =>
      JSON.stringify(snapshot).match(
        /"nppa-paracetamol-500-tab":\{"ceilingPaisePerUnit":(\d+)/,
      )?.[1];
    expect(price(next.value.snapshot)).toBe("170");
    const rebuilt = await h.unit.snapshotAt({
      ruleLibraryVersion: earlier.value.snapshot.ruleLibraryVersion,
    });
    expect(rebuilt.ok && price(rebuilt.value)).toBe("180");
    expect(rebuilt.ok && JSON.stringify(rebuilt.value)).toBe(
      JSON.stringify(earlier.value.snapshot),
    );
  });
});

describe("approving the same change set against the same state (property)", () => {
  it("gives the same snapshot bytes every time", async () => {
    const contents: string[] = [];
    for (let run = 0; run < 3; run += 1) {
      const h = await changeHarness();
      const admin = await h.caller(["domain-admin"]);
      const changeId = await proposeOk(
        h,
        proposal(admin, [ceilingFix(1, 150 + 7), refAdd("gst-rate", "p", { rate: 0.12 })]),
      );
      const approved = await h.unit.approveChange({
        staffId: h.builder.staffId,
        staffSessionId: h.builder.staffSessionId,
        changeId,
      });
      if (!approved.ok) throw new Error(approved.error.code);
      const pinned = await h.unit.snapshotAt({
        ruleLibraryVersion: approved.value.ruleLibraryVersion,
      });
      if (!pinned.ok) throw new Error(pinned.error.code);
      contents.push(JSON.stringify(pinned.value));
    }
    expect(new Set(contents).size).toBe(1);
  });
});
