// The test-set-quality unit (U10): the C14 facade and the C6 BetaHandoverSink, built by
// `createTestSetQuality` over its own store, file area and renderer (code-generation Step 1).
// Server only.
import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { AccuracyRunId, ExportId, StaffId, TestBillId, UploadId } from "@/contracts/types/ids";
import type { GroupedRatings } from "@/contracts/types/shapes";
import type {
  AccuracyRunDetail,
  AccuracyRunSummary,
  ExportPartFile,
  ExportView,
  PromotionView,
  TestSetDashboard,
  CoverageReport,
  LabelDifference,
  LabelledBillValidator,
  LabellingData,
  LabelDraftView,
  SaveLabelDraftInput,
  Page,
  ResidencyDecisionView,
  StoredLabelView,
  TestBillSummary,
  TestPageFile,
  TestSetQuality,
} from "@/contracts/types/interfaces/units";
import type { AcceptBetaOriginalAnswer } from "@/contracts/types/interfaces/c6";
import type {
  CompleteRedactionInput,
  QuarantinedBill,
  WithdrawalAnswer,
  WithdrawByReferenceCodeInput,
  WithdrawInput,
  CompleteUploadInput,
  CreateUploadInput,
  IdentifierCheckInput,
  ListTestBillsInput,
  PutChunkInput,
  ReadTestPageInput,
  ReconcileInput,
  RecordResidencyDecisionInput,
  RegisterSyntheticSetInput,
  RegisterTestBillInput,
  SubmitLabelsInput,
  TestBillRefInput,
  TestSetStaffInput,
} from "@/contracts/types/interfaces/units";
import {
  systemClock,
  type TestSetAccess,
  type TestSetClock,
} from "@/units/test-set-quality/boundary";
import type { ObjectStore, UsageSource } from "@/units/test-set-quality/files/objectStore";
import type { Renderer } from "@/units/test-set-quality/render/pool";
import { HealthCheck, type HealthStatus } from "@/units/test-set-quality/health/health";
import * as labels from "@/units/test-set-quality/labels/labels";
import * as drafts from "@/units/test-set-quality/drafts/drafts";
import * as register from "@/units/test-set-quality/register/register";
import type { TestSetStore } from "@/units/test-set-quality/store/store";
import * as uploads from "@/units/test-set-quality/uploads/uploads";
import * as sink from "@/units/test-set-quality/sink/betaSink";
import * as quarantine from "@/units/test-set-quality/sink/quarantine";
import * as withdrawal from "@/units/test-set-quality/withdrawal/withdrawal";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { quarantineSweepJob } from "@/units/test-set-quality/jobs/quarantineSweep";
import { withdrawalRetryJob } from "@/units/test-set-quality/jobs/withdrawalRetry";
import { RenderJob } from "@/units/test-set-quality/render/renderJob";
import { restoreTestSet, type RestoreReport } from "@/units/test-set-quality/restore/restore";
import { registerTestSetQualityLabels } from "@/units/test-set-quality/telemetry/labels";
import * as runs from "@/units/test-set-quality/import/importRun";
import * as promotion from "@/units/test-set-quality/promotion/promote";
import { promotionSettleJob } from "@/units/test-set-quality/promotion/settle";
import * as board from "@/units/test-set-quality/dashboard/dashboard";
import * as exportStart from "@/units/test-set-quality/export/start";
import { readExportPart } from "@/units/test-set-quality/export/parts";
import { ExportJob } from "@/units/test-set-quality/export/claim";
import type { BuilderHooks } from "@/units/test-set-quality/export/builder";

