import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { QuarantinedBill, TestPageFile } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  CompleteRedactionInput,
  ReadTestPageInput,
  TestSetStaffInput,
} from "@/contracts/server/schemas/operations";
import { quarantineOriginalKey, quarantineRenderKey } from "@/units/test-set-quality/files/keys";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import type { BillFileRecord } from "@/units/test-set-quality/model/entities";
import { transition } from "@/units/test-set-quality/model/stateMachine";
import { fileKeysOf } from "@/units/test-set-quality/model/withdrawal";
import type { Renderer } from "@/units/test-set-quality/render/pool";
import {
  authorize,
  instantOf,
  OPS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore } from "@/units/test-set-quality/store/store";
import { deleteNow } from "@/units/test-set-quality/withdrawal/withdrawal";

/*
 * The quarantine view and the redaction of a beta original (functional-spec W8; BR2.5, BR2.6;
 * security-design section 5; code-generation Step 33). Only ops reach a quarantined original, and
 * only here: it is never listed with the register, shown for labelling or exported. Each page
 * opened writes one access-log entry. A PDF's pages are served from the pictures the render job
 * draws, or drawn on demand when the job has not reached them yet; an image original is its own
 * page. Ops then uploads the redacted pages with the Step 18 upload flow; saving the redaction
 * removes the original's BillFile rows and queues the original and its pictures for deletion, in
 * one transaction, and the bill moves to `awaiting-check` with its real coverage.
 */

/** What the quarantine view needs. */
export interface QuarantineDeps extends OperationDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly renderer: Renderer;
}

const originalOf = (files: readonly BillFileRecord[]) =>
  files.find((f) => f.kind === "quarantined-original");

/** Beta bills awaiting redaction with their original's format and dates; ops only. */
export function listQuarantine(
  deps: QuarantineDeps,
  raw: unknown,
): Promise<Result<{ bills: readonly QuarantinedBill[] }>> {
  return runOperation(deps, "listQuarantine", async () => {
    const input = parse(TestSetStaffInput, raw);
    if (!input.ok) return input;
    const allowed = await authorize(deps, {
      staffId: input.value.staffId,
      roles: OPS,
      action: "list",
      targetType: "test-bill",
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx) => {
      const bills: QuarantinedBill[] = [];
      for (const bill of await tx.billsInState("awaiting-redaction")) {
        if (bill.source !== "beta") continue;
        const original = originalOf(await tx.billFiles(bill.testBillId));
        if (!original?.deleteBy) continue;
        bills.push({
          testBillId: bill.testBillId,
          fileFormat: original.fileFormat,
          pageCount: original.pageCount,
          storedAt: original.storedAt,
          deleteBy: original.deleteBy,
        });
      }
      return ok({ bills });
    });
  });
}

/** One page of a beta original, for redaction; ops only, one access-log entry each (BR2.5). */
export function readQuarantinePage(
  deps: QuarantineDeps,
  raw: unknown,
): Promise<Result<TestPageFile>> {
  return runOperation(deps, "readQuarantinePage", async (): Promise<Result<TestPageFile>> => {
    const input = parse(ReadTestPageInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "read",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const found = await deps.store.transaction("app", async (tx) => {
      const bill = await tx.bill(i.testBillId);
      if (!bill || bill.source !== "beta" || bill.state !== "awaiting-redaction") {
        return fail("NOT_FOUND", "no such page");
      }
      const original = originalOf(await tx.billFiles(i.testBillId));
      return original && i.page <= original.pageCount
        ? ok(original)
        : fail("NOT_FOUND", "no such page");
    });
    if (!found.ok) return found;
    const original = found.value;
    const filename = `page-${String(i.page).padStart(2, "0")}`;
    const sourceKey = quarantineOriginalKey(original.testBillId, original.fileFormat);
    if (original.fileFormat !== "pdf") {
      const bytes = await deps.files.getBytes(sourceKey, original.sizeBytes);
      if (!bytes.ok) return bytes;
      return original.fileFormat === "png"
        ? ok({ bytes: bytes.value, contentType: "image/png", filename: `${filename}.png` })
        : ok({ bytes: bytes.value, contentType: "image/jpeg", filename: `${filename}.jpg` });
    }
    const pictureKey = quarantineRenderKey(original.testBillId, i.page);
    const picture = await deps.files.getBytes(pictureKey, 64 * 1024 * 1024);
    if (picture.ok) {
      return ok({ bytes: picture.value, contentType: "image/png", filename: `${filename}.png` });
    }
    if (picture.error.code !== "NOT_FOUND") return picture;
    // The render job has not drawn this page yet: draw it now and keep it for the next opening.
    const source = await deps.files.getBytes(sourceKey, original.sizeBytes);
    if (!source.ok) return source;
    const drawn = await deps.renderer.page(
      source.value,
      i.page,
      `req_${newId("JobId").slice("job_".length)}`,
    );
    if (!drawn.ok) return drawn;
    if (drawn.value.outcome !== "ok" || !drawn.value.png) {
      return fail("STORE_UNAVAILABLE", "the page could not be drawn");
    }
    await deps.files.put(pictureKey, drawn.value.png, { contentType: "image/png" });
    return ok({ bytes: drawn.value.png, contentType: "image/png", filename: `${filename}.png` });
  });
}

/**
 * Saves the redaction of a beta original (BR2.6): at least one redacted page must be stored; the
 * original's rows go and its keys are queued in the same transaction, the bill takes its real
 * coverage and moves to `awaiting-check`, and the files are then deleted in the same request.
 */
export function completeRedaction(
  deps: QuarantineDeps,
  raw: unknown,
): Promise<Result<{ state: "awaiting-check" }>> {
  return runOperation(deps, "completeRedaction", async () => {
    const input = parse(CompleteRedactionInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const at = instantOf(deps.clock);
    const saved = await deps.store.transaction("app", async (tx) => {
      const bill = await tx.bill(i.testBillId, { forUpdate: true });
      if (!bill || bill.source !== "beta") return fail("NOT_FOUND", "no beta bill");
      const next = transition(bill.state, "redacted");
      if (!next.ok) return fail("NOT_FOUND", "the bill is not awaiting redaction");
      const files = await tx.billFiles(i.testBillId);
      if (!files.some((f) => f.kind === "redacted")) {
        return fail("VALIDATION_FAILED", "no redacted page is stored yet");
      }
      const keys = fileKeysOf(files.filter((f) => f.kind === "quarantined-original"));
      await tx.deleteBillFiles(i.testBillId, "quarantined-original");
      await tx.queueDeletions(
        keys.map((key) => ({ key, testBillId: i.testBillId, queuedAt: at, attempts: 0 })),
      );
      await tx.updateBill({
        ...bill,
        state: "awaiting-check",
        coverage: i.coverage,
        redactedBy: bill.redactedBy ?? i.staffId,
      });
      return ok(keys);
    });
    if (!saved.ok) return saved;
    log("test-set.redaction-saved", { testBillId: i.testBillId, count: saved.value.length });
    await deleteNow(deps.files, saved.value, "redaction");
    return ok({ state: "awaiting-check" as const });
  });
}
