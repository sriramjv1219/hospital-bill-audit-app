import "server-only";
import type { StoredRevision } from "@/units/rules-access/model/library";

/**
 * The revisions in force on a day (BR1.6). `rows` are the revisions published in versions up to
 * the pinned one whose `effectiveFrom` is on or before the day; the order they arrive in does not
 * matter. For each item the revision with the latest `effectiveFrom` is in force, the higher
 * revision number winning a tie; an item whose winner is ended is left out. The result is ordered
 * by item kind and key, so the same rows always give the same snapshot (BR5.3).
 */
export function pickInForce(rows: Iterable<StoredRevision>): StoredRevision[] {
  const winners = new Map<string, StoredRevision>();
  for (const row of rows) {
    const id = `${row.itemType}|${row.itemKey}`;
    const current = winners.get(id);
    if (
      !current ||
      row.effectiveFrom > current.effectiveFrom ||
      (row.effectiveFrom === current.effectiveFrom && row.revision > current.revision)
    ) {
      winners.set(id, row);
    }
  }
  return [...winners.values()]
    .filter((row) => !row.ended)
    .sort((a, b) =>
      a.itemType === b.itemType
        ? a.itemKey < b.itemKey
          ? -1
          : a.itemKey > b.itemKey
            ? 1
            : 0
        : a.itemType < b.itemType
          ? -1
          : 1,
    );
}