/** What the unit is built with; the container passes every part (composition root). */
export interface TestSetQualityDeps {
  /** The test-set store (in-memory in the skeleton; PostgreSQL once hosting is chosen). */
  readonly store: TestSetStore;
  /** The test-set file area (in-memory in the skeleton; the S3-compatible store later). */
  readonly files: ObjectStore;
  /** Bucket usage for the 95% quota refusal; without it no quota is checked. */
  readonly usage?: UsageSource;
  /** Byte quotas of the two buckets (`TEST_SET_PAGES_QUOTA_BYTES`, `TEST_SET_WORKING_QUOTA_BYTES`). */
  readonly quotas?: { readonly pages?: number; readonly working?: number };
  /** The sandboxed renderer's pool. */
  readonly renderer: Renderer;
  /** rules-access's `authorize` (C13). */
  readonly access: TestSetAccess;
  /** bill-analysis's strict LabelledBill check (Q7), bound by the container. */
  readonly validateLabelledBill: LabelledBillValidator;
  /** The check IDs an issue label may name: the contracts declarations. */
  readonly declaredChecks: ReadonlySet<string>;
  /** `TEST_SET_STORE_CLOSED=1`: every operation answers STORE_UNAVAILABLE. */
  readonly storeClosed?: boolean;
  readonly clock?: TestSetClock;
  /** `NODE_ENV` of this process: a test set-up decision is refused in production (NFR7.12). */
  readonly nodeEnv?: string;
  /** The beta setting (BR2.7): the sink refuses with BETA_OFF when it is off. */
  readonly betaEnabled?: boolean;
  /** The export file credential's view (`bills/` read, `exports/` write); default `files`. */
  readonly exportFiles?: ObjectStore;
  /** feedback-insights' `groupedRatings` (C12), bound lazily by the container (BR9.5). */
  readonly ratings?: () => Promise<Result<GroupedRatings>>;
  /** The dashboard's longest wait for the ratings: 15 s; tests pass less. */
  readonly ratingsTimeoutMs?: number;
  /** The promotion's longest wait for `setCheckLive`: 30 s; tests pass less. */
  readonly setCheckLiveTimeoutMs?: number;
  /** Test seams of the export build (race tests only). */
  readonly exportHooks?: BuilderHooks;
}

type Deps = register.RegisterDeps &
  uploads.UploadDeps &
  labels.LabelDeps &
  withdrawal.WithdrawalDeps &
  sink.BetaSinkDeps &
  quarantine.QuarantineDeps;

/** The C14 facade: every operation checks its input strictly and answers a `Result`. */
export class TestSetQualityUnit implements TestSetQuality {
  constructor(readonly deps: TestSetQualityDeps) {
    registerTestSetQualityLabels();
  }

  /** The clock the unit uses. */
  get clock(): TestSetClock {
    return this.deps.clock ?? systemClock;
  }

  /** Every part an operation reads, with the clock resolved. */
  private get ops(): Deps {
    return { ...this.deps, clock: this.clock };
  }

  registerTestBill(input: RegisterTestBillInput): Promise<Result<{ testBillId: TestBillId }>> {
    return register.registerTestBill(this.ops, input);
  }
  registerSyntheticSet(input: RegisterSyntheticSetInput): Promise<Result<{ registered: number }>> {
    return register.registerSyntheticSet(this.ops, input);
  }
  recordResidencyDecision(
    input: RecordResidencyDecisionInput,
  ): Promise<Result<{ decisionId: string }>> {
    return register.recordResidencyDecision(this.ops, input);
  }
  readResidencyDecision(input: TestSetStaffInput): Promise<Result<ResidencyDecisionView>> {
    return register.readResidencyDecision(this.ops, input);
  }
  listTestBills(input: ListTestBillsInput): Promise<Result<Page<TestBillSummary>>> {
    return register.listTestBills(this.ops, input);
  }
  readTestBill(input: TestBillRefInput): Promise<Result<TestBillSummary>> {
    return register.readTestBill(this.ops, input);
  }
  coverageReport(input: TestSetStaffInput): Promise<Result<CoverageReport>> {
    return register.coverageReportOf(this.ops, input);
  }
  createUpload(
    input: CreateUploadInput,
  ): Promise<Result<{ uploadId: UploadId; expiresAt: string }>> {
    return uploads.createUpload(this.ops, input);
  }
  putChunk(input: PutChunkInput): Promise<Result<void>> {
    return uploads.putChunk(this.ops, input);
  }
  completeUpload(
    input: CompleteUploadInput,
  ): Promise<Result<{ pageNumber: number; sha256: string }>> {
    return uploads.completeUpload(this.ops, input);
  }
  readPage(input: ReadTestPageInput): Promise<Result<TestPageFile>> {
    return uploads.readPage(this.ops, input);
  }
  confirmIdentifierCheck(
    input: IdentifierCheckInput,
  ): Promise<Result<{ state: "in-set" | "deleted" }>> {
    return labels.confirmIdentifierCheck(this.ops, input);
  }
  submitLabels(input: SubmitLabelsInput): Promise<Result<void>> {
    return labels.submitLabels(this.ops, input);
  }
  readLabellingData(input: TestBillRefInput): Promise<Result<LabellingData>> {
    return labels.readLabellingData(this.ops, input);
  }
  readLabels(input: TestBillRefInput): Promise<Result<{ labels: readonly StoredLabelView[] }>> {
    return labels.readLabels(this.ops, input);
  }
  readDifferences(
    input: TestBillRefInput,
  ): Promise<Result<{ differences: readonly LabelDifference[] }>> {
    return labels.readDifferences(this.ops, input);
  }
  reconcile(input: ReconcileInput): Promise<Result<void>> {
    return labels.reconcile(this.ops, input);
  }
  readLabelDraft(input: TestBillRefInput): Promise<Result<LabelDraftView>> {
    return drafts.readLabelDraft(this.ops, input);
  }
  saveLabelDraft(
    input: SaveLabelDraftInput,
  ): Promise<Result<{ revision: number; savedAt: string }>> {
    return drafts.saveLabelDraft(this.ops, input);
  }
  discardLabelDraft(input: TestBillRefInput): Promise<Result<void>> {
    return drafts.discardLabelDraft(this.ops, input);
  }

