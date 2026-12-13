import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ContributorConsentId, TestBillId, UploadId } from "@/contracts/types/ids";
import { fail, okVoid } from "@/contracts/server/errors/result";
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
import {
  STORE_RETRY_DELAYS_MS,
  TransientStoreFault,
  withStoreRetry,
  type RetryTiming,
} from "@/units/test-set-quality/store/retry";
import {
  StoreRefusal,
  type TestSetStore,
  type TestSetTx,
} from "@/units/test-set-quality/store/store";

/*
 * The in-memory test-set store (code-generation Step 9; Q12 A): the container's store until a
 * hosted one is chosen, and the store of the unit tests. Synthetic data only. Transactions run one
 * at a time and are all or nothing: a failed Result, a refusal or a fault restores the state the
 * transaction started from. A `fault` hook makes a named operation fail as a transient fault
 * (retried) or as an outage, so the retry and `STORE_UNAVAILABLE` paths can be tested.
 */

/** What the fault hook can make an operation do. */
export type StoreFault = "transient" | "unavailable" | undefined;

interface State {
  decisions: Map<string, ResidencyDecisionRecord>;
  consents: Map<string, ConsentRecord>;
  bills: Map<string, TestBillRecord>;
  answerKeys: Map<string, AnswerKeyRecord>;
  files: Map<string, BillFileRecord>;
  uploads: Map<string, UploadSessionRecord>;
  labels: Map<string, LabelRecord>;
  reconciliations: Map<string, ReconciliationRecord>;
  deletionEvents: DeletionEventRecord[];
}

function emptyState(): State {
  return {
    decisions: new Map(),
    consents: new Map(),
    bills: new Map(),
    answerKeys: new Map(),
    files: new Map(),
    uploads: new Map(),
    labels: new Map(),
    reconciliations: new Map(),
    deletionEvents: [],
  };
}

const fileKey = (f: Pick<BillFileRecord, "testBillId" | "kind" | "pageNumber">) =>
  `${f.testBillId}|${f.kind}|${f.pageNumber}`;
const labelKey = (l: Pick<LabelRecord, "testBillId" | "labeller">) =>
  `${l.testBillId}|${l.labeller}`;
const copy = <T>(value: T): T => structuredClone(value);

/** Options of the in-memory store. */
export interface InMemoryStoreOptions {
  /** Makes an operation fail: `transient` is retried, `unavailable` is not. */
  readonly fault?: (operation: string, role: TestSetRole) => StoreFault;
  /** Waits before each operation (load and race tests). */
  readonly delay?: (operation: string) => Promise<void>;
  /** The retry timing; tests pass waits of zero. */
  readonly retry?: RetryTiming;
}

