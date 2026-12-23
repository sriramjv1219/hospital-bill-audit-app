import "server-only";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type {
  AccuracyRunId,
  ContributorConsentId,
  ExportId,
  PromotionId,
  StaffId,
  TestBillId,
  UploadId,
} from "@/contracts/types/ids";
import type { TestBillSource, TestBillState } from "@/contracts/server/vocabulary/testSet";
import type { TestSetRole } from "@/units/test-set-quality/config";
import type {
  AnswerKeyRecord,
  BetaHandoverKeyRecord,
  BillFileRecord,
  ConsentRecord,
  DeletionEventRecord,
  ExportArchiveRecord,
  ExportArchiveState,
  FileDeletionPendingRecord,
  LabelRecord,
  ReconciliationRecord,
  ResidencyDecisionRecord,
  TestBillRecord,
  UploadSessionRecord,
  WithdrawalRecord,
} from "@/units/test-set-quality/model/entities";
import type { LabelDraftRecord } from "@/units/test-set-quality/model/drafts";
import type { SweepFacts } from "@/units/test-set-quality/model/sweep";
import type {
  AccuracyExportRecord,
  AccuracyRunRecord,
  PromotionRecord,
} from "@/units/test-set-quality/model/runs";

/*
 * The test-set store port (code-generation Step 9; NFR3.8, BR11.5). Every read and write happens
 * inside `transaction(role, fn)`: all of it commits, or none of it does. The role names whose
 * database credential runs it (security-design section 1); the in-memory store keeps the same
 * shape so the business logic and the shared store suite cannot tell them apart.
 *
 * A write that breaks a named rule throws {@link StoreRefusal} with its code (for example a second
 * decision in force is `ALREADY_IN_FORCE`); the transaction rolls back and answers that code. Any
 * other fault is `STORE_UNAVAILABLE` after the retries of reliability-design section 1, never a raw
 * database error.
 */

/** A store write refused by a named rule; the transaction answers its code and rolls back. */
export class StoreRefusal extends Error {
  constructor(
    readonly code: ErrorCode,
    reason: string,
  ) {
    super(reason);
    this.name = "StoreRefusal";
  }
}

/** Options of a bill read. */
export interface BillReadOptions {
  /** Lock the row for the rest of the transaction (`FOR UPDATE`). */
  readonly forUpdate?: boolean;
}

/** What the beta key claim found (reliability-design section 6). */
export type HandoverClaim =
  { readonly claimed: true } | { readonly claimed: false; readonly earlier: BetaHandoverKeyRecord };

/**
 * A PDF original as the render role sees it (security-design section 5): its key parts and the
 * render columns only, never its fingerprint, size or delete-by time.
 */
export interface RenderClaim {
  readonly testBillId: TestBillId;
  readonly fileFormat: BillFileRecord["fileFormat"];
  readonly pageCount: number;
  readonly pagesRendered: number;
  readonly renderAttempts: number;
  readonly renderClaimedAt?: string;
}

/** The IDs one listing of the file area names (the sweeps read only those rows). */
export interface NamedIds {
  readonly testBillIds: readonly string[];
  readonly uploadIds: readonly string[];
  readonly exportIds: readonly string[];
}

/** The test-bill list filters, applied in the store's query (internal-ui CN-IU7). */
export interface BillListFilter {
  readonly state?: TestBillState;
  /** Only bills of these sources; an empty list matches none. */
  readonly sources?: readonly TestBillSource[];
  /** Whether `labeller` has (`submitted`) or has not (`missing`) submitted a label of the bill. */
  readonly ownLabel?: { readonly labeller: StaffId; readonly is: "missing" | "submitted" };
}

/** The reads and writes of one transaction (Bolt 24 and Bolt 25 operations). */
export interface TestSetTx {
  // Residency decision (BR10)
  decisionInForce(): Promise<ResidencyDecisionRecord | undefined>;
  /** Refused `ALREADY_IN_FORCE` while another decision is in force. */
  insertDecision(decision: ResidencyDecisionRecord): Promise<void>;

