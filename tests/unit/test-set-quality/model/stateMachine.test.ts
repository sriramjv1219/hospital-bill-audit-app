import {
  BILL_EVENTS,
  initialState,
  isUsable,
  transition,
} from "@/units/test-set-quality/model/stateMachine";
import { TEST_BILL_STATES } from "@/contracts/server/vocabulary/testSet";

describe("the test-bill state machine (functional-spec section 4)", () => {
  const allowed: Record<string, Record<string, string>> = {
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

  for (const state of TEST_BILL_STATES) {
    for (const event of BILL_EVENTS) {
      const to = allowed[state]![event];
      it(`${to ? "allows" : "refuses"} ${event} from ${state}`, () => {
        const answer = transition(state, event);
        if (to) expect(answer).toEqual({ ok: true, value: to });
        else {
          expect(answer.ok).toBe(false);
          if (!answer.ok) expect(answer.error.code).toBe("VALIDATION_FAILED");
        }
      });
    }
  }

  it("starts a synthetic bill in-set, a consented bill awaiting the check and a beta bill awaiting redaction", () => {
    expect(initialState("synthetic")).toBe("in-set");
    expect(initialState("consented")).toBe("awaiting-check");
    expect(initialState("beta")).toBe("awaiting-redaction");
  });

  it("lets only in-set bills be labelled, exported or read (BR2.4)", () => {
    expect(TEST_BILL_STATES.filter(isUsable)).toEqual(["in-set"]);
  });
});
