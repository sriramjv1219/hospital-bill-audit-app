// feedback-insights plan Step 15: the launch load and the snapshot builder carry the two clinical
// term lists (CN-31), and bill-analysis's reader and matcher read them (CN-30). The terms are made
// up (tests/fixtures/synthetic/rules-access/clinical-terms.json).
import { RuleSnapshot } from "@/contracts/server/schemas/shapes";
import { readSnapshotContent } from "@/units/bill-analysis/model/snapshotContent";
import { matchClinicalSummary } from "@/units/bill-analysis/views/clinicalTerms";
import {
  CLINICAL_TERMS_FILE,
  loadSampleLibrary,
  SAMPLE_FILES,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { NOW, freshUnit } from "../helpers";

async function pinned(files: readonly string[]) {
  const { unit } = freshUnit();
  const loaded = await loadSampleLibrary(unit, { now: NOW, files });
  if (!loaded.ok) throw new Error(`load failed: ${loaded.error.code} ${loaded.error.reason}`);
  const snapshot = await unit.pinSnapshot();
  if (!snapshot.ok) throw new Error(`pin failed: ${snapshot.error.code}`);
  return snapshot.value.snapshot;
}

describe("the clinical term lists (CN-31)", () => {
  it("are loaded and published in key order, and read by bill-analysis", async () => {
    const snapshot = await pinned([...SAMPLE_FILES, CLINICAL_TERMS_FILE]);
    expect(RuleSnapshot.safeParse(snapshot).success).toBe(true);
    const content = readSnapshotContent(snapshot);
    if (!content.ok) throw new Error("not readable");
    expect(content.value.referenceItems?.diagnosisTerms).toEqual([
      { key: "dengue-fever", name: "Dengue fever", synonyms: ["Dengue", "DF"] },
      { key: "typhoid-fever", name: "Typhoid fever", synonyms: ["Enteric fever"] },
    ]);
    expect(content.value.referenceItems?.procedureTerms?.map((t) => t.name)).toEqual([
      "Appendicectomy",
      "Cataract surgery",
    ]);
    expect(
      matchClinicalSummary(
        {
          procedures: ["Lap. appendicectomy"],
          diagnoses: ["dengue", "Ramesh Kumar - Dengue fever"],
        },
        content.value.referenceItems ?? {},
      ),
    ).toEqual({
      procedures: ["Appendicectomy"],
      diagnoses: ["Dengue fever"],
      proceduresNotOnList: 0,
      diagnosesNotOnList: 1,
    });
  });

  it("may be empty at launch: the snapshot then leaves both lists out", async () => {
    const snapshot = await pinned(SAMPLE_FILES);
    const items = snapshot.referenceItems as Record<string, unknown>;
    expect(items.procedureTerms).toBeUndefined();
    expect(items.diagnosisTerms).toBeUndefined();
    expect(readSnapshotContent(snapshot).ok).toBe(true);
  });
});
