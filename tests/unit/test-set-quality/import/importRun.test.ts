// Importing accuracy runs and reading them (code-generation Steps 48 and 51; S8; BR7.1 to BR7.5;
// AC9.3.2). In-memory store, fake rules-access and clock. Synthetic data only.
import { ok } from "@/contracts/server/errors/result";
import { fileFingerprint } from "@/units/test-set-quality/import/importRun";
import { c5File, codeOf, detailsOf, imported } from "../bolt26";
import { syntheticSet } from "../bolt25";
import { ADMIN, decide, OPS_A, registerConsented, scenario, SUPPORT } from "../scenario";

async function withBills() {
  const h = scenario();
  await decide(h);
  const real = await registerConsented(h);
  const synthetic = (await syntheticSet(h))[0]!;
  return { h, real, synthetic };
}

const runsIn = async (h: ReturnType<typeof scenario>) =>
  (await h.store.transaction("app", async (tx) => ok(await tx.runs()))) as {
    ok: true;
    value: unknown[];
  };

describe("importing an accuracy run (W8; BR7.1 to BR7.4)", () => {
  it("imports a valid run once, keeping IDs, scores and the file's fingerprint only", async () => {
    const { h, real, synthetic } = await withBills();
    const file = c5File([real, synthetic]);
    const r = await h.unit.importAccuracyRun({ staffId: OPS_A, file });
    expect(r.ok).toBe(true);
    const stored = await runsIn(h);
    expect(stored.value).toHaveLength(1);
    expect(stored.value[0]).toMatchObject({
      runId: "run-synthetic-a",
      fileSha256: fileFingerprint(file),
      importedBy: OPS_A,
    });
    expect(codeOf(await h.unit.importAccuracyRun({ staffId: OPS_A, file }))).toBe(
      "ALREADY_IMPORTED",
    );
    expect((await runsIn(h)).value).toHaveLength(1);
  });

  it("reads the version first: an unknown version beats every other fault", async () => {
    const { h, real } = await withBills();
    const file = { ...c5File([real]), schemaVersion: 2, extra: "x", serviceApproved: "no" };
    expect(codeOf(await h.unit.importAccuracyRun({ staffId: OPS_A, file }))).toBe(
      "SCHEMA_VERSION_UNKNOWN",
    );
  });

  it("then the strict schema: an unlisted field, then a bad value; nothing is stored", async () => {
    const { h, real } = await withBills();
    const unlisted = { ...c5File([real]), patientName: "Synthetic Person" };
    expect(codeOf(await h.unit.importAccuracyRun({ staffId: OPS_A, file: unlisted }))).toBe(
      "UNLISTED_FIELD",
    );
    const bad = c5File([real], { lineAccuracyPdf: 1.5 });
    expect(codeOf(await h.unit.importAccuracyRun({ staffId: OPS_A, file: bad }))).toBe(
      "VALIDATION_FAILED",
    );
    expect((await runsIn(h)).value).toHaveLength(0);
  });

  it("then the bills: an unregistered bill is RUN_BILLS_INVALID naming its ID", async () => {
    const { h, real } = await withBills();
    const unknown = "tbl_SyntheticUnknownBill01" as typeof real;
    const r = await h.unit.importAccuracyRun({ staffId: OPS_A, file: c5File([real, unknown]) });
    expect(codeOf(r)).toBe("RUN_BILLS_INVALID");
    expect(detailsOf(r)).toEqual({ testBillIds: [unknown] });
    expect((await runsIn(h)).value).toHaveLength(0);
  });

  it("S8 a bill withdrawn before the run's date is RUN_BILLS_INVALID; one withdrawn after is accepted (AC9.3.2)", async () => {
    const { h, real } = await withBills();
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: real })).ok).toBe(true);
    const after = c5File([real], { ranAt: "2026-12-14T10:00:00.000Z", runId: "run-after" });
    const refused = await h.unit.importAccuracyRun({ staffId: OPS_A, file: after });
    expect(codeOf(refused)).toBe("RUN_BILLS_INVALID");
    expect(detailsOf(refused)).toEqual({ testBillIds: [real] });
    const before = c5File([real], { ranAt: "2026-12-12T10:00:00.000Z", runId: "run-before" });
    expect((await h.unit.importAccuracyRun({ staffId: OPS_A, file: before })).ok).toBe(true);
  });

  it("refuses SERVICE_NOT_APPROVED for a run naming a real bill read on an unapproved service", async () => {
    const { h, real, synthetic } = await withBills();
    const unapproved = c5File([real, synthetic], { serviceApproved: false });
    expect(codeOf(await h.unit.importAccuracyRun({ staffId: OPS_A, file: unapproved }))).toBe(
      "SERVICE_NOT_APPROVED",
    );
    // A synthetic-only run needs no approval.
    const syntheticOnly = c5File([synthetic], { serviceApproved: false, runId: "run-syn" });
    expect((await h.unit.importAccuracyRun({ staffId: OPS_A, file: syntheticOnly })).ok).toBe(true);
  });

  it("is ops only: a domain admin and support are ROLE_DENIED before the file is read", async () => {
    const { h, real } = await withBills();
    const file = { schemaVersion: 99 };
    expect(codeOf(await h.unit.importAccuracyRun({ staffId: ADMIN, file }))).toBe("ROLE_DENIED");
    expect(codeOf(await h.unit.importAccuracyRun({ staffId: SUPPORT, file }))).toBe("ROLE_DENIED");
    expect(
      codeOf(await h.unit.importAccuracyRun({ staffId: OPS_A, file: c5File([real]), extra: 1 })),
    ).toBe("UNLISTED_FIELD");
  });
});

describe("reading runs (BR7.5; AC9.3.2)", () => {
  it("lists runs newest first with their real and withdrawn bills; the scores stand after a withdrawal", async () => {
    const { h, real, synthetic } = await withBills();
    const older = await imported(h, [real, synthetic], {
      runId: "run-1",
      ranAt: "2026-12-10T10:00:00.000Z",
    });
    const newer = await imported(h, [synthetic], {
      runId: "run-2",
      ranAt: "2026-12-11T10:00:00.000Z",
    });
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: real })).ok).toBe(true);
    const list = await h.unit.listAccuracyRuns({ staffId: ADMIN });
    if (!list.ok) throw new Error(list.error.code);
    expect(list.value.runs.map((r) => r.accuracyRunId)).toEqual([newer, older]);
    expect(list.value.runs[1]).toMatchObject({
      bills: 2,
      realBills: 1,
      withdrawnSince: 1,
      lineAccuracyPdf: 0.97,
      checksMeasured: 2,
    });
    const one = await h.unit.readAccuracyRun({ staffId: ADMIN, accuracyRunId: older });
    expect(one.ok && one.value.perCheck).toHaveLength(2);
    expect(one.ok && one.value.withdrawnSince).toBe(1);
  });

  it("answers NOT_FOUND for an unknown run and ROLE_DENIED for support", async () => {
    const { h } = await withBills();
    const missing = "arn_SyntheticMissingRun001" as never;
    expect(codeOf(await h.unit.readAccuracyRun({ staffId: ADMIN, accuracyRunId: missing }))).toBe(
      "NOT_FOUND",
    );
    expect(codeOf(await h.unit.listAccuracyRuns({ staffId: SUPPORT }))).toBe("ROLE_DENIED");
  });
});
