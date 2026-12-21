// The burst label of the completion-time metric (scalability-design section 2; R-12, R-09;
// code-generation Step 13). Each completion writes its arrival row when it starts, refused or not,
// and counts the rows of the 10 s before its own row, its own row excluded. `burst` is `yes` at 5 or
// more. Arrival rows hold a time only: no session or file.
import "@/units/document-intake/boundary";
import type { IntakeClock } from "@/units/document-intake/boundary";

/** The window looked back over. */
export const BURST_WINDOW_MS = 10_000;
/** Arrivals in the window that make a burst. */
export const BURST_THRESHOLD = 5;
/** Arrival rows older than this are pruned. */
export const ARRIVAL_KEEP_MS = 60_000;

/** The label value. */
export type BurstLabel = "yes" | "no";

/** The label for a count of earlier arrivals in the window. */
export const burstLabel = (earlier: number): BurstLabel =>
  earlier >= BURST_THRESHOLD ? "yes" : "no";

/** Where arrivals are written. */
export interface ArrivalLog {
  /** Writes this completion's arrival and answers how many came in the 10 s before it. */
  arrive(): Promise<number>;
}

/** The in-memory arrival log. */
export class InMemoryArrivalLog implements ArrivalLog {
  private readonly arrivals: { id: number; at: number }[] = [];
  private nextId = 1;

  constructor(private readonly clock: IntakeClock) {}

  async arrive(): Promise<number> {
    const at = this.clock.now();
    const id = this.nextId++;
    while (this.arrivals.length > 0 && at - this.arrivals[0].at > ARRIVAL_KEEP_MS)
      this.arrivals.shift();
    const earlier = this.arrivals.filter(
      (a) => a.id !== id && a.at >= at - BURST_WINDOW_MS && a.at <= at,
    ).length;
    this.arrivals.push({ id, at });
    return earlier;
  }

  /** Deletes arrivals older than `before` (the clean-up job); answers how many. */
  expire(before: number): number {
    const kept = this.arrivals.filter((a) => a.at >= before);
    const n = this.arrivals.length - kept.length;
    this.arrivals.splice(0, this.arrivals.length, ...kept);
    return n;
  }

  /** Arrivals held (tests). */
  get size(): number {
    return this.arrivals.length;
  }
}
