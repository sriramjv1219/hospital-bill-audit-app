import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ContributorConsentId, ExportId, TestBillId, UploadId } from "@/contracts/types/ids";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type { TestSetRole } from "@/units/test-set-quality/config";
import {
  CLOSED_EXPORT_STATES,
  type AnswerKeyRecord,
  type BetaHandoverKeyRecord,
  type BillFileRecord,
  type ConsentRecord,
  type DeletionEventRecord,
  type ExportArchiveRecord,
  type FileDeletionPendingRecord,
  type LabelRecord,
  type ReconciliationRecord,
  type ResidencyDecisionRecord,
  type TestBillRecord,
  type UploadSessionRecord,
  type WithdrawalRecord,
} from "@/units/test-set-quality/model/entities";
import {
  STORE_RETRY_DELAYS_MS,
  TransientStoreFault,
  withStoreRetry,
  type RetryTiming,
} from "@/units/test-set-quality/store/retry";
import { bolt26Ops, type Bolt26State } from "@/units/test-set-quality/store/inMemoryBolt26";
import { draftOps, dropDraftsOf } from "@/units/test-set-quality/store/inMemoryDrafts";
import type { LabelDraftRecord } from "@/units/test-set-quality/model/drafts";
import {
  StoreRefusal,
  type RenderClaim,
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
  withdrawals: Map<string, WithdrawalRecord>;
  pending: Map<string, FileDeletionPendingRecord>;
  handoverKeys: Map<string, BetaHandoverKeyRecord>;
  archives: Map<string, ExportArchiveRecord>;
  /** `exportId|testBillId` of each archive's stored selection. */
  archiveBills: Set<string>;
  runs: Bolt26State["runs"];
  promotions: Bolt26State["promotions"];
  accuracyExports: Bolt26State["accuracyExports"];
  /** Label drafts by `testBillId|labeller` (CN-IU3). */
  labelDrafts: Map<string, LabelDraftRecord>;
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
    withdrawals: new Map(),
    pending: new Map(),
    handoverKeys: new Map(),
    archives: new Map(),
    archiveBills: new Set(),
    runs: new Map(),
    promotions: new Map(),
    accuracyExports: new Map(),
    labelDrafts: new Map(),
  };
}

const byId = <T extends { testBillId: string }>(a: T, b: T) =>
  a.testBillId < b.testBillId ? -1 : a.testBillId > b.testBillId ? 1 : 0;

const claimOf = (f: BillFileRecord): RenderClaim => ({
  testBillId: f.testBillId,
  fileFormat: f.fileFormat,
  pageCount: f.pageCount,
  pagesRendered: f.pagesRendered,
  renderAttempts: f.renderAttempts,
  ...(f.renderClaimedAt ? { renderClaimedAt: f.renderClaimedAt } : {}),
});

const before = (instant: string | undefined, limit: string) =>
  instant !== undefined && Date.parse(instant) <= Date.parse(limit);

const fileKey = (f: Pick<BillFileRecord, "testBillId" | "kind" | "pageNumber">) =>
  `${f.testBillId}|${f.kind}|${f.pageNumber}`;
const labelKey = (l: Pick<LabelRecord, "testBillId" | "labeller">) =>
  `${l.testBillId}|${l.labeller}`;
const copy = <T>(value: T): T => structuredClone(value);

/** The Bolt 24 operations, implemented in `tx`; the Bolt 25 ones are added by `bolt25`. */
type Bolt24Tx = Pick<
  TestSetTx,
  | "decisionInForce"
  | "insertDecision"
  | "consent"
  | "consentByCode"
  | "insertConsent"
  | "deleteConsent"
  | "bill"
  | "insertBill"
  | "updateBill"
  | "deleteBill"
  | "listBills"
  | "inSetBills"
  | "insertAnswerKey"
  | "answerKey"
  | "billFiles"
  | "insertBillFile"
  | "deleteBillFiles"
  | "upload"
  | "insertUpload"
  | "updateUpload"
  | "openUploads"
  | "labels"
  | "putLabel"
  | "freezeLabels"
  | "reconciliation"
  | "insertReconciliation"
  | "insertDeletionEvent"
  | "deletionEvents"
