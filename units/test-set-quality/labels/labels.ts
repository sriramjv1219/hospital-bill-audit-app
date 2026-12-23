import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { TestBillId } from "@/contracts/types/ids";
import type {
  LabelDifference,
  LabelledBillValidator,
  LabellingData,
  StoredLabelView,
} from "@/contracts/types/interfaces/units";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import {
  IdentifierCheckInput,
  ReconcileInput,
  SubmitLabelsInput,
  TestBillRefInput,
} from "@/contracts/server/schemas/operations";
import { billPageKey, billRenderKey, uploadChunkKey } from "@/units/test-set-quality/files/keys";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import type { LabelRecord, TestBillRecord } from "@/units/test-set-quality/model/entities";
import {
  applySettlements,
  differences,
  fillLineIds,
  type FilledLabel,
} from "@/units/test-set-quality/model/labels";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import { transition } from "@/units/test-set-quality/model/stateMachine";
import {
  authorize,
  instantOf,
  LABELLERS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * The identifier check, blind labelling, differences and reconciliation (W4 to W6; BR2.3, BR2.4,
 * BR4.1 to BR4.7, BR5.1 to BR5.3; code-generation Step 19). A label is blind to the other until both
 * exist; then both are frozen and only a reconciliation, by one of the two labellers and only once,
 * settles their differences. The reconciled label is the first label with every settlement applied,
 * checked strictly again; it is worked out again from the stored labels and settlements whenever it
 * is needed, so it is never stored twice.
 */

/** What labelling needs. */
export interface LabelDeps extends OperationDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly validateLabelledBill: LabelledBillValidator;
  readonly declaredChecks: ReadonlySet<string>;
}

function redactedPages(files: Awaited<ReturnType<TestSetTx["billFiles"]>>): number[] {
  return files
    .filter((f) => f.kind === "redacted")
    .map((f) => f.pageNumber)
    .sort((a, b) => a - b);
}

