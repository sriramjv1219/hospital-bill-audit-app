import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import {
  CHECK_DECLARATIONS,
  type CheckDeclaration,
} from "@/contracts/server/declarations/checkDeclarations";
import { allow, recordWrite, type Actor, type ChangeDeps } from "./actor";
import { ownProvenance, proposeAndApprove } from "./ownChange";
import { istDay } from "@/units/rules-access/library/time";
import type { ItemEdit, StoredRevision } from "@/units/rules-access/model/library";
import type { LibraryTx } from "@/units/rules-access/store/store";
import { newId } from "@/contracts/server/ids/newId";

/** The far day: every stored check row, whatever day it starts. */
const FAR_DAY = "9999-12-31";

/** What the sync did: how many rows it added, retired and brought back, and the version, if any. */
export interface SyncReport {
  readonly added: number;
  readonly retired: number;
  readonly revived: number;
  /** Absent when the stored rows already matched the declarations: nothing was published. */
  readonly ruleLibraryVersion?: string;
}

function startingThresholds(declaration: CheckDeclaration): Record<string, number | string> {
  return Object.fromEntries(
    declaration.thresholds
      .filter((t) => t.startingValue !== undefined)
      .map((t) => [t.key, t.startingValue as number | string]),
  );
}

/** The latest stored row of every check, by check ID, read inside the transaction. */
async function storedChecks(
  tx: LibraryTx,
  upTo: number,
): Promise<Result<Map<string, StoredRevision>>> {
  const rows = await tx.snapshotRows(upTo, FAR_DAY);
  if (!rows.ok) return rows;
  const out = new Map<string, StoredRevision>();
  for (const row of rows.value.rows) {
    if (row.itemType !== "check") continue;
    if ((out.get(row.itemKey)?.revision ?? 0) < row.revision) out.set(row.itemKey, row);
  }
  return ok(out);
}

/**
 * The declaration sync (BR4.2, BR4.3; NFR design R-21): makes the stored check rows match the
 * declarations bill-analysis ships. A declared check with no row gets a `shadow` row with its starting
 * thresholds; a stored check no longer declared gets an ended revision starting today (IST); a
 * retired check that is declared again comes back as `shadow`. It is its own change, of kind
 * `declaration-sync`, approved at once as a self-approval with the reason `declaration sync`, and its
 * own library version: it never runs inside another approval (R-21). It is computed and applied under
 * the library lock, so it is idempotent: a second run finds nothing to do and publishes nothing. It
 * never starts a library: the first version comes from the launch load (BR6.6).
 *
 * Ops only; on the web with a recent second factor; as the builder's deployment step through the
 * `declaration-sync` command, which names an ops account.
 *
 * Errors: ROLE_DENIED, STEP_UP_REQUIRED, VALIDATION_FAILED (an empty library), LIBRARY_BUSY.
 */
export async function syncDeclarations(
  deps: ChangeDeps,
  actor: Actor,
): Promise<Result<SyncReport>> {
  const allowed = await allow(deps, actor, ["ops"], true);
  if (!allowed.ok) return allowed;
  const changeId = newId("ChangeId");
  const logged = await recordWrite(deps, actor, changeId);
  if (!logged.ok) return logged;
  const now = deps.now();
  const today = istDay(now);
  const source = `declaration sync by ${actor.staffId}`;

  const result = await deps.store.withLibraryLock(async (tx): Promise<Result<SyncReport>> => {
    const version = await tx.latestVersion();
    if (!version.ok) return version;
    if (!version.value)
      return fail("VALIDATION_FAILED", "the library is empty: the launch load starts it");
    const stored = await storedChecks(tx, version.value.number);
    if (!stored.ok) return stored;

    const edits: ItemEdit[] = [];
    let added = 0;
    let retired = 0;
    let revived = 0;
    const declared = new Set(CHECK_DECLARATIONS.map((d) => d.checkId));
    for (const declaration of CHECK_DECLARATIONS) {
      const previous = stored.value.get(declaration.checkId);
      if (previous && !previous.ended) continue;
      // The new or revived row is owned by the ops user who runs the sync (BR1.10).
      const provenance = ownProvenance(previous, {
        source,
        staffId: actor.staffId,
        now,
        ownerActive: false,
      });
      const after = { state: "shadow", thresholds: startingThresholds(declaration), ...provenance };
      if (!previous) {
        edits.push({
          targetType: "check",
          targetKey: declaration.checkId,
          operation: "add",
          after,
        });
        added += 1;
      } else {
        edits.push({
          targetType: "check",
          targetKey: declaration.checkId,
          operation: "replace",
          beforeRevision: previous.revision,
          after,
        });
        revived += 1;
      }
    }
    for (const [checkId, previous] of stored.value) {
      if (declared.has(checkId) || previous.ended) continue;
      edits.push({
        targetType: "check",
        targetKey: checkId,
        operation: "end",
        beforeRevision: previous.revision,
        endOn: today,
      });
      retired += 1;
    }
    if (edits.length === 0) return ok({ added: 0, retired: 0, revived: 0 });
    const published = await proposeAndApprove(
      tx,
      {
        changeId,
        kind: "declaration-sync",
        edits,
        why: "declaration sync",
        source,
        staffId: actor.staffId,
        now,
      },
      { allowLive: false, declarationSync: true },
    );
    if (!published.ok) return published;
    return ok({ added, retired, revived, ruleLibraryVersion: published.value.label });
  });
  if (!result.ok) return result;
  log("library.sync", {
    changeKind: "declaration-sync",
    count: result.value.added + result.value.retired + result.value.revived,
  });
  return result;
}
