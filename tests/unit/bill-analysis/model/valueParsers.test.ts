// Step 16: the value parsers (BR2.1 to BR2.5, BR4.4; TS-4, TS-5; NFR13.1). Every amount, date and
// description below is invented for software tests.
import fc from "fast-check";
import { PAISE_BOUND } from "@/contracts/server/money/policy";
import { DEFAULT_ANALYSIS_SETTINGS } from "@/units/bill-analysis/model/settings";
import { formatAmount, parseAmount } from "@/units/bill-analysis/parse/amounts";
import {
  calendarDaysInclusive,
  istToInstant,
  parseDate,
  parseDateTime,
  parseTime,
} from "@/units/bill-analysis/parse/dates";
import {
  abbreviationMap,
  containsPhrase,
  normaliseText,
} from "@/units/bill-analysis/parse/normalise";
import { parsePercent, parseQuantity } from "@/units/bill-analysis/parse/quantities";
import {
  belowLine,
  dateValue,
  isLow,
  lowLine,
  moneyValue,
  percentValue,
  quantityValue,
  textValue,
  timeValue,
} from "@/units/bill-analysis/parse/values";

const paiseOf = (text: string, options = {}) => {
  const parsed = parseAmount(text, options);
  return parsed.kind === "value" ? parsed.paise : parsed.kind;
};

