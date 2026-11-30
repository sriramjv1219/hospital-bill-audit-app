import "server-only";
import type { Failure, Result } from "@/contracts/types/errors";
import { fail, internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import type { RetryPolicy } from "@/contracts/server/retry/policies";

/** Options for tests: a random source for jitter. */
export interface RetryOptions {
  readonly random?: () => number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs one attempt within `timeoutMs`; a thrown fault becomes INTERNAL (BR1.5). */
async function attemptWithin<T>(
  attempt: () => Promise<Result<T>>,
  timeoutMs: number,
  policy: RetryPolicy,
): Promise<Result<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<Failure>((resolve) => {
    timer = setTimeout(() => resolve(fail(policy.timeoutCode, "attempt timed out")), timeoutMs);
  });
  const run = (async (): Promise<Result<T>> => {
    try {
      return await attempt();
    } catch (error) {
      logFault("unit.fault", error, { step: policy.name });
      return internal();
    }
  })();
  try {
    return await Promise.race([run, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls `attempt` under a retry policy from the time-limit table (BR1.8): each attempt has
 * the policy's time limit; a failure whose code the policy retries is tried again after
 * the backoff, up to the retry count and the total limit; any other failure is returned
 * at once.
 */
export async function withRetry<T>(
  policy: RetryPolicy,
  attempt: () => Promise<Result<T>>,
  options: RetryOptions = {},
): Promise<Result<T>> {
  const random = options.random ?? Math.random;
  const startedAt = Date.now();
  let last: Failure | undefined;
  for (let index = 0; index <= policy.retries; index += 1) {
    if (index > 0) {
      const delay = policy.backoffMs[index - 1] + Math.floor(random() * policy.jitterMs);
      const elapsed = Date.now() - startedAt;
      if (policy.totalLimitMs !== undefined && elapsed + delay >= policy.totalLimitMs) break;
      await sleep(delay);
    }
    const remaining =
      policy.totalLimitMs === undefined
        ? policy.attemptTimeoutMs
        : policy.totalLimitMs - (Date.now() - startedAt);
    const result = await attemptWithin(
      attempt,
      Math.min(policy.attemptTimeoutMs, remaining),
      policy,
    );
    if (result.ok) return result;
    last = result;
    log("retry.attempt-failed", { step: policy.name, code: result.error.code, count: index + 1 });
    if (!policy.retryOn.includes(result.error.code)) return result;
  }
  const final = last ?? fail(policy.timeoutCode, "no attempt fitted in the total time limit");
  return policy.finalCode ? fail(policy.finalCode, final.error.reason) : final;
}
