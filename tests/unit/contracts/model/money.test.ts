// Step 6: rounding and the money field policy (BR2.2, BR2.5, NFR6.1).
import { roundPaise } from "@/contracts/server/money/roundPaise";
import { MONEY_FIELD_POLICY, PAISE_BOUND, signOf } from "@/contracts/server/money/policy";

describe("roundPaise (BR2.5)", () => {
  it.each([
    [2.5, 3],
    [-2.5, -3],
    [1.4999, 1],
    [-1.4999, -1],
    [0.5, 1],
    [-0.5, -1],
    [10, 10],
    [-0.4, 0],
  ])("rounds %p to %p, halves away from zero", (input, expected) => {
    expect(roundPaise(input)).toBe(expected);
  });

  it("never returns negative zero", () => {
    expect(Object.is(roundPaise(-0.2), -0)).toBe(false);
    expect(Object.is(roundPaise(-0), 0)).toBe(true);
  });

  it("is repeatable: the same input always gives the same paise", () => {
    const inputs = [123456.5, -98765.5, 3333.3333, 0.5];
    const first = inputs.map(roundPaise);
    for (let i = 0; i < 5; i += 1) expect(inputs.map(roundPaise)).toEqual(first);
  });

  it("refuses a value that is not a finite number", () => {
    expect(() => roundPaise(Number.NaN)).toThrow(RangeError);
    expect(() => roundPaise(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("money field policy (BR2.2, BR2.3)", () => {
  it("lists 19 fields, with exactly the seven signed ones (round-off by CN-11, results by CN-12)", () => {
    const entries = Object.entries(MONEY_FIELD_POLICY);
    expect(entries).toHaveLength(19);
    expect(
      entries
        .filter(([, sign]) => sign === "signed")
        .map(([field]) => field)
        .sort(),
    ).toEqual([
      "BillLine.netAmount",
      "BillTotals.grossTotal",
      "BillTotals.patientPayable",
      "BillTotals.roundOff",
      "BillTotals.sectionSubtotals",
      "CheckResult.billed",
      "CheckResult.expected",
    ]);
  });

  it("stores discounts as non-negative (BR2.4) and defaults unlisted fields to non-negative", () => {
    expect(signOf("BillLine.discount")).toBe("non-negative");
    expect(signOf("Unknown.field")).toBe("non-negative");
    expect(signOf("toString.x")).toBe("non-negative");
  });

  it("bounds magnitude at Rs 100 crore", () => {
    expect(PAISE_BOUND).toBe(100_000_000_000);
    expect(Number.isSafeInteger(PAISE_BOUND)).toBe(true);
  });
});
