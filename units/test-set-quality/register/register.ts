import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ContributorConsentId, StaffId, TestBillId } from "@/contracts/types/ids";
import type {
  CoverageReport,
  Page,
  ResidencyDecisionView,
  TestBillSummary,
} from "@/contracts/types/interfaces/units";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  ListTestBillsInput,
  RecordResidencyDecisionInput,
  RegisterSyntheticSetInput,
  RegisterTestBillInput,
  TestBillRefInput,
  TestSetStaffInput,
} from "@/contracts/server/schemas/operations";
import {
  SYNTHETIC_NOTICE,
  type TestBillSource,
  type TestBillState,
} from "@/contracts/server/vocabulary/testSet";
import { startupChecks } from "@/units/test-set-quality/config";
import { coverageReport } from "@/units/test-set-quality/model/coverage";
import type {
  ConsentRecord,
  ResidencyDecisionRecord,
  TestBillRecord,
} from "@/units/test-set-quality/model/entities";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import { canRegisterReal } from "@/units/test-set-quality/model/residency";
import { initialState } from "@/units/test-set-quality/model/stateMachine";
import {
  authorize,
  instantOf,
  LABELLERS,
  OPS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { BillListFilter, TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * Registration, consents, the residency decision and the coverage report (W1, W2, W11; BR1.1 to
 * BR1.6, BR3.1, BR3.2, BR9.6, BR10.1, BR10.2, BR11.4, BR11.5; code-generation Step 17). Every staff
 * read and write goes through `authorize` first, whose access-log entry rules-access writes.
 */

/** What registration needs. */
export interface RegisterDeps extends OperationDeps {
  readonly store: TestSetStore;
  /** `NODE_ENV` of this process: a test-setup decision is refused in production (NFR7.12). */
  readonly nodeEnv?: string;
}

/** A bill as staff read it: never its consent, reference code or file keys. */
export function summaryOf(bill: TestBillRecord, pages?: readonly number[]): TestBillSummary {
  return {
    testBillId: bill.testBillId,
    source: bill.source,
    state: bill.state,
    coverage: bill.coverage,
    registeredAt: bill.registeredAt,
    ...(pages ? { pages } : {}),
  };
}

/** W1: registers a consented bill (awaiting the check) or one synthetic bill (in the set). */
export function registerTestBill(
  deps: RegisterDeps,
  raw: unknown,
): Promise<Result<{ testBillId: TestBillId }>> {
  return runOperation(deps, "registerTestBill", async () => {
    const input = parse(RegisterTestBillInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "test-bill",
    });
    if (!allowed.ok) return allowed;
    if (i.source === "beta") {
      return fail("VALIDATION_FAILED", "beta bills arrive through the beta hand-over only");
    }
    const now = instantOf(deps.clock);
    if (i.source === "synthetic") {
      const answer = await deps.store.transaction("app", async (tx) => {
        await tx.insertBill({
          testBillId: i.testBillId,
          source: "synthetic",
          state: initialState("synthetic"),
          coverage: i.coverage,
          registeredBy: i.staffId,
          registeredAt: now,
        });
        await tx.insertAnswerKey({ testBillId: i.testBillId, ...i.answerKey });
        return ok({ testBillId: i.testBillId });
      });
      if (answer.ok)
        log("test-set.bill-registered", { count: 1, testBillId: answer.value.testBillId });
      return answer;
    }
    const testBillId = newId("TestBillId");
    const answer = await deps.store.transaction("app", async (tx) => {
      // BR1.3: no real bill before a residency decision is in force; nothing is stored.
      if (!canRegisterReal(await tx.decisionInForce())) {
        return fail("REAL_BILLS_NOT_ALLOWED", "no residency decision is in force");
      }
      let consentId: ContributorConsentId;
      if ("existing" in i.consent) {
        const consent = await tx.consent(i.consent.existing);
        if (!consent) return fail("NOT_FOUND", "no such consent");
        if (
          consent.withdrawnAt !== undefined ||
          consent.consentKind !== "personal-network-written"
        ) {
          return fail("VALIDATION_FAILED", "the consent cannot back a new bill");
        }
        consentId = consent.contributorConsentId;
      } else {
        const consent: ConsentRecord = {
          contributorConsentId: newId("ContributorConsentId"),
          consentKind: i.consent.new.consentKind,
          referenceCode: i.consent.new.referenceCode,
          givenOn: i.consent.new.givenOn,
          collectedBy: i.consent.new.collectedBy,
        };
        // A reference code already used is refused by the store (BR3.2).
        await tx.insertConsent(consent);
        consentId = consent.contributorConsentId;
      }
      await tx.insertBill({
        testBillId,
        source: "consented",
        state: initialState("consented"),
        contributorConsentId: consentId,
        coverage: i.coverage,
        registeredBy: i.staffId,
        registeredAt: now,
      });
      return ok({ testBillId });
    });
    if (answer.ok) log("test-set.bill-registered", { count: 1, testBillId });
    return answer;
  });
}

/** W2: registers a whole synthetic set, all or nothing (BR1.5, BR1.6). */
export function registerSyntheticSet(
  deps: RegisterDeps,
  raw: unknown,
): Promise<Result<{ registered: number }>> {
  return runOperation(deps, "registerSyntheticSet", async () => {
    const input = parse(RegisterSyntheticSetInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "test-bill",
    });
    if (!allowed.ok) return allowed;
    if (i.manifest.notice !== SYNTHETIC_NOTICE) {
      return fail("VALIDATION_FAILED", "manifest.notice is not the synthetic notice");
    }
    const listed = [...i.manifest.testBillIds];
    if (new Set(listed).size !== listed.length) {
      return fail("VALIDATION_FAILED", "manifest.testBillIds repeats a bill");
    }
    const given = i.bills.map((b) => b.testBillId);
    for (const [index, id] of given.entries()) {
      if (!listed.includes(id) || given.indexOf(id) !== index) {
        return fail("VALIDATION_FAILED", `bills[${index}].testBillId is not in the manifest once`);
      }
    }
    if (given.length !== listed.length) {
      return fail("VALIDATION_FAILED", "manifest.testBillIds names a bill with no entry");
    }
    const now = instantOf(deps.clock);
    const answer = await deps.store.transaction("app", async (tx) => {
      for (const [index, bill] of i.bills.entries()) {
        if (await tx.bill(bill.testBillId)) {
          return fail("VALIDATION_FAILED", `bills[${index}].testBillId is already registered`);
        }
        await tx.insertBill({
          testBillId: bill.testBillId,
          source: "synthetic",
          state: initialState("synthetic"),
          coverage: bill.coverage,
          registeredBy: i.staffId,
          registeredAt: now,
        });
        await tx.insertAnswerKey({ testBillId: bill.testBillId, ...bill.answerKey });
      }
      return ok({ registered: i.bills.length });
    });
    if (answer.ok) log("test-set.bill-registered", { count: answer.value.registered });
    return answer;
  });
}

