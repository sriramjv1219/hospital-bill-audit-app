import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId, PromotionId, StaffId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { itemRef, listNameOf, type ItemType } from "@/units/rules-access/model/common";
import type {
  ChangeStatus,
  LibraryVersion,
  NewRevision,
  PromotionRef,
  RuleChange,
  StoredRevision,
} from "@/units/rules-access/model/library";
import {
  DEFAULT_LOCK_LIMITS,
  LISTED_TARGETS,
  changeCursor,
  checkStateOf,
  reviewCursor,
  revisionRef,
  type ChangeCursor,
  type ChangePage,
  type CheckStateRow,
  type ItemPage,
  type ReviewCursor,
  type LibraryTx,
  type LockLimits,
  type RulesAccessStore,
  type SnapshotRows,
} from "@/units/rules-access/store/store";

interface State {
  versions: LibraryVersion[];
  revisions: StoredRevision[];
  changes: Map<string, RuleChange>;
  promotions: PromotionRef[];
}

const clone = <T>(value: T): T => structuredClone(value);

/**
 * An in-memory {@link RulesAccessStore} for unit tests that do not test the database (plan Step 5).
 * It follows the same rules as the PostgreSQL store: insert-only revisions and versions, contiguous
 * version and revision numbers, closed changes that never change, one library lock with a wait
 * limit, and a transaction that rolls back unless it succeeded.
 */
export class InMemoryRulesAccessStore implements RulesAccessStore {
  private state: State = { versions: [], revisions: [], changes: new Map(), promotions: [] };
  private tail: Promise<unknown> = Promise.resolve();
  /** Set by tests to make the next calls fail like a store that is down. */
  down = false;

  constructor(
    private readonly limits: LockLimits = DEFAULT_LOCK_LIMITS,
    private readonly now: () => number = Date.now,
  ) {}

  private unavailable<T>(): Result<T> | undefined {
    return this.down ? fail("STORE_UNAVAILABLE", "store is not answering") : undefined;
  }

  async ping(): Promise<Result<void>> {
    return this.unavailable<void>() ?? okVoid();
  }

  async latestVersion(): Promise<Result<LibraryVersion | undefined>> {
    return this.unavailable<LibraryVersion | undefined>() ?? ok(latest(this.state));
  }

  async versions(numbers: readonly number[]): Promise<Result<readonly LibraryVersion[]>> {
    const down = this.unavailable<readonly LibraryVersion[]>();
    if (down) return down;
    return ok(clone(this.state.versions.filter((v) => numbers.includes(v.number))));
  }

  async snapshotRows(upToVersion: number, day: string): Promise<Result<SnapshotRows>> {
    return this.unavailable<SnapshotRows>() ?? ok(snapshotRowsOf(this.state, upToVersion, day));
  }

  async highestRevisions(
    refs: readonly { itemType: ItemType; itemKey: string }[],
  ): Promise<Result<ReadonlyMap<string, number>>> {
    const down = this.unavailable<ReadonlyMap<string, number>>();
    if (down) return down;
    return ok(highest(this.state, refs));
  }

  async getChange(changeId: ChangeId): Promise<Result<RuleChange | undefined>> {
    const down = this.unavailable<RuleChange | undefined>();
    if (down) return down;
    const change = this.state.changes.get(changeId);
    return ok(change ? clone(change) : undefined);
  }

  async saveProposedChange(change: RuleChange): Promise<Result<void>> {
    const down = this.unavailable<void>();
    if (down) return down;
    if (change.status !== "proposed") return fail("INTERNAL", "only a proposed change is saved");
    if (this.state.changes.has(change.changeId)) return fail("INTERNAL", "change already exists");
    this.state.changes.set(change.changeId, clone(change));
    return okVoid();
  }

