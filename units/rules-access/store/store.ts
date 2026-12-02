import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId } from "@/contracts/types/ids";
import type { ItemType } from "@/units/rules-access/model/common";
import type {
  LibraryVersion,
  NewRevision,
  RuleChange,
  StoredRevision,
} from "@/units/rules-access/model/library";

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
  /** The latest revision of each item of one kind, by key, 200 at most a page (performance design 4). */
  listLatest(input: {
    itemType: ItemType;
    after?: string;
    limit: number;
  }): Promise<Result<ItemPage>>;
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
