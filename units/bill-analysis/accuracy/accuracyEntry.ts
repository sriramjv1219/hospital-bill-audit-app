import "server-only";
import type { Result } from "@/contracts/types/errors";
import type {
  AccuracyCheckClass,
  AccuracyCheckClasses,
  AccuracyPageReading,
  AccuracyReaderEngine,
  AccuracyReaderTier,
  BillAnalysisAccuracy,
  CheckLabelledBillInput,
  ReadAccuracyPageInput,
  ReaderApprovalInput,
} from "@/contracts/types/interfaces/units";
import type { CheckOutcome, PageReading } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import type { RetryPolicy } from "@/contracts/server/retry/policies";
import * as Ops from "@/contracts/server/schemas/operations";
import { operation } from "@/units/bill-analysis/boundary";
import { checkIdOf } from "@/units/bill-analysis/checks/checkIds";
import { CHECK_DEFINITIONS } from "@/units/bill-analysis/checks/definitions";
import { runChecksOnLabelled } from "@/units/bill-analysis/checks/runner";
import type { ApprovedReaderList } from "@/units/bill-analysis/model/approvedReader";
import { isRestrictedField } from "@/units/bill-analysis/model/reading";
import { DEFAULT_ANALYSIS_SETTINGS } from "@/units/bill-analysis/model/settings";
import { findReader, loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import { ReaderGateway } from "@/units/bill-analysis/reading/gateway";
import { splitUnreadRows } from "@/units/bill-analysis/reading/readPage";

/*
 * bill-analysis's accuracy operations (C10, change note CN-17), for the offline accuracy runner
 * (U12). They are built from this unit's own parts, so the runner needs only this unit's entry
 * point: the checks on a labelled bill with no store or reader setup, one page read through this
 * unit's reader gateway with a reader the caller supplies, the approved-reader lookup, and each
 * check's class from this unit's check definitions (Q8 B). Pages
 * go only through the gateway, which checks every page and every answer (NFR7.4, NFR19.1); a read
 * page is treated as `readPage` treats it (legibility minimum, Indian-script lines unread, the
 * restricted header values never returned), but nothing is stored and nothing is sealed.
 */

/** The reader an accuracy run reads with (CN-17). */
export interface AccuracyReaderSetup {
  /** The caller's reader processes. */
  readonly engine: AccuracyReaderEngine;
  /** The readers the engine runs, by approved-list name. */
  readonly readers: readonly string[];
  /** The tier the gateway is started for; never the real-bill tier (NFR9.1). */
  readonly tier: AccuracyReaderTier;
  /** The time limit and retries of each page (contracts BR9.2); tests shorten the waits. */
  readonly retryPolicy?: RetryPolicy;
}

const toCell = (v: { field: string; text: string }) => ({ field: v.field, text: v.text });

/** The read page as the accuracy runner sees it (CN-17). */
function accuracyReadingOf(reading: PageReading, legibilityMin: number): AccuracyPageReading {
  const labels = {
    readerName: reading.readerName,
    readerVersion: reading.readerVersion,
    legibility: reading.legibility,
  };
  if (reading.legibility < legibilityMin) {
    return {
      state: "unreadable",
      ...labels,
      headerFields: [],
      totals: [],
      lines: [],
      unreadLineCount: 0,
    };
  }
  const { lineRows, unreadLines } = splitUnreadRows(reading);
  return {
    state: "read",
    ...labels,
    headerFields: reading.headerFields.filter((v) => !isRestrictedField(v.field)).map(toCell),
    totals: reading.totals.map(toCell),
    lines: lineRows.map((row) => ({ cells: row.cells.map(toCell) })),
    unreadLineCount: unreadLines.length,
  };
}

/**
 * Each check's class from this unit's check definitions (Q8 B): "Likely error" and "Worth asking"
 * as defined; `no-class` for an "Explained" guidance check or a `per-result` check, whose class is
 * decided per result. Sorted by check ID, as the definitions are (BR6.11).
 */
export function checkClassesOf(
  definitions: readonly {
    checkId: Parameters<typeof checkIdOf>[0];
    suggestedClass: string;
  }[] = CHECK_DEFINITIONS,
): AccuracyCheckClasses {
  return definitions.map((d) => ({
    checkId: checkIdOf(d.checkId) as AccuracyCheckClasses[number]["checkId"],
    checkClass: (d.suggestedClass === "likely-error" || d.suggestedClass === "worth-asking"
      ? d.suggestedClass
      : "no-class") satisfies AccuracyCheckClass,
  }));
}

/** True only for the exact version of a reader approved for real bills (NFR9.1, NFR19.1). */
export function approvedForRealBills(
  approved: ApprovedReaderList,
  readerName: string,
  readerVersion: string,
): boolean {
  const entry = findReader(approved, readerName);
  if (!entry || entry.version !== readerVersion) return false;
  const never: AccuracyReaderEngine = {
    name: readerName,
    readPage: () => Promise.resolve(fail("SERVICE_UNAVAILABLE", "lookup only")),
  };
  return ReaderGateway.create({
    tier: "production-real",
    approved,
    readers: [readerName],
    engine: never,
  }).ok;
}

/** bill-analysis's accuracy operations (C10, CN-17). */
export class BillAnalysisAccuracyUnit implements BillAnalysisAccuracy {
  constructor(
    private readonly approved: ApprovedReaderList,
    private readonly gateway: ReaderGateway | undefined,
  ) {}

  checkLabelledBill(input: CheckLabelledBillInput): Promise<Result<CheckOutcome[]>> {
    return operation(Ops.CheckLabelledBillInput, input, async (i) => runChecksOnLabelled(i));
  }

  readAccuracyPage(input: ReadAccuracyPageInput): Promise<Result<AccuracyPageReading>> {
    return operation(Ops.ReadAccuracyPageInput, input, async (i) => {
      if (!this.gateway) return fail("VALIDATION_FAILED", "no reader is wired");
      const read = await this.gateway.readPage(i);
      if (!read.ok) {
        return read.error.code === "VALIDATION_FAILED"
          ? read
          : fail("READ_FAILED", "page could not be read");
      }
      return ok(accuracyReadingOf(read.value, DEFAULT_ANALYSIS_SETTINGS.pageLegibilityMin));
    });
  }

  isReaderApprovedForRealBills(input: ReaderApprovalInput): Promise<Result<{ approved: boolean }>> {
    return operation(Ops.ReaderApprovalInput, input, async (i) =>
      ok({ approved: approvedForRealBills(this.approved, i.readerName, i.readerVersion) }),
    );
  }

  async checkClasses(): Promise<Result<AccuracyCheckClasses>> {
    const parsed = Ops.AccuracyCheckClasses.safeParse(checkClassesOf());
    return parsed.success
      ? ok(parsed.data)
      : fail("INTERNAL", "check classes did not match their schema");
  }
}

/**
 * Builds the accuracy operations (CN-17). With no reader, `readAccuracyPage` refuses every page.
 * A reader not on the approved-reader list for its tier, or a tier that reads real bills, is
 * refused with `VALIDATION_FAILED`.
 */
export function createBillAnalysisAccuracy(
  reader?: AccuracyReaderSetup,
  approvedList?: ApprovedReaderList,
): Result<BillAnalysisAccuracyUnit> {
  const approved = approvedList ? ok(approvedList) : loadApprovedReaders();
  if (!approved.ok) return approved;
  if (!reader) return ok(new BillAnalysisAccuracyUnit(approved.value, undefined));
  if (!(Ops.ACCURACY_READER_TIERS as readonly string[]).includes(reader.tier)) {
    return fail("VALIDATION_FAILED", "an accuracy run never reads on the real-bill tier");
  }
  const gateway = ReaderGateway.create({
    tier: reader.tier,
    approved: approved.value,
    readers: reader.readers,
    engine: reader.engine,
    ...(reader.retryPolicy ? { retryPolicy: reader.retryPolicy } : {}),
  });
  if (!gateway.ok) return gateway;
  return ok(new BillAnalysisAccuracyUnit(approved.value, gateway.value));
}