  async listLatest(input: {
    itemType: ItemType;
    after?: string;
    limit: number;
    keyPrefix?: string;
  }): Promise<Result<ItemPage>> {
    const down = this.unavailable<ItemPage>();
    if (down) return down;
    const best = new Map<string, StoredRevision>();
    for (const row of this.state.revisions) {
      if (row.itemType !== input.itemType) continue;
      if (input.keyPrefix !== undefined && !row.itemKey.startsWith(input.keyPrefix)) continue;
      const current = best.get(row.itemKey);
      if (!current || row.revision > current.revision) best.set(row.itemKey, row);
    }
    const keys = [...best.keys()]
      .sort()
      .filter((key) => input.after === undefined || key > input.after);
    const page = keys.slice(0, input.limit).map((key) => clone(best.get(key)!));
    const next = keys.length > input.limit ? page[page.length - 1].itemKey : undefined;
    return ok({ rows: page, ...(next ? { next } : {}) });
  }

  async revisionsByNumber(
    refs: readonly { itemType: ItemType; itemKey: string; revision: number }[],
  ): Promise<Result<ReadonlyMap<string, StoredRevision>>> {
    const down = this.unavailable<ReadonlyMap<string, StoredRevision>>();
    if (down) return down;
    const wanted = new Set(refs.map((r) => revisionRef(r.itemType, r.itemKey, r.revision)));
    const out = new Map<string, StoredRevision>();
    for (const r of this.state.revisions) {
      const id = revisionRef(r.itemType, r.itemKey, r.revision);
      if (wanted.has(id)) out.set(id, clone(r));
    }
    return ok(out);
  }

  async listChanges(input: {
    status?: ChangeStatus;
    after?: ChangeCursor;
    limit: number;
  }): Promise<Result<ChangePage>> {
    const down = this.unavailable<ChangePage>();
    if (down) return down;
    const newestFirst = (a: RuleChange, b: RuleChange) =>
      a.proposedAt !== b.proposedAt
        ? a.proposedAt < b.proposedAt
          ? 1
          : -1
        : a.changeId < b.changeId
          ? 1
          : a.changeId > b.changeId
            ? -1
            : 0;
    const after = input.after;
    const all = [...this.state.changes.values()]
      .filter((c) => input.status === undefined || c.status === input.status)
      .filter(
        (c) =>
          !after ||
          c.proposedAt < after.proposedAt ||
          (c.proposedAt === after.proposedAt && c.changeId < after.changeId),
      )
      .sort(newestFirst);
    const page = all.slice(0, input.limit).map((c) => {
      const { edits, ...rest } = clone(c);
      return {
        change: rest,
        editCount: edits.length,
        targets: edits.slice(0, LISTED_TARGETS).map((e) => ({
          targetType: e.targetType,
          targetKey: e.targetKey,
          operation: e.operation,
        })),
      };
    });
    const last = page[page.length - 1];
    const next = all.length > input.limit && last ? changeCursor(last.change) : undefined;
    return ok({ rows: page, ...(next ? { next } : {}) });
  }

