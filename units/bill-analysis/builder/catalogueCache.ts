import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import { readSnapshotContent } from "@/units/bill-analysis/model/snapshotContent";
import { indexCatalogue, type CatalogueIndex } from "@/units/bill-analysis/builder/matching";

/** How many snapshot versions the cache keeps (a run pins one; a few cover a version change). */
const MAX_VERSIONS = 8;

/**
 * The catalogue lookup maps of the snapshots this process has built with, by rule library
 * version. A published snapshot never changes (contracts BR8.2), so its maps can be kept and
 * reused: by every build with that version, and by a line correction, whose input carries no
 * snapshot but whose description fix must re-match the line (BR5.7). The oldest version is
 * dropped first.
 */
export class CatalogueCache {
  private readonly indexes = new Map<string, CatalogueIndex>();

  /** The maps for a snapshot, built once per version. */
  indexFor(snapshot: RuleSnapshot): Result<CatalogueIndex> {
    const known = this.indexes.get(snapshot.ruleLibraryVersion);
    if (known) return ok(known);
    const content = readSnapshotContent(snapshot);
    if (!content.ok) return content;
    const index = indexCatalogue(content.value.catalogue);
    this.indexes.set(snapshot.ruleLibraryVersion, index);
    while (this.indexes.size > MAX_VERSIONS) {
      this.indexes.delete(this.indexes.keys().next().value as string);
    }
    return ok(index);
  }

  /** The maps of a version built with earlier in this process, if any. */
  get(ruleLibraryVersion: string): CatalogueIndex | undefined {
    return this.indexes.get(ruleLibraryVersion);
  }
}