/** The two labels in submission order: the first submitted is "first-label" (BR5.2). */
function ordered(labels: readonly LabelRecord[]): LabelRecord[] {
  return [...labels].sort(
    (a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.labelId.localeCompare(b.labelId),
  );
}

function viewOf(label: LabelRecord): StoredLabelView {
  return {
    labeller: label.labeller,
    labelledBill: label.labelledBill,
    pageLines: label.pageLines,
    issueLabels: label.issueLabels,
    submittedAt: label.submittedAt,
    frozen: label.frozen,
  };
}

function filled(label: LabelRecord): FilledLabel {
  return {
    labelledBill: label.labelledBill,
    pageLines: label.pageLines,
    issueLabels: label.issueLabels,
  };
}

/** A real bill in the set, or the refusal BR4.1 and BR2.4 give. */
export function usableBill(bill: TestBillRecord | undefined): Result<TestBillRecord> {
  if (!bill) return fail("NOT_FOUND", "no such test bill");
  if (bill.source === "synthetic")
    return fail("VALIDATION_FAILED", "a synthetic bill uses its answer key");
  if (bill.state !== "in-set") return fail("NOT_FOUND", "no such test bill");
  return ok(bill);
}

/**
 * W4: a staff member other than the redactor confirms no visible identifier (the bill enters the
 * set) or finds one (the bill and its pages are deleted outright, with an `identifier-found`
 * deletion event). The objects go first, so a failed delete leaves the bill as it was, to try again.
 */
export function confirmIdentifierCheck(
  deps: LabelDeps,
  raw: unknown,
): Promise<Result<{ state: "in-set" | "deleted" }>> {
  return runOperation(
    deps,
    "confirmIdentifierCheck",
    async (): Promise<Result<{ state: "in-set" | "deleted" }>> => {
      const input = parse(IdentifierCheckInput, raw);
      if (!input.ok) return input;
      const i = input.value;
      const allowed = await authorize(deps, {
        staffId: i.staffId,
        roles: LABELLERS,
        action: "write",
        targetType: "test-bill",
        targetId: i.testBillId,
      });
      if (!allowed.ok) return allowed;
      const checkable = (tx: TestSetTx, forUpdate: boolean) =>
        tx.bill(i.testBillId, { forUpdate }).then((bill): Result<TestBillRecord> => {
          if (!bill || bill.state !== "awaiting-check")
            return fail("NOT_FOUND", "no bill awaiting the check");
          if (bill.redactedBy === undefined)
            return fail("VALIDATION_FAILED", "the bill has no redacted page yet");
          if (bill.redactedBy === i.staffId)
            return fail("SAME_PERSON", "the redactor cannot check their own bill");
          return ok(bill);
        });
      if (i.outcome === "no-identifier") {
        return deps.store.transaction("app", async (tx) => {
          const bill = await checkable(tx, true);
          if (!bill.ok) return bill;
          const next = transition(bill.value.state, "no-identifier");
          if (!next.ok) return next;
          await tx.updateBill({
            ...bill.value,
            state: "in-set",
            identifierCheckedBy: i.staffId,
            identifierCheckedAt: instantOf(deps.clock),
          });
          return ok({ state: "in-set" as const });
        });
      }
      const found = await deps.store.transaction("app", async (tx) => {
        const bill = await checkable(tx, false);
        if (!bill.ok) return bill;
        const files = await tx.billFiles(i.testBillId);
        const uploads = await tx.openUploads(i.testBillId);
        return ok({ files, uploads });
      });
      if (!found.ok) return found;
      const keys: string[] = [];
      for (const f of found.value.files) {
        if (f.kind !== "redacted" || f.fileFormat === "jpeg") continue;
        keys.push(billPageKey(i.testBillId, f.pageNumber, f.fileFormat));
        if (f.fileFormat === "pdf") keys.push(billRenderKey(i.testBillId, f.pageNumber));
      }
      // The chunk keys 1..chunkCount, never a listing: the web credential has no ListBucket right
      // (founder decision on deviation 20). Deleting a chunk that was never sent counts as done.
      for (const u of found.value.uploads) {
        for (let n = 1; n <= u.chunkCount; n += 1) keys.push(uploadChunkKey(u.uploadId, n));
      }
      for (const key of keys) {
        const deleted = await deps.files.delete(key);
        if (!deleted.ok) return deleted;
      }
      const answer = await deps.store.transaction("app", async (tx) => {
        const bill = await checkable(tx, true);
        if (!bill.ok) return bill;
        const next = transition(bill.value.state, "identifier-found");
        if (!next.ok) return next;
        await tx.deleteBill(i.testBillId);
        // A beta consent covers only its bill and goes with it; a consented bill's consent is kept.
        if (bill.value.source === "beta" && bill.value.contributorConsentId) {
          await tx.deleteConsent(bill.value.contributorConsentId);
        }
        await tx.insertDeletionEvent({
          eventId: newRecordId("deletionEvent"),
          testBillId: i.testBillId,
          kind: "identifier-found",
          at: instantOf(deps.clock),
        });
        return ok({ state: "deleted" as const });
      });
      if (answer.ok) log("test-set.bill-deleted", { count: 1, testBillId: i.testBillId });
      return answer;
    },
  );
}

/**
 * W5: one labeller's label of an in-set real bill. Blind: the answer says nothing about the other
 * label. The same labeller's second submission replaces their label until the other label exists
 * (BR4.5); once both exist both are frozen and any further submission is LABELS_COMPLETE (BR4.2).
 */
export function submitLabels(deps: LabelDeps, raw: unknown): Promise<Result<void>> {
  return runOperation(deps, "submitLabels", async () => {
    const input = parse(SubmitLabelsInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "write",
      targetType: "label",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const answer = await deps.store.transaction("app", async (tx) => {
      const bill = usableBill(await tx.bill(i.testBillId, { forUpdate: true }));
      if (!bill.ok) return bill;
      const existing = await tx.labels(i.testBillId);
      if (
        existing.length >= 2 ||
        existing.some((l) => l.frozen) ||
        (await tx.reconciliation(i.testBillId))
      ) {
        return fail("LABELS_COMPLETE", "both labels are in");
      }
      const label = fillLineIds({
        testBillId: i.testBillId,
        envelope: i.labels,
        pages: redactedPages(await tx.billFiles(i.testBillId)),
        declaredChecks: deps.declaredChecks,
        validate: deps.validateLabelledBill,
      });
      if (!label.ok) return label;
      const own = existing.find((l) => l.labeller === i.staffId);
      await tx.putLabel({
        labelId: own?.labelId ?? newRecordId("label"),
        testBillId: i.testBillId,
        labeller: i.staffId,
        labelledBill: label.value.labelledBill,
        pageLines: [...label.value.pageLines],
        issueLabels: [...label.value.issueLabels],
        submittedAt: instantOf(deps.clock),
        frozen: false,
      });
      // CN-IU3 (BR4.3): the submission deletes the labeller's draft, and the freeze every draft of
      // the bill, in this same transaction.
      await tx.deleteLabelDrafts(i.testBillId, i.staffId);
      if (existing.some((l) => l.labeller !== i.staffId)) {
        await tx.freezeLabels(i.testBillId);
        await tx.deleteLabelDrafts(i.testBillId);
      }
      return okVoid();
    });
    if (answer.ok) log("test-set.labels-submitted", { count: 1, testBillId: i.testBillId });
    return answer;
  });
}

/** The labelling screen's data (BR4.4): pages, coverage labels and the caller's own label only. */
export function readLabellingData(deps: LabelDeps, raw: unknown): Promise<Result<LabellingData>> {
  return runOperation(deps, "readLabellingData", async () => {
    const input = parse(TestBillRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const bill = usableBill(await tx.bill(i.testBillId));
      if (!bill.ok) return bill;
      const labels = await tx.labels(i.testBillId);
      const own = labels.find((l) => l.labeller === i.staffId);
      return ok({
        testBillId: i.testBillId,
        coverage: bill.value.coverage,
        pages: redactedPages(await tx.billFiles(i.testBillId)),
        ...(own ? { ownLabel: viewOf(own) } : {}),
        otherSubmitted: labels.some((l) => l.labeller !== i.staffId),
      });
    });
  });
}

/** Only the caller's own label while one is missing; both once both exist (BR4.3). */
export function readLabels(
  deps: LabelDeps,
  raw: unknown,
): Promise<Result<{ labels: readonly StoredLabelView[] }>> {
  return runOperation(deps, "readLabels", async () => {
    const input = parse(TestBillRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "label",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const bill = usableBill(await tx.bill(i.testBillId));
      if (!bill.ok) return bill;
      const labels = ordered(await tx.labels(i.testBillId));
      const shown = labels.length >= 2 ? labels : labels.filter((l) => l.labeller === i.staffId);
      return ok({ labels: shown.map(viewOf) });
    });
  });
}

