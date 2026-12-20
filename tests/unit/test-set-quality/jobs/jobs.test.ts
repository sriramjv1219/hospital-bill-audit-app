// Step 35: the hourly quarantine sweep, the withdrawal retry, the render job and the store-closed
// switch (BR2.6, BR6.2, BR11.6; security-design section 7; reliability-design sections 4 and 7;
// S16 to S19), with a fake clock. Synthetic bills only.
import type { ExportId, TestBillId, UploadId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { InMemoryTestSetStore } from "@/units/test-set-quality";
import { runQuarantineSweep } from "@/units/test-set-quality/jobs/quarantineSweep";
import { runWithdrawalRetry } from "@/units/test-set-quality/jobs/withdrawalRetry";
import type { StoreFault } from "@/units/test-set-quality/store/inMemoryStore";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import type { Harness } from "../harness";
import { bolt25Scenario, DAY, decided, handOver, HOUR, MINUTE, ORIGINALS } from "../bolt25";
import { decide, fixture, OPS_A, redactedBill, uploadPage } from "../scenario";

const noWait = { delays: [0, 0, 0], sleep: async () => {} };

async function read<T>(h: Harness, fn: Parameters<Harness["store"]["transaction"]>[1]) {
  const answer = await h.store.transaction("job", fn);
  if (!answer.ok) throw new Error(answer.error.code);
  return answer.value as T;
}

const sweep = (h: Harness, storeClosed = false) =>
  runQuarantineSweep({ store: h.store, files: h.files, clock: h.clock, storeClosed });
const retry = (h: Harness) =>
  runWithdrawalRetry({ store: h.store, files: h.files, clock: h.clock });
const tbl = (word: string) => `tbl_${(word + "A".repeat(22)).slice(0, 22)}` as TestBillId;

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

const alertsNamed = (event: string) => logs.alerts().filter((a) => a.event === event);

describe("the quarantine sweep: originals at 7 days (BR2.6)", () => {
  it("keeps an original until 7 days, then deletes it with its bill, consent and a deletion event, with no alert", async () => {
    const h = await decided();
    const { testBillId } = await handOver(h);
    const bill = await read<{ contributorConsentId: string }>(h, async (tx) =>
      ok(await tx.bill(testBillId)),
    );
    h.clock.advance(7 * DAY - 1000);
    expect((await sweep(h)).ok).toBe(true);
    expect(await read(h, async (tx) => ok(await tx.bill(testBillId)))).toBeDefined();
    h.clock.advance(1000);
    expect((await sweep(h)).ok).toBe(true);
    expect(await read(h, async (tx) => ok(await tx.bill(testBillId)))).toBeUndefined();
    expect(
      await read(h, async (tx) => ok(await tx.consent(bill.contributorConsentId as never))),
    ).toBeUndefined();
    expect(h.files.keys().filter((k) => k.includes(testBillId))).toEqual([]);
    const events = await read<{ kind: string; testBillId?: string }[]>(h, async (tx) =>
      ok(await tx.deletionEvents()),
    );
    expect(events).toEqual([expect.objectContaining({ kind: "quarantine-expired", testBillId })]);
    expect(alertsNamed("alert.test-set.quarantine-past-due")).toEqual([]);
    const job = logs
      .lines()
      .filter((l) => l.event === "test-set.job")
      .at(-1);
    expect(job).toEqual(
      expect.objectContaining({
        step: "test-set-quarantine-sweep",
        itemsChanged: expect.any(Number),
        testSetOutcome: "ok",
      }),
    );
  });

  it("alerts when an original survives a sweep past its 7 days", async () => {
    let failing = false;
    const store = new InMemoryTestSetStore({
      retry: noWait,
      fault: (op): StoreFault => (failing && op === "deleteBill" ? "unavailable" : undefined),
    });
    const h = { ...bolt25Scenario({ overrides: { store } }), store };
    await decide(h);
    await handOver(h);
    h.clock.advance(7 * DAY);
    failing = true;
    const run = await sweep(h);
    expect(run.ok).toBe(false);
    expect(alertsNamed("alert.test-set.quarantine-past-due")).toEqual([
      expect.objectContaining({ count: 1 }),
    ]);
    const gauges = logs
      .lines()
      .filter((l) => l.event === "test-set.gauges")
      .at(-1);
    expect(gauges).toEqual(expect.objectContaining({ quarantinePastDue: 1, renderGaveUp: 0 }));
  });
});

describe("the quarantine sweep: uploads, archives and old rows", () => {
  it("abandons an upload at 24 hours and deletes its chunks", async () => {
    const h = await decided();
    const id = await redactedBill(h);
    const created = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 5,
      format: "png",
      totalBytes: 10,
      chunkCount: 1,
    });
    if (!created.ok) throw new Error(created.error.code);
    const uploadId: UploadId = created.value.uploadId;
    expect(
      (
        await h.unit.putChunk({
          staffId: OPS_A,
          testBillId: id,
          uploadId,
          n: 1,
          bytes: new Uint8Array(10),
        })
      ).ok,
    ).toBe(true);
    h.clock.advance(DAY - 1000);
    await sweep(h);
    expect(
      (await read<{ state: string }>(h, async (tx) => ok(await tx.upload(uploadId)))).state,
    ).toBe("open");
    h.clock.advance(1000);
    await sweep(h);
    expect(
      (await read<{ state: string }>(h, async (tx) => ok(await tx.upload(uploadId)))).state,
    ).toBe("abandoned");
    expect(h.files.keys().filter((k) => k.startsWith(`uploads/${uploadId}/`))).toEqual([]);
    const kinds = (
      await read<{ kind: string }[]>(h, async (tx) => ok(await tx.deletionEvents()))
    ).map((e) => e.kind);
    expect(kinds).toContain("upload-abandoned");
    // The closed row is kept 7 days, then deleted.
    h.clock.advance(7 * DAY);
    await sweep(h);
    expect(await read(h, async (tx) => ok(await tx.upload(uploadId)))).toBeUndefined();
  });

  it("expires a ready archive after its hour, deletes its file and the row 30 days later", async () => {
    const h = await decided();
    const exportId = `exp_${"ARCHIVE".padEnd(22, "A")}` as ExportId;
    const at = new Date(h.clock.now()).toISOString();
    await h.store.transaction("app", async (tx) => {
      await tx.insertArchive(
        {
          exportId,
          state: "ready",
          createdBy: OPS_A,
          createdAt: at,
          generation: 1,
          readyGeneration: 1,
          attempts: 1,
          partsServed: "",
          partCount: 1,
          sizeBytes: 1,
          sha256: "a".repeat(64),
          builtAt: at,
          expiresAt: new Date(h.clock.now() + HOUR).toISOString(),
        },
        [],
      );
      return ok(undefined);
    });
    h.files.seed(`exports/${exportId}/1.tar`, Uint8Array.of(1));
    h.clock.advance(HOUR);
    await sweep(h);
    expect(
      (await read<{ state: string }>(h, async (tx) => ok(await tx.archive(exportId)))).state,
    ).toBe("expired");
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([]);
    h.clock.advance(30 * DAY);
    await sweep(h);
    expect(await read(h, async (tx) => ok(await tx.archive(exportId)))).toBeUndefined();
  });

  it("deletes hand-over keys older than 10 minutes", async () => {
    const h = await decided();
    const first = await handOver(h);
    h.clock.advance(10 * MINUTE);
    await sweep(h);
    // With the key gone, the same bytes are a new hand-over even inside a fresh window.
    const again = await handOver(h);
    expect(again.testBillId).not.toBe(first.testBillId);
  });
});