function decisionRecord(
  i: { decidedOn: string; summary: string; whereRecorded: string; staffId: StaffId },
  origin: ResidencyDecisionRecord["origin"],
  now: string,
): ResidencyDecisionRecord {
  return {
    decisionId: newRecordId("decision"),
    decidedOn: i.decidedOn,
    summary: i.summary,
    whereRecorded: i.whereRecorded,
    recordedBy: i.staffId,
    recordedAt: now,
    origin,
  };
}

/** W11: ops with a recent second factor records the residency decision (BR10.1). */
export function recordResidencyDecision(
  deps: RegisterDeps,
  raw: unknown,
): Promise<Result<{ decisionId: string }>> {
  return runOperation(deps, "recordResidencyDecision", async () => {
    const input = parse(RecordResidencyDecisionInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "residency-decision",
      stepUp: { ...(i.staffSessionId ? { staffSessionId: i.staffSessionId } : {}) },
    });
    if (!allowed.ok) return allowed;
    const record = decisionRecord(i, "staff", instantOf(deps.clock));
    return deps.store.transaction("app", async (tx) => {
      if (await tx.decisionInForce()) return fail("ALREADY_IN_FORCE", "a decision is in force");
      await tx.insertDecision(record);
      return ok({ decisionId: record.decisionId });
    });
  });
}

/**
 * The test set-up hook (NFR7.12): records a decision with origin `test-setup` on a throwaway store,
 * so tests can exercise the real-bill paths with synthetic stand-in pages. Refused in production.
 * It has no route and no staff check: only the container's test wiring calls it.
 */
export async function recordTestSetupDecision(
  deps: RegisterDeps,
  staffId: StaffId,
): Promise<Result<{ decisionId: string }>> {
  const refused = startupChecks({
    nodeEnv: deps.nodeEnv,
    decisionOrigin: "test-setup",
    betaEnabled: false,
  });
  if (!refused.ok) return refused;
  const record = decisionRecord(
    {
      decidedOn: instantOf(deps.clock).slice(0, 10),
      summary: "test set-up decision",
      whereRecorded: "tests",
      staffId,
    },
    "test-setup",
    instantOf(deps.clock),
  );
  return deps.store.transaction("app", async (tx) => {
    if (await tx.decisionInForce()) return fail("ALREADY_IN_FORCE", "a decision is in force");
    await tx.insertDecision(record);
    return ok({ decisionId: record.decisionId });
  });
}

