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
  ConsistencyIssue,
  ExtractionResult,
  LineView,
  LinesView,
} from "@/contracts/types/shapes";
import { entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import * as Ops from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import { notBuiltYet, operation } from "@/units/bill-analysis/boundary";
import {
  buildInterimModel,
  runInterimChecks,
  viewInterimCase,
  viewInterimLines,
} from "@/units/bill-analysis/interim/skeletonModel";
import {
  DEFAULT_ANALYSIS_SETTINGS,
  type AnalysisSettings,
} from "@/units/bill-analysis/model/settings";
import type { ReaderGateway } from "@/units/bill-analysis/reading/gateway";
import { readPage } from "@/units/bill-analysis/reading/readPage";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import type { IdentifierVault } from "@/units/bill-analysis/vault/identifierVault";

/** What the bill-analysis unit is built with (logical-components.md BillAnalysisFacade). */
export interface BillAnalysisDeps {
  readonly store: BillAnalysisStore;
  readonly vault: IdentifierVault;
  readonly gateway: ReaderGateway;
  readonly settings?: AnalysisSettings;
  /** Told of every page read successfully (the reader probe, NFR3.2). */
  readonly onReadSucceeded?: () => void;
}

/**
 * The bill-analysis unit (U4), the C10 facade (contract-summary.md C10; functional-spec.md). Every
 * operation checks its input with the strict contracts schema first and returns a `Result`;
 * nothing throws across the boundary.
 *
 * Built in Group 1 (Bolts 2 and 3): `readPage` (W1), deletion (W8) and the registry. Until the
 * bill model and the checks are built (Groups 2 and 3), `buildBillModel`, `runChecks`, `viewCase`
 * and `viewLines` run an interim stub so the walking skeleton keeps working, and
 * `applyCaseConfirmation`, `applyLineCorrection`, `runChecksOnLabelled` and `consentedExtract`
 * return `NOT_IMPLEMENTED` after checking their input.
 */
export class BillAnalysisUnit implements BillAnalysis {
  private readonly settings: AnalysisSettings;

  constructor(private readonly deps: BillAnalysisDeps) {
    this.settings = deps.settings ?? DEFAULT_ANALYSIS_SETTINGS;
  }

  /** The reader gateway this unit reads through; case-processing passes it as the adapter. */
  get gateway(): ReaderGateway {
    return this.deps.gateway;
  }

  readPage(input: ReadPageInput): Promise<Result<ExtractionResult>> {
    return operation(Ops.ReadPageInput, input, (i) =>
      readPage({ ...this.deps, settings: this.settings }, i),
    );
  }

  buildBillModel(
    input: BuildBillModelInput,
  ): Promise<Result<{ caseId: CaseId; consistencyIssues: ConsistencyIssue[] }>> {
    return operation(Ops.BuildBillModelInput, input, (i) => buildInterimModel(this.deps.store, i));
  }

  applyCaseConfirmation(input: ApplyCaseConfirmationInput): Promise<Result<void>> {
    return operation(Ops.ApplyCaseConfirmationInput, input, async () => notBuiltYet());
  }

  applyLineCorrection(
    input: ApplyLineCorrectionInput,
  ): Promise<Result<{ correctionId: CorrectionId }>> {
    return operation(Ops.ApplyLineCorrectionInput, input, async () => notBuiltYet());
  }

  runChecks(
    input: RunChecksInput,
  ): Promise<Result<{ checkRunId: CheckRunId; outcomes: CheckOutcome[] }>> {
    return operation(Ops.RunChecksInput, input, (i) => runInterimChecks(this.deps.store, i));
  }

  runChecksOnLabelled(input: RunChecksOnLabelledInput): Promise<Result<CheckOutcome[]>> {
    return operation(Ops.RunChecksOnLabelledInput, input, async () => notBuiltYet());
  }

  viewCase(sessionId: SessionId): Promise<Result<CaseView>> {
    return operation(ids.SessionId, sessionId, (sid) => viewInterimCase(this.deps.store, sid));
  }

  viewLines(sessionId: SessionId): Promise<Result<LinesView>> {
    return operation(ids.SessionId, sessionId, (sid) => viewInterimLines(this.deps.store, sid));
  }

  consentedExtract(
    sessionId: SessionId,
  ): Promise<
    Result<{ case: CaseView; lines: LineView[]; clinicalSummary: Record<string, unknown> }>
  > {
    return operation(ids.SessionId, sessionId, async () => notBuiltYet());
  }

  /** W8: marker first, then the sweep, then a check that nothing remains; idempotent. */
  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    return operation(ids.SessionId, sessionId, (sid) => this.deps.store.closeSession(sid));
  }

  listSessionKeyedEntities(): readonly string[] {
    return entitiesOwnedBy("bill-analysis");
  }
}

/** Builds the bill-analysis unit (C10). */
export function createBillAnalysis(deps: BillAnalysisDeps): BillAnalysisUnit {
  return new BillAnalysisUnit(deps);
}
