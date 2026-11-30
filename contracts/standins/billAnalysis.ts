import "server-only";
import type { Result } from "@/contracts/types/errors";
import type {
  CaseId,
  CheckRunId,
  CorrectionId,
  ExtractionId,
  LineId,
  PageId,
  SessionId,
} from "@/contracts/types/ids";
import type {
  ApplyCaseConfirmationInput,
  ApplyLineCorrectionInput,
  BillAnalysis,
  BuildBillModelInput,
  ReadPageInput,
  RunChecksInput,
  RunChecksOnLabelledInput,
} from "@/contracts/types/interfaces/units";
import type {
  BillStage,
  CaseView,
  CheckOutcome,
  ConfidentValue,
  ConsistencyIssue,
  ExtractionResult,
  LineView,
  LinesView,
  PageReading,
} from "@/contracts/types/shapes";
import { fail, notImplemented, ok } from "@/contracts/server/errors/result";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import { BILL_READER_POLICY, type RetryPolicy } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import {
  BuildBillModelInput as BuildBillModelSchema,
  ReadPageInput as ReadPageSchema,
  RunChecksInput as RunChecksSchema,
} from "@/contracts/server/schemas/operations";
import { ids, paise } from "@/contracts/server/schemas/primitives";
import { PageReading as PageReadingSchema } from "@/contracts/server/schemas/shapes";
import { KeyedStore } from "@/contracts/server/store/keyedStore";
import { operation } from "@/contracts/standins/operation";

interface ExtractionRecord {
  readonly extractionId: ExtractionId;
  readonly pageId: PageId;
  readonly state: "read" | "failed";
  readonly reading?: PageReading;
}

interface StubLine {
  readonly lineId: LineId;
  readonly sourcePage: number;
  readonly description: string;
  readonly netText: string;
  readonly confidence: number;
  /** The net amount parsed to signed paise (BR2.1, BR2.4); absent when it could not be parsed. */
  readonly netAmountPaise?: number;
}

interface CaseRecord {
  readonly caseId: CaseId;
  readonly header: Readonly<Record<string, { text: string; confidence: number }>>;
  readonly lines: readonly StubLine[];
  readonly unreadLines: readonly { sourcePage: number; reason: string }[];
  readonly billStage?: BillStage;
  /** Recorded from the snapshot the model was built with (BR8.1). */
  readonly ruleLibraryVersion: string;
  readonly referenceDataVersions: Readonly<Record<string, string>>;
}

interface CheckRunRecord {
  readonly checkRunId: CheckRunId;
  readonly outcomes: readonly CheckOutcome[];
  readonly ruleLibraryVersion: string;
  readonly referenceDataVersions: Readonly<Record<string, string>>;
}

/** What the bill-analysis stand-in is built with. */
export interface BillAnalysisDeps {
  /** The bill-reader retry policy (BR9.2); tests may shorten it. */
  readonly readerPolicy?: RetryPolicy;
}

const AMOUNT_AS_PRINTED = /^(-)?(\d{1,3}(?:,\d{2,3})*|\d+)(?:\.(\d{1,2}))?$/;
const NET_AMOUNT = paise("BillLine.netAmount");
const CASE_KEY = "case";

/**
 * Parses an amount as printed (lakh and crore grouping allowed) into signed paise. Parsing
 * happens here, in bill-analysis, never in the adapter (BR9.3). Uses whole-number
 * arithmetic only, so no rounding is needed.
 */
export function parseAmountPaise(text: string): number | undefined {
  const match = AMOUNT_AS_PRINTED.exec(text.trim());
  if (!match) return undefined;
  const [, minus, whole, fraction = ""] = match;
  const value = Number(whole.replace(/,/g, "")) * 100 + Number(fraction.padEnd(2, "0"));
  const signed = minus ? -value : value;
  const checked = NET_AMOUNT.safeParse(signed);
  return checked.success ? checked.data : undefined;
}

function cell(line: PageReading["lineItems"][number], field: string) {
  return line.cells.find((c) => c.field === field);
}

function confident(text: string, confidence: number): ConfidentValue {
  return { value: text, confidence, confirmed: false };
}

/**
 * The bill-analysis stand-in (C10 with the recorded-output C3 adapter; functional-spec.md
 * section 7). It reads pages through the adapter it is given, under the bill-reader retry
 * policy, builds a stub case from the lines as read, and runs every check in the snapshot
 * as "could not run: stand-in".
 */
export class BillAnalysisStandIn implements BillAnalysis {
  private readonly extractions = new KeyedStore<ExtractionRecord>();
  private readonly cases = new KeyedStore<CaseRecord>();
  private readonly checkRuns = new KeyedStore<CheckRunRecord>();
  private readonly guard = new LateWriteGuard();

  constructor(private readonly deps: BillAnalysisDeps = {}) {}