/** The launch start-up check against the store (NFR7.12, BR2.7). */
export async function checkStartup(
  deps: RegisterDeps,
  betaEnabled: boolean,
): Promise<Result<void>> {
  const decision = await deps.store.transaction("app", async (tx) =>
    ok(await tx.decisionInForce()),
  );
  if (!decision.ok) return decision;
  const checked = startupChecks({
    nodeEnv: deps.nodeEnv,
    decisionOrigin: decision.value?.origin,
    betaEnabled,
  });
  return checked.ok ? okVoid() : checked;
}

/** Whether a decision is in force, and its record (ops). */
export function readResidencyDecision(
  deps: RegisterDeps,
  raw: unknown,
): Promise<Result<ResidencyDecisionView>> {
  return runOperation(deps, "readResidencyDecision", async () => {
    const input = parse(TestSetStaffInput, raw);
    if (!input.ok) return input;
    const allowed = await authorize(deps, {
      staffId: input.value.staffId,
      roles: OPS,
      action: "read",
      targetType: "residency-decision",
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx): Promise<Result<ResidencyDecisionView>> => {
      const d = await tx.decisionInForce();
      if (!d) return ok({ inForce: false });
      return ok({
        inForce: true,
        decidedOn: d.decidedOn,
        summary: d.summary,
        whereRecorded: d.whereRecorded,
        recordedAt: d.recordedAt,
      });
    });
  });
}

/** A page of the register, by keyset (performance design 4). */
export function listTestBills(
  deps: RegisterDeps,
  raw: unknown,
): Promise<Result<Page<TestBillSummary>>> {
  return runOperation(deps, "listTestBills", async () => {
    const input = parse(ListTestBillsInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "list",
      targetType: "test-bill",
    });
    if (!allowed.ok) return allowed;
    const limit = i.limit ?? 50;
    const filter = listFilter(i);
    return deps.store.transaction("app", async (tx) => {
      const rows = await tx.listBills(i.after, limit + 1, filter);
      const shown = rows.slice(0, limit);
      const last = shown[shown.length - 1];
      const status = await tx.labelStatus(
        shown.map((b) => b.testBillId),
        i.staffId,
      );
      return ok({
        rows: shown.map((b) => ({
          ...summaryOf(b),
          labelling: status.get(b.testBillId) ?? { ownSubmitted: false, otherSubmitted: false },
        })),
        ...(rows.length > limit && last ? { next: last.testBillId } : {}),
      });
    });
  });
}

/** The store filter of the list's CN-IU7 fields; `realOnly` with `source` keeps their overlap. */
export function listFilter(i: {
  readonly staffId: StaffId;
  readonly state?: TestBillState;
  readonly source?: TestBillSource;
  readonly realOnly?: boolean;
  readonly ownLabel?: "missing" | "submitted";
}): BillListFilter {
  const real: readonly TestBillSource[] = ["consented", "beta"];
  const sources =
    i.source !== undefined
      ? i.realOnly && !real.includes(i.source)
        ? []
        : [i.source]
      : i.realOnly
        ? real
        : undefined;
  return {
    ...(i.state !== undefined ? { state: i.state } : {}),
    ...(sources !== undefined ? { sources } : {}),
    ...(i.ownLabel !== undefined ? { ownLabel: { labeller: i.staffId, is: i.ownLabel } } : {}),
  };
}

/** One bill with its redacted page numbers. */
export function readTestBill(deps: RegisterDeps, raw: unknown): Promise<Result<TestBillSummary>> {
  return runOperation(deps, "readTestBill", async () => {
    const input = parse(TestBillRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const bill = await tx.bill(i.testBillId);
      if (!bill) return fail("NOT_FOUND", "no such test bill");
      const files = await tx.billFiles(i.testBillId);
      const pages = files
        .filter((f) => f.kind === "redacted")
        .map((f) => f.pageNumber)
        .sort((a, b) => a - b);
      return ok(summaryOf(bill, pages));
    });
  });
}

/** The coverage report (BR9.6), logged as a list of test bills. */
export function coverageReportOf(
  deps: RegisterDeps,
  raw: unknown,
): Promise<Result<CoverageReport>> {
  return runOperation(deps, "coverageReport", async () => {
    const input = parse(TestSetStaffInput, raw);
    if (!input.ok) return input;
    const allowed = await authorize(deps, {
      staffId: input.value.staffId,
      roles: LABELLERS,
      action: "list",
      targetType: "test-bill",
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => ok(coverageReport(await tx.inSetBills())));
  });
}
