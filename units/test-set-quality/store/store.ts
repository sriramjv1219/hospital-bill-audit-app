import "server-only";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { ContributorConsentId, ExportId, TestBillId, UploadId } from "@/contracts/types/ids";
import type { TestBillState } from "@/contracts/server/vocabulary/testSet";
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
import type { SweepFacts } from "@/units/test-set-quality/model/sweep";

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
  /** A page of bills by ID, after `after`. */
  listBills(after: TestBillId | undefined, limit: number): Promise<TestBillRecord[]>;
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