describe("the orphan sweep (security-design section 7)", () => {
  it("removes an object with no row only once it is an hour old", async () => {
    const h = await decided();
    const orphan = `bills/${tbl("ORPHAN")}/page-01.png`;
    const tmp = `quarantine/tmp/${"T".repeat(22)}`;
    h.files.seed(orphan, Uint8Array.of(1));
    h.files.seed(tmp, Uint8Array.of(1));
    h.clock.advance(HOUR - 1000);
    await sweep(h);
    expect(h.files.keys()).toEqual(expect.arrayContaining([orphan, tmp]));
    h.clock.advance(1000);
    await sweep(h);
    expect(h.files.keys()).not.toContain(orphan);
    expect(h.files.keys()).not.toContain(tmp);
    expect(logs.lines()).toContainEqual(
      expect.objectContaining({ event: "test-set.files-deleted", testSetOutcome: "orphan" }),
    );
  });

  it("removes the page a fault left behind in an upload completion (founder decision 4)", async () => {
    let failing = false;
    const store = new InMemoryTestSetStore({
      retry: noWait,
      fault: (op): StoreFault => (failing && op === "insertBillFile" ? "unavailable" : undefined),
    });
    const h = { ...bolt25Scenario({ overrides: { store } }), store };
    await decide(h);
    const id = await redactedBill(h);
    // The completion's own clean-up fails too, so the page object stays with no row.
    const remove = h.files.delete.bind(h.files);
    let deletesFail = true;
    h.files.delete = async (key: string) =>
      deletesFail && key.startsWith("bills/")
        ? { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "down" } }
        : remove(key);
    failing = true;
    const done = await uploadPage(h, id, 9, fixture("pages/page-01.png"), "png");
    expect(done.ok).toBe(false);
    failing = false;
    deletesFail = false;
    const left = `bills/${id}/page-09.png`;
    expect(h.files.keys()).toContain(left);
    await sweep(h);
    expect(h.files.keys()).toContain(left); // younger than the grace
    h.clock.advance(HOUR);
    await sweep(h);
    expect(h.files.keys()).not.toContain(left);
    // The bill's own pages stay.
    expect(h.files.keys()).toContain(`bills/${id}/page-01.png`);
  });

  it("never removes the current generation of a building archive", async () => {
    const h = await decided();
    const exportId = `exp_${"BUILDING".padEnd(22, "A")}` as ExportId;
    await h.store.transaction("app", async (tx) => {
      await tx.insertArchive(
        {
          exportId,
          state: "building",
          createdBy: OPS_A,
          createdAt: new Date(h.clock.now()).toISOString(),
          generation: 2,
          attempts: 2,
          partsServed: "",
        },
        [],
      );
      return ok(undefined);
    });
    h.files.seed(`exports/${exportId}/1.tar`, Uint8Array.of(1));
    h.files.seed(`exports/${exportId}/2.tar`, Uint8Array.of(2));
    h.clock.advance(2 * HOUR);
    await sweep(h);
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([
      `exports/${exportId}/2.tar`,
    ]);
  });
});

