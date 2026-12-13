import "server-only";

/** The waits between tries of a test-set store call (reliability-design section 1). */
export const STORE_RETRY_DELAYS_MS: readonly number[] = [100, 200, 400];

/** A fault worth another try: a lost connection or a serialization failure, and nothing else. */
export class TransientStoreFault extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "TransientStoreFault";
  }
}

/** How the retry waits; tests pass a sleep that does not wait. */
export interface RetryTiming {
  readonly delays?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
  /** A factor from 0 to 1 for the jitter; `Math.random` unless a test fixes it. */
  readonly jitter?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `attempt`, and runs it again up to three times after a transient fault, at 100, 200 and
 * 400 ms with up to half of each wait added at random (reliability-design section 1). Any other
 * fault, and the fourth transient one, is thrown on to the caller.
 */
export async function withStoreRetry<T>(
  attempt: () => Promise<T>,
  isTransient: (error: unknown) => boolean,
  timing: RetryTiming = {},
): Promise<T> {
  const delays = timing.delays ?? STORE_RETRY_DELAYS_MS;
  const sleep = timing.sleep ?? realSleep;
  const jitter = timing.jitter ?? Math.random;
  for (let tryNumber = 0; ; tryNumber += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!isTransient(error) || tryNumber >= delays.length) throw error;
      await sleep(delays[tryNumber] * (1 + jitter() / 2));
    }
  }
}