/** The in-memory test-set store. */
export class InMemoryTestSetStore implements TestSetStore {
  private state: State = emptyState();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: InMemoryStoreOptions = {}) {}

  private async op(operation: string, role: TestSetRole): Promise<void> {
    if (this.closed) throw new Error("store closed");
    await this.options.delay?.(operation);
    const fault = this.options.fault?.(operation, role);
    if (fault === "transient") throw new TransientStoreFault(`${operation} transient fault`);
    if (fault === "unavailable") throw new Error(`${operation} unavailable`);
  }

  private tx(role: TestSetRole): TestSetTx {
    const s = () => this.state;
    const op = (name: string) => this.op(name, role);
    return {
      decisionInForce: async () => {
        await op("decisionInForce");
        return copy([...s().decisions.values()].find((d) => d.withdrawnAt === undefined));
      },
      insertDecision: async (decision) => {
        await op("insertDecision");
        if ([...s().decisions.values()].some((d) => d.withdrawnAt === undefined)) {
          throw new StoreRefusal("ALREADY_IN_FORCE", "a decision is in force");
        }
        s().decisions.set(decision.decisionId, copy(decision));
      },
      consent: async (id: ContributorConsentId) => {
        await op("consent");
        return copy(s().consents.get(id));
      },
      consentByCode: async (code) => {
        await op("consentByCode");
        return copy([...s().consents.values()].find((c) => c.referenceCode === code));
      },
      insertConsent: async (consent) => {
        await op("insertConsent");
        const used = [...s().consents.values()].some(
          (c) => c.referenceCode === consent.referenceCode,
        );
        if (used || s().consents.has(consent.contributorConsentId)) {
          throw new StoreRefusal("VALIDATION_FAILED", "reference code already used");
        }
        s().consents.set(consent.contributorConsentId, copy(consent));
      },
      deleteConsent: async (id) => {
        await op("deleteConsent");
        if ([...s().bills.values()].some((b) => b.contributorConsentId === id)) {
          throw new StoreRefusal("NOT_FOUND", "consent still backs a bill");
        }
        s().consents.delete(id);
      },
      bill: async (id: TestBillId) => {
        await op("bill");
        return copy(s().bills.get(id));
      },
      insertBill: async (bill) => {
        await op("insertBill");
        if (s().bills.has(bill.testBillId)) {
          throw new StoreRefusal("VALIDATION_FAILED", "test bill already registered");
        }
        if (bill.contributorConsentId && !s().consents.has(bill.contributorConsentId)) {
          throw new StoreRefusal("NOT_FOUND", "consent not found");
        }
        s().bills.set(bill.testBillId, copy(bill));
      },
      updateBill: async (bill) => {
        await op("updateBill");
        if (!s().bills.has(bill.testBillId)) throw new StoreRefusal("NOT_FOUND", "no such bill");
        s().bills.set(bill.testBillId, copy(bill));
      },
      deleteBill: async (id) => {
        await op("deleteBill");
        s().bills.delete(id);
        s().answerKeys.delete(id);
        for (const [k, f] of s().files) if (f.testBillId === id) s().files.delete(k);
        for (const [k, u] of s().uploads) if (u.testBillId === id) s().uploads.delete(k);
        for (const [k, l] of s().labels) if (l.testBillId === id) s().labels.delete(k);
        s().reconciliations.delete(id);
      },
      listBills: async (after, limit) => {
        await op("listBills");
        return copy(
          [...s().bills.values()]
            .filter((b) => after === undefined || b.testBillId > after)
            .sort((a, b) => (a.testBillId < b.testBillId ? -1 : 1))
            .slice(0, limit),
        );
      },
      inSetBills: async () => {
        await op("inSetBills");
        return copy([...s().bills.values()].filter((b) => b.state === "in-set"));
      },
      insertAnswerKey: async (key) => {
        await op("insertAnswerKey");
        if (!s().bills.has(key.testBillId)) throw new StoreRefusal("NOT_FOUND", "no such bill");
        s().answerKeys.set(key.testBillId, copy(key));
      },
      answerKey: async (id) => {
        await op("answerKey");
        return copy(s().answerKeys.get(id));
      },
      billFiles: async (id) => {
        await op("billFiles");
        return copy(
          [...s().files.values()]
            .filter((f) => f.testBillId === id)
            .sort((a, b) => a.pageNumber - b.pageNumber || (a.kind < b.kind ? -1 : 1)),
        );
      },
      insertBillFile: async (file) => {
        await op("insertBillFile");
        if (!s().bills.has(file.testBillId)) throw new StoreRefusal("NOT_FOUND", "no such bill");
        if (s().files.has(fileKey(file))) {
          throw new StoreRefusal("VALIDATION_FAILED", "page already stored");
        }
        s().files.set(fileKey(file), copy(file));
      },
      upload: async (id: UploadId) => {
        await op("upload");
        return copy(s().uploads.get(id));
      },
      insertUpload: async (upload) => {
        await op("insertUpload");
        if (!s().bills.has(upload.testBillId)) throw new StoreRefusal("NOT_FOUND", "no such bill");
        s().uploads.set(upload.uploadId, copy(upload));
      },
      updateUpload: async (upload) => {
        await op("updateUpload");
        if (!s().uploads.has(upload.uploadId)) throw new StoreRefusal("NOT_FOUND", "no upload");
        s().uploads.set(upload.uploadId, copy(upload));
      },
      openUploads: async (id) => {
        await op("openUploads");
        return copy(
          [...s().uploads.values()].filter((u) => u.testBillId === id && u.state === "open"),
        );
      },
      labels: async (id) => {
        await op("labels");
        return copy(
          [...s().labels.values()]
            .filter((l) => l.testBillId === id)
            .sort((a, b) =>
              a.submittedAt < b.submittedAt ? -1 : a.submittedAt > b.submittedAt ? 1 : 0,
            ),
        );
      },
      putLabel: async (label) => {
        await op("putLabel");
        if (s().reconciliations.has(label.testBillId)) {
          throw new StoreRefusal("ALREADY_RECONCILED", "labels are settled");
        }
        if (!s().bills.has(label.testBillId)) throw new StoreRefusal("NOT_FOUND", "no such bill");
        s().labels.set(labelKey(label), copy(label));
      },
      freezeLabels: async (id) => {
        await op("freezeLabels");
        for (const [k, l] of s().labels)
          if (l.testBillId === id) s().labels.set(k, { ...l, frozen: true });
      },
      reconciliation: async (id) => {
        await op("reconciliation");
        return copy(s().reconciliations.get(id));
      },
      insertReconciliation: async (reconciliation) => {
        await op("insertReconciliation");
        if (s().reconciliations.has(reconciliation.testBillId)) {
          throw new StoreRefusal("ALREADY_RECONCILED", "already reconciled");
        }
        s().reconciliations.set(reconciliation.testBillId, copy(reconciliation));
      },
      insertDeletionEvent: async (event) => {
        await op("insertDeletionEvent");
        s().deletionEvents.push(copy(event));
      },
      deletionEvents: async () => {
        await op("deletionEvents");
        return copy(s().deletionEvents);
      },
    };
  }

  async transaction<T>(
    role: TestSetRole,
    fn: (tx: TestSetTx) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    const run = async (): Promise<Result<T>> =>
      withStoreRetry(
        async () => {
          const before = structuredClone(this.state);
          try {
            const result = await fn(this.tx(role));
            if (!result.ok) this.state = before;
            return result;
          } catch (error) {
            this.state = before;
            throw error;
          }
        },
        (error) => error instanceof TransientStoreFault,
        { delays: STORE_RETRY_DELAYS_MS, ...this.options.retry },
      ).catch((error: unknown): Result<T> => {
        if (error instanceof StoreRefusal) return fail(error.code, error.message);
        return fail("STORE_UNAVAILABLE", "test-set store unavailable");
      });
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  async ping(): Promise<Result<void>> {
    if (this.closed) return fail("STORE_UNAVAILABLE", "store closed");
    try {
      await this.op("ping", "app");
      return okVoid();
    } catch {
      return fail("STORE_UNAVAILABLE", "test-set store unavailable");
    }
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