  async listReviewDue(input: {
    day: string;
    owners: readonly StaffId[];
    after?: ReviewCursor;
    limit: number;
  }): Promise<Result<ItemPage>> {
    const down = this.unavailable<ItemPage>();
    if (down) return down;
    const best = new Map<string, StoredRevision>();
    for (const row of this.state.revisions) {
      const id = itemRef(row.itemType, row.itemKey);
      if ((best.get(id)?.revision ?? 0) < row.revision) best.set(id, row);
    }
    const key = (r: Pick<StoredRevision, "reviewDate" | "itemType" | "itemKey">) =>
      [r.reviewDate, r.itemType, r.itemKey] as const;
    const before = (a: readonly string[], b: readonly string[]) => {
      for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] < b[i];
      return false;
    };
    const after = input.after;
    const due = [...best.values()]
      .filter((r) => !r.ended && (r.reviewDate < input.day || input.owners.includes(r.owner)))
      .filter((r) => !after || before(key(after), key(r)))
      .sort((a, b) => (before(key(a), key(b)) ? -1 : before(key(b), key(a)) ? 1 : 0));
    const page = due.slice(0, input.limit).map(clone);
    const last = page[page.length - 1];
    const next = due.length > input.limit && last ? reviewCursor(last) : undefined;
    return ok({ rows: page, ...(next ? { next } : {}) });
  }

  async promotionsOf(checkId: string): Promise<Result<readonly PromotionRef[]>> {
    const down = this.unavailable<readonly PromotionRef[]>();
    if (down) return down;
    return ok(
      clone(
        this.state.promotions
          .filter((p) => p.checkId === checkId)
          .sort((a, b) => (a.promotedAt < b.promotedAt ? -1 : a.promotedAt > b.promotedAt ? 1 : 0)),
      ),
    );
  }

  async latestNonPromotionVersion(): Promise<Result<LibraryVersion | undefined>> {
    const down = this.unavailable<LibraryVersion | undefined>();
    if (down) return down;
    for (let i = this.state.versions.length - 1; i >= 0; i -= 1) {
      const version = this.state.versions[i];
      if (this.state.changes.get(version.changeId)?.kind !== "promotion") return ok(clone(version));
    }
    return ok(undefined);
  }

  async checkState(checkId: string): Promise<Result<CheckStateRow | undefined>> {
    const down = this.unavailable<CheckStateRow | undefined>();
    if (down) return down;
    let best: StoredRevision | undefined;
    for (const r of this.state.revisions)
      if (r.itemType === "check" && r.itemKey === checkId && (!best || r.revision > best.revision))
        best = r;
    return ok(best ? checkStateOf(best) : undefined);
  }

  async withLibraryLock<T>(body: (tx: LibraryTx) => Promise<Result<T>>): Promise<Result<T>> {
    const down = this.unavailable<T>();
    if (down) return down;
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => (release = resolve));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = await Promise.race([
      previous.then(() => "free" as const),
      new Promise<"busy">((resolve) => {
        timer = setTimeout(() => resolve("busy"), this.limits.lockWaitMs);
      }),
    ]);
    clearTimeout(timer);
    if (waited === "busy") {
      // The caller gave up; hand the queue position on once the holder before it finishes.
      void previous.then(release);
      return fail("LIBRARY_BUSY", "the library lock was not free in time");
    }
    const draft = clone(this.state);
    const started = this.now();
    let keep = false;
    const tx = new MemoryTx(
      draft,
      () => this.now() - started,
      this.limits,
      () => {
        keep = true;
      },
    );
    try {
      const result = await body(tx);
      if (result.ok || keep) this.state = draft;
      return result;
    } finally {
      release();
    }
  }

  async close(): Promise<void> {}

  /** Test-only: every promotion, in write order. */
  dumpPromotions(): PromotionRef[] {
    return clone(this.state.promotions);
  }

  /** Test-only: every revision, in write order. */
  dump(): StoredRevision[] {
    return clone(this.state.revisions);
  }
}

function latest(state: State): LibraryVersion | undefined {
  const last = state.versions[state.versions.length - 1];
  return last ? clone(last) : undefined;
}

function snapshotRowsOf(state: State, upToVersion: number, day: string): SnapshotRows {
  const rows = state.revisions
    .filter((r) => r.libraryVersion <= upToVersion && r.effectiveFrom <= day)
    .sort((a, b) =>
      a.itemType !== b.itemType
        ? a.itemType < b.itemType
          ? -1
          : 1
        : a.itemKey !== b.itemKey
          ? a.itemKey < b.itemKey
            ? -1
            : 1
          : a.effectiveFrom !== b.effectiveFrom
            ? a.effectiveFrom < b.effectiveFrom
              ? -1
              : 1
            : a.revision - b.revision,
    );
  const listVersions: Record<string, number> = {};
  for (const r of state.revisions) {
    if (r.libraryVersion > upToVersion) continue;
    const name = listNameOf(r.itemType, r.itemKey);
    listVersions[name] = Math.max(listVersions[name] ?? 0, r.libraryVersion);
  }
  return { rows: clone(rows), listVersions };
}

function highest(
  state: State,
  refs: readonly { itemType: ItemType; itemKey: string }[],
): Map<string, number> {
  const wanted = new Set(refs.map((r) => itemRef(r.itemType, r.itemKey)));
  const out = new Map<string, number>();
  for (const r of state.revisions) {
    const id = itemRef(r.itemType, r.itemKey);
    if (wanted.has(id)) out.set(id, Math.max(out.get(id) ?? 0, r.revision));
  }
  return out;
}

