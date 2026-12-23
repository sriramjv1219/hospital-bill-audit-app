import "server-only";
import { Pool, types, type PoolClient, type PoolConfig } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId, PromotionId, StaffId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import { itemRef, listNameOf, type ItemType } from "@/units/rules-access/model/common";
import type {
  ChangeStatus,
  ItemEdit,
  LibraryVersion,
  NewRevision,
  PromotionRef,
  RuleChange,
  StoredRevision,
} from "@/units/rules-access/model/library";
import { mapStoreError } from "@/units/rules-access/store/errors";
import {
  DEFAULT_LOCK_LIMITS,
  LISTED_TARGETS,
  WRITE_BATCH,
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

/** The advisory-lock key of the library-wide lock (one writer at a time, NFR3.4). */
const LIBRARY_LOCK_KEY = 7_204_001;
/** Every statement is cut off after 5 s, so a slow query never holds a connection (NFR3.4). */
export const STATEMENT_TIMEOUT_MS = 5_000;
/** A transaction left idle for 2 minutes is ended by the server, releasing its locks (NFR3.4). */
export const IDLE_IN_TRANSACTION_MS = 120_000;

// Keep dates as `yyyy-mm-dd` strings and instants as ISO strings, whatever the server's time zone.
const DATE_OID = 1082;
const TIMESTAMPTZ_OID = 1184;
/** The `pg` type parsers: dates stay `yyyy-mm-dd` strings and instants ISO strings. */
export const typeParsers = {
  getTypeParser: (oid: number, format?: "text" | "binary") => {
    if (oid === DATE_OID) return (value: string) => value;
    if (oid === TIMESTAMPTZ_OID) return (value: string) => new Date(value).toISOString();
    return types.getTypeParser(oid, format as "text");
  },
};

/** What the PostgreSQL store is built with. */
export interface PgStoreOptions {
  /** A connection string; the secret store supplies it, never a file (TS-8). */
  readonly connectionString?: string;
  /** Or a ready pool, for tests. */
  readonly pool?: Pool;
  readonly limits?: LockLimits;
  readonly max?: number;
}

type Row = Record<string, unknown>;

function toRevision(row: Row): StoredRevision {
  return {
    itemType: row.item_type as ItemType,
    itemKey: row.item_key as string,
    revision: row.revision as number,
    value: row.value as Record<string, unknown>,
    ended: row.ended as boolean,
    source: row.source as string,
    effectiveFrom: row.effective_from as string,
    owner: row.owner as StoredRevision["owner"],
    reviewDate: row.review_date as string,
    libraryVersion: row.library_version as number,
  };
}

function toVersion(row: Row): LibraryVersion {
  return {
    number: row.number as number,
    publishedAt: row.published_at as string,
    changeId: row.change_id as LibraryVersion["changeId"],
    chainHash: row.chain_hash as string,
  };
}

function toChange(row: Row): RuleChange {
  const change: Record<string, unknown> = {
    changeId: row.change_id,
    kind: row.kind,
    status: row.status,
    edits: row.edits,
    why: row.why,
    source: row.source,
    proposedBy: row.proposed_by,
    proposedAt: row.proposed_at,
    selfApproved: row.self_approved,
  };
  if (row.approved_by) change.approvedBy = row.approved_by;
  if (row.approved_at) change.approvedAt = row.approved_at;
  if (row.self_approval_reason) change.selfApprovalReason = row.self_approval_reason;
  if (row.library_version !== null && row.library_version !== undefined)
    change.libraryVersion = row.library_version;
  if (row.closed_reason) change.closedReason = row.closed_reason;
  return change as unknown as RuleChange;
}

const PROMOTION_COLUMNS =
  "promotion_id, check_id, change_id, library_version, staff_id, staff_session_id, stepped_up_at, promoted_at";

function toPromotion(row: Row): PromotionRef {
  return {
    promotionId: row.promotion_id as PromotionRef["promotionId"],
    checkId: row.check_id as PromotionRef["checkId"],
    changeId: row.change_id as PromotionRef["changeId"],
    libraryVersion: row.library_version as number,
    staffId: row.staff_id as PromotionRef["staffId"],
    staffSessionId: row.staff_session_id as PromotionRef["staffSessionId"],
    steppedUpAt: row.stepped_up_at as string,
    promotedAt: row.promoted_at as string,
  };
}

const REVISION_COLUMNS =
  "item_type, item_key, revision, value, ended, source, effective_from, owner, review_date, library_version";

/** A pool or one of its clients inside a transaction: anything that runs a query. */
export type Queryable = Pick<Pool | PoolClient, "query">;

async function selectSnapshotRows(
  db: Queryable,
  upToVersion: number,
  day: string,
): Promise<SnapshotRows> {
  const rows = await db.query(
    `SELECT ${REVISION_COLUMNS} FROM library_revisions
      WHERE library_version <= $1 AND effective_from <= $2::date`,
    [upToVersion, day],
  );
  const lists = await db.query(
    `SELECT list_name, max(library_version)::int AS v FROM library_revisions
      WHERE library_version <= $1 GROUP BY list_name`,
    [upToVersion],
  );
  const listVersions: Record<string, number> = {};
  for (const row of lists.rows) listVersions[row.list_name as string] = row.v as number;
  return { rows: rows.rows.map(toRevision), listVersions };
}

async function selectRevisions(
  db: Queryable,
  refs: readonly { itemType: ItemType; itemKey: string }[],
  latestOnly: boolean,
): Promise<Row[]> {
  if (refs.length === 0) return [];
  const result = await db.query(
    `SELECT ${latestOnly ? "DISTINCT ON (item_type, item_key) " : ""}${REVISION_COLUMNS}
       FROM library_revisions
      WHERE (item_type, item_key) IN (SELECT * FROM unnest($1::text[], $2::text[]))
      ${latestOnly ? "ORDER BY item_type, item_key, revision DESC" : ""}`,
    [refs.map((r) => r.itemType), refs.map((r) => r.itemKey)],
  );
  return result.rows;
}

/**
 * The PostgreSQL {@link RulesAccessStore} (TS-1). Timeouts: 5 s a statement, 30 s for the library
 * lock, 120 s idle in a transaction, 90 s for a whole transaction. Reads retry under the store
 * policy; a transaction does not (a statement cannot be retried inside a failed transaction).
 * Only this file and `migrate.ts` import `pg` (ESLint restricted imports; NFR4.1).
 */
export class PgRulesAccessStore implements RulesAccessStore {
  private readonly pool: Pool;
  private readonly ownsPool: boolean;
  private readonly limits: LockLimits;

  constructor(options: PgStoreOptions) {
    this.limits = options.limits ?? DEFAULT_LOCK_LIMITS;
    if (options.pool) {
      this.pool = options.pool;
      this.ownsPool = false;
    } else {
      const config: PoolConfig = {
        connectionString: options.connectionString,
        max: options.max ?? 10,
        statement_timeout: STATEMENT_TIMEOUT_MS,
        idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_MS,
        connectionTimeoutMillis: STATEMENT_TIMEOUT_MS,
        types: typeParsers,
      };
      this.pool = new Pool(config);
      this.ownsPool = true;
      // An idle client's error must not crash the process; the next call reports the failure.
      this.pool.on("error", () => undefined);
    }
  }

  /** A read: retried under the contracts store policy, every failure typed (plan Step 5). */
  private read<T>(body: (db: Queryable) => Promise<T>): Promise<Result<T>> {
    return withRetry(STORE_POLICY, async () => {
      try {
        return ok(await body(this.pool));
      } catch (error) {
        const failure = mapStoreError(error);
        log("store.call.failed", { code: failure.error.code });
        return failure;
      }
    });
  }

  ping(): Promise<Result<void>> {
    return this.read(async (db) => {
      await db.query("SELECT 1");
    });
  }

  latestVersion(): Promise<Result<LibraryVersion | undefined>> {
    return this.read(async (db) => {
      const result = await db.query(
        "SELECT number, published_at, change_id, chain_hash FROM library_versions ORDER BY number DESC LIMIT 1",
      );
      return result.rows[0] ? toVersion(result.rows[0]) : undefined;
    });
  }

  versions(numbers: readonly number[]): Promise<Result<readonly LibraryVersion[]>> {
    return this.read(async (db) => {
      const result = await db.query(
        "SELECT number, published_at, change_id, chain_hash FROM library_versions WHERE number = ANY($1::int[]) ORDER BY number",
        [numbers],
      );
      return result.rows.map(toVersion);
    });
  }

  snapshotRows(upToVersion: number, day: string): Promise<Result<SnapshotRows>> {
    return this.read((db) => selectSnapshotRows(db, upToVersion, day));
  }

  highestRevisions(
    refs: readonly { itemType: ItemType; itemKey: string }[],
  ): Promise<Result<ReadonlyMap<string, number>>> {
    return this.read(async (db) => {
      const rows = await selectRevisions(db, refs, true);
      return new Map(
        rows.map((r) => [
          itemRef(r.item_type as ItemType, r.item_key as string),
          r.revision as number,
        ]),
      );
    });
  }

  getChange(changeId: ChangeId): Promise<Result<RuleChange | undefined>> {
    return this.read(async (db) => {
      const result = await db.query("SELECT * FROM rule_changes WHERE change_id = $1", [changeId]);
      return result.rows[0] ? toChange(result.rows[0]) : undefined;
    });
  }

  async saveProposedChange(change: RuleChange): Promise<Result<void>> {
    if (change.status !== "proposed") return fail("INTERNAL", "only a proposed change is saved");
    try {
      await this.pool.query(
        `INSERT INTO rule_changes (change_id, kind, status, edits, why, source, proposed_by, proposed_at, self_approved)
         VALUES ($1, $2, 'proposed', $3::jsonb, $4, $5, $6, $7, false)`,
        [
          change.changeId,
          change.kind,
          JSON.stringify(change.edits),
          change.why,
          change.source,
          change.proposedBy,
          change.proposedAt,
        ],
      );
      return okVoid();
    } catch (error) {
      const failure = mapStoreError(error);
      log("store.call.failed", { code: failure.error.code });
      return failure;
    }
  }

  listLatest(input: {
    itemType: ItemType;
    after?: string;
    limit: number;
    keyPrefix?: string;
  }): Promise<Result<ItemPage>> {
    return this.read(async (db) => {
      const result = await db.query(
        `SELECT DISTINCT ON (item_key COLLATE "C") ${REVISION_COLUMNS} FROM library_revisions
          WHERE item_type = $1 AND ($2::text IS NULL OR item_key COLLATE "C" > $2 COLLATE "C")
            AND ($4::text IS NULL OR starts_with(item_key, $4))
          ORDER BY item_key COLLATE "C", revision DESC
          LIMIT $3`,
        [input.itemType, input.after ?? null, input.limit + 1, input.keyPrefix ?? null],
      );
      const rows = result.rows.map(toRevision);
      const page = rows.slice(0, input.limit);
      const next = rows.length > input.limit ? page[page.length - 1].itemKey : undefined;
      return { rows: page, ...(next ? { next } : {}) };
    });
  }

  revisionsByNumber(
    refs: readonly { itemType: ItemType; itemKey: string; revision: number }[],
  ): Promise<Result<ReadonlyMap<string, StoredRevision>>> {
    return this.read(async (db) => {
      if (refs.length === 0) return new Map<string, StoredRevision>();
      const result = await db.query(
        `SELECT ${REVISION_COLUMNS} FROM library_revisions
          WHERE (item_type, item_key, revision) IN
                (SELECT * FROM unnest($1::text[], $2::text[], $3::int[]))`,
        [refs.map((r) => r.itemType), refs.map((r) => r.itemKey), refs.map((r) => r.revision)],
      );
      return new Map(
        result.rows.map((row) => {
          const revision = toRevision(row);
          return [revisionRef(revision.itemType, revision.itemKey, revision.revision), revision];
        }),
      ) as ReadonlyMap<string, StoredRevision>;
    });
  }

  listChanges(input: {
    status?: ChangeStatus;
    after?: ChangeCursor;
    limit: number;
  }): Promise<Result<ChangePage>> {
    return this.read(async (db) => {
      const result = await db.query(
        `SELECT change_id, kind, status, why, source, proposed_by, proposed_at, approved_by, approved_at,
                self_approved, self_approval_reason, library_version, closed_reason,
                jsonb_array_length(edits)::int AS edit_count,
                (SELECT coalesce(jsonb_agg(jsonb_build_object('targetType', e->>'targetType',
                          'targetKey', e->>'targetKey', 'operation', e->>'operation') ORDER BY n), '[]'::jsonb)
                   FROM jsonb_array_elements(edits) WITH ORDINALITY AS t(e, n) WHERE n <= $4) AS targets
           FROM rule_changes
          WHERE ($1::text IS NULL OR status = $1)
            AND ($2::timestamptz IS NULL OR (proposed_at, change_id COLLATE "C") < ($2::timestamptz, $3::text COLLATE "C"))
          ORDER BY proposed_at DESC, change_id COLLATE "C" DESC
          LIMIT $5`,
        [
          input.status ?? null,
          input.after?.proposedAt ?? null,
          input.after?.changeId ?? null,
          LISTED_TARGETS,
          input.limit + 1,
        ],
      );
      const rows = result.rows.slice(0, input.limit).map((row) => {
        const change: Omit<RuleChange, "edits"> & { edits?: unknown } = toChange({
          ...row,
          edits: [],
        });
        delete change.edits;
        return {
          change,
          editCount: row.edit_count as number,
          targets: row.targets as Pick<ItemEdit, "targetType" | "targetKey" | "operation">[],
        };
      });
      const last = rows[rows.length - 1];
      const next = result.rows.length > input.limit && last ? changeCursor(last.change) : undefined;
      return { rows, ...(next ? { next } : {}) };
    });
  }

  listReviewDue(input: {
    day: string;
    owners: readonly StaffId[];
    after?: ReviewCursor;
    limit: number;
  }): Promise<Result<ItemPage>> {
    return this.read(async (db) => {
      const result = await db.query(
        `WITH latest AS (
           SELECT DISTINCT ON (item_type, item_key) ${REVISION_COLUMNS} FROM library_revisions
            ORDER BY item_type, item_key, revision DESC)
         SELECT * FROM latest
          WHERE NOT ended AND (review_date < $1::date OR owner = ANY($2::text[]))
            AND ($3::date IS NULL OR (review_date, item_type COLLATE "C", item_key COLLATE "C")
                                     > ($3::date, $4::text COLLATE "C", $5::text COLLATE "C"))
          ORDER BY review_date, item_type COLLATE "C", item_key COLLATE "C"
          LIMIT $6`,
        [
          input.day,
          [...input.owners],
          input.after?.reviewDate ?? null,
          input.after?.itemType ?? null,
          input.after?.itemKey ?? null,
          input.limit + 1,
        ],
      );
      const rows = result.rows.map(toRevision);
      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      const next = rows.length > input.limit && last ? reviewCursor(last) : undefined;
      return { rows: page, ...(next ? { next } : {}) };
    });
  }

  promotionsOf(checkId: string): Promise<Result<readonly PromotionRef[]>> {
    return this.read(async (db) => {
      const result = await db.query(
        `SELECT ${PROMOTION_COLUMNS} FROM check_promotions WHERE check_id = $1 ORDER BY promoted_at, promotion_id`,
        [checkId],
      );
      return result.rows.map(toPromotion);
    });
  }

  latestNonPromotionVersion(): Promise<Result<LibraryVersion | undefined>> {
    return this.read(async (db) => {
      const result = await db.query(
        `SELECT v.number, v.published_at, v.change_id, v.chain_hash
           FROM library_versions v JOIN rule_changes c ON c.change_id = v.change_id
          WHERE c.kind <> 'promotion'
          ORDER BY v.number DESC LIMIT 1`,
      );
      return result.rows[0] ? toVersion(result.rows[0]) : undefined;
    });
  }

  checkState(checkId: string): Promise<Result<CheckStateRow | undefined>> {
    return this.read(async (db) => {
      const rows = await selectRevisions(db, [{ itemType: "check", itemKey: checkId }], true);
      return rows[0] ? checkStateOf(toRevision(rows[0])) : undefined;
    });
  }

  async withLibraryLock<T>(body: (tx: LibraryTx) => Promise<Result<T>>): Promise<Result<T>> {
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error) {
      return mapStoreError(error);
    }
    let destroy = false;
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL lock_timeout = ${Math.trunc(this.limits.lockWaitMs)}`);
      await client.query(
        `SET LOCAL statement_timeout = ${Math.trunc(this.limits.lockWaitMs) + 1_000}`,
      );
      await client.query(
        `SET LOCAL idle_in_transaction_session_timeout = ${IDLE_IN_TRANSACTION_MS}`,
      );
      await client.query("SELECT pg_advisory_xact_lock($1)", [LIBRARY_LOCK_KEY]);
      await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
      const tx = new PgTx(client, Date.now(), this.limits.transactionMs);
      const result = await body(tx);
      if (result.ok || tx.keep) {
        await client.query("COMMIT");
      } else {
        await client.query("ROLLBACK");
      }
      return result;
    } catch (error) {
      destroy = true;
      try {
        await client.query("ROLLBACK");
        destroy = false;
      } catch {
        // The connection is broken; it is dropped below.
      }
      const failure = mapStoreError(error);
      log("store.call.failed", { code: failure.error.code });
      return failure;
    } finally {
      client.release(destroy);
    }
  }

  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }
}

class PgTx implements LibraryTx {
  keep = false;
  constructor(
    private readonly client: PoolClient,
    private readonly startedAt: number,
    private readonly transactionMs: number,
  ) {}

  private async run<T>(body: () => Promise<T>): Promise<Result<T>> {
    try {
      return ok(await body());
    } catch (error) {
      const failure = mapStoreError(error);
      log("store.call.failed", { code: failure.error.code });
      return failure;
    }
  }

  checkpoint(): Result<void> {
    return Date.now() - this.startedAt > this.transactionMs
      ? fail("STORE_UNAVAILABLE", "transaction limit passed")
      : okVoid();
  }

  latestVersion() {
    return this.run(async () => {
      const result = await this.client.query(
        "SELECT number, published_at, change_id, chain_hash FROM library_versions ORDER BY number DESC LIMIT 1",
      );
      return result.rows[0] ? toVersion(result.rows[0]) : undefined;
    });
  }

  getChange(changeId: ChangeId) {
    return this.run(async () => {
      const result = await this.client.query("SELECT * FROM rule_changes WHERE change_id = $1", [
        changeId,
      ]);
      return result.rows[0] ? toChange(result.rows[0]) : undefined;
    });
  }

  highestRevisions(refs: readonly { itemType: ItemType; itemKey: string }[]) {
    return this.run(async () => {
      const rows = await selectRevisions(this.client, refs, true);
      return new Map(
        rows.map((r) => [
          itemRef(r.item_type as ItemType, r.item_key as string),
          r.revision as number,
        ]),
      ) as ReadonlyMap<string, number>;
    });
  }

  latestRevisions(refs: readonly { itemType: ItemType; itemKey: string }[]) {
    return this.run(async () => {
      const rows = await selectRevisions(this.client, refs, true);
      return new Map(
        rows.map((r) => [itemRef(r.item_type as ItemType, r.item_key as string), toRevision(r)]),
      ) as ReadonlyMap<string, StoredRevision>;
    });
  }

  snapshotRows(upToVersion: number, day: string) {
    return this.run(() => selectSnapshotRows(this.client, upToVersion, day));
  }

  insertChange(change: RuleChange) {
    return this.run(async () => {
      await this.client.query(
        `INSERT INTO rule_changes (change_id, kind, status, edits, why, source, proposed_by, proposed_at,
                                   approved_by, approved_at, self_approved, self_approval_reason,
                                   library_version, closed_reason)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          change.changeId,
          change.kind,
          change.status,
          JSON.stringify(change.edits),
          change.why,
          change.source,
          change.proposedBy,
          change.proposedAt,
          change.approvedBy ?? null,
          change.approvedAt ?? null,
          change.selfApproved,
          change.selfApprovalReason ?? null,
          change.libraryVersion ?? null,
          change.closedReason ?? null,
        ],
      );
    });
  }

  async closeChange(
    changeId: ChangeId,
    patch: Parameters<LibraryTx["closeChange"]>[1],
  ): Promise<Result<void>> {
    const updated = await this.run(async () => {
      const result = await this.client.query(
        `UPDATE rule_changes SET status = $2, approved_by = $3, approved_at = $4, self_approved = $5,
                self_approval_reason = $6, library_version = $7, closed_reason = $8
          WHERE change_id = $1 AND status = 'proposed'`,
        [
          changeId,
          patch.status,
          patch.approvedBy ?? null,
          patch.approvedAt ?? null,
          patch.selfApproved,
          patch.selfApprovalReason ?? null,
          patch.libraryVersion ?? null,
          patch.closedReason ?? null,
        ],
      );
      return result.rowCount === 1;
    });
    if (!updated.ok) return updated;
    return updated.value ? okVoid() : fail("NOT_APPROVED", "the change is already closed");
  }

  insertVersion(version: LibraryVersion) {
    return this.run(async () => {
      await this.client.query(
        "INSERT INTO library_versions (number, published_at, change_id, chain_hash) VALUES ($1, $2, $3, $4)",
        [version.number, version.publishedAt, version.changeId, version.chainHash],
      );
    });
  }

  insertRevisions(libraryVersion: number, revisions: readonly NewRevision[]) {
    return this.run(async () => {
      for (let start = 0; start < revisions.length; start += WRITE_BATCH) {
        const stopped = this.checkpoint();
        if (!stopped.ok) throw Object.assign(new Error("transaction limit"), { code: "57014" });
        const batch = revisions.slice(start, start + WRITE_BATCH);
        await this.client.query(
          `INSERT INTO library_revisions (item_type, item_key, revision, list_name, value, ended, source,
                                         effective_from, owner, review_date, library_version)
           SELECT * FROM unnest($1::text[], $2::text[], $3::int[], $4::text[], $5::jsonb[], $6::boolean[],
                                $7::text[], $8::date[], $9::text[], $10::date[], $11::int[])`,
          [
            batch.map((r) => r.itemType),
            batch.map((r) => r.itemKey),
            batch.map((r) => r.revision),
            batch.map((r) => listNameOf(r.itemType, r.itemKey)),
            batch.map((r) => JSON.stringify(r.value)),
            batch.map((r) => r.ended),
            batch.map((r) => r.source),
            batch.map((r) => r.effectiveFrom),
            batch.map((r) => r.owner),
            batch.map((r) => r.reviewDate),
            batch.map(() => libraryVersion),
          ],
        );
      }
    });
  }

  findPromotion(promotionId: PromotionId) {
    return this.run(async () => {
      const result = await this.client.query(
        `SELECT ${PROMOTION_COLUMNS} FROM check_promotions WHERE promotion_id = $1`,
        [promotionId],
      );
      return result.rows[0] ? toPromotion(result.rows[0]) : undefined;
    });
  }

  insertPromotion(promotion: PromotionRef) {
    return this.run(async () => {
      await this.client.query(
        `INSERT INTO check_promotions (${PROMOTION_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          promotion.promotionId,
          promotion.checkId,
          promotion.changeId,
          promotion.libraryVersion,
          promotion.staffId,
          promotion.staffSessionId,
          promotion.steppedUpAt,
          promotion.promotedAt,
        ],
      );
    });
  }

  commitDespiteFailure(): void {
    this.keep = true;
  }
}
