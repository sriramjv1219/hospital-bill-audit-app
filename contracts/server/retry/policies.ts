import "server-only";
import type { ErrorCode } from "@/contracts/types/errors";
import type { LogStep } from "@/contracts/server/log/events";

/** One row of the Contract Design time-limit table, as a retry policy (BR1.8). */
export interface RetryPolicy {
  readonly name: LogStep;
  /** Time limit for each attempt. */
  readonly attemptTimeoutMs: number;
  /** Retries after the first attempt. */
  readonly retries: number;
  /** Wait before retry n (index n - 1). */
  readonly backoffMs: readonly number[];
  /** Up to this many extra milliseconds of random wait before each retry. */
  readonly jitterMs: number;
  /** All attempts stop once this much time has passed since the first one started. */
  readonly totalLimitMs?: number;
  /** The code of an attempt that ran out of time. */
  readonly timeoutCode: ErrorCode;
  /** When set, the final failure is returned with this code. */
  readonly finalCode?: ErrorCode;
  /** Only failures with these codes are retried; any other is returned at once. */
  readonly retryOn: readonly ErrorCode[];
}

/** Freezes a policy, its backoff list and its retry codes so it cannot change at runtime. */
function definePolicy(policy: RetryPolicy): RetryPolicy {
  return Object.freeze({
    ...policy,
    backoffMs: Object.freeze([...policy.backoffMs]),
    retryOn: Object.freeze([...policy.retryOn]),
  });
}

/** Any store call inside a unit: 5 s, up to 3 retries at 100, 200, 400 ms. */
export const STORE_POLICY: RetryPolicy = definePolicy({
  name: "store-call",
  attemptTimeoutMs: 5_000,
  retries: 3,
  backoffMs: [100, 200, 400],
  jitterMs: 0,
  timeoutCode: "STORE_UNAVAILABLE",
  finalCode: "STORE_UNAVAILABLE",
  retryOn: ["STORE_UNAVAILABLE"],
});

/** Session deletion, per owner: 10 s, up to 5 retries, backoff 1 s doubling (ADR-002). */
export const OWNER_DELETION_POLICY: RetryPolicy = definePolicy({
  name: "owner-deletion",
  attemptTimeoutMs: 10_000,
  retries: 5,
  backoffMs: [1_000, 2_000, 4_000, 8_000, 16_000],
  jitterMs: 0,
  timeoutCode: "STORE_UNAVAILABLE",
  retryOn: ["STORE_UNAVAILABLE", "INTERNAL"],
});

/**
 * Consented-record store at close: 10 s, up to 3 retries (R-02). The table names no
 * backoff; 1 s doubling is used, as for owner deletion.
 */
export const CONSENTED_RECORD_POLICY: RetryPolicy = definePolicy({
  name: "consented-record",
  attemptTimeoutMs: 10_000,
  retries: 3,
  backoffMs: [1_000, 2_000, 4_000],
  jitterMs: 0,
  timeoutCode: "STORE_FAILED",
  finalCode: "STORE_FAILED",
  retryOn: ["STORE_FAILED", "STORE_UNAVAILABLE", "INTERNAL"],
});

/**
 * Beta hand-over: 30 s, up to 3 retries (R-03). The table names no backoff; 1 s doubling
 * is used.
 */
export const BETA_HANDOVER_POLICY: RetryPolicy = definePolicy({
  name: "beta-handover",
  attemptTimeoutMs: 30_000,
  retries: 3,
  backoffMs: [1_000, 2_000, 4_000],
  jitterMs: 0,
  timeoutCode: "STORE_UNAVAILABLE",
  retryOn: ["STORE_UNAVAILABLE", "INTERNAL"],
});

/**
 * Bill-reader adapter, per page: 120 s per attempt, up to 3 retries at 2, 4 and 8 s with
 * jitter, all attempts within 6 minutes (D-CD6, BR9.2). `READ_REJECTED` is a definite
 * refusal of the page and is not retried.
 */
export const BILL_READER_POLICY: RetryPolicy = definePolicy({
  name: "bill-reader",
  attemptTimeoutMs: 120_000,
  retries: 3,
  backoffMs: [2_000, 4_000, 8_000],
  jitterMs: 1_000,
  totalLimitMs: 360_000,
  timeoutCode: "READ_TIMEOUT",
  retryOn: ["READ_TIMEOUT", "SERVICE_UNAVAILABLE", "INTERNAL"],
});

/** Every retry policy; nothing outside this list retries (BR1.8). */
export const RETRY_POLICIES = Object.freeze({
  store: STORE_POLICY,
  ownerDeletion: OWNER_DELETION_POLICY,
  consentedRecord: CONSENTED_RECORD_POLICY,
  betaHandover: BETA_HANDOVER_POLICY,
  billReader: BILL_READER_POLICY,
});
