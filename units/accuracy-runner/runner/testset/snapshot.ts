import "server-only";
import { readFile } from "node:fs/promises";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail } from "@/contracts/server/errors/result";
import { createRulesAccess, type RulesAccessDeps } from "@/units/rules-access";

/*
 * Loading the rule snapshot (security-design.md section 3; NFR7.7, NFR7.12 of rules-access; C13).
 * The snapshot is read only from the file at `/snapshot.json` and checked by rules-access's own
 * `loadSnapshotFile` (schema version, shapes and checksum). The runner never connects to the rule
 * library store and holds no staff credential: rules-access is built with a store stand-in that
 * refuses every call, so no path through the unit can reach a store.
 */

/** Where the snapshot file is mounted read-only in the container (section 1). */
export const SNAPSHOT_PATH = "/snapshot.json";

const refuse = async () =>
  fail("SERVICE_UNAVAILABLE", "the accuracy runner holds no rule store (NFR7.7)");

/** A rule store that refuses every call: the runner reads rules from the snapshot file only. */
export const NO_RULE_STORE: RulesAccessDeps["store"] = {
  ping: refuse,
  latestVersion: refuse,
  versions: refuse,
  snapshotRows: refuse,
  highestRevisions: refuse,
  getChange: refuse,
  saveProposedChange: refuse,
  listLatest: refuse,
  revisionsByNumber: refuse,
  listChanges: refuse,
  listReviewDue: refuse,
  promotionsOf: refuse,
  latestNonPromotionVersion: refuse,
  checkState: refuse,
  withLibraryLock: refuse,
  close: async () => undefined,
};

/** The checked rule snapshot, or `bad-snapshot` (contract C13). */
export type SnapshotRead =
  | { readonly ok: true; readonly snapshot: RuleSnapshot }
  | { readonly ok: false; readonly reason: "bad-snapshot" };

/** Checks snapshot bytes through rules-access's `loadSnapshotFile`; any refusal is `bad-snapshot`. */
export async function loadSnapshotBytes(bytes: Uint8Array): Promise<SnapshotRead> {
  const rules = createRulesAccess({ store: NO_RULE_STORE });
  const loaded = await rules.loadSnapshotFile(bytes);
  if (!loaded.ok) return { ok: false, reason: "bad-snapshot" };
  return { ok: true, snapshot: loaded.value };
}

/** Reads the snapshot file at `file` (by default `/snapshot.json`) and checks it. */
export async function loadSnapshot(file: string = SNAPSHOT_PATH): Promise<SnapshotRead> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(file));
  } catch {
    return { ok: false, reason: "bad-snapshot" };
  }
  return loadSnapshotBytes(bytes);
}
