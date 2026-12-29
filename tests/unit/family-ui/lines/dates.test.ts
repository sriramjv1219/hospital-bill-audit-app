// family-ui code generation Step 28 (BR6.1, BR6.3): dates typed as DD/MM/YYYY and sent as ISO, the
// discharge-before-admission check, and quantities. Property tests with fast-check.
import fc from "fast-check";
import {
  ddmmyyyyToIso,
  dischargeBeforeAdmission,
  isoToDdmmyyyy,
  parseQuantity,
} from "@/units/family-ui/lines/dates";

describe("ddmmyyyyToIso", () => {
  it("turns 09/10/2026 into 2026-10-09", () => {
    expect(ddmmyyyyToIso("09/10/2026")).toBe("2026-10-09");
    expect(ddmmyyyyToIso(" 29/02/2024 ")).toBe("2024-02-29");
  });

  it.each([
    "29/02/2026",
    "31/04/2026",
    "00/10/2026",
    "10/13/2026",
    "9/10/2026",
    "2026-10-09",
    "",
    "01/01/1899",
  ])("refuses %j", (text) => {
    expect(ddmmyyyyToIso(text)).toBeUndefined();
  });

  it("round-trips every real date (property)", () => {
    fc.assert(
      fc.property(
        fc.date({
          min: new Date(Date.UTC(1900, 0, 1)),
          max: new Date(Date.UTC(2099, 11, 31)),
          noInvalidDate: true,
        }),
        (date) => {
          const iso = date.toISOString().slice(0, 10);
          expect(ddmmyyyyToIso(isoToDdmmyyyy(iso))).toBe(iso);
        },
      ),
    );
  });
});

describe("isoToDdmmyyyy", () => {
  it("shows an ISO date as DD/MM/YYYY and gives anything else back unchanged", () => {
    expect(isoToDdmmyyyy("2026-10-09")).toBe("09/10/2026");
    expect(isoToDdmmyyyy("9 Oct 2026")).toBe("9 Oct 2026");
  });
});

describe("dischargeBeforeAdmission", () => {
  it("is true only when both dates are given and the discharge is earlier", () => {
    expect(dischargeBeforeAdmission("2026-10-09", "2026-10-08")).toBe(true);
    expect(dischargeBeforeAdmission("2026-10-09", "2026-10-09")).toBe(false);
    expect(dischargeBeforeAdmission("2026-10-09", "2026-10-12")).toBe(false);
    expect(dischargeBeforeAdmission(undefined, "2026-10-08")).toBe(false);
    expect(dischargeBeforeAdmission("2026-10-09", undefined)).toBe(false);
  });
});

describe("parseQuantity", () => {
  it.each([
    ["2", "2"],
    ["1.5", "1.5"],
    ["0.125", "0.125"],
    ["007", "7"],
    [" 3 ", "3"],
  ])("reads %j as %s", (text, value) => {
    expect(parseQuantity(text)).toBe(value);
  });

  it.each(["0", "0.000", "1.2345", "-1", "1,000", "", "two"])("refuses %j", (text) => {
    expect(parseQuantity(text)).toBeUndefined();
  });

  it("accepts every positive number with up to three decimals (property)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 9_999_999 }), (thousandths) => {
        const text = (thousandths / 1000).toFixed(3);
        expect(Number(parseQuantity(text))).toBeCloseTo(thousandths / 1000, 6);
      }),
    );
  });
});