  // Consents (BR3)
  consent(id: ContributorConsentId): Promise<ConsentRecord | undefined>;
  consentByCode(referenceCode: string): Promise<ConsentRecord | undefined>;
  /** Refused `VALIDATION_FAILED` when the reference code is already used (BR3.2). */
  insertConsent(consent: ConsentRecord): Promise<void>;
  deleteConsent(id: ContributorConsentId): Promise<void>;

  // Bills (BR1, BR2)
  bill(id: TestBillId, options?: BillReadOptions): Promise<TestBillRecord | undefined>;
  /** Refused `VALIDATION_FAILED` when the ID is already registered (BR1.5). */
  insertBill(bill: TestBillRecord): Promise<void>;
  updateBill(bill: TestBillRecord): Promise<void>;
  /** Deletes the bill and, with it, its files, answer key, uploads, labels and reconciliation rows. */
  deleteBill(id: TestBillId): Promise<void>;
  /** A page of bills by ID, after `after`; with `filter`, only the bills it names (CN-IU7). */
  listBills(
    after: TestBillId | undefined,
    limit: number,
    filter?: BillListFilter,
  ): Promise<TestBillRecord[]>;
  /** Every in-set bill, for the coverage report (BR9.6). */
  inSetBills(): Promise<TestBillRecord[]>;
  insertAnswerKey(key: AnswerKeyRecord): Promise<void>;
  answerKey(id: TestBillId): Promise<AnswerKeyRecord | undefined>;

  // Files
  billFiles(id: TestBillId): Promise<BillFileRecord[]>;
  /** Refused `VALIDATION_FAILED` when the page already exists; `NOT_FOUND` when the bill is gone. */
  insertBillFile(file: BillFileRecord): Promise<void>;
  /** Removes a bill's file rows of one kind (redaction removes the original's rows, BR2.6). */
  deleteBillFiles(id: TestBillId, kind: BillFileRecord["kind"]): Promise<void>;

  // Uploads (CN-TQ1)
  upload(id: UploadId, options?: BillReadOptions): Promise<UploadSessionRecord | undefined>;
  insertUpload(upload: UploadSessionRecord): Promise<void>;
  updateUpload(upload: UploadSessionRecord): Promise<void>;
  /** The open uploads of a bill. */
  openUploads(id: TestBillId): Promise<UploadSessionRecord[]>;

  // Labels and reconciliation (BR4, BR5)
  labels(id: TestBillId): Promise<LabelRecord[]>;
  /** Inserts a label, or replaces the same labeller's label; refused once the bill is reconciled. */
  putLabel(label: LabelRecord): Promise<void>;
  /** Marks both labels of a bill frozen (BR4.5). */
  freezeLabels(id: TestBillId): Promise<void>;
  reconciliation(id: TestBillId): Promise<ReconciliationRecord | undefined>;
  /** Refused `ALREADY_RECONCILED` when the bill already has one (BR5.3). */
  insertReconciliation(reconciliation: ReconciliationRecord): Promise<void>;

  // Label drafts (internal-ui CN-IU3; BR4.2, BR4.3). Deleted with the bill (`deleteBill`) and with
  // its content (`deleteBillContent`); the unit deletes them on submission and on the freeze.
  /** The labeller's draft of the bill, if any. */
  labelDraft(testBillId: TestBillId, labeller: StaffId): Promise<LabelDraftRecord | undefined>;
  /** A create-only save: refused `DRAFT_STALE` when the labeller already has a draft of the bill. */
  insertLabelDraft(draft: LabelDraftRecord): Promise<void>;
  /**
   * Replaces the draft only while it is at `expectedRevision`; answers false (nothing changed) when
   * it is not, or is gone.
   */
  updateLabelDraft(draft: LabelDraftRecord, expectedRevision: number): Promise<boolean>;
  /** Deletes the labeller's draft of the bill, or every draft of the bill; answers how many. */
  deleteLabelDrafts(testBillId: TestBillId, labeller?: StaffId): Promise<number>;
  /** The sweep (job role): deletes every draft last saved at or before `instant`; answers how many. */
  deleteLabelDraftsSavedBefore(instant: string): Promise<number>;
  /**
   * Per bill, whether `labeller` and whether anyone else has submitted a label (CN-IU7); a bill with
   * no label is absent.
   */
  labelStatus(
    testBillIds: readonly TestBillId[],
    labeller: StaffId,
  ): Promise<
    ReadonlyMap<string, { readonly ownSubmitted: boolean; readonly otherSubmitted: boolean }>
  >;