  /**
   * Records the test set-up residency decision (NFR7.12): for tests and local runs only, refused
   * when `NODE_ENV` is production. No route reaches it.
   */
  recordTestSetupDecision(staffId: StaffId): Promise<Result<{ decisionId: string }>> {
    return register.recordTestSetupDecision(this.ops, staffId);
  }
  /** The health route's answer (NFR18.1): `ok` or `degraded`, worked out at most every 30 s. */
  health(): Promise<HealthStatus> {
    this.healthCheck ??= new HealthCheck({
      store: this.deps.store,
      files: this.deps.files,
      clock: this.clock,
      ...(this.deps.storeClosed ? { storeClosed: true } : {}),
    });
    return this.healthCheck.status();
  }
  private healthCheck?: HealthCheck;

  /** The render job, with its background tasks (tests wait on `renderJob.idle()`). */
  get renderJob(): RenderJob {
    this.render ??= new RenderJob(this.ops);
    return this.render;
  }
  private render?: RenderJob;

  /**
   * The five jobs: the hourly quarantine sweep, withdrawal retry and promotion settle, and the
   * one-minute render and export-claim jobs (Steps 34, 48 and 50). The container registers them
   * with the worker's runner.
   */
  get jobs(): readonly ScheduledJob[] {
    return [
      quarantineSweepJob(this.ops),
      withdrawalRetryJob(this.ops),
      this.renderJob.job,
      promotionSettleJob(this.ops),
      this.exportJob.job,
    ];
  }

  /** Steps 2 to 6 of the restore checklist, on this unit's store and file area (closed store only). */
  restore(input: {
    readonly backupAt: string;
    readonly accessLogLines: readonly unknown[];
  }): Promise<Result<RestoreReport>> {
    return restoreTestSet(this.ops, input);
  }

  /** The start-up check against the store (NFR7.12, BR2.7). */
  checkStartup(betaEnabled: boolean): Promise<Result<void>> {
    return register.checkStartup(this.ops, betaEnabled);
  }

