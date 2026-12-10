// Formatters (findings-report plan Step 10; TS-5, TS-6; NFR13.1): money in Indian grouping and
// dates in IST, the same whatever `Intl` says. Synthetic values only.
import {
  formatCalendarDate,
  formatIstDate,
  formatIstDateTime,
} from "@/units/findings-report/format/dateTime";
import { formatRupees, groupIndian } from "@/units/findings-report/format/money";

describe("formatRupees (TS-5)", () => {
  it.each([
    [0, "₹0"],
    [50, "₹0.50"],
    [5, "₹0.05"],
    [100, "₹1"],
    [99_999_00, "₹99,999"],
    [1_00_000_00, "₹1,00,000"],
    [12_34_567_89, "₹12,34,567.89"],
    [1_00_00_000_05, "₹1,00,00,000.05"],
  ])("writes %p paise as %s", (paise, text) => {
    expect(formatRupees(paise)).toBe(text);
  });

  it("writes a credit with a true minus sign and the word credit (BR12.9)", () => {
    expect(formatRupees(-500_00)).toBe("−₹500 (credit)");
    expect(formatRupees(-1_00_000_50)).toBe("−₹1,00,000.50 (credit)");
  });

  it("accepts BigInt paise beyond the safe integer range", () => {
    expect(formatRupees(BigInt("123456789012345678"))).toBe("₹1,23,45,67,89,01,23,456.78");
  });

  it("refuses money that is not whole paise", () => {
    expect(() => formatRupees(1.5)).toThrow(RangeError);
  });

  it("groups digits the Indian way", () => {
    expect(groupIndian("1")).toBe("1");
    expect(groupIndian("1234")).toBe("1,234");
    expect(groupIndian("123456789")).toBe("12,34,56,789");
  });
});

describe("IST dates (TS-6)", () => {
  it("writes an instant in IST", () => {
    expect(formatIstDateTime("2026-03-12T09:00:00Z")).toBe("12 Mar 2026, 14:30 IST");
  });

  it("moves to the next IST day across a UTC midnight", () => {
    expect(formatIstDateTime("2026-03-12T19:00:00Z")).toBe("13 Mar 2026, 00:30 IST");
    expect(formatIstDate("2026-12-31T18:30:00Z")).toBe("1 Jan 2027");
    expect(formatIstDate("2026-12-31T18:29:59Z")).toBe("31 Dec 2026");
  });

  it("accepts a Date", () => {
    expect(formatIstDate(new Date("2026-03-12T09:00:00Z"))).toBe("12 Mar 2026");
  });

  it("refuses a value that is not an instant or a calendar date", () => {
    expect(() => formatIstDateTime("not a date")).toThrow(RangeError);
    expect(() => formatCalendarDate("12/03/2026")).toThrow(RangeError);
    expect(() => formatCalendarDate("2026-13-01")).toThrow(RangeError);
  });

  it("writes a bill's calendar date", () => {
    expect(formatCalendarDate("2026-03-02")).toBe("2 Mar 2026");
  });
});

describe("formatters ignore Intl (NFR13.1)", () => {
  const realIntl = globalThis.Intl;
  const realToLocale = Number.prototype.toLocaleString;
  const realDateLocale = Date.prototype.toLocaleString;

  beforeAll(() => {
    const wrong = () => "WRONG";
    Object.defineProperty(globalThis, "Intl", {
      value: {
        NumberFormat: function () {
          return { format: wrong };
        },
        DateTimeFormat: function () {
          return { format: wrong };
        },
      },
      configurable: true,
    });
    Number.prototype.toLocaleString = wrong;
    Date.prototype.toLocaleString = wrong;
  });

  afterAll(() => {
    Object.defineProperty(globalThis, "Intl", { value: realIntl, configurable: true });
    Number.prototype.toLocaleString = realToLocale;
    Date.prototype.toLocaleString = realDateLocale;
  });

  it("gives the same text with Intl stubbed", () => {
    expect(formatRupees(1_00_00_000_05)).toBe("₹1,00,00,000.05");
    expect(formatIstDateTime("2026-03-12T19:00:00Z")).toBe("13 Mar 2026, 00:30 IST");
  });
});