  // Deletion events: insert-only, never deleted (BR2.3, BR11.6)
  insertDeletionEvent(event: DeletionEventRecord): Promise<void>;
  deletionEvents(): Promise<DeletionEventRecord[]>;

  // ---------- Bolt 25 ----------

  // Withdrawal (BR6; security-design sections 6 and 7)
  /** The bill's withdrawal record, if it was withdrawn. */
  withdrawal(testBillId: TestBillId): Promise<WithdrawalRecord | undefined>;
  /**
   * Every export archive whose stored selection names the bill, locked for the rest of the
   * transaction (`FOR UPDATE`) in exportId order, so a withdrawal and a build's final step run one
   * after the other (R-03).
   */
  lockArchivesOfBill(testBillId: TestBillId): Promise<ExportArchiveRecord[]>;
  /** Deletes the bill's files, labels, reconciliation and answer key, keeping the bill row (BR6.1). */
  deleteBillContent(testBillId: TestBillId): Promise<void>;
  /** Refused `VALIDATION_FAILED` when the bill already has a withdrawal (one per bill). */
  insertWithdrawal(withdrawal: WithdrawalRecord): Promise<void>;
  /** Withdrawals with no `completedAt`, oldest first. */
  openWithdrawals(): Promise<WithdrawalRecord[]>;
  /** Every withdrawal record (restore step 2). */
  withdrawals(): Promise<WithdrawalRecord[]>;
  /** Sets `cachesClearedAt` and `completedAt` (the job role's only change to a withdrawal). */
  completeWithdrawal(
    withdrawalId: string,
    times: { readonly cachesClearedAt?: string; readonly completedAt?: string },
  ): Promise<void>;
  /** Every bill a consent backs, in ID order. */
  billsOfConsent(id: ContributorConsentId): Promise<TestBillRecord[]>;
  /** Marks a consent withdrawn, so it can back no new bill (BR6.6). */
  withdrawConsent(id: ContributorConsentId, at: string): Promise<void>;
  /** Every bill in one state, in ID order (restore). */
  billsInState(state: TestBillState): Promise<TestBillRecord[]>;

  // Queued file deletions (security-design section 7; NFR3.6)
  /** Queues keys; a key already queued is left as it is. */
  queueDeletions(rows: readonly FileDeletionPendingRecord[]): Promise<void>;
  /** Up to `limit` queued keys, oldest first. */
  pendingDeletions(limit: number): Promise<FileDeletionPendingRecord[]>;
  /** The keys still queued for one withdrawal. */
  pendingOfWithdrawal(withdrawalId: string): Promise<FileDeletionPendingRecord[]>;
  raiseDeletionAttempts(keys: readonly string[]): Promise<void>;
  removeDeletions(keys: readonly string[]): Promise<void>;

  // The beta hand-over key (reliability-design section 6; NFR3.10)
  /**
   * Inserts the key, or replaces a row at least `windowMs` older than this one. A younger row is a
   * retry: nothing changes and the earlier row is answered. Two identical claims at once end with
   * one claimed and one retry.
   */
  claimHandoverKey(key: BetaHandoverKeyRecord, windowMs: number): Promise<HandoverClaim>;
  /** Overwrites the key with this call's values (the earlier bill no longer exists). */
  replaceHandoverKey(key: BetaHandoverKeyRecord): Promise<void>;
  /** Deletes keys accepted at or before `before`; answers how many. */
  deleteHandoverKeysBefore(before: string): Promise<number>;

