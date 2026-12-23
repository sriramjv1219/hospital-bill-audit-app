/**
 * @jest-environment jsdom
 */
// The browser-safe formatters (internal-ui NFR Design R-16): money in Indian grouping and dates
// in IST, the same in the browser and on the server, whatever `Intl` says. Synthetic values only.
import { formatIstDate, formatIstDateTime } from "@/contracts/shared/format/dateTime";
import { formatRupees, groupIndian } from "@/contracts/shared/format/money";
import * as reportDateTime from "@/units/findings-report/format/dateTime";
import * as reportMoney from "@/units/findings-report/format/money";

describe("formatRupees", () => {
  it.each([
    [0, "₹0"],
    [1, "₹0.01"],
    [50, "₹0.50"],
    [100, "₹1"],
    [99_999_00, "₹99,999"],
    [1_00_000_00, "₹1,00,000"],
    [12_34_567_89, "₹12,34,567.89"],
    [1_00_00_000_00, "₹1,00,00,000"],
    [25_00_00_000_00, "₹25,00,00,000"],
  ])("writes %p paise as %s", (paise, text) => {
    expect(formatRupees(paise)).toBe(text);
  });

  it("writes a negative amount as a credit with a true minus sign", () => {
    expect(formatRupees(-1)).toBe("−₹0.01 (credit)");
    expect(formatRupees(-1_00_00_000_00)).toBe("−₹1,00,00,000 (credit)");
  });

  it("writes zero without a sign, including negative zero", () => {
    expect(formatRupees(-0)).toBe("₹0");
    expect(formatRupees(BigInt(0))).toBe("₹0");
  });

  it("refuses money that is not whole paise", () => {
    expect(() => formatRupees(0.5)).toThrow(RangeError);
    expect(() => formatRupees(-12.25)).toThrow(RangeError);
  });
});

describe("groupIndian", () => {
  it.each([
    ["", ""],
    ["7", "7"],
    ["999", "999"],
    ["1000", "1,000"],
    ["100000", "1,00,000"],
    ["1000000", "10,00,000"],
    ["10000000", "1,00,00,000"],
    ["123456789012", "1,23,45,67,89,012"],
  ])("groups %p as %p", (digits, grouped) => {
    expect(groupIndian(digits)).toBe(grouped);
  });
});

describe("IST date and time", () => {
  it("writes an instant in IST", () => {
    expect(formatIstDateTime("2026-03-12T09:00:00Z")).toBe("12 Mar 2026, 14:30 IST");
    expect(formatIstDate("2026-03-12T09:00:00Z")).toBe("12 Mar 2026");
  });

  it("moves to the next IST day across midnight UTC", () => {
    expect(formatIstDateTime("2026-03-12T18:29:00Z")).toBe("12 Mar 2026, 23:59 IST");
    expect(formatIstDateTime("2026-03-12T18:30:00Z")).toBe("13 Mar 2026, 00:00 IST");
  });

  it("moves to the next month and year at a month end", () => {
    expect(formatIstDate("2026-04-30T20:00:00Z")).toBe("1 May 2026");
    expect(formatIstDateTime("2026-12-31T19:00:00Z")).toBe("1 Jan 2027, 00:30 IST");
  });

  it("handles a leap day", () => {
    expect(formatIstDate("2028-02-28T19:00:00Z")).toBe("29 Feb 2028");
    expect(formatIstDate("2028-02-29T19:00:00Z")).toBe("1 Mar 2028");
    expect(formatIstDate("2027-02-28T19:00:00Z")).toBe("1 Mar 2027");
  });

  it("accepts a Date", () => {
    expect(formatIstDateTime(new Date(Date.UTC(2026, 0, 1, 0, 0)))).toBe("1 Jan 2026, 05:30 IST");
  });

  it.each(["", "not a date", "2026-13-45T00:00:00Z"])("refuses %p", (value) => {
    expect(() => formatIstDateTime(value)).toThrow(RangeError);
    expect(() => formatIstDate(value)).toThrow(RangeError);
  });

  it("refuses an invalid Date", () => {
    expect(() => formatIstDate(new Date(Number.NaN))).toThrow(RangeError);
  });

  it("gives the same text with Intl stubbed out", () => {
    const original = globalThis.Intl;
    try {
      // @ts-expect-error -- prove the formatters never reach Intl
      globalThis.Intl = undefined;
      expect(formatIstDateTime("2026-03-12T09:00:00Z")).toBe("12 Mar 2026, 14:30 IST");
      expect(formatRupees(1_00_000_00)).toBe("₹1,00,000");
    } finally {
      globalThis.Intl = original;
    }
  });
});

describe("findings-report re-exports the same functions", () => {
  it("money and dates", () => {
    expect(reportMoney.formatRupees).toBe(formatRupees);
    expect(reportMoney.groupIndian).toBe(groupIndian);
    expect(reportDateTime.formatIstDateTime).toBe(formatIstDateTime);
    expect(reportDateTime.formatIstDate).toBe(formatIstDate);
  });
});
