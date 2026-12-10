// Each check's default category moved from the wording profiles into the rules code (plan Step 29,
// founder decision 1; BR2.6; NFR16.1). No category value may change in the move: every check is
// compared with a fixed table taken from the profiles' values before the move.
import { CHECK_IDS } from "@/units/bill-analysis/checks/checkIds";
import { LineIndex } from "@/units/findings-report/build/lineIndex";
import { candidateOf, group } from "@/units/findings-report/build/grouping/grouping";
import {
  DEFAULT_CATEGORIES,
  defaultCategoryOf,
} from "@/units/findings-report/build/screening/defaultCategories";
import { categoryOf } from "@/units/findings-report/build/screening/screening";
import { CHECK_PROFILES, profileFor } from "@/units/findings-report/wording/profiles";
import { defineProfile } from "@/units/findings-report/wording/profiles/define";
import { billDetails, chk, result } from "@/tests/fixtures/synthetic/findings-report/builders";

/** The 33 default categories as the profiles held them before the move (2026-12-09). */
const BEFORE_THE_MOVE: Record<string, string> = {
  "chk_cal-01": "Other",
  "chk_cal-02": "Other",
  "chk_cal-03": "Other",
  "chk_cal-04": "Discounts/Adjustments",
  "chk_cal-06": "Administrative & Registration",
  "chk_cal-07": "Administrative & Registration",
  "chk_dup-01": "Other",
  "chk_dup-03": "Laboratory",
  "chk_dup-04": "Professional Fees",
  "chk_dup-05": "Package",
  "chk_dup-06": "Pharmacy (drugs)",
  "chk_dup-07": "Administrative & Registration",
  "chk_los-01": "Room & Boarding",
  "chk_los-03": "Other",
  "chk_rm-02": "Room & Boarding",
  "chk_rx-01": "Pharmacy (drugs)",
  "chk_rx-02": "Pharmacy (drugs)",
  "chk_rx-03": "Pharmacy (drugs)",
  "chk_con-03": "Medical Consumables",
  "chk_con-04": "Medical Consumables",
  "chk_imp-02": "Implants & Devices",
  "chk_pkg-01": "Package",
  "chk_pkg-02": "Package",
  "chk_pkg-03": "Package",
  "chk_doc-01": "Administrative & Registration",
  "chk_doc-02": "Administrative & Registration",
  "chk_doc-03": "Administrative & Registration",
  "chk_doc-04": "Administrative & Registration",
  "chk_doc-05": "Implants & Devices",
  "chk_doc-06": "Pharmacy (drugs)",
  "chk_doc-07": "Administrative & Registration",
  "chk_doc-08": "Administrative & Registration",
  "chk_cln-01": "Other",
};

describe("default categories in the rules code (plan Step 29, founder decision 1)", () => {
  it("covers every bill-analysis check ID exactly once", () => {
    expect(Object.keys(DEFAULT_CATEGORIES).sort()).toEqual([...CHECK_IDS].sort());
    expect(Object.keys(BEFORE_THE_MOVE).sort()).toEqual([...CHECK_IDS].sort());
  });

  it.each([...CHECK_IDS].map((id) => [id]))(
    "%s keeps the category it had before the move",
    (id) => {
      expect(DEFAULT_CATEGORIES[id]).toBe(BEFORE_THE_MOVE[id]);
      expect(defaultCategoryOf(id)).toBe(BEFORE_THE_MOVE[id]);
      expect(profileFor(id)?.defaultCategory).toBe(BEFORE_THE_MOVE[id]);
    },
  );

  it("every profile reads its category from the rules table, so the two cannot drift", () => {
    for (const p of CHECK_PROFILES)
      expect([p.checkId, p.defaultCategory]).toEqual([p.checkId, DEFAULT_CATEGORIES[p.checkId]]);
  });

  it("gives no category for an unknown check, including inherited object keys", () => {
    expect(defaultCategoryOf("chk_xxx-99")).toBeUndefined();
    expect(defaultCategoryOf("toString")).toBeUndefined();
    expect(defaultCategoryOf("__proto__")).toBeUndefined();
  });

  it("is the category of a finding with no line money (BR2.6)", () => {
    const index = new LineIndex(billDetails([]));
    for (const code of ["CAL-04", "DUP-07", "DOC-05"]) {
      const [g] = group(
        [candidateOf(chk(code), result(code, [], { affectedAmount: 100 }), index)],
        index,
      );
      expect(categoryOf(g, index)).toBe(BEFORE_THE_MOVE[chk(code)]);
    }
  });

  it("falls back to Other for a check with no table entry", () => {
    const index = new LineIndex(billDetails([]));
    const [g] = group(
      [candidateOf(chk("CAL-01"), result("CAL-01", [], { affectedAmount: 100 }), index)],
      index,
    );
    expect(categoryOf({ ...g, checkId: chk("ZZZ-99") }, index)).toBe("Other");
  });

  it("refuses to define a profile for a check the rules table does not list", () => {
    const text = {
      plainName: "A made-up check",
      explanation: "Looks at nothing.",
      saw: "this may be a test",
      concern: "It may not matter.",
      ask: "Please explain this line",
      desk: "please explain",
      effortNote: "None.",
    };
    expect(() => defineProfile("ZZZ-99", text)).toThrow(/ZZZ-99 has no default category/);
    expect(defineProfile("CAL-04", text).defaultCategory).toBe("Discounts/Adjustments");
  });
});
