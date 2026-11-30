// Step 8: retry policies from the time-limit table (BR1.8, BR9.2).
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  BETA_HANDOVER_POLICY,
  BILL_READER_POLICY,
  CONSENTED_RECORD_POLICY,
  OWNER_DELETION_POLICY,
  RETRY_POLICIES,
  STORE_POLICY,
  type RetryPolicy,
} from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";

/** An attempt that fails with `code` and records when each call started. */
function alwaysFailing(code: Parameters<typeof fail>[0]) {
  const calls: number[] = [];
  const attempt = async (): Promise<Result<string>> => {
    calls.push(Date.now());
    return fail(code, "synthetic failure");
  };
  return { attempt, calls };
}

async function runToEnd<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  void promise.finally(() => (settled = true));
  while (!settled) await jest.advanceTimersByTimeAsync(1_000);
  return promise;
}

describe("withRetry", () => {
  let logs: CapturedLogs;
  beforeEach(() => {
    jest.useFakeTimers({ now: 0 });
    logs = captureLogs();
  });
  afterEach(() => {
    logs.stop();
    jest.useRealTimers();
  });

  it.each<[string, RetryPolicy, Parameters<typeof fail>[0], number[]]>([
    ["store", STORE_POLICY, "STORE_UNAVAILABLE", [0, 100, 300, 700]],
    [
      "owner deletion",
      OWNER_DELETION_POLICY,
      "STORE_UNAVAILABLE",
      [0, 1000, 3000, 7000, 15000, 31000],
    ],
    ["consented record", CONSENTED_RECORD_POLICY, "STORE_FAILED", [0, 1000, 3000, 7000]],
    ["beta hand-over", BETA_HANDOVER_POLICY, "STORE_UNAVAILABLE", [0, 1000, 3000, 7000]],
  ])("%s: attempt count and backoff", async (_name, policy, code, expectedStarts) => {
    const { attempt, calls } = alwaysFailing(code);
    const result = await runToEnd(withRetry(policy, attempt));
    expect(result.ok).toBe(false);
    expect(calls).toEqual(expectedStarts);
    expect(calls).toHaveLength(policy.retries + 1);
  });

  it("bill reader: 3 retries at 2, 4 and 8 s plus jitter", async () => {
    const { attempt, calls } = alwaysFailing("SERVICE_UNAVAILABLE");
    const result = await runToEnd(withRetry(BILL_READER_POLICY, attempt, { random: () => 0.5 }));
    expect(calls).toEqual([0, 2500, 7000, 15500]);
    expect(result.ok ? "" : result.error.code).toBe("SERVICE_UNAVAILABLE");
  });

  it("bill reader: an attempt is cut at 120 s with READ_TIMEOUT, and all stop within 6 minutes", async () => {
    const calls: number[] = [];
    const never = () => {
      calls.push(Date.now());
      return new Promise<Result<string>>(() => undefined);
    };
    const result = await runToEnd(withRetry(BILL_READER_POLICY, never, { random: () => 0 }));
    expect(result.ok ? "" : result.error.code).toBe("READ_TIMEOUT");
    // 0 to 120 s, wait 2 s, 122 to 242 s, wait 4 s, 246 s until the 6-minute limit.
    expect(calls).toEqual([0, 122_000, 246_000]);
    expect(Date.now()).toBeLessThanOrEqual(360_000);
  });

  it("returns a non-retryable failure at once", async () => {
    const { attempt, calls } = alwaysFailing("READ_REJECTED");
    const result = await withRetry(BILL_READER_POLICY, attempt);
    expect(calls).toHaveLength(1);
    expect(result.ok ? "" : result.error.code).toBe("READ_REJECTED");
  });

  it("returns the first success without further attempts", async () => {
    let count = 0;
    const attempt = async (): Promise<Result<number>> => {
      count += 1;
      return count < 2 ? fail("STORE_UNAVAILABLE", "synthetic") : ok(count);
    };
    expect(await runToEnd(withRetry(STORE_POLICY, attempt))).toEqual(ok(2));
    expect(count).toBe(2);
  });

  it("turns a thrown fault into INTERNAL and retries it where the policy allows", async () => {
    let count = 0;
    const attempt = async (): Promise<Result<number>> => {
      count += 1;
      throw new Error("synthetic fault with Synthetic Patient Name");
    };
    const result = await runToEnd(withRetry(OWNER_DELETION_POLICY, attempt));
    expect(result.ok ? "" : result.error.code).toBe("INTERNAL");
    expect(count).toBe(6);
    expect(logs.raw()).not.toContain("Synthetic Patient Name");
  });

  it("replaces the final code where the policy names one", async () => {
    const { attempt } = alwaysFailing("INTERNAL");
    const result = await runToEnd(withRetry(CONSENTED_RECORD_POLICY, attempt));
    expect(result.ok ? "" : result.error.code).toBe("STORE_FAILED");
  });

  it("lists exactly the five policies of the time-limit table, frozen", () => {
    expect(Object.keys(RETRY_POLICIES)).toEqual([
      "store",
      "ownerDeletion",
      "consentedRecord",
      "betaHandover",
      "billReader",
    ]);
    expect(Object.isFrozen(STORE_POLICY)).toBe(true);
    expect(Object.isFrozen(STORE_POLICY.backoffMs)).toBe(true);
  });
});
