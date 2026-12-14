// The test-set-quality unit (U10): the C14 facade and the C6 BetaHandoverSink, built by
// `createTestSetQuality` over its own store, file area and renderer (code-generation Step 1).
// Server only. Operations of Group 3 answer NOT_IMPLEMENTED until their step.
import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type {
  AccuracyRunId,
  PromotionId,
  StaffId,
  TestBillId,
  UploadId,
} from "@/contracts/types/ids";
import type {
  CoverageReport,
  LabelDifference,
  LabelledBillValidator,
  LabellingData,
  Page,
  ResidencyDecisionView,
  StoredLabelView,
  TestBillSummary,
  TestPageFile,
  TestSetQuality,
} from "@/contracts/types/interfaces/units";
import { notImplemented } from "@/contracts/server/errors/result";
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
   * The three Group 2 jobs (Step 34): the hourly quarantine sweep and withdrawal retry, and the
   * one-minute render job. The container registers them with the worker's runner.
   */
  get jobs(): readonly ScheduledJob[] {
    return [quarantineSweepJob(this.ops), withdrawalRetryJob(this.ops), this.renderJob.job];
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
  /** Group 3 (Bolt 26). */
  async importAccuracyRun(): Promise<Result<{ accuracyRunId: AccuracyRunId }>> {
    return notImplemented();
  }
  /** Group 3 (Bolt 26). */
  async promote(): Promise<Result<{ promotionId: PromotionId }>> {
    return notImplemented();
  }
  /** Group 3 (Bolt 26). */
  async dashboard(): Promise<Result<Record<string, unknown>>> {
    return notImplemented();
  }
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
