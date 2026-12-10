import "@/units/findings-report/boundary";

/**
 * Where a store call may give way to other work (plan Step 6). The in-memory store yields once
 * before each call's atomic step, so a test can interleave two builds in any order; production
 * code uses the immediate scheduler.
 */
export interface Scheduler {
  /** Resolves when the caller may take its next step. */
  yield(): Promise<void>;
}

/** Yields to already-queued work only, in call order. */
export const immediateScheduler: Scheduler = { yield: () => Promise.resolve() };

/** A small seeded random number generator (mulberry32), for repeatable interleavings. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A scheduler that releases waiting callers in a seeded random order (plan Step 7): every caller
 * waits until the next macrotask, then one waiting caller, chosen by the seed, goes on.
 */
export function interleavingScheduler(seed: number): Scheduler {
  const random = seededRandom(seed);
  const waiting: (() => void)[] = [];
  let draining = false;
  const drain = () => {
    if (waiting.length === 0) {
      draining = false;
      return;
    }
    const index = Math.floor(random() * waiting.length);
    const [next] = waiting.splice(index, 1);
    next();
    setImmediate(drain);
  };
  return {
    yield: () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (!draining) {
          draining = true;
          setImmediate(drain);
        }
      }),
  };
}
