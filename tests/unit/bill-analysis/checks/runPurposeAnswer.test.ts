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

// family-ui code generation Step 7 (CN-FU7, OQ-FU10; BR6.6 changed): once the family has submitted
// the case details, every later run is full, and a check using a line still to confirm waits.
describe("a submitted case makes every later run full (CN-FU7)", () => {
  /** A bill whose one held line gives CAL-01 a difference (10 x 2.00 is not 30.00). */
  async function heldBill() {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-FU7" },
      lines: [
        { description: "Pharmacy" },
        {
          description: "Paracetamol 500 mg tablet",
          net: ["30.00", 0.6],
          quantity: "10",
          rate: "2.00",
        },
        { description: "Sub total", net: "30.00" },
      ],
    });
    await s.built();
    return s;
  }
  const cal01Of = (stored: Awaited<ReturnType<typeof answerAndStored>>["stored"]) =>
    stored.at(-1)!.outcomes.find((o) => o.checkId === "chk_cal-01");

  it("is first-look before the case is submitted", async () => {
    const s = await heldBill();
    const { answer } = await answerAndStored(s);
    expect(answer.purpose).toBe("first-look");
  });

  it("is full once the case is submitted with one line left to confirm, and that check waits", async () => {
    const s = await heldBill();
    expect((await s.confirmCase({ hospitalName: "Sample Care Hospital (synthetic)" })).ok).toBe(
      true,
    );
    expect((await s.model()).lines.some((l) => l.toConfirm)).toBe(true);
    const { answer, stored } = await answerAndStored(s);
    expect(answer.purpose).toBe("full");
    expect(stored.at(-1)).toMatchObject({ purpose: "full" });
    expect(cal01Of(stored)).toMatchObject({
      outcome: "could-not-run",
      reasonNotRun: "awaiting-confirmation",
    });
  });

  it("stays full after a rebuild that follows the submission", async () => {
    const s = await heldBill();
    await s.confirmCase({ hospitalName: "Sample Care Hospital (synthetic)" });
    await s.built();
    const { answer } = await answerAndStored(s);
    expect(answer.purpose).toBe("full");
  });

  it("reports the check once the held line is confirmed", async () => {
    const s = await heldBill();
    await s.confirmCase({ hospitalName: "Sample Care Hospital (synthetic)" });
    const line = (await s.model()).lines.find((l) => l.toConfirm)!;
    expect((await s.correct(line.lineId, "netAmount", "3000")).ok).toBe(true);
    const { stored } = await answerAndStored(s);
    expect(cal01Of(stored)).toMatchObject({ outcome: "finding" });
  });
});