class MemoryTx implements LibraryTx {
  constructor(
    private readonly state: State,
    private readonly elapsed: () => number,
    private readonly limits: LockLimits,
    private readonly keep: () => void,
  ) {}

  checkpoint(): Result<void> {
    return this.elapsed() > this.limits.transactionMs
      ? fail("STORE_UNAVAILABLE", "transaction limit passed")
      : okVoid();
  }
  async latestVersion() {
    return ok(latest(this.state));
  }
  async getChange(changeId: ChangeId) {
    const change = this.state.changes.get(changeId);
    return ok(change ? clone(change) : undefined);
  }
  async highestRevisions(refs: readonly { itemType: ItemType; itemKey: string }[]) {
    return ok(highest(this.state, refs) as ReadonlyMap<string, number>);
  }
  async latestRevisions(refs: readonly { itemType: ItemType; itemKey: string }[]) {
    const wanted = new Set(refs.map((r) => itemRef(r.itemType, r.itemKey)));
    const out = new Map<string, StoredRevision>();
    for (const r of this.state.revisions) {
      const id = itemRef(r.itemType, r.itemKey);
      if (wanted.has(id) && (out.get(id)?.revision ?? 0) < r.revision) out.set(id, clone(r));
    }
    return ok(out as ReadonlyMap<string, StoredRevision>);
  }
  async snapshotRows(upToVersion: number, day: string) {
    return ok(snapshotRowsOf(this.state, upToVersion, day));
  }
  async insertChange(change: RuleChange): Promise<Result<void>> {
    if (this.state.changes.has(change.changeId)) return fail("INTERNAL", "change already exists");
    this.state.changes.set(change.changeId, clone(change));
    return okVoid();
  }
  async closeChange(
    changeId: ChangeId,
    patch: Parameters<LibraryTx["closeChange"]>[1],
  ): Promise<Result<void>> {
    const change = this.state.changes.get(changeId);
    if (!change || change.status !== "proposed")
      return fail("NOT_APPROVED", "the change is already closed");
    this.state.changes.set(changeId, { ...change, ...clone(patch) });
    return okVoid();
  }
  async insertVersion(version: LibraryVersion): Promise<Result<void>> {
    const last = latest(this.state)?.number ?? 0;
    if (version.number !== last + 1)
      return fail("INTERNAL", "library versions are numbered one after another");
    this.state.versions.push(clone(version));
    return okVoid();
  }
  async insertRevisions(
    libraryVersion: number,
    revisions: readonly NewRevision[],
  ): Promise<Result<void>> {
    const stopped = this.checkpoint();
    if (!stopped.ok) return stopped;
    if (!this.state.versions.some((v) => v.number === libraryVersion))
      return fail("INTERNAL", "revision written under a version that does not exist");
    const top = new Map<string, number>();
    for (const r of this.state.revisions) {
      const id = itemRef(r.itemType, r.itemKey);
      top.set(id, Math.max(top.get(id) ?? 0, r.revision));
    }
    for (const revision of revisions) {
      const id = itemRef(revision.itemType, revision.itemKey);
      if (revision.revision !== (top.get(id) ?? 0) + 1)
        return fail("INTERNAL", "revision numbers follow one another");
      top.set(id, revision.revision);
      this.state.revisions.push({ ...clone(revision), libraryVersion });
    }
    return okVoid();
  }
  async findPromotion(promotionId: PromotionId): Promise<Result<PromotionRef | undefined>> {
    const found = this.state.promotions.find((p) => p.promotionId === promotionId);
    return ok(found ? clone(found) : undefined);
  }
  async insertPromotion(promotion: PromotionRef): Promise<Result<void>> {
    if (
      this.state.promotions.some(
        (p) => p.promotionId === promotion.promotionId || p.changeId === promotion.changeId,
      )
    )
      return fail("INTERNAL", "a promotion record is used once");
    if (promotion.steppedUpAt > promotion.promotedAt)
      return fail("INTERNAL", "the step-up is after the promotion");
    this.state.promotions.push(clone(promotion));
    return okVoid();
  }
  commitDespiteFailure(): void {
    this.keep();
  }
}