  // Export archives (created here because withdrawal locks them; built in Group 3)
  /** Inserts an archive with its stored selection, in one step. */
  insertArchive(archive: ExportArchiveRecord, bills: readonly TestBillId[]): Promise<void>;
  archive(id: ExportId): Promise<ExportArchiveRecord | undefined>;
  /** Sets a closing state and its time (withdrawn by the web app; expired or deleted by the job). */
  closeArchive(id: ExportId, state: ExportArchiveState, closedAt: string): Promise<void>;
  /** `ready` archives whose hour is up at `now`. */
  archivesExpiredBy(now: string): Promise<ExportArchiveRecord[]>;
  /** Deletes closed archives (and their selection) closed at or before `before`; answers how many. */
  deleteClosedArchivesBefore(before: string): Promise<number>;

  // The hourly sweep (job role)
  /** Quarantined originals past their delete-by time, of bills still awaiting redaction. */
  expiredOriginals(now: string): Promise<BillFileRecord[]>;
  /** Open uploads past their expiry. */
  uploadsExpiredBy(now: string): Promise<UploadSessionRecord[]>;
  /** Closes an upload session (`abandoned` by the sweep, `withdrawn` by a withdrawal). */
  closeUpload(id: UploadId, state: UploadSessionRecord["state"], closedAt: string): Promise<void>;
  /** Deletes closed upload sessions closed at or before `before`; answers how many. */
  deleteClosedUploadsBefore(before: string): Promise<number>;
  /** The rows the orphan sweep needs for one listing (security-design section 7). */
  sweepFacts(ids: NamedIds): Promise<SweepFacts>;
  /** Originals still stored past their delete-by time (the `test_set_quarantine_past_due` gauge). */
  quarantinePastDue(now: string): Promise<number>;
  /** Originals the render job stopped trying (the `test_set_render_gave_up` gauge). */
  renderGaveUp(maxAttempts: number): Promise<number>;

  // The render job (render role)
  /**
   * Claims one PDF original that is not fully rendered, has no claim younger than `claimMs` and
   * fewer than `maxAttempts` claims: sets `renderClaimedAt` and raises `renderAttempts`.
   */
  claimRender(now: string, claimMs: number, maxAttempts: number): Promise<RenderClaim | undefined>;
  /** The original's render columns, or `undefined` once its row is gone. */
  renderClaimOf(testBillId: TestBillId): Promise<RenderClaim | undefined>;
  /** Records one more page drawn and refreshes the claim; false when the row is gone. */
  recordRendered(testBillId: TestBillId, pagesRendered: number, at: string): Promise<boolean>;

  // ---------- Bolt 26 ----------

  // Accuracy runs (BR7)
  /** Refused `ALREADY_IMPORTED` when a run with the same runId exists (BR7.3). */
  insertRun(run: AccuracyRunRecord): Promise<void>;
  run(id: AccuracyRunId): Promise<AccuracyRunRecord | undefined>;
  /** Every imported run, newest first (ranAt, then runId). */
  runs(): Promise<AccuracyRunRecord[]>;
  /** The registered bills among `ids` (a bill not registered is absent), in ID order. */
  billsByIds(ids: readonly TestBillId[]): Promise<TestBillRecord[]>;
  /** The IDs of every withdrawn bill (BR6.7). */
  withdrawnBillIds(): Promise<TestBillId[]>;

  // Promotion records (BR8.7, BR8.12; security-design section 8)
  /** Refused `LIBRARY_BUSY` when the check already has a pending record. */
  insertPromotion(record: PromotionRecord): Promise<void>;
  promotion(id: PromotionId): Promise<PromotionRecord | undefined>;
  /** Every promotion record, newest request first. */
  promotions(): Promise<PromotionRecord[]>;
  /** The check's pending record, if any. */
  pendingPromotionOf(checkId: string): Promise<PromotionRecord | undefined>;
  /** Pending records requested at or before `before`, oldest first. */
  pendingPromotionsBefore(before: string): Promise<PromotionRecord[]>;
  /** Moves a pending record to applied or failed; false when it was not pending any more. */
  settlePromotion(
    id: PromotionId,
    status: "applied" | "failed",
    failedReason: string | undefined,
    settledAt: string,
  ): Promise<boolean>;

