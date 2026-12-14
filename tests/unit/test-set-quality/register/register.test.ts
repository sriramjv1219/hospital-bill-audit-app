// Registration, consents, the residency decision and the coverage report (code-generation Steps 17
// and 20; S1 to S3; BR1.1 to BR1.6, BR3.1, BR3.2, BR9.6, BR10.1, BR10.2, BR11.4, BR11.5; NFR7.12).
// In-memory store, fake rules-access. Synthetic data only.
import type { ContributorConsentId, StaffSessionId, TestBillId } from "@/contracts/types/ids";
import { okVoid } from "@/contracts/server/errors/result";
import { SYNTHETIC_NOTICE } from "@/contracts/server/vocabulary/testSet";
import { SYNTHETIC_NOTICE as RUNNER_NOTICE } from "@/units/accuracy-runner/shared/manifest";
import { SYNTHETIC_NOTICE as GENERATOR_NOTICE } from "@/scripts/synthetic-bills/testset/writer";
import { createTestSetQuality } from "@/units/test-set-quality";
import {
  ADMIN,
  COVERAGE,
  decide,
  newConsent,
  OPS_A,
  registerConsented,
  scenario,
  SUPPORT,
  syntheticBill,
} from "../scenario";

const SESSION = "sts_STEPUPAAAAAAAAAAAAAAAA" as StaffSessionId;

function setOf(count: number) {
  const bills = Array.from({ length: count }, (_, i) => syntheticBill(i));
  return {
    staffId: OPS_A,
    manifest: {
      schemaVersion: 1 as const,
      notice: SYNTHETIC_NOTICE,
      testBillIds: bills.map((b) => b.testBillId),
    },
    bills,
  };
}

describe("the synthetic notice", () => {
  it("is the same string in contracts, the accuracy runner and the generator", () => {
    expect(SYNTHETIC_NOTICE).toBe(RUNNER_NOTICE);
    expect(SYNTHETIC_NOTICE).toBe(GENERATOR_NOTICE);
  });
});

describe("registering synthetic bills (W2; BR1.5, BR1.6)", () => {
  it("S1 a 40-bill synthetic set is registered in the set, each with its fingerprint, and counted against 300", async () => {
    const h = scenario();
    const input = setOf(40);
    const r = await h.unit.registerSyntheticSet(input);
    expect(r).toEqual({ ok: true, value: { registered: 40 } });
    const keys = await h.store.transaction("app", async (tx) => ({
      ok: true as const,
      value: await Promise.all(input.bills.map((b) => tx.answerKey(b.testBillId))),
    }));
    expect(keys.ok && keys.value.every((k) => k?.fingerprint.length === 64)).toBe(true);
    const report = await h.unit.coverageReport({ staffId: ADMIN });
    expect(report.ok).toBe(true);
    if (report.ok) expect(JSON.stringify(report.value)).toContain("40");
    const listed = await h.unit.listTestBills({ staffId: OPS_A, limit: 200 });
    expect(listed.ok && listed.value.rows.every((b) => b.state === "in-set")).toBe(true);
  });

  it("is all or nothing: a bill already registered refuses the whole set", async () => {
    const h = scenario();
    const one = syntheticBill(3);
    expect(
      (await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...one })).ok,
    ).toBe(true);
    const r = await h.unit.registerSyntheticSet(setOf(5));
    expect(r.ok ? undefined : r.error.code).toBe("VALIDATION_FAILED");
    const listed = await h.unit.listTestBills({ staffId: OPS_A });
    expect(listed.ok && listed.value.rows).toHaveLength(1);
  });

  it("refuses a manifest without the synthetic notice, with a repeat, or not matching its bills", async () => {
    const h = scenario();
    const wrongNotice = setOf(2);
    wrongNotice.manifest.notice = "real bills";
    const repeat = setOf(2);
    repeat.manifest.testBillIds = [repeat.bills[0]!.testBillId, repeat.bills[0]!.testBillId];
    const missing = setOf(2);
    missing.manifest.testBillIds = [missing.bills[0]!.testBillId];
    const extra = setOf(2);
    extra.bills = [extra.bills[0]!];
    for (const input of [wrongNotice, repeat, missing, extra]) {
      const r = await h.unit.registerSyntheticSet(input);
      expect(r.ok ? undefined : r.error.code).toBe("VALIDATION_FAILED");
    }
  });

  it("registers one synthetic bill in the set without a residency decision", async () => {
    const h = scenario();
    const one = syntheticBill(0);
    const r = await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...one });
    expect(r).toEqual({ ok: true, value: { testBillId: one.testBillId } });
    const read = await h.unit.readTestBill({ staffId: ADMIN, testBillId: one.testBillId });
    expect(read.ok && read.value).toMatchObject({
      source: "synthetic",
      state: "in-set",
      pages: [],
    });
  });
});

