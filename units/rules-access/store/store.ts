import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId, PromotionId, StaffId } from "@/contracts/types/ids";
import type { ItemType } from "@/units/rules-access/model/common";
import type {
  ChangeStatus,
  CheckState,
  ItemEdit,
  LibraryVersion,
  NewRevision,
  PromotionRef,
  RuleChange,
  StoredRevision,
} from "@/units/rules-access/model/library";

/** A check's standing as `checkState` reads it (C13 promotionBasis, CN-44). */
export interface CheckStateRow {
  readonly state: CheckState | "retired";
  readonly promotionRecordId?: PromotionId;
}

/** Reads a check's standing from its latest revision: ended means retired. */
export function checkStateOf(revision: StoredRevision): CheckStateRow {
  if (revision.ended) return { state: "retired" };
  const state = revision.value.state as CheckState;
  const record = revision.value.promotionRecordId;
  return typeof record === "string" && record.length > 0
    ? { state, promotionRecordId: record as PromotionId }
    : { state };
}

/** What snapshot building reads: the candidate revisions and the version each list last changed at. */
export interface SnapshotRows {
  /** Revisions published in versions up to the pinned one with `effectiveFrom` on or before the day. */
  readonly rows: readonly StoredRevision[];
  /** Per list name (`nppa-ceiling`, `catalogue`, `checks`, `labelling`...), the highest library version that wrote it. */
  readonly listVersions: Readonly<Record<string, number>>;
}

/** A page of the latest revision of each item (the list operations). */
export interface ItemPage {
  readonly rows: readonly StoredRevision[];
  readonly next?: string;
}

/** At most this many edit targets are shown with one change in the change list (performance design 4). */
export const LISTED_TARGETS = 100;

/** One change in the change list: the change without its edits, how many it has, and the first targets. */
export interface ChangeRow {
  readonly change: Omit<RuleChange, "edits">;
  readonly editCount: number;
  /** The first {@link LISTED_TARGETS} edits' targets, in the change's order. */
  readonly targets: readonly Pick<ItemEdit, "targetType" | "targetKey" | "operation">[];
}

/** A keyset page of changes, newest proposal first. */
export interface ChangePage {
  readonly rows: readonly ChangeRow[];
  readonly next?: string;
}

/** Where a change list page starts: after this change, newest first. */
export interface ChangeCursor {
  readonly proposedAt: string;
  readonly changeId: string;
}

/** Where an overdue list page starts: after this item, oldest review date first. */
export interface ReviewCursor {
  readonly reviewDate: string;
  readonly itemType: ItemType;
  readonly itemKey: string;
}

/** The change-list cursor: proposal time and change ID. */
export function changeCursor(change: Pick<RuleChange, "proposedAt" | "changeId">): string {
  return `${change.proposedAt}~${change.changeId}`;
}

const CHANGE_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~(chg_[A-Za-z0-9_-]{22})$/;

/** Reads a change-list cursor; `undefined` when it is not one. */
export function parseChangeCursor(cursor: string): ChangeCursor | undefined {
  const match = CHANGE_CURSOR.exec(cursor);
  return match ? { proposedAt: match[1], changeId: match[2] } : undefined;
}

/** The overdue-list cursor: review date, item type and key. */
export function reviewCursor(
  row: Pick<StoredRevision, "reviewDate" | "itemType" | "itemKey">,
): string {
  return `${row.reviewDate}~${row.itemType}~${row.itemKey}`;
}

/** Reads an overdue-list cursor against the known item types; `undefined` when it is not one. */
export function parseReviewCursor(
  cursor: string,
  itemTypes: readonly string[],
): ReviewCursor | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})~([a-z-]+)~([^\n]{1,200})$/.exec(cursor);
  if (!match || !itemTypes.includes(match[2])) return undefined;
  return { reviewDate: match[1], itemType: match[2] as ItemType, itemKey: match[3] };
}

/** The writes of one library transaction (functional-spec W3 step 5; BR2.5, BR3.5). */
export interface LibraryTx {
  /** Fails with `STORE_UNAVAILABLE` once the 90 s transaction limit has passed (performance design 3). */
  checkpoint(): Result<void>;
  latestVersion(): Promise<Result<LibraryVersion | undefined>>;
  getChange(changeId: ChangeId): Promise<Result<RuleChange | undefined>>;
  /** The highest revision number of each item, by `type|key`; an item with none is absent. */
  highestRevisions(
    refs: readonly { itemType: ItemType; itemKey: string }[],
  ): Promise<Result<ReadonlyMap<string, number>>>;
  /** The highest revision of each item, by `type|key`. */
  latestRevisions(
    refs: readonly { itemType: ItemType; itemKey: string }[],
  ): Promise<Result<ReadonlyMap<string, StoredRevision>>>;
  snapshotRows(upToVersion: number, day: string): Promise<Result<SnapshotRows>>;
  insertChange(change: RuleChange): Promise<Result<void>>;
  /** Moves a `proposed` change to its closed status; the one update a change ever gets (BR2.7). */
  closeChange(
    changeId: ChangeId,
    patch: Pick<
      RuleChange,
      | "status"
      | "approvedBy"
      | "approvedAt"
      | "selfApproved"
      | "selfApprovalReason"
      | "libraryVersion"
      | "closedReason"
    >,
  ): Promise<Result<void>>;
  /** Writes version `version.number`, which must be the highest plus one. */
  insertVersion(version: LibraryVersion): Promise<Result<void>>;
  /** Writes revisions under `libraryVersion`, in batches (1,000 rows a statement). */
  insertRevisions(libraryVersion: number, revisions: readonly NewRevision[]): Promise<Result<void>>;
  /** The promotion recorded under this promotion record ID, if any (BR4.7: a record is used once). */
  findPromotion(promotionId: PromotionId): Promise<Result<PromotionRef | undefined>>;
  /** Records a promotion; its library version is written in the same transaction (NFR4.1). */
  insertPromotion(promotion: PromotionRef): Promise<Result<void>>;
  /**
   * Keeps what this transaction wrote even though the body returns a failure: used to record that
   * a change went stale (BR3.2) while the approval itself applies nothing.
   */
  commitDespiteFailure(): void;
}

