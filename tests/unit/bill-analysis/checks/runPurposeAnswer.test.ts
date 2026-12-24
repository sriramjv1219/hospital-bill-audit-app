// case-processing code-generation Step 16: bill-analysis's side of change note CN-CP1. `runChecks`
// answers the run's purpose, the same value it stores with the run, so case-processing passes it
// on and never decides it. Every bill here is invented for software tests.
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { runChecks } from "@/units/bill-analysis/checks/runner";
import { CheckRunRepository } from "@/units/bill-analysis/store/checkRunRepository";
import { HOSPITAL_HEADER, Scenario } from "../builder/scenario";

async function answerAndStored(s: Scenario) {
  const runs = new CheckRunRepository(s.parts.store);
  const result = await runChecks(
    { store: s.parts.store, models: s.repository, runs },
    { sessionId: s.sessionId, snapshot: FIXTURE_SNAPSHOT },
  );
  if (!result.ok) throw new Error(`checks failed: ${result.error.code}`);
  const stored = await runs.list(s.sessionId);
  if (!stored.ok) throw new Error("runs");
  return { answer: result.value, stored: stored.value };
}

describe("runChecks answers the run purpose (CN-CP1)", () => {
  it("answers full for a bill with nothing to confirm, as stored with the run", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: {
        ...HOSPITAL_HEADER,
        billNumber: "SYN-CP1",
        admissionDate: "01/11/2026",
        dischargeDate: "02/11/2026",
      },
      lines: [
        { description: "Consultation fee", net: "1,200.00", quantity: "1", rate: "1,200.00" },
      ],
      totals: { grossTotal: "1,200.00" },
    });
    await s.built();
    const { answer, stored } = await answerAndStored(s);
    expect(answer.purpose).toBe("full");
    expect(stored.at(-1)).toMatchObject({ checkRunId: answer.checkRunId, purpose: "full" });
  });

  it("answers first-look while a low-confidence amount waits to be confirmed", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-CP2" },
      lines: [
        { description: "Pharmacy" },
        {
          description: "Paracetamol 500 mg tablet",
          net: ["20.00", 0.6],
          quantity: "10",
          rate: "2.00",
        },
        { description: "Sub total", net: "20.00" },
      ],
    });
    await s.built();
    const { answer, stored } = await answerAndStored(s);
    expect(answer.purpose).toBe("first-look");
    expect(stored.at(-1)).toMatchObject({ checkRunId: answer.checkRunId, purpose: "first-look" });
  });
});
