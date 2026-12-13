import "server-only";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { ContributorConsentId, TestBillId, UploadId } from "@/contracts/types/ids";
import type { TestSetRole } from "@/units/test-set-quality/config";
import type {
  AnswerKeyRecord,
  BillFileRecord,
  ConsentRecord,
  DeletionEventRecord,
  LabelRecord,
  ReconciliationRecord,
  ResidencyDecisionRecord,
  TestBillRecord,
  UploadSessionRecord,
} from "@/units/test-set-quality/model/entities";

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

/** The reads and writes of one transaction (Bolt 24 operations). */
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
