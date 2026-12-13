// feedback-insights plan Step 15: term matching for the consented extract (CN-30, CN-31; BR5.14;
// NFR8.1; S6). Made-up terms and made-up text only.
import {
  indexTerms,
  matchClinicalSummary,
  matchTerms,
  MAX_MATCHED_TERMS,
  normaliseTerm,
} from "@/units/bill-analysis/views/clinicalTerms";

const DENGUE = { key: "dengue-fever", name: "Dengue fever", synonyms: ["DF", "Break-bone fever"] };
const APPENDIX = { key: "appendicectomy", name: "Appendicectomy", synonyms: ["Lap. appendectomy"] };

describe("clinical term matching (CN-30)", () => {
  it("keeps a listed name and counts an unlisted string, never keeping the text as read", () => {
    const summary = matchClinicalSummary(
      { procedures: [], diagnoses: ["Dengue fever", "Ramesh Kumar - Dengue fever"] },
      { diagnosisTerms: [DENGUE] },
    );
    expect(summary).toEqual({
      procedures: [],
      diagnoses: ["Dengue fever"],
      proceduresNotOnList: 0,
      diagnosesNotOnList: 1,
    });
    expect(JSON.stringify(summary)).not.toContain("Ramesh");
  });

  it("S6: two strings on no list give no name and a count of 2", () => {
    expect(
      matchClinicalSummary(
        { procedures: ["Wound care by Dr Rao", "Ward round 9876543210"], diagnoses: [] },
        { procedureTerms: [APPENDIX], diagnosisTerms: [DENGUE] },
      ),
    ).toEqual({ procedures: [], diagnoses: [], proceduresNotOnList: 2, diagnosesNotOnList: 0 });
  });

  it("matches synonyms, case, punctuation and spacing, and keeps each name once", () => {
    const index = indexTerms([DENGUE, APPENDIX]);
    expect(
      matchTerms(["  dengue   FEVER. ", "df", "BREAK BONE FEVER", "lap appendectomy"], index),
    ).toEqual({
      names: ["Dengue fever", "Appendicectomy"],
      notOnList: 0,
    });
    expect(normaliseTerm("Lap. appendectomy!")).toBe("lap appendectomy");
  });

  it("gives only counts with an empty or absent list", () => {
    expect(
      matchClinicalSummary({ procedures: ["Appendicectomy"], diagnoses: ["Dengue fever"] }, {}),
    ).toEqual({
      procedures: [],
      diagnoses: [],
      proceduresNotOnList: 1,
      diagnosesNotOnList: 1,
    });
    expect(matchTerms(["x"], indexTerms([])).notOnList).toBe(1);
  });

  it("keeps at most 10 matched names when 11 match", () => {
    const terms = Array.from({ length: 11 }, (_, i) => ({
      key: `t${i}`,
      name: `Term ${i}`,
      synonyms: [],
    }));
    const result = matchTerms(
      terms.map((t) => t.name),
      indexTerms(terms),
    );
    expect(MAX_MATCHED_TERMS).toBe(10);
    expect(result.names).toEqual(terms.slice(0, 10).map((t) => t.name));
    expect(result.notOnList).toBe(0);
  });

  it("the first term listed wins when two share a form; an empty form is ignored", () => {
    const index = indexTerms([
      { key: "a", name: "Fever A", synonyms: ["fever", "!!!"] },
      { key: "b", name: "Fever B", synonyms: ["Fever"] },
    ]);
    expect(index.get("fever")).toBe("Fever A");
    expect(index.has("")).toBe(false);
  });
});