/**
 * The rule-library store (nfr-design logical-components.md LibraryStore; TS-1). One typed `Result`
 * per call: no raw database error leaves the unit. Reads retry under the contracts store policy
 * (5 s, 3 retries); a transaction does not retry its statements (performance design 3).
 *
 * Errors: `STORE_UNAVAILABLE`, `LIBRARY_BUSY` (the library lock was not free in 30 s).
 */
export interface RulesAccessStore {
  /** A trivial read that proves the store answers (the health route, monitoring design). */
  ping(): Promise<Result<void>>;
  latestVersion(): Promise<Result<LibraryVersion | undefined>>;
  /** The versions with these numbers; a number with no version is absent. */
  versions(numbers: readonly number[]): Promise<Result<readonly LibraryVersion[]>>;
  /** Candidate revisions for a label and the versions each list last changed at (BR1.6, BR5.4). */
  snapshotRows(upToVersion: number, day: string): Promise<Result<SnapshotRows>>;
  highestRevisions(
    refs: readonly { itemType: ItemType; itemKey: string }[],
  ): Promise<Result<ReadonlyMap<string, number>>>;
  getChange(changeId: ChangeId): Promise<Result<RuleChange | undefined>>;
  /** Stores a `proposed` change; reports nothing to any snapshot (BR2.1). */
  saveProposedChange(change: RuleChange): Promise<Result<void>>;
  /**
   * The latest revision of each item of one kind, by key, 200 at most a page (performance design 4).
   * With `keyPrefix`, only keys starting with it (the reference-item `list` filter, CN-IU8).
   */
  listLatest(input: {
    itemType: ItemType;
    after?: string;
    limit: number;
    keyPrefix?: string;
  }): Promise<Result<ItemPage>>;
  /**
   * The revisions with exactly these numbers, keyed by {@link revisionRef}; a revision that does not
   * exist is absent (the before values of one change's edits, CN-IU4).
   */
  revisionsByNumber(
    refs: readonly { itemType: ItemType; itemKey: string; revision: number }[],
  ): Promise<Result<ReadonlyMap<string, StoredRevision>>>;
  /** Changes, newest proposal first, optionally of one status (performance design 4: keyset pages). */
  listChanges(input: {
    status?: ChangeStatus;
    after?: ChangeCursor;
    limit: number;
  }): Promise<Result<ChangePage>>;
  /**
   * Items whose latest revision is not ended and either has a review date before `day` or is owned
   * by one of `owners` (BR1.3, BR1.7, BR9.6), oldest review date first.
   */
  listReviewDue(input: {
    day: string;
    owners: readonly StaffId[];
    after?: ReviewCursor;
    limit: number;
  }): Promise<Result<ItemPage>>;
  /** Every promotion of a check, oldest first. */
  promotionsOf(checkId: string): Promise<Result<readonly PromotionRef[]>>;
  /**
   * The newest version whose change is of a kind other than `promotion` (C13 promotionBasis, CN-44;
   * test-set-quality RF1 A), or `undefined` when there is none.
   */
  latestNonPromotionVersion(): Promise<Result<LibraryVersion | undefined>>;
  /**
   * A check's standing from its latest stored revision (C13 promotionBasis, CN-44): its state, or
   * `retired` when the revision ended it, and the promotion record it went live with, if any.
   * `undefined` when the check has no stored row.
   */
  checkState(checkId: string): Promise<Result<CheckStateRow | undefined>>;
  /**
   * Runs `body` in one transaction under the library-wide lock (30 s wait, then `LIBRARY_BUSY`; 90 s
   * transaction limit). A failure from `body` rolls everything back unless it called
   * `commitDespiteFailure`.
   */
  withLibraryLock<T>(body: (tx: LibraryTx) => Promise<Result<T>>): Promise<Result<T>>;
  close(): Promise<void>;
}

/** The limits of the library lock and its transaction (NFR3.4; cicd-pipeline section 3). */
export interface LockLimits {
  readonly lockWaitMs: number;
  readonly transactionMs: number;
}

/** The starting limits: a 30 s wait for the lock and a 90 s transaction. */
export const DEFAULT_LOCK_LIMITS: LockLimits = Object.freeze({
  lockWaitMs: 30_000,
  transactionMs: 90_000,
});

/** Rows written in one statement (performance design 3). */
export const WRITE_BATCH = 1_000;

/** `type|key|revision`, the map key of {@link RulesAccessStore.revisionsByNumber}. */
export function revisionRef(itemType: ItemType, itemKey: string, revision: number): string {
  return `${itemType}|${itemKey}|${revision}`;
}
