// family-ui code generation Step 32 (BR6.5; W17 step 3; US3.5, US6.7; S13, S14, S34): the change
// notice is a pure function of two full reports. Synthetic reports only.
import { TEXT } from "@/text/catalogue";
import {
  affectedPaise,
  changeNotice,
  findingsOf,
  noticeSentences,
  reportChange,
} from "@/units/family-ui/report/changeNotice";
import { finding, fullReport } from "../../../fixtures/synthetic/family-ui/reports";

const ONE = finding(1);
const TWO = finding(2, { classText: "Worth asking" });

describe("reportChange (BR6.5)", () => {
  it("counts findings added and removed by finding ID", () => {
    const before = fullReport({ revision: 1, findings: [ONE, TWO] });
    const after = fullReport({ revision: 2, findings: [TWO, finding(3), finding(4)] });
    expect(reportChange(before, after)).toEqual({
      added: 2,
      removed: 1,
      deltaPaise: 0,
      namedOut: [],
    });
  });

  it("works out the change of likely errors plus worth asking in paise", () => {
    const before = fullReport({ revision: 1, likelyErrors: 400_000, worthAsking: 100_000 });
    const after = fullReport({ revision: 2, likelyErrors: 216_000, worthAsking: 100_000 });
    expect(reportChange(before, after)?.deltaPaise).toBe(-184_000);
    expect(affectedPaise(after)).toBe(316_000);
  });

  it("counts an absent figure as nothing", () => {
    const report = fullReport();
    const bare = { ...report, billBreakdown: { ...report.billBreakdown } };
    delete (bare.billBreakdown as { likelyErrors?: number }).likelyErrors;
    delete (bare.billBreakdown as { worthAsking?: number }).worthAsking;
    expect(affectedPaise(bare)).toBe(0);
  });

  it("names a removed finding the family had marked Will ask (S14)", () => {
    const marked = finding(5, { plainName: "Synthetic oxygen charge", mark: "will-ask" });
    const notPursued = finding(6, { mark: "not-pursuing" });
    const before = fullReport({ revision: 3, findings: [marked, notPursued, ONE] });
    const after = fullReport({ revision: 4, findings: [ONE] });
    expect(reportChange(before, after)?.namedOut).toEqual(["Synthetic oxygen charge"]);
  });

  it("includes the folded group in the comparison", () => {
    const before = fullReport({ revision: 1, findings: [ONE], folded: [TWO] });
    const after = fullReport({ revision: 2, findings: [ONE], folded: [] });
    expect(findingsOf(before).map((f) => f.findingId)).toEqual([ONE.findingId, TWO.findingId]);
    expect(reportChange(before, after)?.removed).toBe(1);
  });

  it("never compares a first-look revision (S34)", () => {
    const full = fullReport({ revision: 1 });
    const firstLook = fullReport({ revision: 2, purpose: "first-look", findings: [] });
    expect(reportChange(full, firstLook)).toBeUndefined();
    expect(reportChange(firstLook, fullReport({ revision: 3 }))).toBeUndefined();
    expect(changeNotice(full, firstLook)).toBeUndefined();
  });

  it("ignores a revision that is not greater (a revision going down or equal)", () => {
    expect(reportChange(fullReport({ revision: 5 }), fullReport({ revision: 4 }))).toBeUndefined();
    expect(reportChange(fullReport({ revision: 5 }), fullReport({ revision: 5 }))).toBeUndefined();
  });
});

describe("changeNotice (W17 step 3)", () => {
  it("S13: one finding removed and the total changed by ₹1,840", () => {
    const before = fullReport({ revision: 1, findings: [ONE, TWO], likelyErrors: 400_000 });
    const after = fullReport({ revision: 2, findings: [TWO], likelyErrors: 216_000 });
    expect(changeNotice(before, after)).toBe(
      "Your report was updated. 1 finding removed. Total potentially affected changed by ₹1,840.",
    );
  });

  it("says nothing for an unchanged report", () => {
    expect(changeNotice(fullReport({ revision: 1 }), fullReport({ revision: 2 }))).toBeUndefined();
    expect(noticeSentences({ added: 0, removed: 0, deltaPaise: 0, namedOut: [] })).toEqual([]);
  });

  it("S34: a new line to confirm with no real change gives no 'every finding removed' notice", () => {
    const before = fullReport({ revision: 1, findings: [ONE, TWO] });
    const after = fullReport({ revision: 2, findings: [ONE, TWO], waiting: ["Room days"] });
    expect(changeNotice(before, after)).toBeUndefined();
  });

  it("uses the plural wording and the named-out sentence", () => {
    const before = fullReport({
      revision: 1,
      findings: [finding(1, { mark: "will-ask" }), finding(2, { mark: "will-ask" })],
    });
    const after = fullReport({ revision: 2, findings: [finding(3), finding(4), finding(5)] });
    expect(changeNotice(before, after)).toBe(
      [
        TEXT["family.report.notice.updated"],
        "2 findings removed.",
        "3 findings added.",
        "No longer in your report: Synthetic finding 1, Synthetic finding 2.",
      ].join(" "),
    );
  });

  it("says one finding added in the singular, and an increase as the same 'changed by'", () => {
    const before = fullReport({ revision: 1, findings: [ONE], likelyErrors: 100_000 });
    const after = fullReport({ revision: 2, findings: [ONE, TWO], likelyErrors: 12_100_000 });
    expect(changeNotice(before, after)).toBe(
      "Your report was updated. 1 finding added. Total potentially affected changed by ₹1,20,000.",
    );
  });

  it("holds no finding ID and no bill text beyond the plain names", () => {
    const before = fullReport({ revision: 1, findings: [finding(9, { mark: "will-ask" })] });
    const notice = changeNotice(before, fullReport({ revision: 2, findings: [] }))!;
    expect(notice).not.toContain("fnd_");
    expect(notice).not.toContain("ROOM RENT");
  });
});