  readPage(input: ReadPageInput): Promise<Result<ExtractionResult>> {
    return operation(ReadPageSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        // Retries happen here, at the outside edge (BR1.8, BR9.2). Each skeleton file is one page.
        const read = await withRetry(this.deps.readerPolicy ?? BILL_READER_POLICY, () =>
          i.adapter.readPage({
            pageImage: i.pageImage,
            pageNumber: 1,
            documentType: i.documentType,
          }),
        );
        const reading = read.ok ? PageReadingSchema.safeParse(read.value) : undefined;
        const extractionId = newId("ExtractionId");
        if (!reading?.success) {
          this.extractions.put(i.sessionId, extractionId, {
            extractionId,
            pageId: i.pageId,
            state: "failed",
          });
          log("page.read-failed", { code: read.ok ? "VALIDATION_FAILED" : read.error.code });
          return fail("READ_FAILED", "page could not be read");
        }
        this.extractions.put(i.sessionId, extractionId, {
          extractionId,
          pageId: i.pageId,
          state: "read",
          reading: reading.data,
        });
        return ok({
          extractionId,
          pageId: i.pageId,
          state: "read" as const,
          lineCount: reading.data.lineItems.length,
        });
      }),
    );
  }

  buildBillModel(
    input: BuildBillModelInput,
  ): Promise<Result<{ caseId: CaseId; consistencyIssues: ConsistencyIssue[] }>> {
    return operation(BuildBillModelSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        const readings = this.extractions
          .list(i.sessionId)
          .flatMap((e) => (e.state === "read" && e.reading ? [e.reading] : []));
        const header: Record<string, { text: string; confidence: number }> = {};
        for (const field of readings.flatMap((r) => r.headerFields)) {
          header[field.field] ??= { text: field.text, confidence: field.confidence };
        }
        const lines = readings.flatMap((r) =>
          r.lineItems.map((item): StubLine => {
            const net = cell(item, "net");
            return {
              lineId: newId("LineId"),
              sourcePage: r.pageNumber,
              description: cell(item, "description")?.text ?? "",
              netText: net?.text ?? "",
              confidence: net?.confidence ?? 0,
              netAmountPaise: net ? parseAmountPaise(net.text) : undefined,
            };
          }),
        );
        const unreadLines = readings.flatMap((r) =>
          r.unreadLines.map((u) => ({ sourcePage: r.pageNumber, reason: u.reason })),
        );
        const caseId = newId("CaseId");
        this.cases.put(i.sessionId, CASE_KEY, {
          caseId,
          header,
          lines,
          unreadLines,
          billStage: i.billStage,
          ruleLibraryVersion: i.snapshot.ruleLibraryVersion,
          referenceDataVersions: { ...i.snapshot.referenceDataVersions },
        });
        return ok({ caseId, consistencyIssues: [] });
      }),
    );
  }

  async applyCaseConfirmation(input: ApplyCaseConfirmationInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  async applyLineCorrection(
    input: ApplyLineCorrectionInput,
  ): Promise<Result<{ correctionId: CorrectionId }>> {
    void input;
    return notImplemented();
  }

  runChecks(
    input: RunChecksInput,
  ): Promise<Result<{ checkRunId: CheckRunId; outcomes: CheckOutcome[] }>> {
    return operation(RunChecksSchema, input, (i) =>
      this.guard.run(i.sessionId, async () => {
        const found = this.cases.get(i.sessionId, CASE_KEY);
        if (!found.ok) return found;
        const outcomes: CheckOutcome[] = i.snapshot.checks.map((check) => ({
          checkId: check.checkId,
          outcome: "could-not-run",
          note: "stand-in",
        }));
        const checkRunId = newId("CheckRunId");
        this.checkRuns.put(i.sessionId, checkRunId, {
          checkRunId,
          outcomes,
          ruleLibraryVersion: i.snapshot.ruleLibraryVersion,
          referenceDataVersions: { ...i.snapshot.referenceDataVersions },
        });
        return ok({ checkRunId, outcomes });
      }),
    );
  }

  async runChecksOnLabelled(input: RunChecksOnLabelledInput): Promise<Result<CheckOutcome[]>> {
    void input;
    return notImplemented();
  }

  viewCase(sessionId: SessionId): Promise<Result<CaseView>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      const found = this.cases.get(sid, CASE_KEY);
      if (!found.ok) return found;
      const { header, billStage } = found.value;
      const view: CaseView = { billStageMismatch: false };
      for (const field of [
        "hospitalName",
        "hospitalCity",
        "admissionDate",
        "dischargeDate",
      ] as const) {
        const read = header[field];
        if (read) view[field] = confident(read.text, read.confidence);
      }
      if (billStage) view.billStage = billStage;
      return ok(view);
    });
  }

  viewLines(sessionId: SessionId): Promise<Result<LinesView>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      const found = this.cases.get(sid, CASE_KEY);
      if (!found.ok) return found;
      const lines: LineView[] = found.value.lines.map((line) => ({
        lineId: line.lineId,
        sourcePage: line.sourcePage,
        originalDescription: line.description,
        category: "uncategorised",
        netAmount: confident(line.netText, line.confidence),
        confirmed: false,
      }));
      return ok({ lines, unreadLines: [...found.value.unreadLines], toConfirm: [] });
    });
  }

  async consentedExtract(
    sessionId: SessionId,
  ): Promise<
    Result<{ case: CaseView; lines: LineView[]; clinicalSummary: Record<string, unknown> }>
  > {
    void sessionId;
    return notImplemented();
  }

  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      await this.guard.close(sid);
      this.extractions.deleteSession(sid);
      this.cases.deleteSession(sid);
      this.checkRuns.deleteSession(sid);
      const remains =
        this.extractions.countFor(sid) + this.cases.countFor(sid) + this.checkRuns.countFor(sid) >
        0;
      if (remains) return fail("STORE_UNAVAILABLE", "session data remains after deletion");
      return ok({ deleted: true as const });
    });
  }

  listSessionKeyedEntities(): readonly string[] {
    return ["ExtractionResult", "Case", "CheckRun"];
  }

  /** The versions recorded on the session's case and latest check run (tests; BR8.1). */
  recordedVersions(sessionId: SessionId): { case?: string; checkRun?: string } {
    const runs = this.checkRuns.list(sessionId);
    return {
      case: this.cases.find(sessionId, CASE_KEY)?.ruleLibraryVersion,
      checkRun: runs.at(-1)?.ruleLibraryVersion,
    };
  }

  /** Lines of the session's case with their parsed paise (tests; BR2.4). */
  caseLines(sessionId: SessionId): readonly StubLine[] {
    return this.cases.find(sessionId, CASE_KEY)?.lines ?? [];
  }
}