async function bothLabels(
  tx: TestSetTx,
  testBillId: TestBillId,
): Promise<Result<[LabelRecord, LabelRecord]>> {
  const bill = usableBill(await tx.bill(testBillId));
  if (!bill.ok) return bill;
  const labels = ordered(await tx.labels(testBillId));
  if (labels.length < 2) return fail("LABELS_INCOMPLETE", "both labels are needed");
  return ok([labels[0]!, labels[1]!]);
}

/** The differences between the two labels (BR5.1), once both exist. */
export function readDifferences(
  deps: LabelDeps,
  raw: unknown,
): Promise<Result<{ differences: readonly LabelDifference[] }>> {
  return runOperation(deps, "readDifferences", async () => {
    const input = parse(TestBillRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "label",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const both = await bothLabels(tx, i.testBillId);
      if (!both.ok) return both;
      return ok({ differences: differences(filled(both.value[0]), filled(both.value[1])) });
    });
  });
}

/** W6: one labeller settles every difference, once (BR5.2, BR5.3). */
export function reconcile(deps: LabelDeps, raw: unknown): Promise<Result<void>> {
  return runOperation(deps, "reconcile", async () => {
    const input = parse(ReconcileInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "write",
      targetType: "reconciliation",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const answer = await deps.store.transaction("app", async (tx): Promise<Result<void>> => {
      const both = await bothLabels(tx, i.testBillId);
      if (!both.ok) return both;
      const [first, second] = both.value;
      if (first.labeller !== i.staffId && second.labeller !== i.staffId) {
        return fail("ROLE_DENIED", "only one of the two labellers can reconcile");
      }
      if (await tx.reconciliation(i.testBillId))
        return fail("ALREADY_RECONCILED", "already reconciled");
      const settled = applySettlements({
        testBillId: i.testBillId,
        first: filled(first),
        second: filled(second),
        settlements: i.resolution.settlements,
        validate: deps.validateLabelledBill,
      });
      if (!settled.ok) return settled;
      await tx.insertReconciliation({
        reconciliationId: newRecordId("reconciliation"),
        testBillId: i.testBillId,
        settlements: i.resolution.settlements,
        reason: i.reason,
        reconciledBy: i.staffId,
        reconciledAt: instantOf(deps.clock),
      });
      return okVoid();
    });
    if (answer.ok) log("test-set.reconciled", { count: 1, testBillId: i.testBillId });
    return answer;
  });
}
