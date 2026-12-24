// Runner readiness for case-processing's unit tests (code-generation Step 2): the unit's facade
// loads under Jest and answers its registry entities. Synthetic data only; no store, no network.
import { createCaseProcessing, CASE_PROCESSING_ENTITIES } from "@/units/case-processing";

describe("case-processing unit runner readiness", () => {
  it("loads the facade and lists the unit's registry entities", () => {
    const unit = createCaseProcessing();
    expect(unit.listSessionKeyedEntities()).toEqual([...CASE_PROCESSING_ENTITIES]);
    expect(unit.settings.timeScale).toBe(1);
  });
});
