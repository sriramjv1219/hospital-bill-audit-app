// Server-side label drafts (internal-ui CN-IU3; internal-ui code-generation Step 10; W9; NFR8.3;
// BR4.2, BR4.3). In-memory store, fake rules-access, the real bill-analysis LabelledBill check.
// Synthetic data only: every draft is made-up text.
import type { StaffSessionId, TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { LABEL_DRAFT_MAX_BYTES } from "@/contracts/server/schemas/operations";
import { draftBytes } from "@/units/test-set-quality/drafts/drafts";
import { runQuarantineSweep } from "@/units/test-set-quality/jobs/quarantineSweep";
import { LABEL_DRAFT_KEEP_MS } from "@/units/test-set-quality/model/drafts";
import type { Harness } from "../harness";
import {
  ADMIN,
  decide,
  inSetBill,
  labelFor,
  OPS_A,
  OPS_B,
  redactedBill,
  scenario,
  SUPPORT,
  syntheticBill,
} from "../scenario";

const SESSION_1 = "sts_SESSIONAAAAAAAAAAAAAAA" as StaffSessionId;
const SESSION_2 = "sts_SESSIONBBBBBBBBBBBBBBB" as StaffSessionId;
const DRAFT = { labelledBill: { caseType: "made-up" }, pageLines: [], issueLabels: [] };

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? undefined : r.error?.code);

async function setUp() {
  const h = scenario();
  await decide(h);
  const id = await inSetBill(h);
  return { h, id };
}

const save = (
  h: Harness,
  id: TestBillId,
  revision: number,
  draft: Record<string, unknown> = DRAFT,
  staffId = OPS_A,
  staffSessionId = SESSION_1,
) => h.unit.saveLabelDraft({ staffId, staffSessionId, testBillId: id, revision, draft });

const draftsOf = (h: Harness, id: TestBillId) =>
  h.store.transaction("app", async (tx) =>
    ok([await tx.labelDraft(id, OPS_A), await tx.labelDraft(id, ADMIN)].filter(Boolean)),
  );

const entriesFor = (h: Harness, action: string) =>
  h.access.entries.filter((e) => e.targetType === "label" && e.action === action);