  // Exports (security-design section 6; infrastructure R-12 to R-14)
  /**
   * Starts an export in one step: refused `ALREADY_IN_FORCE` while the account has an archive
   * `building`, or `ready` and not past its `expiresAt` at `now` (NFR14.5); else inserts the
   * archive (generation 0) and its stored selection. Two starts by one account run one at a time.
   */
  startArchive(
    archive: ExportArchiveRecord,
    bills: readonly TestBillId[],
    now: string,
  ): Promise<void>;
  /** The archive's stored selection, in ID order. */
  archiveBillIds(id: ExportId): Promise<TestBillId[]>;
  /**
   * The export claim (export role): first moves to `failed` each stalled `building` archive (no
   * progress for `stallMs`) that already had `maxAttempts` claims; then, unless another `building`
   * archive made progress within `stallMs`, claims the oldest unclaimed or stalled one by raising
   * its generation and attempts. Claims run one at a time (one advisory lock).
   */
  claimArchive(
    now: string,
    stallMs: number,
    maxAttempts: number,
  ): Promise<{ claimed?: ExportArchiveRecord; failed: ExportId[] }>;
  /** Refreshes `lastProgressAt` while the archive is `building` at `generation`; false if lost. */
  refreshArchive(id: ExportId, generation: number, at: string): Promise<boolean>;
  /** The archive, locked for the rest of the transaction (`FOR UPDATE`). */
  lockArchive(id: ExportId): Promise<ExportArchiveRecord | undefined>;
  /** The archive's bills, locked `FOR SHARE`, so an uncommitted withdrawal is waited for (R-03). */
  lockArchiveBills(
    id: ExportId,
  ): Promise<Pick<TestBillRecord, "testBillId" | "source" | "state">[]>;
  /** Sets `ready` only while `building` at `generation`; false when the build lost. */
  markArchiveReady(
    id: ExportId,
    generation: number,
    built: {
      readonly sizeBytes: number;
      readonly partCount: number;
      readonly sha256: string;
      readonly builtAt: string;
      readonly expiresAt: string;
    },
  ): Promise<boolean>;
  /** Sets a lost build's archive `withdrawn` or `failed`, only while `building` at `generation`. */
  markArchiveLost(
    id: ExportId,
    generation: number,
    state: "withdrawn" | "failed",
    at: string,
  ): Promise<boolean>;
  insertAccuracyExport(record: AccuracyExportRecord): Promise<void>;
  accuracyExports(): Promise<AccuracyExportRecord[]>;
  /**
   * Records one served part in one statement (R-14): adds it to `partsServed` and, when every part
   * is in, sets `downloaded`, only while `ready` at `readyGeneration`. Answers the archive after
   * the change, or `undefined` when it was not ready at that generation.
   */
  recordPart(
    id: ExportId,
    readyGeneration: number,
    part: number,
    at: string,
  ): Promise<ExportArchiveRecord | undefined>;
}

/** The test-set store. */
export interface TestSetStore {
  /**
   * Runs `fn` in one transaction as `role`. A failed Result or a {@link StoreRefusal} rolls
   * everything back and is answered as it is; any other fault is retried (connection errors and
   * serialization failures only) and then answered `STORE_UNAVAILABLE`.
   */
  transaction<T>(role: TestSetRole, fn: (tx: TestSetTx) => Promise<Result<T>>): Promise<Result<T>>;
  /** A probe for the health route (`SELECT 1` as the app role). */
  ping(): Promise<Result<void>>;
  close(): Promise<void>;
}