describe("registering consented bills (W1; BR1.1 to BR1.4, BR3.1, BR3.2)", () => {
  it("S2 a consented bill with no decision in force is REAL_BILLS_NOT_ALLOWED and nothing is stored", async () => {
    const h = scenario();
    const r = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: newConsent(),
      coverage: COVERAGE,
    });
    expect(r.ok ? undefined : r.error.code).toBe("REAL_BILLS_NOT_ALLOWED");
    const listed = await h.unit.listTestBills({ staffId: OPS_A });
    expect(listed.ok && listed.value.rows).toEqual([]);
    const consents = await h.store.transaction("app", async (tx) => ({
      ok: true as const,
      value: await tx.consentByCode("SYNREF0001"),
    }));
    expect(consents.ok && consents.value).toBeUndefined();
  });

  it("S3 a public-post source is VALIDATION_FAILED; a beta source here is refused too", async () => {
    const h = scenario();
    await decide(h);
    const publicPost = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "public-post",
      consent: newConsent(),
      coverage: COVERAGE,
    } as never);
    expect(publicPost.ok ? undefined : publicPost.error.code).toBe("VALIDATION_FAILED");
    const beta = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "beta",
      consent: newConsent(),
      coverage: COVERAGE,
    });
    expect(beta.ok ? undefined : beta.error.code).toBe("VALIDATION_FAILED");
  });

  it("registers a consented bill awaiting the check, with a new consent and then with that same consent", async () => {
    const h = scenario();
    await decide(h);
    const first = await registerConsented(h);
    const read = await h.unit.readTestBill({ staffId: OPS_A, testBillId: first });
    expect(read.ok && read.value.state).toBe("awaiting-check");
    // Staff reads never show the consent or its reference code (BR11.4).
    expect(JSON.stringify(read)).not.toMatch(/SYNREF|ccn_/);
    const stored = await h.store.transaction("app", async (tx) => ({
      ok: true as const,
      value: await tx.bill(first),
    }));
    const consentId = stored.ok ? stored.value?.contributorConsentId : undefined;
    expect(consentId).toBeDefined();
    const again = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: { existing: consentId! },
      coverage: COVERAGE,
    });
    expect(again.ok).toBe(true);
  });

  it("refuses a reference code already used, an unknown consent and a withdrawn consent", async () => {
    const h = scenario();
    await decide(h);
    const consent = newConsent();
    const input = { staffId: OPS_A, source: "consented" as const, consent, coverage: COVERAGE };
    expect((await h.unit.registerTestBill(input)).ok).toBe(true);
    const reused = await h.unit.registerTestBill(input);
    expect(reused.ok ? undefined : reused.error.code).toBe("VALIDATION_FAILED");
    const unknown = await h.unit.registerTestBill({
      ...input,
      consent: { existing: "ccn_UNKNOWNAAAAAAAAAAAAAAA" as never },
    });
    expect(unknown.ok ? undefined : unknown.error.code).toBe("NOT_FOUND");
    const withdrawnId = "ccn_WITHDRAWNAAAAAAAAAAAAA" as ContributorConsentId;
    const stored = await h.store.transaction("app", async (tx) => {
      await tx.insertConsent({
        contributorConsentId: withdrawnId,
        consentKind: "personal-network-written",
        referenceCode: "SYNWITHDRAWN1",
        givenOn: "2026-12-01",
        collectedBy: OPS_A,
        withdrawnAt: "2026-12-12T00:00:00.000Z",
      });
      return okVoid();
    });
    expect(stored.ok).toBe(true);
    const withdrawn = await h.unit.registerTestBill({
      ...input,
      consent: { existing: withdrawnId },
    });
    expect(withdrawn.ok ? undefined : withdrawn.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a reference code that is not 6 to 16 letters and digits, and any unlisted field", async () => {
    const h = scenario();
    await decide(h);
    const short = newConsent();
    short.new.referenceCode = "AB12";
    const r = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: short,
      coverage: COVERAGE,
    });
    expect(r.ok ? undefined : r.error.code).toBe("VALIDATION_FAILED");
    const unlisted = await h.unit.registerTestBill({
      staffId: OPS_A,
      source: "consented",
      consent: { new: { ...newConsent().new, phone: "000" } },
      coverage: COVERAGE,
    } as never);
    expect(unlisted.ok ? undefined : unlisted.error.code).toBe("UNLISTED_FIELD");
  });
});