describe("the withdrawal retry's gauge and alert (alert (c))", () => {
  it("reports open withdrawals and alerts once the oldest is over 24 hours old", async () => {
    const h = await decided();
    const id = await redactedBill(h);
    h.files.delete = async () => ({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "down" },
    });
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
    h.clock.advance(DAY);
    await retry(h);
    expect(alertsNamed("alert.test-set.withdrawal-incomplete")).toEqual([]);
    h.clock.advance(1000);
    await retry(h);
    expect(alertsNamed("alert.test-set.withdrawal-incomplete")).toHaveLength(1);
    const gauges = logs
      .lines()
      .filter((l) => l.event === "test-set.gauges")
      .at(-1);
    expect(gauges).toEqual(
      expect.objectContaining({ withdrawalsOpen: 1, withdrawalOldestAgeS: DAY / 1000 + 1 }),
    );
  });
});

describe("the render job (security-design section 5; R-12)", () => {
  async function pdfInQuarantine(h: Harness, pages: number) {
    h.renderer.next = () => ok({ outcome: "ok", pageCount: pages });
    const { testBillId } = await handOver(h, ORIGINALS.pdf());
    h.renderer.next = (mode) =>
      ok(mode === "page" ? { outcome: "ok", png: ORIGINALS.png() } : { outcome: "ok" });
    return testBillId;
  }

  it("claims one original, returns at once, and draws every page in the background", async () => {
    const h = await decided();
    const id = await pdfInQuarantine(h, 3);
    const run = await h.unit.renderJob.runOnce();
    expect(run).toEqual({ ok: true, value: { processed: 1 } });
    await h.unit.renderJob.idle();
    expect(h.files.keys().filter((k) => k.startsWith(`quarantine/${id}/render/`))).toEqual([
      `quarantine/${id}/render/page-001.png`,
      `quarantine/${id}/render/page-002.png`,
      `quarantine/${id}/render/page-003.png`,
    ]);
    const claim = await read<{ pagesRendered: number }>(h, async (tx) =>
      ok(await tx.renderClaimOf(id)),
    );
    expect(claim.pagesRendered).toBe(3);
    // Nothing left to claim.
    expect(await h.unit.renderJob.runOnce()).toEqual({ ok: true, value: { processed: 0 } });
  });

  it("stops and deletes the picture it just wrote when the original goes mid-render", async () => {
    const h = await decided();
    const id = await pdfInQuarantine(h, 3);
    const page = h.renderer.page.bind(h.renderer);
    h.renderer.page = async (file: Uint8Array, n: number) => {
      if (n === 2)
        expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: id })).ok).toBe(true);
      return page(file, n);
    };
    await h.unit.renderJob.runOnce();
    await h.unit.renderJob.idle();
    expect(h.files.keys().filter((k) => k.includes(id))).toEqual([]);
  });

  it("claims a failed original again after 10 minutes, and gives up after 3 claims", async () => {
    const h = await decided();
    await pdfInQuarantine(h, 2);
    h.renderer.next = () => ok({ outcome: "timeout" });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await h.unit.renderJob.runOnce()).toEqual({ ok: true, value: { processed: 1 } });
      await h.unit.renderJob.idle();
      expect(await h.unit.renderJob.runOnce()).toEqual({ ok: true, value: { processed: 0 } });
      h.clock.advance(10 * MINUTE);
    }
    expect(await h.unit.renderJob.runOnce()).toEqual({ ok: true, value: { processed: 0 } });
    expect(await read(h, async (tx) => ok(await tx.renderGaveUp(3)))).toBe(1);
  });
});

describe("the store-closed switch (reliability-design section 8)", () => {
  it("makes every job do nothing", async () => {
    const h = await decided();
    await handOver(h);
    const orphan = `bills/${tbl("CLOSED")}/page-01.png`;
    h.files.seed(orphan, Uint8Array.of(1));
    h.clock.advance(8 * DAY);
    const before = h.files.keys();
    expect(await sweep(h, true)).toEqual({ ok: true, value: { processed: 0 } });
    expect(
      await runWithdrawalRetry({
        store: h.store,
        files: h.files,
        clock: h.clock,
        storeClosed: true,
      }),
    ).toEqual({ ok: true, value: { processed: 0 } });
    const closed = bolt25Scenario({ storeClosed: true });
    expect(await closed.unit.renderJob.runOnce()).toEqual({ ok: true, value: { processed: 0 } });
    expect(closed.unit.jobs.map((j) => j.name)).toEqual([
      "test-set-quarantine-sweep",
      "test-set-withdrawal-retry",
      "test-set-render",
      "test-set-promotion-settle",
      "test-set-export-build",
    ]);
    for (const job of closed.unit.jobs)
      expect(await job.run()).toEqual({ ok: true, value: { processed: 0 } });
    expect(h.files.keys()).toEqual(before);
  });
});
