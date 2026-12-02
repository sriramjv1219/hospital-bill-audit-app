import "server-only";
import type { RuleSnapshot } from "@/contracts/types/shapes";

/** The bounds of the pin cache (NFR14.2; TS-5): at most 8 labels and 256 MB together. */
export interface CacheBounds {
  readonly maxLabels: number;
  readonly maxBytes: number;
}

/** The starting bounds. */
export const DEFAULT_CACHE_BOUNDS: CacheBounds = Object.freeze({
  maxLabels: 8,
  maxBytes: 256 * 1024 * 1024,
});

interface Entry {
  readonly snapshot: RuleSnapshot;
  readonly bytes: number;
}

/**
 * A small least-recently-used map of built snapshots by label, bounded by label count and bytes
 * (TS-5, NFR14.2). A label's content never changes (BR5.3), so nothing is ever invalidated: the
 * oldest labels are dropped when a bound is passed, and an entry larger than the whole bound is
 * served but not kept.
 */
export class SnapshotCache {
  private readonly entries = new Map<string, Entry>();
  private held = 0;

  constructor(private readonly bounds: CacheBounds = DEFAULT_CACHE_BOUNDS) {}

  has(label: string): boolean {
    return this.entries.has(label);
  }

  get(label: string): RuleSnapshot | undefined {
    const entry = this.entries.get(label);
    if (!entry) return undefined;
    // Re-insert so the label counts as used most recently.
    this.entries.delete(label);
    this.entries.set(label, entry);
    return entry.snapshot;
  }

  /** Keeps the snapshot; returns false when it is larger than the whole bound and so not kept. */
  put(label: string, snapshot: RuleSnapshot, bytes: number): boolean {
    this.drop(label);
    if (bytes > this.bounds.maxBytes) return false;
    this.entries.set(label, { snapshot, bytes });
    this.held += bytes;
    while (this.entries.size > this.bounds.maxLabels || this.held > this.bounds.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.drop(oldest.value);
    }
    return this.entries.has(label);
  }

  private drop(label: string): void {
    const entry = this.entries.get(label);
    if (!entry) return;
    this.entries.delete(label);
    this.held -= entry.bytes;
  }

  /** The labels held, oldest first. */
  labels(): string[] {
    return [...this.entries.keys()];
  }

  /** Bytes held (the estimate each entry was stored with). */
  get bytes(): number {
    return this.held;
  }
}