describe("roles and the access log (BR11.1, BR11.2, BR11.5)", () => {
  it("lets only ops register, and support read nothing", async () => {
    const h = scenario();
    const one = syntheticBill(0);
    const byAdmin = await h.unit.registerTestBill({ staffId: ADMIN, source: "synthetic", ...one });
    expect(byAdmin.ok ? undefined : byAdmin.error.code).toBe("ROLE_DENIED");
    for (const read of [
      h.unit.listTestBills({ staffId: SUPPORT }),
      h.unit.coverageReport({ staffId: SUPPORT }),
      h.unit.readTestBill({ staffId: SUPPORT, testBillId: one.testBillId }),
      h.unit.readResidencyDecision({ staffId: SUPPORT }),
    ]) {
      const r = await read;
      expect(r.ok ? undefined : r.error.code).toBe("ROLE_DENIED");
    }
  });

  it("writes one access-log entry per staff read and write, before any data is read", async () => {
    const h = scenario();
    const one = syntheticBill(0);
    await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...one });
    await h.unit.readTestBill({ staffId: ADMIN, testBillId: one.testBillId });
    await h.unit.listTestBills({ staffId: ADMIN });
    expect(h.access.entries).toEqual([
      { staffId: OPS_A, action: "write", targetType: "test-bill" },
      { staffId: ADMIN, action: "read", targetType: "test-bill", targetId: one.testBillId },
      { staffId: ADMIN, action: "list", targetType: "test-bill" },
    ]);
  });

  it("answers STORE_UNAVAILABLE and reads nothing when the access log cannot be written", async () => {
    const h = scenario();
    h.access.logFails = true;
    const r = await h.unit.listTestBills({ staffId: OPS_A });
    expect(r.ok ? undefined : r.error.code).toBe("STORE_UNAVAILABLE");
  });

  it("answers STORE_UNAVAILABLE for every operation when the store is closed", async () => {
    const h = scenario({ storeClosed: true });
    const r = await h.unit.coverageReport({ staffId: OPS_A });
    expect(r.ok ? undefined : r.error.code).toBe("STORE_UNAVAILABLE");
    expect(h.access.calls).toHaveLength(0);
  });
});

describe("the residency decision (W11; BR10.1, BR10.2; NFR7.12)", () => {
  it("needs ops with step-up, and is refused ALREADY_IN_FORCE when one is in force", async () => {
    const h = scenario();
    const input = {
      staffId: OPS_A,
      staffSessionId: SESSION,
      decidedOn: "2026-12-10",
      summary: "made-up decision",
      whereRecorded: "made-up minutes",
    };
    const noStepUp = await h.unit.recordResidencyDecision(input);
    expect(noStepUp.ok ? undefined : noStepUp.error.code).toBe("STEP_UP_REQUIRED");
    h.access.steppedUp.add(SESSION);
    const byAdmin = await h.unit.recordResidencyDecision({ ...input, staffId: ADMIN });
    expect(byAdmin.ok ? undefined : byAdmin.error.code).toBe("ROLE_DENIED");
    const recorded = await h.unit.recordResidencyDecision(input);
    expect(recorded.ok).toBe(true);
    const again = await h.unit.recordResidencyDecision(input);
    expect(again.ok ? undefined : again.error.code).toBe("ALREADY_IN_FORCE");
    const view = await h.unit.readResidencyDecision({ staffId: OPS_A });
    expect(view.ok && view.value).toMatchObject({ inForce: true, decidedOn: "2026-12-10" });
  });

  it("reads 'not in force' before any decision", async () => {
    const h = scenario();
    expect(await h.unit.readResidencyDecision({ staffId: OPS_A })).toEqual({
      ok: true,
      value: { inForce: false },
    });
  });

  it("refuses a test-setup decision in production, and at a production start-up", async () => {
    const h = scenario({ nodeEnv: "production" });
    const refused = await h.unit.recordTestSetupDecision(OPS_A);
    expect(refused.ok ? undefined : refused.error.code).toBe("VALIDATION_FAILED");
    const local = scenario();
    await decide(local);
    expect((await local.unit.recordTestSetupDecision(OPS_A)).ok).toBe(false);
    expect((await local.unit.checkStartup(false)).ok).toBe(true);
    const prod = createTestSetQuality({ ...local.unit.deps, nodeEnv: "production" });
    const start = await prod.checkStartup(false);
    expect(start.ok ? undefined : start.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a start-up with the beta hand-over on before a decision exists", async () => {
    const h = scenario();
    const start = await h.unit.checkStartup(true);
    expect(start.ok ? undefined : start.error.code).toBe("VALIDATION_FAILED");
  });
});

describe("listing and reading (performance design 4)", () => {
  it("pages the register by keyset and refuses an unknown bill", async () => {
    const h = scenario();
    await h.unit.registerSyntheticSet(setOf(5));
    const first = await h.unit.listTestBills({ staffId: OPS_A, limit: 2 });
    expect(first.ok && first.value.rows).toHaveLength(2);
    const next = first.ok ? first.value.next : undefined;
    expect(next).toBeDefined();
    const second = await h.unit.listTestBills({
      staffId: OPS_A,
      limit: 10,
      after: next as TestBillId,
    });
    expect(second.ok && second.value.rows).toHaveLength(3);
    expect(second.ok && second.value.next).toBeUndefined();
    const missing = await h.unit.readTestBill({
      staffId: OPS_A,
      testBillId: "tbl_MISSINGAAAAAAAAAAAAAAA" as TestBillId,
    });
    expect(missing.ok ? undefined : missing.error.code).toBe("NOT_FOUND");
  });
});
