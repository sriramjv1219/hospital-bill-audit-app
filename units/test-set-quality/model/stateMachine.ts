import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { TestBillSource, TestBillState } from "@/contracts/server/vocabulary/testSet";

/*
 * The test bill's state machine (functional-spec.md section 4). A pure function: the stores and
 * the business logic ask it before every state change, so no path can make a move the design does
 * not draw.
 */

/** What can happen to a test bill. */
export const BILL_EVENTS = [
  "redacted",
  "no-identifier",
  "identifier-found",
  "quarantine-expired",
  "withdraw",
] as const;
/** A bill event. */
export type BillEvent = (typeof BILL_EVENTS)[number];

/** Where an event leads: a new state, or `deleted` when the bill itself is removed. */
export type BillOutcome = TestBillState | "deleted";

const MOVES: Readonly<Record<TestBillState, Partial<Record<BillEvent, BillOutcome>>>> = {
  "awaiting-redaction": {
    redacted: "awaiting-check",
    "quarantine-expired": "deleted",
    withdraw: "withdrawn",
  },
  "awaiting-check": {
    "no-identifier": "in-set",
    "identifier-found": "deleted",
    withdraw: "withdrawn",
  },
  "in-set": { withdraw: "withdrawn" },
  withdrawn: {},
};

/** The state a newly registered bill starts in (BR1.5, BR2.2, W1). */
export function initialState(source: TestBillSource): TestBillState {
  if (source === "synthetic") return "in-set";
  if (source === "beta") return "awaiting-redaction";
  return "awaiting-check";
}

/** The outcome of `event` on a bill in `state`, or `VALIDATION_FAILED` for a move the design does not draw. */
export function transition(state: TestBillState, event: BillEvent): Result<BillOutcome> {
  const next = MOVES[state][event];
  if (next === undefined) return fail("VALIDATION_FAILED", `no move ${event} from ${state}`);
  return ok(next);
}

/** True when a bill in `state` may be labelled, reconciled, exported or have its pages read (BR2.4). */
export function isUsable(state: TestBillState): boolean {
  return state === "in-set";
}
