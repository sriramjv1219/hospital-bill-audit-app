import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { BILL_MODEL_SCHEMA_VERSION, BillModel } from "@/units/bill-analysis/model/billModel";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";

/** What a change to the bill model gives back: the model to write and the caller's answer. */
export interface ModelChange<T> {
  readonly model: BillModel;
  readonly value: T;
}

/**
 * The bill model's storage (security-design.md section 5; plan Step 17). The model is one whole
 * document per session, holding the case, its documents, lines and supporting records together
 * with the family's confirmations and corrections, so a rebuild can re-apply them by key
 * (BR3.1, BR3.2).
 *
 * - **All or nothing.** A change is computed in memory and written in one conditional store
 *   write (on the absence of the session's closed-session marker); a change that fails, or a
 *   model that does not match its strict shape, writes nothing and the previous model stays.
 * - **One change at a time per session.** Building, confirming and correcting each read the model,
 *   change it and write it back. They are queued per session, so two changes never interleave and
 *   none is lost. The store's marker check makes every write after deletion has started fail with
 *   `SESSION_INVALID`, so deletion never overlaps a write that could land after it.
 *
 * The in-memory queue protects one process, which is all the skeleton and the code tests run;
 * the store chosen with hosting must give the same guarantee across processes (a conditional
 * write on a revision, or a per-session lock), as security-design.md section 5 requires of it.
 */
export class BillModelRepository {
  /** The last queued change per session. */
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly store: BillAnalysisStore) {}

  /**
   * The session's bill model. `NOT_FOUND` when the session has none, also when the stored
   * document is the interim skeleton model, which is not a bill model.
   */
  async load(sessionId: SessionId): Promise<Result<BillModel>> {
    const stored = await this.store.getBillModel(sessionId);
    if (!stored.ok) return stored;
    if (stored.value.schemaVersion !== BILL_MODEL_SCHEMA_VERSION) {
      return fail("NOT_FOUND", "the session has no bill model");
    }
    const parsed = BillModel.safeParse(stored.value);
    if (!parsed.success) return fail("INTERNAL", "stored bill model did not match its shape");
    return ok(parsed.data);
  }

  /** Writes a whole model after checking it against its strict shape; nothing on a mismatch. */
  async save(sessionId: SessionId, model: BillModel): Promise<Result<void>> {
    const checked = BillModel.safeParse(model);
    if (!checked.success) return fail("INTERNAL", "bill model did not match its shape");
    if (checked.data.case.sessionId !== sessionId) {
      return fail("INTERNAL", "bill model belongs to another session");
    }
    return this.store.putBillModel(sessionId, checked.data);
  }

  /**
   * Runs one change to the session's model in the session's queue: `change` gets the current
   * model (or undefined when there is none) and returns the new model with an answer, or a
   * Failure. The new model is written in one go; a Failure, a fault or a refused write leaves the
   * stored model as it was.
   */
  change<T>(
    sessionId: SessionId,
    change: (current: BillModel | undefined) => Promise<Result<ModelChange<T>>>,
  ): Promise<Result<T>> {
    return this.serial(sessionId, async () => {
      const current = await this.load(sessionId);
      if (!current.ok && current.error.code !== "NOT_FOUND") return current;
      const next = await change(current.ok ? current.value : undefined);
      if (!next.ok) return next;
      const written = await this.save(sessionId, next.value.model);
      if (!written.ok) return written;
      return ok(next.value.value);
    });
  }

  private serial<T>(sessionId: SessionId, run: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(sessionId) ?? Promise.resolve();
    const next = previous.then(run, run);
    const tail = next.catch(() => undefined);
    this.tails.set(sessionId, tail);
    void tail.then(() => {
      if (this.tails.get(sessionId) === tail) this.tails.delete(sessionId);
    });
    return next;
  }
}
