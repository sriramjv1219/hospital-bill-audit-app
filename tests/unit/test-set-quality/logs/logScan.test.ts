// The log scan over every Bolt 24 operation (code-generation Step 20; BR11.4; NFR8.1, NFR8.6):
// canary strings planted in pages, labels, consents, decisions and settlements never appear in a
// log line, on success, on a refusal or on a fault. Logs carry IDs, codes, counts and durations only.
import { CANARIES, CANARY_VALUES } from "@/scripts/synthetic-bills/canaries";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import type { StaffSessionId } from "@/contracts/types/ids";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import {
  ADMIN,
  COVERAGE,
  decide,
  fixture,
  labelFor,
  OPS_A,
  OPS_B,
  registerConsented,
  scenario,
  syntheticBill,
  uploadPage,
} from "../scenario";
import { pagesOf } from "../fixtures/envelopes";

const REFERENCE_CANARY = "CANARYREF7791";

/** A PNG page whose made-up bytes carry every canary. */
function canaryPage(): Uint8Array {
  const png = fixture("pages/page-01.png");
  const text = new TextEncoder().encode(CANARY_VALUES.join(" | "));
  const out = new Uint8Array(png.byteLength + text.byteLength);
  out.set(png);
  out.set(text, png.byteLength);
  return out;
}

function scan(logs: CapturedLogs) {
  const raw = logs.raw();
  expect(raw.length).toBeGreaterThan(0);
  for (const canary of [...CANARY_VALUES, REFERENCE_CANARY]) expect(raw).not.toContain(canary);
  for (const line of logs.lines()) {
    // Only the allow-listed shapes: no free text field beyond the stack of a fault.
    expect(Object.keys(line).every((k) => !/^(reason|message|text|value|summary)$/.test(k))).toBe(
      true,
    );
  }
}

describe("log scan over every Bolt 24 operation", () => {
  let logs: CapturedLogs;
  beforeEach(() => {
    logs = captureLogs();
  });
  afterEach(() => logs.stop());

  it("keeps canaries out of the logs on the happy path through all Bolt 24 operations", async () => {
    const h = scenario();
    const session = "sts_CANARYSESSIONAAAAAAAAA" as StaffSessionId;
    h.access.steppedUp.add(session);
    await h.unit.recordResidencyDecision({
      staffId: OPS_A,
      staffSessionId: session,
      decidedOn: "2026-12-10",
      summary: CANARIES.phone,
      whereRecorded: CANARIES.address,
    });
    await h.unit.readResidencyDecision({ staffId: OPS_A });
    const reg = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: {
        new: {
          consentKind: "personal-network-written",
          givenOn: "2026-12-01",
          referenceCode: REFERENCE_CANARY,
          collectedBy: OPS_A,
        },
      },
      coverage: COVERAGE,
    });
    if (!reg.ok) throw new Error(reg.error.code);
    const id = reg.value.testBillId;
    const page = canaryPage();
    for (const n of pagesOf(0)) expect((await uploadPage(h, id, n, page, "png")).ok).toBe(true);
    await h.unit.readPage({ staffId: ADMIN, testBillId: id, page: 1 });
    await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId: id,
      outcome: "no-identifier",
    });
    const first = labelFor(id);
    first.pageLines[0]!.lines[0]!.cells[0]!.text = CANARIES.patientName;
    (first.labelledBill.billDocuments as { billNumber: string }[])[0]!.billNumber =
      CANARIES.policyNumber;
    const second = labelFor(id);
    second.pageLines[0]!.lines[0]!.cells[0]!.text = CANARIES.lineDescription;
    expect((await h.unit.submitLabels({ staffId: OPS_A, testBillId: id, labels: first })).ok).toBe(
      true,
    );
    expect((await h.unit.submitLabels({ staffId: ADMIN, testBillId: id, labels: second })).ok).toBe(
      true,
    );
    await h.unit.readLabellingData({ staffId: OPS_A, testBillId: id });
    await h.unit.readLabels({ staffId: OPS_A, testBillId: id });
    const diffs = await h.unit.readDifferences({ staffId: OPS_A, testBillId: id });
    const settlements = diffs.ok
      ? diffs.value.differences.map((d) => ({
          differenceKey: d.differenceKey,
          resolution: "second-label" as const,
          reason: CANARIES.address,
        }))
      : [];
    expect(settlements.length).toBeGreaterThan(0);
    const reconciled = await h.unit.reconcile({
      staffId: OPS_A,
      testBillId: id,
      resolution: { settlements },
      reason: CANARIES.age,
    });
    expect(reconciled.ok).toBe(true);
    const synthetic = syntheticBill(0);
    await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...synthetic });
    await h.unit.listTestBills({ staffId: ADMIN });
    await h.unit.readTestBill({ staffId: ADMIN, testBillId: id });
    await h.unit.coverageReport({ staffId: ADMIN });
    scan(logs);
    const operations = new Set(
      logs
        .lines()
        .map((l) => l.testSetOperation)
        .filter(Boolean),
    );
    expect(operations.size).toBeGreaterThanOrEqual(15);
  });

  it("keeps canaries out of the logs on refusals and faults", async () => {
    const h = scenario({
      validateLabelledBill: () => {
        throw new Error(`validator fault ${CANARIES.patientName}`);
      },
    });
    await decide(h);
    // Refusals carrying canaries in their input.
    await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: {
        new: {
          consentKind: "personal-network-written",
          givenOn: "2026-12-01",
          referenceCode: CANARIES.uhid,
          collectedBy: OPS_A,
        },
      },
      coverage: COVERAGE,
    });
    await h.unit.registerTestBill({ staffId: OPS_A, [CANARIES.phone]: 1 } as never);
    const id = await registerConsented(h);
    const created = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 1,
      format: "pdf",
      totalBytes: CHUNK_SIZE,
      chunkCount: 1,
    });
    if (created.ok) {
      await h.unit.putChunk({
        staffId: OPS_A,
        testBillId: id,
        uploadId: created.value.uploadId,
        n: 1,
        bytes: new TextEncoder().encode(CANARIES.address),
      });
    }
    await uploadPage(h, id, 1, canaryPage(), "pdf");
    for (const n of pagesOf(0)) await uploadPage(h, id, n, canaryPage(), "png");
    await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId: id,
      outcome: "no-identifier",
    });
    // A fault inside a transaction is the store's STORE_UNAVAILABLE; one outside it (here the
    // renderer) is logged as INTERNAL with its message replaced by the event name.
    const inTx = await h.unit.submitLabels({
      staffId: OPS_A,
      testBillId: id,
      labels: labelFor(id),
    });
    expect(inTx.ok ? undefined : inTx.error.code).toBe("STORE_UNAVAILABLE");
    const other = await registerConsented(h);
    h.renderer.next = () => {
      throw new Error(`renderer fault ${CANARIES.lineDescription}`);
    };
    const fault = await uploadPage(h, other, 1, fixture("pages/page-01.pdf"), "pdf");
    expect(fault.ok ? undefined : fault.error.code).toBe("INTERNAL");
    scan(logs);
    expect(logs.lines().some((l) => l.code === "INTERNAL")).toBe(true);
  });
});