describe("saveLabelDraft and readLabelDraft (W9 step 5; BR4.2)", () => {
  it("answers revision 0 and no draft when none exists", async () => {
    const { h, id } = await setUp();
    expect(await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: id })).toEqual({
      ok: true,
      value: { revision: 0 },
    });
  });

  it("creates with revision 0, then replaces only the revision read", async () => {
    const { h, id } = await setUp();
    const first = await save(h, id, 0);
    expect(first).toEqual({
      ok: true,
      value: { revision: 1, savedAt: new Date(h.clock.now()).toISOString() },
    });
    h.clock.advance(60_000);
    const next = { ...DRAFT, labelledBill: { caseType: "made-up two" } };
    expect(await save(h, id, 1, next)).toMatchObject({ ok: true, value: { revision: 2 } });
    expect(await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: id })).toEqual({
      ok: true,
      value: { revision: 2, savedAt: new Date(h.clock.now()).toISOString(), draft: next },
    });
  });

  it("a second create-only first save (two tabs) is DRAFT_STALE and keeps the first draft", async () => {
    const { h, id } = await setUp();
    expect((await save(h, id, 0)).ok).toBe(true);
    const other = await save(h, id, 0, { ...DRAFT, labelledBill: { caseType: "other tab" } });
    expect(code(other)).toBe("DRAFT_STALE");
    const read = await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: id });
    expect(read.ok && read.value.draft).toEqual(DRAFT);
  });

  it("a save over an older revision, or a revision with no draft, is DRAFT_STALE", async () => {
    const { h, id } = await setUp();
    expect(code(await save(h, id, 3))).toBe("DRAFT_STALE");
    await save(h, id, 0);
    await save(h, id, 1);
    expect(code(await save(h, id, 1))).toBe("DRAFT_STALE");
  });

  it("refuses a draft over 2 MiB with DRAFT_TOO_LARGE and accepts one at the limit", async () => {
    const { h, id } = await setUp();
    const base = draftBytes({ labelledBill: { note: "" } });
    const atLimit = { labelledBill: { note: "x".repeat(LABEL_DRAFT_MAX_BYTES - base) } };
    expect(draftBytes(atLimit)).toBe(LABEL_DRAFT_MAX_BYTES);
    expect((await save(h, id, 0, atLimit)).ok).toBe(true);
    const over = { labelledBill: { note: "x".repeat(LABEL_DRAFT_MAX_BYTES - base + 1) } };
    expect(code(await save(h, id, 1, over))).toBe("DRAFT_TOO_LARGE");
  });

  it("counts the limit in UTF-8 bytes, not characters", () => {
    expect(draftBytes({ a: "é" })).toBe(JSON.stringify({ a: "" }).length + 2);
  });

  it("checks the loose shape: an unknown top-level part is refused, empty parts are kept", async () => {
    const { h, id } = await setUp();
    expect(code(await save(h, id, 0, { notes: "made-up" }))).toBe("UNLISTED_FIELD");
    expect((await save(h, id, 0, {})).ok).toBe(true);
    expect((await save(h, id, 1, { pageLines: [{ half: "typed" }] })).ok).toBe(true);
  });

  it("is readable only by its author (FR16.7)", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    expect(await h.unit.readLabelDraft({ staffId: ADMIN, testBillId: id })).toEqual({
      ok: true,
      value: { revision: 0 },
    });
    expect((await save(h, id, 0, DRAFT, ADMIN, SESSION_2)).ok).toBe(true);
    const mine = await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: id });
    expect(mine.ok && mine.value.revision).toBe(1);
  });

  it("refuses support with ROLE_DENIED and logs the refusal as role-denied", async () => {
    const { h, id } = await setUp();
    expect(code(await save(h, id, 0, DRAFT, SUPPORT))).toBe("ROLE_DENIED");
    expect(code(await h.unit.readLabelDraft({ staffId: SUPPORT, testBillId: id }))).toBe(
      "ROLE_DENIED",
    );
    expect(entriesFor(h, "role-denied")).toHaveLength(2);
  });

  it("answers NOT_FOUND for a bill not yet in the set and VALIDATION_FAILED for a synthetic bill", async () => {
    const h = scenario();
    await decide(h);
    const awaiting = await redactedBill(h);
    expect(code(await save(h, awaiting, 0))).toBe("NOT_FOUND");
    expect(code(await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: awaiting }))).toBe(
      "NOT_FOUND",
    );
    const synthetic = syntheticBill(0);
    expect(
      (await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...synthetic })).ok,
    ).toBe(true);
    expect(code(await save(h, synthetic.testBillId, 0))).toBe("VALIDATION_FAILED");
  });
});

describe("the once-per-session access-log entry (NFR8.3 (4))", () => {
  it("ten saves in one session and one in a second write two entries", async () => {
    const { h, id } = await setUp();
    for (let n = 0; n < 10; n += 1) {
      expect((await save(h, id, n)).ok).toBe(true);
    }
    expect((await save(h, id, 10, DRAFT, OPS_A, SESSION_2)).ok).toBe(true);
    expect(entriesFor(h, "write")).toHaveLength(2);
    const stored = await h.store.transaction("app", async (tx) =>
      ok(await tx.labelDraft(id, OPS_A)),
    );
    expect(stored.ok && stored.value?.loggedForSession).toBe(SESSION_2);
    expect(h.access.checkCalls).toHaveLength(11);
  });

  it("a save whose entry cannot be written is refused and saves nothing", async () => {
    const { h, id } = await setUp();
    h.access.logFails = true;
    expect(code(await save(h, id, 0))).toBe("STORE_UNAVAILABLE");
    const drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value).toEqual([]);
  });

  it("a read and a discard each write one entry", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: id });
    await h.unit.discardLabelDraft({ staffId: OPS_A, testBillId: id });
    expect(entriesFor(h, "read")).toHaveLength(1);
    expect(entriesFor(h, "write")).toHaveLength(2);
  });
});

