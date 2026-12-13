import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { CaseId, CheckRunId, CorrectionId, SessionId } from "@/contracts/types/ids";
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
  CaseView,
  CheckOutcome,
  ConsentedClinicalSummary,
  ConsistencyIssue,
  ExtractionResult,
  LineView,
  LinesView,
  ReportBillDetailsInput,
} from "@/contracts/types/shapes";
import { entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import * as Ops from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import { operation } from "@/units/bill-analysis/boundary";
import { buildBillModel } from "@/units/bill-analysis/builder/buildBillModel";
import { CatalogueCache } from "@/units/bill-analysis/builder/catalogueCache";
import { runChecks, runChecksOnLabelled } from "@/units/bill-analysis/checks/runner";
import { applyCaseConfirmation } from "@/units/bill-analysis/corrections/applyCaseConfirmation";
import { applyLineCorrection } from "@/units/bill-analysis/corrections/applyLineCorrection";
import {
  DEFAULT_ANALYSIS_SETTINGS,
  type AnalysisSettings,
} from "@/units/bill-analysis/model/settings";
import type { ReaderGateway } from "@/units/bill-analysis/reading/gateway";
import { readPage } from "@/units/bill-analysis/reading/readPage";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import { CheckRunRepository } from "@/units/bill-analysis/store/checkRunRepository";
import { SessionQueue } from "@/units/bill-analysis/store/sessionQueue";
import type { IdentifierVault } from "@/units/bill-analysis/vault/identifierVault";
import { consentedExtract, viewCase, viewLines } from "@/units/bill-analysis/views/views";
import { reportDetails } from "@/units/bill-analysis/views/reportDetails";

/** What the bill-analysis unit is built with (logical-components.md BillAnalysisFacade). */
export interface BillAnalysisDeps {
  readonly store: BillAnalysisStore;
  readonly vault: IdentifierVault;
  readonly gateway: ReaderGateway;
  readonly settings?: AnalysisSettings;
  /** Told of every page read successfully (the reader probe, NFR3.2). */
  readonly onReadSucceeded?: () => void;
  /** The clock for the stored times (`builtAt`, correction and run times); never read by a check. */
  readonly now?: () => Date;
}

/**
 * The bill-analysis unit (U4), the C10 facade (contract-summary.md C10; functional-spec.md). Every
 * operation checks its input with the strict contracts schema first and returns a `Result`;
 * nothing throws across the boundary (contracts BR1.1, BR1.5).
 *
 * - `readPage` (W1), `buildBillModel` (W2), `applyCaseConfirmation` (W3), `applyLineCorrection`
 *   (W4), `runChecks` (W5), `runChecksOnLabelled` (W6), the views and the consented extract (W7)
 *   and deletion (W8; BR16.2).
 * - The bill-model writes, the check-run writes and deletion share one `SessionQueue`, so a
 *   deletion waits for a write under way and its sweep never misses one (W8 step 3).
 * - The catalogue lookup maps are built once per snapshot version and shared by the build and
 *   line corrections (BR5.7; security-design.md section 9).
 */
export class BillAnalysisUnit implements BillAnalysis {
  private readonly settings: AnalysisSettings;
  private readonly queue = new SessionQueue();
  private readonly models: BillModelRepository;
  private readonly runs: CheckRunRepository;
  private readonly catalogues = new CatalogueCache();

  constructor(private readonly deps: BillAnalysisDeps) {
    this.settings = deps.settings ?? DEFAULT_ANALYSIS_SETTINGS;
    this.models = new BillModelRepository(deps.store, this.queue);
    this.runs = new CheckRunRepository(deps.store, this.queue);
  }

  /** The reader gateway this unit reads through; case-processing passes it as the adapter. */
  get gateway(): ReaderGateway {
    return this.deps.gateway;
  }

  private get parts() {
    return {
      store: this.deps.store,
      repository: this.models,
      ring: this.deps.vault.ring,
      catalogues: this.catalogues,
      ...(this.deps.now ? { now: this.deps.now } : {}),
    };
  }

  readPage(input: ReadPageInput): Promise<Result<ExtractionResult>> {
    return operation(Ops.ReadPageInput, input, (i) =>
      readPage({ ...this.deps, settings: this.settings }, i),
    );
  }

  buildBillModel(
    input: BuildBillModelInput,
  ): Promise<Result<{ caseId: CaseId; consistencyIssues: ConsistencyIssue[] }>> {
    return operation(Ops.BuildBillModelInput, input, (i) => buildBillModel(this.parts, i));
  }

  applyCaseConfirmation(input: ApplyCaseConfirmationInput): Promise<Result<void>> {
    return operation(Ops.ApplyCaseConfirmationInput, input, (i) =>
      applyCaseConfirmation(this.parts, i),
    );
  }

  applyLineCorrection(
    input: ApplyLineCorrectionInput,
  ): Promise<Result<{ correctionId: CorrectionId }>> {
    return operation(Ops.ApplyLineCorrectionInput, input, (i) =>
      applyLineCorrection(this.parts, i),
    );
  }

  runChecks(
    input: RunChecksInput,
  ): Promise<Result<{ checkRunId: CheckRunId; outcomes: CheckOutcome[] }>> {
    return operation(Ops.RunChecksInput, input, (i) =>
      runChecks(
        {
          store: this.deps.store,
          models: this.models,
          runs: this.runs,
          ...(this.deps.now ? { now: this.deps.now } : {}),
        },
        i,
      ),
    );
  }

  runChecksOnLabelled(input: RunChecksOnLabelledInput): Promise<Result<CheckOutcome[]>> {
    return operation(Ops.RunChecksOnLabelledInput, input, async (i) => runChecksOnLabelled(i));
  }

  viewCase(sessionId: SessionId): Promise<Result<CaseView>> {
    return operation(ids.SessionId, sessionId, (sid) => viewCase(this.models, sid));
  }

  viewLines(sessionId: SessionId): Promise<Result<LinesView>> {
    return operation(ids.SessionId, sessionId, (sid) => viewLines(this.models, sid));
  }

  /** C10 `reportDetails` (CN-20): the bill details findings-report builds a report from. */
  reportDetails(sessionId: SessionId): Promise<Result<ReportBillDetailsInput>> {
    return operation(ids.SessionId, sessionId, (sid) => reportDetails(this.models, sid));
  }

  consentedExtract(
    sessionId: SessionId,
  ): Promise<
    Result<{ case: CaseView; lines: LineView[]; clinicalSummary: ConsentedClinicalSummary }>
  > {
    return operation(ids.SessionId, sessionId, (sid) => consentedExtract(this.models, sid));
  }

  /** W8: queued behind any write under way; marker first, then the sweep and a check; idempotent. */
  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, (sid) =>
      this.queue.run(sid, () => this.deps.store.closeSession(sid)),
    );
  }

  listSessionKeyedEntities(): readonly string[] {
    return entitiesOwnedBy("bill-analysis");
  }
}

/** Builds the bill-analysis unit (C10). */
export function createBillAnalysis(deps: BillAnalysisDeps): BillAnalysisUnit {
  return new BillAnalysisUnit(deps);
}

// ---------- C10 accuracy operations (change note CN-17) ----------

export {
  BillAnalysisAccuracyUnit,
  createBillAnalysisAccuracy,
  type AccuracyReaderSetup,
} from "@/units/bill-analysis/accuracy/accuracyEntry";

// ---------- The strict LabelledBill check for test-set-quality (change note CN-51; Q7 A) ----------

export { parseLabelledBill } from "@/units/bill-analysis/model/labelledBillParse";
