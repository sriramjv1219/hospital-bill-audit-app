// The search index of the bill-lines screen (W15 step 2; NFR11.3; performance design section 3).
// One entry per line, aligned with the lines: the lower-case text of the line as read and its
// "means" text with runs of spaces collapsed, and the two filter flags. It lives only in the
// screen's memory and nothing in it is ever sent (BR2.6). An indexer remembers each line object's
// entry, so after a save only the replaced line's entry is worked out again.
import type { LineView } from "@/contracts/types/shapes";

/** The three filters of the lines screen. */
export const LINE_FILTERS = ["all", "changed", "needs-look"] as const;
/** One filter. */
export type LineFilter = (typeof LINE_FILTERS)[number];

/** One line's entry. */
export interface LineEntry {
  readonly lineId: string;
  readonly text: string;
  readonly changedByYou: boolean;
  readonly needsALook: boolean;
}

/** Lower case with every run of white space collapsed to one space, trimmed. */
export function normaliseSearch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** The entry of one line (a held line needs a look; a corrected one was changed by you). */
export function entryOf(line: LineView, toConfirm: ReadonlySet<string>): LineEntry {
  return {
    lineId: line.lineId,
    text: normaliseSearch(`${line.originalDescription} ${line.standardDescription ?? ""}`),
    changedByYou: line.correctedByUser === true,
    needsALook: line.toConfirm === true || toConfirm.has(line.lineId),
  };
}

/** An index builder that keeps each line object's entry until the object is replaced. */
export interface LineIndexer {
  /** The index of `lines`, in their order. */
  index(lines: readonly LineView[], toConfirm?: readonly string[]): LineEntry[];
  /** How many entries were worked out so far (for the one-entry recompute test). */
  readonly computed: number;
}

/** A new indexer. */
export function createLineIndexer(): LineIndexer {
  const cache = new WeakMap<LineView, { entry: LineEntry; held: boolean }>();
  let computed = 0;
  return {
    index(lines, toConfirm = []) {
      const held = new Set(toConfirm);
      return lines.map((line) => {
        const known = cache.get(line);
        const isHeld = held.has(line.lineId);
        if (known && known.held === isHeld) return known.entry;
        computed += 1;
        const entry = entryOf(line, held);
        cache.set(line, { entry, held: isHeld });
        return entry;
      });
    },
    get computed() {
      return computed;
    },
  };
}

/** The IDs of the lines that match a search (already normalised) and a filter. */
export function matchLines(
  index: readonly LineEntry[],
  query: string,
  filter: LineFilter,
): Set<string> {
  const q = normaliseSearch(query);
  const visible = new Set<string>();
  for (const entry of index) {
    if (filter === "changed" && !entry.changedByYou) continue;
    if (filter === "needs-look" && !entry.needsALook) continue;
    if (q !== "" && !entry.text.includes(q)) continue;
    visible.add(entry.lineId);
  }
  return visible;
}
