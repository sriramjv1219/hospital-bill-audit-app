// Step 35: the log scan over every Bolt 25 path (BR3.3, BR11.4, BR11.6; NFR8.1): canaries planted
// in a beta original and in a written consent's reference code, and the generated beta code,
// never appear in a log line through the hand-over, the quarantine view, the redaction, both
// withdrawals, the three jobs and the restore. Logs carry IDs, codes, counts and durations only.
import type { StaffSessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { CANARY_VALUES } from "@/scripts/synthetic-bills/canaries";
import { runQuarantineSweep } from "@/units/test-set-quality/jobs/quarantineSweep";
import { runWithdrawalRetry } from "@/units/test-set-quality/jobs/withdrawalRetry";
import { captureLogs } from "../../contracts/harness/logCapture";
import { decided, handOver, DAY, ORIGINALS } from "../bolt25";
import { COVERAGE, fixture, OPS_A, OPS_B, uploadPage } from "../scenario";

const SESSION = "sts_CANARYBOLTTWENTYFIVEAA" as StaffSessionId;
const REFERENCE_CANARY = "CANARYREF2525";

/** A made-up original whose bytes carry every canary after a valid signature. */
function canaryOriginal(): Uint8Array {
  const png = ORIGINALS.png();
  const text = new TextEncoder().encode(CANARY_VALUES.join(" | "));
  const out = new Uint8Array(png.byteLength + text.byteLength);
  out.set(png);
  out.set(text, png.byteLength);
  return out;
}

it("keeps canaries and reference codes out of every Bolt 25 log line", async () => {
  const logs = captureLogs();
  try {
    const h = await decided();
    h.access.steppedUp.add(SESSION);
    // Hand-over, retry, quarantine view and redaction.
    const beta = await handOver(h, canaryOriginal());
    await handOver(h, canaryOriginal());
    await h.unit.listQuarantine({ staffId: OPS_A });
    await h.unit.readQuarantinePage({ staffId: OPS_A, testBillId: beta.testBillId, page: 1 });
    await uploadPage(h, beta.testBillId, 1, fixture("pages/page-01.png"), "png");
    await h.unit.completeRedaction({
      staffId: OPS_A,
      testBillId: beta.testBillId,
      coverage: COVERAGE,
    });
    // A written consent with a canary code, withdrawn by that code.
    const registered = await h.unit.registerTestBill({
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
    expect(registered.ok).toBe(true);
    await h.unit.withdrawByReferenceCode({
      staffId: OPS_B,
      staffSessionId: SESSION,
      referenceCode: REFERENCE_CANARY,
    });
    await h.unit.withdraw({
      staffId: OPS_A,
      testBillId: beta.testBillId,
      referenceCode: beta.referenceCode,
    });
    // A refusal, the jobs and the restore.
    await h.unit.withdrawByReferenceCode({ staffId: OPS_A, referenceCode: REFERENCE_CANARY });
    const second = await handOver(h, ORIGINALS.jpeg());
    h.clock.advance(8 * DAY);
    const deps = { store: h.store, files: h.files, clock: h.clock };
    await runQuarantineSweep(deps);
    await runWithdrawalRetry(deps);
    await h.unit.renderJob.runOnce();
    await h.unit.renderJob.idle();
    await h.unit.restore({ backupAt: new Date(h.clock.now()).toISOString(), accessLogLines: [] });
    expect(
      await h.store.transaction("app", async (tx) => ok(await tx.bill(second.testBillId))),
    ).toEqual({ ok: true, value: undefined });

    const raw = logs.raw();
    expect(raw.length).toBeGreaterThan(0);
    for (const canary of [
      ...CANARY_VALUES,
      REFERENCE_CANARY,
      beta.referenceCode,
      second.referenceCode,
    ]) {
      expect(raw).not.toContain(canary);
    }
    for (const line of logs.lines()) {
      expect(Object.keys(line).every((k) => !/^(reason|message|text|value|summary)$/.test(k))).toBe(
        true,
      );
    }
    const events = new Set(logs.lines().map((l) => l.event));
    for (const event of [
      "test-set.beta-accepted",
      "test-set.redaction-saved",
      "test-set.withdrawn",
      "test-set.job",
      "test-set.gauges",
    ]) {
      expect(events).toContain(event);
    }
  } finally {
    logs.stop();
  }
});
