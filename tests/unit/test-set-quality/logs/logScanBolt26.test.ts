// Step 51: the log scan over every Bolt 26 path (BR11.4, BR11.6; NFR8.1): canaries planted in a
// label's cells, a reconciliation reason, a page's bytes and a refused C5 file never appear in a
// log line through the import, the promotion and its settle job, the dashboard, the export start,
// build and parts, and the export job. Logs carry IDs, codes, counts and durations only.
import { ok } from "@/contracts/server/errors/result";
import { CANARY_VALUES } from "@/scripts/synthetic-bills/canaries";
import { billPageKey } from "@/units/test-set-quality/files/keys";
import { captureLogs } from "../../contracts/harness/logCapture";
import { c5File, CAL_01, SESSION_A } from "../bolt26";
import { ADMIN, decide, inSetBill, labelFor, OPS_A, scenario } from "../scenario";

const MIN = 60_000;

it("keeps canaries out of every Bolt 26 log line", async () => {
  const logs = captureLogs();
  try {
    const h = scenario({ setCheckLiveTimeoutMs: 10 });
    h.access.steppedUp.add(SESSION_A);
    await decide(h);
    const id = await inSetBill(h);
    // Both labels carry canaries in their cells; the reconciliation reason carries one too.
    const label = structuredClone(labelFor(id));
    label.pageLines[0]!.lines[0]!.cells[0]!.text = CANARY_VALUES.join(" ").slice(0, 200);
    for (const staffId of [OPS_A, ADMIN]) {
      expect((await h.unit.submitLabels({ staffId, testBillId: id, labels: label })).ok).toBe(true);
      h.clock.advance(1000);
    }
    expect(
      (
        await h.unit.reconcile({
          staffId: ADMIN,
          testBillId: id,
          resolution: { settlements: [] },
          reason: `made-up ${CANARY_VALUES[0]}`,
        })
      ).ok,
    ).toBe(true);
    // A page whose bytes carry the canaries.
    await h.store.transaction("app", async (tx) => {
      const page = (await tx.billFiles(id))[0]!;
      const bytes = new TextEncoder().encode(CANARY_VALUES.join(" | "));
      h.files.seed(billPageKey(id, page.pageNumber, "png"), bytes);
      await tx.deleteBillFiles(id, "redacted");
      await tx.insertBillFile({ ...page, sizeBytes: bytes.byteLength });
      return ok(undefined);
    });

    // A refused file with a canary in an unlisted field, then a run, its promotion and settling.
    await h.unit.importAccuracyRun({
      staffId: OPS_A,
      file: { ...c5File([id]), patientName: CANARY_VALUES[0] },
    });
    const run = await h.unit.importAccuracyRun({ staffId: OPS_A, file: c5File([id]) });
    if (!run.ok) throw new Error(run.error.code);
    h.access.live = () => new Promise(() => undefined);
    await h.unit.promote({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      checkId: CAL_01,
      accuracyRunId: run.value.accuracyRunId,
    });
    h.clock.advance(2 * MIN);
    for (const job of h.unit.jobs) await job.run();
    await h.unit.dashboard({ staffId: ADMIN });

    // The export: start, build, every part, a read after the download.
    const started = await h.unit.startExport({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      testBillIds: [id],
    });
    if (!started.ok) throw new Error(started.error.code);
    await h.unit.exportJob.runOnce();
    await h.unit.exportJob.idle();
    const part = await h.unit.readExportPart({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      exportId: started.value.exportId,
      part: 1,
    });
    if (!part.ok) throw new Error(part.error.code);
    expect(new TextDecoder().decode(part.value.bytes)).toContain(CANARY_VALUES[0]);
    await part.value.onComplete();
    await h.unit.readExport({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      exportId: started.value.exportId,
    });

    const raw = logs.raw();
    expect(raw).toContain("test-set.export");
    expect(raw).toContain("test-set.promotion");
    expect(raw).toContain("test-set.run-imported");
    for (const canary of CANARY_VALUES) expect(raw).not.toContain(canary);
  } finally {
    logs.stop();
  }
});