describe("amounts (BR2.1, BR2.2)", () => {
  it.each([
    ["1,25,000.00", 12_500_000],
    ["12,34,56,789.50", 123_456_789_50],
    ["1,00,00,000", 1_000_000_000],
    ["125,000.00", 12_500_000],
    ["1,250.5", 125_050],
    ["7,500.00", 750_000],
    ["450", 45_000],
    ["0.50", 50],
    ["₹ 1,50,000.00", 15_000_000],
    ["₹1,50,000", 15_000_000],
    ["Rs. 2,500.00", 250_000],
    ["Rs 2,500/-", 250_000],
    ["INR 99.99", 9_999],
    ["2,500.00 INR", 250_000],
    ["  20.00  ", 2_000],
  ])("parses %p as %p paise", (text, expected) => {
    expect(paiseOf(text)).toBe(expected);
  });

  it.each([
    ["-110.00", -11_000],
    ["(1,200.00)", -120_000],
    ["1,200.00 Cr", -120_000],
    ["1,200.00CR", -120_000],
    ["Rs. -110.00", -11_000],
    ["-Rs 110", -11_000],
    ["−450.00", -45_000],
  ])("reads the credit %p as negative in a signed field", (text, expected) => {
    expect(paiseOf(text, { signed: true })).toBe(expected);
  });

  it("refuses a credit in a field that is never negative, unless it is subtracted", () => {
    expect(paiseOf("-110.00")).toBe("invalid");
    expect(paiseOf("(780.00)", { subtracted: true })).toBe(78_000);
    expect(paiseOf("-780.00", { subtracted: true })).toBe(78_000);
    expect(paiseOf("1,200.00 Dr")).toBe(120_000);
  });

  it.each(["1.250", "12,50", "1.234,56", "1.250.000"])(
    "marks the ambiguous %p and gives no value (BR2.2)",
    (text) => {
      expect(paiseOf(text)).toBe("ambiguous");
    },
  );

  it.each(["", "abc", "1,2,3", "12.345.67", "1,25,00", "--5", "(-5)", "5.", "1 25 000", "12.345"])(
    "gives no value for %p",
    (text) => {
      expect(["invalid", "ambiguous"]).toContain(paiseOf(text));
    },
  );

  it("refuses text too long to be an amount, and a mark not after a number", () => {
    expect(paiseOf(`${"1".repeat(70)}`)).toBe("invalid");
    expect(paiseOf(" ".repeat(60) + "x")).toBe("invalid");
    expect(paiseOf("12cr", { signed: true })).toBe(-1200);
    expect(paiseOf("abc cr", { signed: true })).toBe("invalid");
    expect(paiseOf("100rs")).toBe(10_000);
  });

  it("refuses an amount above Rs 100 crore and keeps one at the bound", () => {
    expect(paiseOf(formatAmount(PAISE_BOUND))).toBe(PAISE_BOUND);
    expect(paiseOf(formatAmount(PAISE_BOUND + 1))).toBe("invalid");
  });

  it("formats in each grouping style exactly", () => {
    expect(formatAmount(12_500_000, "indian", "₹")).toBe("₹1,25,000.00");
    expect(formatAmount(12_345_678_950, "indian")).toBe("12,34,56,789.50");
    expect(formatAmount(12_500_000, "international", "Rs. ")).toBe("Rs. 125,000.00");
    expect(formatAmount(-11_000)).toBe("-110.00");
    expect(formatAmount(5)).toBe("0.05");
    expect(() => formatAmount(1.5)).toThrow(RangeError);
  });

  it("returns every formatted amount exactly, in every style (property, NFR13.1)", () => {
    const styles = ["plain", "indian", "international"] as const;
    const prefixes = ["", "₹", "Rs. ", "INR "] as const;
    fc.assert(
      fc.property(
        fc.integer({ min: -PAISE_BOUND, max: PAISE_BOUND }),
        fc.constantFrom(...styles),
        fc.constantFrom(...prefixes),
        (paise, style, prefix) => {
          expect(paiseOf(formatAmount(paise, style, prefix), { signed: true })).toBe(paise);
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe("dates and times (BR2.3)", () => {
  it.each([
    ["01/11/2026", "2026-11-01"],
    ["1/2/2026", "2026-02-01"],
    ["01/02/2026", "2026-02-01"],
    ["13/01/2026", "2026-01-13"],
    ["04-11-26", "2026-11-04"],
    ["04.11.2026", "2026-11-04"],
    ["04 Nov 2026", "2026-11-04"],
    ["4 November 2026", "2026-11-04"],
    ["04-Nov-2026", "2026-11-04"],
    ["4th Nov, 2026", "2026-11-04"],
    ["29/02/2028", "2028-02-29"],
    ["2026-11-04", "2026-11-04"],
  ])("reads %p day first as %p", (text, iso) => {
    expect(parseDate(text)).toBe(iso);
  });

  it.each([
    "31/02/2026",
    "29/02/2026",
    "01/13/2026",
    "00/01/2026",
    "12/31/2026",
    "Nov 4 2026",
    "32 Nov 2026",
    "4 Novx 2026",
    "",
    "2026/11/04",
    "01/11/1850",
  ])("never reads %p month first or as an unreal date", (text) => {
    expect(parseDate(text)).toBeUndefined();
  });

  it("reads times of day, 24-hour and 12-hour", () => {
    expect(parseTime("10:30")).toEqual({ hours: 10, minutes: 30 });
    expect(parseTime("23.30")).toEqual({ hours: 23, minutes: 30 });
    expect(parseTime("9:05 pm")).toEqual({ hours: 21, minutes: 5 });
    expect(parseTime("12:10 a.m.")).toEqual({ hours: 0, minutes: 10 });
    expect(parseTime("12:00 PM")).toEqual({ hours: 12, minutes: 0 });
    expect(parseTime("10:30 hrs")).toEqual({ hours: 10, minutes: 30 });
    expect(parseTime("10:30:15")).toEqual({ hours: 10, minutes: 30 });
    for (const bad of ["24:00", "10:60", "13:00 pm", "0:30 am", "noon", "1030"]) {
      expect(parseTime(bad)).toBeUndefined();
    }
  });

  it("stores IST times as UTC instants at +05:30, across midnight", () => {
    expect(istToInstant("2026-11-01", { hours: 10, minutes: 30 })).toBe("2026-11-01T05:00:00Z");
    expect(istToInstant("2026-11-01", { hours: 23, minutes: 30 })).toBe("2026-11-01T18:00:00Z");
    expect(istToInstant("2026-11-02", { hours: 0, minutes: 30 })).toBe("2026-11-01T19:00:00Z");
    expect(istToInstant("2026-11-01", { hours: 3, minutes: 0 })).toBe("2026-10-31T21:30:00Z");
  });

  it("reads a date with its time", () => {
    expect(parseDateTime("01/11/2026 10:30")).toEqual({
      date: "2026-11-01",
      time: { hours: 10, minutes: 30 },
    });
    expect(parseDateTime("01-Nov-2026, 9:05 pm")?.time).toEqual({ hours: 21, minutes: 5 });
    expect(parseDateTime("31/02/2026 10:30")).toBeUndefined();
    expect(parseDateTime("10:30")).toBeUndefined();
  });

  it("reads an ISO date-time and refuses over-long text quickly", () => {
    expect(parseDateTime("2026-11-01T10:30")).toEqual({
      date: "2026-11-01",
      time: { hours: 10, minutes: 30 },
    });
    expect(parseDateTime(`01/11/2026${" ".repeat(80)}10:30`)).toBeUndefined();
    expect(parseDate("1".repeat(70))).toBeUndefined();
    expect(parseTime(`10:30${" ".repeat(70)}pm`)).toBeUndefined();
  });

  it("counts calendar days including both ends (Q5 A)", () => {
    expect(calendarDaysInclusive("2026-11-01", "2026-11-04")).toBe(4);
    expect(calendarDaysInclusive("2026-11-01", "2026-11-02")).toBe(2);
    expect(calendarDaysInclusive("2026-11-01", "2026-11-01")).toBe(1);
  });

  it("reads every real day-first date back exactly (property)", () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date("1990-01-01"), max: new Date("2099-12-31"), noInvalidDate: true }),
        (d) => {
          const iso = d.toISOString().slice(0, 10);
          const [y, m, day] = iso.split("-");
          expect(parseDate(`${day}/${m}/${y}`)).toBe(iso);
          expect(parseDate(`${day}-${m}-${y.slice(2)}`)).toBe(
            y.startsWith("20") ? iso : `20${y.slice(2)}-${m}-${day}`,
          );
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("quantities and percentages (BR2.4)", () => {
  it.each([
    ["3", 3, 3000, undefined],
    ["2.5", 2.5, 2500, undefined],
    ["0.125", 0.125, 125, undefined],
    ["1,000", 1000, 1_000_000, undefined],
    ["10 tab", 10, 10_000, "tab"],
    ["2 Nos.", 2, 2000, "Nos"],
  ])("reads %p", (text, value, thousandths, unit) => {
    const q = parseQuantity(text);
    expect(q?.value).toBe(value);
    expect(q?.thousandths).toBe(thousandths);
    expect(q?.unit).toBe(unit);
  });

  it.each(["-1", "1.2345", "abc", "", "1,00", "2000000"])("gives no quantity for %p", (text) => {
    expect(parseQuantity(text)).toBeUndefined();
  });

  it("keeps three decimals exactly (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000 }), (thousandths) => {
        const text = `${Math.floor(thousandths / 1000)}.${String(thousandths % 1000).padStart(3, "0")}`;
        expect(parseQuantity(text)?.thousandths).toBe(thousandths);
      }),
    );
  });

  it("reads stated percentages", () => {
    expect(parsePercent("10%")).toEqual({ value: 10, hundredths: 1000 });
    expect(parsePercent("12.5 %")).toEqual({ value: 12.5, hundredths: 1250 });
    expect(parsePercent("100")?.value).toBe(100);
    expect(parsePercent("100.01")).toBeUndefined();
    expect(parsePercent("ten")).toBeUndefined();
  });
});

describe("text normalisation (BR4.4)", () => {
  const abbreviations = abbreviationMap({ inj: "injection", "Tab.": "Tablet", "two words": "x" });

  it("expands abbreviations, lower-cases, collapses spaces and drops punctuation", () => {
    expect(normaliseText("Inj. Ceftriaxone  1g", abbreviations)).toBe("injection ceftriaxone 1g");
    expect(normaliseText("TAB Paracetamol 500mg", abbreviations)).toBe("tablet paracetamol 500mg");
    expect(normaliseText("Room charges, general ward")).toBe("room charges general ward");
    expect(normaliseText("Salbutamol 2.5 mg/2.5ml")).toBe("salbutamol 2.5 mg 2.5ml");
    expect(normaliseText("End of line.")).toBe("end of line");
    expect(normaliseText("O.T. charges")).toBe("o t charges");
  });

  it("ignores an abbreviation of more than one word and matches whole words only", () => {
    expect(abbreviations.has("two words")).toBe(false);
    expect(containsPhrase("room charges general ward", "general ward")).toBe(true);
    expect(containsPhrase("bedroom charges", "room")).toBe(false);
    expect(containsPhrase("anything", "")).toBe(false);
  });

  it("is idempotent and deterministic (property)", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const once = normaliseText(text, abbreviations);
        expect(normaliseText(once, new Map())).toBe(once);
        expect(normaliseText(text, abbreviations)).toBe(once);
      }),
    );
  });
});

describe("low-confidence marks (BR2.5, BR2.6; Functional Design R-13)", () => {
  const settings = DEFAULT_ANALYSIS_SETTINGS;
  const read = (text: string, confidence: number) => ({
    field: "net",
    text,
    confidence,
    position: { page: 1, box: { x: 0.1, y: 0.1, w: 0.1, h: 0.01 } },
  });

  it("uses 0.85 for numbers, dates and times and 0.70 for text", () => {
    expect(lowLine("money", settings)).toBe(0.85);
    expect(lowLine("time", settings)).toBe(0.85);
    expect(lowLine("text", settings)).toBe(0.7);
    expect(belowLine(0.85)).toBe(0.84);
    expect(belowLine(0)).toBe(0);
  });

  it("marks a value just below its line low and one at the line settled", () => {
    expect(isLow(moneyValue(read("100.00", 0.849), settings), "money", settings)).toBe(true);
    expect(isLow(moneyValue(read("100.00", 0.85), settings), "money", settings)).toBe(false);
    expect(isLow(textValue(read("Room", 0.699), settings), "text", settings)).toBe(true);
    expect(isLow(textValue(read("Room", 0.7), settings), "text", settings)).toBe(false);
    expect(isLow(dateValue(read("01/11/2026", 0.84), settings), "date", settings)).toBe(true);
  });

  it("always marks a value with no parsed value low, and an ambiguous one below the line", () => {
    const ambiguous = moneyValue(read("12,50", 0.99), settings);
    expect(ambiguous.value).toBeUndefined();
    expect(ambiguous.confidence).toBe(0.84);
    expect(isLow(ambiguous, "money", settings)).toBe(true);
    const invalid = quantityValue(read("three", 0.99), settings);
    expect(invalid.value).toBeUndefined();
    expect(invalid.confidence).toBe(0.99);
    expect(isLow(invalid, "quantity", settings)).toBe(true);
    expect(isLow(textValue(read("   ", 0.99), settings), "text", settings)).toBe(true);
  });

  it("never marks a confirmed value low (BR2.6)", () => {
    const low = { ...moneyValue(read("12,50", 0.2), settings), confirmed: true };
    expect(isLow(low, "money", settings)).toBe(false);
  });

  it("parses each kind into its value", () => {
    expect(moneyValue(read("-110.00", 0.9), settings, { signed: true }).value).toBe(-11_000);
    expect(quantityValue(read("2.5", 0.9), settings).value).toBe(2.5);
    expect(dateValue(read("01/11/2026 10:30", 0.9), settings).value).toBe("2026-11-01");
    expect(percentValue(read("10%", 0.9), settings).value).toBe(10);
    expect(timeValue(read("23:30", 0.9), "2026-11-01", settings).value).toBe(
      "2026-11-01T18:00:00Z",
    );
    expect(timeValue(read("02/11/2026 00:30", 0.9), undefined, settings).value).toBe(
      "2026-11-01T19:00:00Z",
    );
    expect(timeValue(read("23:30", 0.9), undefined, settings).value).toBeUndefined();
    expect(textValue(read(" Room ", 0.9), settings)).toEqual({
      value: "Room",
      printed: " Room ",
      confidence: 0.9,
      confirmed: false,
    });
  });
});
