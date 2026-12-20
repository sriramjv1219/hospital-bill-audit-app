import "@/units/test-set-quality/boundary";
import type { z } from "zod";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import type { AccessLogAction, AccessLogTargetType } from "@/contracts/server/vocabulary/accessLog";
import { fail, internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import {
  STEP_UP_WITHIN_SECONDS,
  type TestSetAccess,
  type TestSetClock,
} from "@/units/test-set-quality/boundary";
import { parseStrict } from "@/units/test-set-quality/model/parseStrict";
import type { TestSetOperation } from "@/units/test-set-quality/telemetry/labels";

/*
 * What every C14 operation does around its own work (security-design sections 2, 3 and 11;
 * observability-design section 1): the store-closed switch, the strict input check, `authorize`
 * before any data is read, a fault caught as INTERNAL with its stack only, and one
 * `test-set.request` line with the operation, its outcome and its duration. No input value, file
 * byte, label, reference code or coverage text reaches a log line.
 */

/** The parts of the unit every operation reads. */
export interface OperationDeps {
  readonly access: TestSetAccess;
  readonly clock: TestSetClock;
  readonly storeClosed?: boolean;
}

/** The roles of the operations (BR11.2). Support can open nothing in the test set. */
export const OPS: readonly StaffRole[] = ["ops"];
export const LABELLERS: readonly StaffRole[] = ["ops", "domain-admin"];

/** Runs one operation: closed switch, fault catch, and the request log line. */
export async function runOperation<T>(
  deps: OperationDeps,
  operation: TestSetOperation,
  work: () => Promise<Result<T>>,
): Promise<Result<T>> {
  const started = deps.clock.now();
  let answer: Result<T>;
  if (deps.storeClosed) {
    answer = fail("STORE_UNAVAILABLE", "the test-set store is closed");
  } else {
    try {
      answer = await work();
    } catch (error) {
      logFault("test-set.request", error, { testSetOperation: operation });
      answer = internal();
    }
  }
  log("test-set.request", {
    testSetOperation: operation,
    testSetOutcome: answer.ok ? "ok" : answer.error.code,
    durationMs: Math.max(0, deps.clock.now() - started),
  });
  return answer;
}

/** The strict input check (TS-7): UNLISTED_FIELD, SCHEMA_VERSION_UNKNOWN or VALIDATION_FAILED. */
export function parse<S extends z.ZodType>(schema: S, raw: unknown): Result<z.output<S>> {
  return parseStrict(schema, raw);
}

/** One `authorize` call: the role check and the access-log entry, before any data is read (BR11.1). */
export async function authorize(
  deps: OperationDeps,
  request: {
    readonly staffId: StaffId;
    readonly roles: readonly StaffRole[];
    readonly action: AccessLogAction;
    readonly targetType: AccessLogTargetType;
    readonly targetId?: string;
    readonly stepUp?: { readonly staffSessionId?: StaffSessionId };
  },
): Promise<Result<void>> {
  const answer = await deps.access.authorize({
    staffId: request.staffId,
    roles: [...request.roles],
    action: request.action,
    targetType: request.targetType,
    ...(request.targetId !== undefined ? { targetId: request.targetId } : {}),
    // CN-TQ5: a second factor within 10 minutes; no session at all is STEP_UP_REQUIRED.
    ...(request.stepUp
      ? {
          stepUp: { withinSeconds: STEP_UP_WITHIN_SECONDS },
          ...(request.stepUp.staffSessionId
            ? { staffSessionId: request.stepUp.staffSessionId }
            : {}),
        }
      : {}),
  });
  if (answer.ok) return answer;
  const passed: readonly ErrorCode[] = [
    "ROLE_DENIED",
    "STEP_UP_REQUIRED",
    "STORE_UNAVAILABLE",
    "NOT_SIGNED_IN",
  ];
  return passed.includes(answer.error.code)
    ? answer
    : fail("STORE_UNAVAILABLE", "the access log could not be written");
}

/** The time now as the store writes it (UTC, milliseconds). */
export function instantOf(clock: TestSetClock): string {
  return new Date(clock.now()).toISOString();
}