>;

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
        for (const k of s().archiveBills) if (k.endsWith(`|${id}`)) s().archiveBills.delete(k);
        dropDraftsOf(s(), id);
      },
      listBills: async (after, limit, filter) => {
        await op("listBills");
        const labelled = (b: TestBillRecord, labeller: string) =>
          [...s().labels.values()].some(
            (l) => l.testBillId === b.testBillId && l.labeller === labeller,
          );
        return copy(
          [...s().bills.values()]
            .filter((b) => after === undefined || b.testBillId > after)
            .filter((b) => filter?.state === undefined || b.state === filter.state)
            .filter((b) => filter?.sources === undefined || filter.sources.includes(b.source))
            .filter(
              (b) =>
                filter?.ownLabel === undefined ||
                labelled(b, filter.ownLabel.labeller) === (filter.ownLabel.is === "submitted"),
            )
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
      deleteBillFiles: async (id, kind) => {
        await op("deleteBillFiles");
        for (const [k, f] of s().files)
          if (f.testBillId === id && f.kind === kind) s().files.delete(k);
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
      ...this.bolt25(s, op),
    };
  }

  /** The Bolt 25 operations over the same state (withdrawal, deletions, sink, sweep, render). */
  private bolt25(
    s: () => State,
    op: (name: string) => Promise<void>,
  ): Omit<TestSetTx, keyof Bolt24Tx> {
    return {
      withdrawal: async (testBillId) => {
        await op("withdrawal");
        return copy([...s().withdrawals.values()].find((w) => w.testBillId === testBillId));
      },
      lockArchivesOfBill: async (testBillId) => {
        await op("lockArchivesOfBill");
        const named = [...s().archiveBills]
          .filter((k) => k.endsWith(`|${testBillId}`))
          .map((k) => k.slice(0, k.indexOf("|")))
          .sort();
        return copy(named.flatMap((id) => s().archives.get(id) ?? []));
      },
      deleteBillContent: async (id) => {
        await op("deleteBillContent");
        s().answerKeys.delete(id);
        for (const [k, f] of s().files) if (f.testBillId === id) s().files.delete(k);
        for (const [k, l] of s().labels) if (l.testBillId === id) s().labels.delete(k);
        s().reconciliations.delete(id);
        dropDraftsOf(s(), id);
      },
      insertWithdrawal: async (w) => {
        await op("insertWithdrawal");
        if ([...s().withdrawals.values()].some((x) => x.testBillId === w.testBillId)) {
          throw new StoreRefusal("VALIDATION_FAILED", "the bill already has a withdrawal");
        }
        s().withdrawals.set(w.withdrawalId, copy(w));
      },
      openWithdrawals: async () => {
        await op("openWithdrawals");
        return copy(
          [...s().withdrawals.values()]
            .filter((w) => w.completedAt === undefined)
            .sort((a, b) => a.withdrawnAt.localeCompare(b.withdrawnAt)),
        );
      },
      withdrawals: async () => {
        await op("withdrawals");
        return copy([...s().withdrawals.values()].sort(byId));
      },
      completeWithdrawal: async (id, times) => {
        await op("completeWithdrawal");
        const w = s().withdrawals.get(id);
        if (!w) throw new StoreRefusal("NOT_FOUND", "no withdrawal");
        s().withdrawals.set(id, { ...w, ...times });
      },
      billsOfConsent: async (id) => {
        await op("billsOfConsent");
        return copy(
          [...s().bills.values()].filter((b) => b.contributorConsentId === id).sort(byId),
        );
      },
      withdrawConsent: async (id, at) => {
        await op("withdrawConsent");
        const c = s().consents.get(id);
        if (!c) throw new StoreRefusal("NOT_FOUND", "no consent");
        s().consents.set(id, { ...c, withdrawnAt: c.withdrawnAt ?? at });
      },
      billsInState: async (state) => {
        await op("billsInState");
        return copy([...s().bills.values()].filter((b) => b.state === state).sort(byId));
      },
      queueDeletions: async (rows) => {
        await op("queueDeletions");
        for (const row of rows) if (!s().pending.has(row.key)) s().pending.set(row.key, copy(row));
      },
      pendingDeletions: async (limit) => {
        await op("pendingDeletions");
        return copy(
          [...s().pending.values()]
            .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.key.localeCompare(b.key))
            .slice(0, limit),
        );
      },
      pendingOfWithdrawal: async (id) => {
        await op("pendingOfWithdrawal");
        return copy([...s().pending.values()].filter((p) => p.withdrawalId === id));
      },
      raiseDeletionAttempts: async (keys) => {
        await op("raiseDeletionAttempts");
        for (const key of keys) {
          const p = s().pending.get(key);
          if (p) s().pending.set(key, { ...p, attempts: p.attempts + 1 });
        }
      },
      removeDeletions: async (keys) => {
        await op("removeDeletions");
        for (const key of keys) s().pending.delete(key);
      },
      claimHandoverKey: async (key, windowMs) => {
        await op("claimHandoverKey");
        const earlier = s().handoverKeys.get(key.sha256);
        if (earlier && Date.parse(earlier.acceptedAt) > Date.parse(key.acceptedAt) - windowMs) {
          return { claimed: false, earlier: copy(earlier) };
        }
        s().handoverKeys.set(key.sha256, copy(key));
        return { claimed: true };
      },
      replaceHandoverKey: async (key) => {
        await op("replaceHandoverKey");
        s().handoverKeys.set(key.sha256, copy(key));
      },
      deleteHandoverKeysBefore: async (limit) => {
        await op("deleteHandoverKeysBefore");
        let n = 0;
        for (const [k, v] of s().handoverKeys)
          if (before(v.acceptedAt, limit)) {
            s().handoverKeys.delete(k);
            n += 1;
          }
        return n;
      },
      insertArchive: async (archive, bills) => {
        await op("insertArchive");
        if (s().archives.has(archive.exportId)) {
          throw new StoreRefusal("VALIDATION_FAILED", "archive already exists");
        }
        if (bills.some((b) => !s().bills.has(b))) throw new StoreRefusal("NOT_FOUND", "no bill");
        s().archives.set(archive.exportId, copy(archive));
        for (const b of bills) s().archiveBills.add(`${archive.exportId}|${b}`);
      },
      archive: async (id: ExportId) => {
        await op("archive");
        return copy(s().archives.get(id));
      },
      closeArchive: async (id, state, closedAt) => {
        await op("closeArchive");
        const a = s().archives.get(id);
        if (!a) throw new StoreRefusal("NOT_FOUND", "no archive");
        s().archives.set(id, { ...a, state, closedAt });
      },
      archivesExpiredBy: async (now) => {
        await op("archivesExpiredBy");
        return copy(
          [...s().archives.values()].filter((a) => a.state === "ready" && before(a.expiresAt, now)),
        );
      },
      deleteClosedArchivesBefore: async (limit) => {
        await op("deleteClosedArchivesBefore");
        let n = 0;
        for (const [id, a] of s().archives) {
          if (!CLOSED_EXPORT_STATES.includes(a.state) || !before(a.closedAt, limit)) continue;
          s().archives.delete(id);
          for (const k of s().archiveBills) if (k.startsWith(`${id}|`)) s().archiveBills.delete(k);
          n += 1;
        }
        return n;
      },
      expiredOriginals: async (now) => {
        await op("expiredOriginals");
        return copy(
          [...s().files.values()].filter(
            (f) =>
              f.kind === "quarantined-original" &&
              before(f.deleteBy, now) &&
              s().bills.get(f.testBillId)?.state === "awaiting-redaction",
          ),
        );
      },
      uploadsExpiredBy: async (now) => {
        await op("uploadsExpiredBy");
        return copy(
          [...s().uploads.values()].filter((u) => u.state === "open" && before(u.expiresAt, now)),
        );
      },
      closeUpload: async (id, state, closedAt) => {
        await op("closeUpload");
        const u = s().uploads.get(id);
        if (!u) throw new StoreRefusal("NOT_FOUND", "no upload");
        s().uploads.set(id, { ...u, state, closedAt });
      },
      deleteClosedUploadsBefore: async (limit) => {
        await op("deleteClosedUploadsBefore");
        let n = 0;
        for (const [id, u] of s().uploads)
          if (u.state !== "open" && before(u.closedAt, limit)) {
            s().uploads.delete(id);
            n += 1;
          }
        return n;
      },
      sweepFacts: async (ids) => {
        await op("sweepFacts");
        const bills = new Set(ids.testBillIds);
        return {
          bills: new Map(
            [...s().bills.values()]
              .filter((b) => bills.has(b.testBillId))
              .map((b) => [b.testBillId, b.state]),
          ),
          files: [...s().files.values()]
            .filter((f) => bills.has(f.testBillId))
            .map((f) => ({
              testBillId: f.testBillId,
              kind: f.kind,
              pageNumber: f.pageNumber,
              fileFormat: f.fileFormat,
            })),
          uploads: new Map(
            ids.uploadIds.flatMap((id) => {
              const u = s().uploads.get(id);
              return u ? [[id, u.state] as const] : [];
            }),
          ),
          archives: new Map(
            ids.exportIds.flatMap((id) => {
              const a = s().archives.get(id);
              return a ? [[id, copy(a)] as const] : [];
            }),
          ),
        };
      },
      quarantinePastDue: async (now) => {
        await op("quarantinePastDue");
        return [...s().files.values()].filter(
          (f) => f.kind === "quarantined-original" && before(f.deleteBy, now),
        ).length;
      },
      renderGaveUp: async (maxAttempts) => {
        await op("renderGaveUp");
        return [...s().files.values()].filter(
          (f) =>
            f.kind === "quarantined-original" &&
            f.renderAttempts >= maxAttempts &&
            f.pagesRendered < f.pageCount,
        ).length;
      },
      claimRender: async (now, claimMs, maxAttempts) => {
        await op("claimRender");
        const due = [...s().files.values()]
          .filter(
            (f) =>
              f.kind === "quarantined-original" &&
              f.fileFormat === "pdf" &&
              f.pagesRendered < f.pageCount &&
              f.renderAttempts < maxAttempts &&
              (f.renderClaimedAt === undefined ||
                Date.parse(f.renderClaimedAt) <= Date.parse(now) - claimMs),
          )
          .sort((a, b) => a.storedAt.localeCompare(b.storedAt) || byId(a, b))[0];
        if (!due) return undefined;
        const claimed = { ...due, renderClaimedAt: now, renderAttempts: due.renderAttempts + 1 };
        s().files.set(fileKey(due), claimed);
        return claimOf(claimed);
      },
      renderClaimOf: async (testBillId) => {
        await op("renderClaimOf");
        const f = [...s().files.values()].find(
          (x) => x.testBillId === testBillId && x.kind === "quarantined-original",
        );
        return f ? claimOf(f) : undefined;
      },
      recordRendered: async (testBillId, pagesRendered, at) => {
        await op("recordRendered");
        const f = [...s().files.values()].find(
          (x) => x.testBillId === testBillId && x.kind === "quarantined-original",
        );
        if (!f) return false;
        s().files.set(fileKey(f), {
          ...f,
          pagesRendered: Math.min(f.pageCount, Math.max(f.pagesRendered, pagesRendered)),
          renderClaimedAt: at,
        });
        return true;
      },
      ...bolt26Ops(s, op),
      ...draftOps(s, op),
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