describe("draft deletion (BR4.3)", () => {
  it("discard deletes only the caller's draft, and discarding none is not an error", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    await save(h, id, 0, DRAFT, ADMIN, SESSION_2);
    expect((await h.unit.discardLabelDraft({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
    expect((await h.unit.discardLabelDraft({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
    const drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value.map((d) => d!.labeller)).toEqual([ADMIN]);
  });

  it("submitting labels deletes the submitter's draft in the same transaction", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    await save(h, id, 0, DRAFT, ADMIN, SESSION_2);
    expect(
      (await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) })).ok,
    ).toBe(true);
    const drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value.map((d) => d!.labeller)).toEqual([ADMIN]);
  });

  it("the freeze deletes every draft, and later draft calls answer LABELS_COMPLETE", async () => {
    const { h, id } = await setUp();
    expect(
      (await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: labelFor(id) })).ok,
    ).toBe(true);
    await save(h, id, 0, DRAFT, ADMIN, SESSION_2);
    await save(h, id, 0);
    expect(
      (await h.unit.submitLabels({ staffId: ADMIN, testBillId: id, labels: labelFor(id) })).ok,
    ).toBe(true);
    const drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value).toEqual([]);
    expect(code(await save(h, id, 1))).toBe("LABELS_COMPLETE");
    expect(code(await save(h, id, 0))).toBe("LABELS_COMPLETE");
    expect(code(await h.unit.readLabelDraft({ staffId: OPS_A, testBillId: id }))).toBe(
      "LABELS_COMPLETE",
    );
    expect(code(await h.unit.discardLabelDraft({ staffId: OPS_A, testBillId: id }))).toBe(
      "LABELS_COMPLETE",
    );
  });

  it("a failed submission keeps the draft", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    const bad = structuredClone(labelFor(id));
    bad.issueLabels = [{ checkId: "chk_not-declared" as never, lines: [] }];
    expect((await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: bad })).ok).toBe(
      false,
    );
    const drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value).toHaveLength(1);
  });

  it("a withdrawal deletes every draft, and the bill's drafts then answer NOT_FOUND", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    await save(h, id, 0, DRAFT, ADMIN, SESSION_2);
    expect((await h.unit.withdraw({ staffId: OPS_B, testBillId: id })).ok).toBe(true);
    const drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value).toEqual([]);
    expect(code(await save(h, id, 0))).toBe("NOT_FOUND");
  });

  it("deleting the bill deletes its drafts", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    await h.store.transaction("app", async (tx) => ok(await tx.deleteBill(id)));
    const left = await h.store.transaction("app", async (tx) =>
      ok(await tx.deleteLabelDraftsSavedBefore("2999-01-01T00:00:00.000Z")),
    );
    expect(left.ok && left.value).toBe(0);
  });

  it("the sweep deletes a draft 30 days after its last save, not before", async () => {
    const { h, id } = await setUp();
    await save(h, id, 0);
    h.clock.advance(LABEL_DRAFT_KEEP_MS - 1);
    await runQuarantineSweep({ store: h.store, files: h.files, clock: h.clock });
    let drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value).toHaveLength(1);
    h.clock.advance(1);
    await runQuarantineSweep({ store: h.store, files: h.files, clock: h.clock });
    drafts = await draftsOf(h, id);
    expect(drafts.ok && drafts.value).toEqual([]);
  });

  it("a store outage answers STORE_UNAVAILABLE", async () => {
    const h = scenario({});
    await decide(h);
    const id = await inSetBill(h);
    await h.store.close();
    expect(code(await save(h, id, 0))).toBe("STORE_UNAVAILABLE");
  });
});
