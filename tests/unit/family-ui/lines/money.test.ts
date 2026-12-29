// family-ui code generation Step 28 (NFR7.11; BR6.3; FD R-16): money typed by the family and money
// shown by GET /lines, as whole paise in exact digit arithmetic. Property tests with fast-check.
import fc from "fast-check";
import {
  MAX_RUPEES,
  MONEY_FIELDS,
  isMoneyField,
  isSignedField,
  parseAmount,
  shownPaise,
  shownToPaise,
} from "@/units/family-ui/lines/money";

const unsigned = { signed: false } as const;
const signed = { signed: true } as const;

/** Indian grouping of whole rupees: last three digits, then pairs. */
function indian(rupees: number): string {
  const text = String(rupees);
  if (text.length <= 3) return text;
  const head = text.slice(0, -3);
  const tail = text.slice(-3);
  return `${head.replace(/\B(?=(\d{2})+$)/g, ",")},${tail}`;
}

/** Western grouping: threes. */
function western(rupees: number): string {
  return String(rupees).replace(/\B(?=(\d{3})+$)/g, ",");
}

describe("the money fields", () => {
  it("lists the six money fields and only the net amount is signed", () => {
    expect(MONEY_FIELDS).toEqual([
      "unitRate",
      "grossAmount",
      "discount",
      "tax",
      "netAmount",
      "mrp",
    ]);
    for (const field of MONEY_FIELDS) expect(isMoneyField(field)).toBe(true);
    expect(isMoneyField("quantity")).toBe(false);
    expect(isSignedField("netAmount")).toBe(true);
    expect(isSignedField("discount")).toBe(false);
  });
});

describe("parseAmount", () => {
  it.each([
    ["1840", "184000"],
    ["1,840", "184000"],
    ["₹1,840", "184000"],
    ["₹ 1,840.5", "184050"],
    ["1840.05", "184005"],
    ["12,34,567", "123456700"],
    ["1,234,567", "123456700"],
    ["0", "0"],
    ["0.99", "99"],
    ["  4,000  ", "400000"],
  ])("reads %j as %s paise", (text, paise) => {
    expect(parseAmount(text, unsigned)).toBe(paise);
  });

  it.each(["", "28k", "1.250", "1.", ".5", "1,84,0", "12,3", "1..2", "₹", "1 840", "1e3", "0x10"])(
    "refuses %j",
    (text) => {
      expect(parseAmount(text, unsigned)).toBeUndefined();
    },
  );

  it("takes a hyphen or U+2212 only on a signed field", () => {
    expect(parseAmount("-500", unsigned)).toBeUndefined();
    expect(parseAmount("-500", signed)).toBe("-50000");
    expect(parseAmount("\u2212 ₹1,840", signed)).toBe("-184000");
    expect(parseAmount("-0", signed)).toBe("0");
  });

  it("refuses an amount over ₹99,99,99,999.99 and accepts the largest", () => {
    expect(parseAmount("999999999.99", unsigned)).toBe("99999999999");
    expect(parseAmount("1000000000", unsigned)).toBeUndefined();
  });

  it("matches exact arithmetic for any rupees and paise in every grouping (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_RUPEES }),
        fc.integer({ min: 0, max: 99 }),
        (rupees, paise) => {
          const expected = String(BigInt(rupees) * BigInt(100) + BigInt(paise));
          const fraction = `.${String(paise).padStart(2, "0")}`;
          for (const whole of [String(rupees), indian(rupees), western(rupees)]) {
            expect(parseAmount(`${whole}${fraction}`, unsigned)).toBe(expected);
            expect(parseAmount(`₹${whole}${fraction}`, unsigned)).toBe(expected);
          }
        },
      ),
    );
  });

  it("never answers anything but an integer string (property)", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), (text) => {
        const result = parseAmount(text, signed);
        if (result !== undefined) expect(result).toMatch(/^-?\d+$/);
      }),
    );
  });
});

describe("shownToPaise and shownPaise", () => {
  it.each([
    ["1840.00", "184000"],
    ["0.05", "5"],
    ["-250.50", "-25050"],
    ["4000.00", "400000"],
  ])("turns the shown %j into %s paise", (shown, paise) => {
    expect(shownToPaise(shown)).toBe(paise);
    expect(shownPaise(shown)).toBe(Number(paise));
  });

  it.each(["1.250", "1840", "1,840.00", "", "abc"])("gives nothing for %j", (shown) => {
    expect(shownToPaise(shown)).toBeUndefined();
    expect(shownPaise(shown)).toBeUndefined();
  });

  it("round-trips any two-decimal shown value (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 99_999_999_999 }), (paise) => {
        const shown = `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
        expect(shownToPaise(shown)).toBe(String(paise));
      }),
    );
  });
});