  /** Withdraws one bill (BR6.1 to BR6.4); the answer names when the last backup expires. */
  withdraw(input: WithdrawInput): Promise<Result<WithdrawalAnswer>> {
    return withdrawal.withdraw(this.ops, input);
  }
  /** Withdraws every bill of the consent a reference code names (BR6.6); ops with step-up. */
  withdrawByReferenceCode(
    input: WithdrawByReferenceCodeInput,
  ): Promise<Result<{ withdrawals: readonly WithdrawalAnswer[] }>> {
    return withdrawal.withdrawByReferenceCode(this.ops, input);
  }
  /** Beta originals awaiting redaction (BR2.5); ops only. */
  listQuarantine(input: TestSetStaffInput): Promise<Result<{ bills: readonly QuarantinedBill[] }>> {
    return quarantine.listQuarantine(this.ops, input);
  }
  /** One page of a beta original (BR2.5); ops only. */
  readQuarantinePage(input: ReadTestPageInput): Promise<Result<TestPageFile>> {
    return quarantine.readQuarantinePage(this.ops, input);
  }
  /** Saves a beta original's redaction (BR2.6). */
  completeRedaction(input: CompleteRedactionInput): Promise<Result<{ state: "awaiting-check" }>> {
    return quarantine.completeRedaction(this.ops, input);
  }
  /** The C6 beta hand-over sink (BR2.2, BR2.7, BR3.3). */
  acceptBetaOriginal(input: unknown): Promise<Result<AcceptBetaOriginalAnswer>> {
    return sink.acceptBetaOriginal(this.ops, input);
  }
  /** W8: imports one accuracy-runner result file (BR7.1 to BR7.5). */
  importAccuracyRun(input: unknown): Promise<Result<{ accuracyRunId: AccuracyRunId }>> {
    return runs.importAccuracyRun(this.ops, input);
  }
  /** Every imported run, newest first, with its withdrawn bills (BR7.5; AC9.3.2). */
  listAccuracyRuns(
    input: TestSetStaffInput,
  ): Promise<Result<{ runs: readonly AccuracyRunSummary[] }>> {
    return runs.listAccuracyRuns(this.ops, input);
  }
  /** One run with its per-check figures (BR7.5). */
  readAccuracyRun(input: unknown): Promise<Result<AccuracyRunDetail>> {
    return runs.readAccuracyRun(this.ops, input);
  }
  /** W9: the promotion gate and the two-read sequence (BR8.1 to BR8.12); ops with step-up. */
  promote(input: unknown): Promise<Result<PromotionView>> {
    return promotion.promote(this.ops, input);
  }
  /** Every promotion record, newest first, with its withdrawn bills (AC9.3.3). */
  listPromotions(
    input: TestSetStaffInput,
  ): Promise<Result<{ promotions: readonly PromotionView[] }>> {
    return promotion.listPromotions(this.ops, input);
  }
  /** One promotion record, settled first when pending 2 minutes or more (BR8.12). */
  readPromotion(input: unknown): Promise<Result<PromotionView>> {
    return promotion.readPromotion(this.ops, input);
  }
  /** W10: the dashboard (BR9.1 to BR9.5). */
  dashboard(input: unknown): Promise<Result<TestSetDashboard>> {
    return board.dashboard(this.ops, input);
  }
  /** W12: starts an export of reconciled, in-set real bills (BR11.3); ops with step-up. */
  startExport(input: unknown): Promise<Result<{ exportId: ExportId }>> {
    return exportStart.startExport(this.ops, input);
  }
  /** An export's state, to the account that started it only (R-13). */
  readExport(input: unknown): Promise<Result<ExportView>> {
    return exportStart.readExport(this.ops, input);
  }
  /** One part of a ready export (CN-TQ2; R-14). */
  readExportPart(input: unknown): Promise<Result<ExportPartFile>> {
    return readExportPart(this.ops, input);
  }

  /** The export-claim job, with its background builds (tests wait on `exportJob.idle()`). */
  get exportJob(): ExportJob {
    this.exports ??= new ExportJob({
      store: this.deps.store,
      files: this.deps.exportFiles ?? this.deps.files,
      clock: this.clock,
      validateLabelledBill: this.deps.validateLabelledBill,
      ...(this.deps.storeClosed ? { storeClosed: true } : {}),
      ...(this.deps.exportHooks ? { hooks: this.deps.exportHooks } : {}),
    });
    return this.exports;
  }
  private exports?: ExportJob;
}

/** Builds the test-set-quality unit (C14 and the C6 beta sink). */
export function createTestSetQuality(deps: TestSetQualityDeps): TestSetQualityUnit {
  return new TestSetQualityUnit(deps);
}

export {
  systemClock,
  type TestSetAccess,
  type TestSetClock,
} from "@/units/test-set-quality/boundary";
export { registerTestSetQualityLabels } from "@/units/test-set-quality/telemetry/labels";
export {
  readTestSetConfig,
  startupChecks,
  type TestSetConfig,
} from "@/units/test-set-quality/config";
export { InMemoryTestSetStore } from "@/units/test-set-quality/store/inMemoryStore";
export { InMemoryObjectStore } from "@/units/test-set-quality/files/inMemoryObjectStore";
export { HEALTH_PROBE_KEY } from "@/units/test-set-quality/files/keys";
export { type HealthStatus } from "@/units/test-set-quality/health/health";
export { RendererPool, type Renderer } from "@/units/test-set-quality/render/pool";
export {
  ChildProcessTransport,
  defaultChildTransportOptions,
} from "@/units/test-set-quality/render/transports/childProcessTransport";
